import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

/**
 * A refusal's next step must not lead to a second refusal. Two routes need
 * more than a scope: the operator routes need a host-approved operator key,
 * which no key the caller creates has, and the query workspace declares the
 * embedded dashboard's carve-out scope, which only a project-scoped embed key
 * can use. Each test follows the advice and checks it gets past the gate.
 */

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

const OPERATOR_KEY_ID = 'operator-key'
const OPERATOR_RUN_KEY_ID = 'operator-run-key'

interface RegisteredRoute { method: string; url: string; operatorOnly: boolean }

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'operator-refusals-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const now = new Date().toISOString()
  db.insert(projects).values({ id: 'p-demo', name: 'demo', displayName: 'Demo', canonicalDomain: 'demo.example', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  const app = Fastify()
  // Every route as the server registers it, with the operator declaration the global gate reads.
  const routes: RegisteredRoute[] = []
  app.addHook('onRoute', route => {
    for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
      routes.push({ method: method.toUpperCase(), url: route.url, operatorOnly: (route.config as { operatorOnly?: boolean } | undefined)?.operatorOnly === true })
    }
  })
  app.register(apiRoutes, { db, skipAuth: false, operatorApiKeyIds: [OPERATOR_KEY_ID, OPERATOR_RUN_KEY_ID] })
  cleanups.push(() => { void app.close(); fs.rmSync(tmpDir, { recursive: true, force: true }) })
  const key = (scopes: string[], id: string = crypto.randomUUID()) => {
    const raw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id,
      name: id,
      keyHash: crypto.createHash('sha256').update(raw).digest('hex'),
      keyPrefix: raw.slice(0, 9),
      scopes,
      createdAt: now,
    }).run()
    return { authorization: `Bearer ${raw}` }
  }
  return { app, key, routes }
}

const OPERATOR_REFUSAL = {
  code: 'FORBIDDEN',
  message: 'This operation needs a host-approved operator API key, which customer accounts and scopes cannot grant. Contact the host operator.',
  details: { reason: 'operator-access-required', remediation: 'Contact the host operator.' },
}

describe('operator routes', () => {
  it('tell a narrow key to contact the host operator, never to create a key that would be refused again', async () => {
    const { app, key } = buildApp()
    await app.ready()
    // Before this fix the gate answered `canonry key create --name <name> --scope seo.run`,
    // and that key, not approved by the host, was refused by the operator check.
    const reconcile = await app.inject({ method: 'POST', url: '/api/v1/seo/operator/tasks/task-1/reconcile', headers: key(['seo.write']), payload: {} })
    expect(reconcile.statusCode).toBe(403)
    expect(reconcile.json().error).toEqual(OPERATOR_REFUSAL)

    // Following the old advice: a fresh seo.run key the host has not approved.
    const minted = await app.inject({ method: 'POST', url: '/api/v1/seo/operator/tasks/task-1/reconcile', headers: key(['seo.run']), payload: {} })
    expect(minted.statusCode).toBe(403)
    expect(minted.json().error).toEqual(OPERATOR_REFUSAL)

    const telemetry = await app.inject({ method: 'PUT', url: '/api/v1/telemetry', headers: key(['seo.write']), payload: { enabled: false } })
    expect(telemetry.statusCode).toBe(403)
    expect(telemetry.json().error).toEqual(OPERATOR_REFUSAL)
  })

  it('gives a broad key without operator approval the same next step', async () => {
    const { app, key } = buildApp()
    await app.ready()
    const response = await app.inject({ method: 'GET', url: '/api/v1/seo/operator/tasks/task-1', headers: key(['*']) })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toEqual(OPERATOR_REFUSAL)
  })

  it('tells an approved operator key that lacks the scope that a new key also needs approval', async () => {
    const { app, key } = buildApp()
    await app.ready()
    const response = await app.inject({ method: 'POST', url: '/api/v1/seo/operator/tasks/task-1/reconcile', headers: key(['seo.write'], OPERATOR_KEY_ID), payload: {} })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toEqual({
      code: 'FORBIDDEN',
      message: 'This credential holds only "seo.write", and this operation needs the "seo.run" scope. Use a host-approved operator key that holds "seo.run" or "*". A new key works here only after the host approves it as an operator key.',
      details: {
        reason: 'scope-not-granted',
        grantedScopes: ['seo.write'],
        requiredScope: 'seo.run',
        remediation: 'Use a host-approved operator key that holds "seo.run" or "*". A new key works here only after the host approves it as an operator key.',
      },
    })
    expect(response.json().error.message).not.toContain('canonry key create')

    // An approved operator key that holds the scope gets past both gates; only its empty body is refused.
    const approved = await app.inject({ method: 'POST', url: '/api/v1/seo/operator/tasks/task-1/reconcile', headers: key(['seo.run'], OPERATOR_RUN_KEY_ID), payload: {} })
    expect(approved.statusCode).toBe(400)
    expect(approved.json().error.message).toBe('Provide a verified upstream receipt and reconciliation note.')
  })
})

// The global gate tells a narrow key what it lacks before the handler runs.
// Only `config.operatorOnly` lets it say "contact the host operator" instead
// of "create a key with this scope", so a route whose handler requires an
// operator but does not declare it sends a narrow key to make a key that is
// refused again; and a route that declares it but does not enforce it lets
// any broad key through. These read every registered route, and find the
// operator routes by what they answer, not by how their code is spelled.
describe('operator route declarations', () => {
  const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
  const probe = (url: string) => url.replace(/:\w+/g, 'probe').replace(/\*$/, 'probe')
  interface Refusal { message?: string; details?: { reason?: string; requiredScope?: string | null } }
  // Some routes answer with HTML, a file or nothing at all; none of those is a refusal.
  const refusal = (body: string): Refusal | undefined => {
    try {
      return (JSON.parse(body) as { error?: Refusal }).error
    } catch {
      return undefined
    }
  }

  it('every route that refuses a non-operator key declares it, and tells a narrow key to contact the host operator', async () => {
    const { app, key, routes } = buildApp()
    await app.ready()
    const broad = key(['*'])
    const narrow = key(['seo.write'])
    const operatorNarrow = key(['seo.write'], OPERATOR_KEY_ID)
    const enforced: string[] = []
    const failures: string[] = []
    for (const route of routes.filter(candidate => candidate.method !== 'HEAD' && candidate.method !== 'OPTIONS')) {
      const name = `${route.method} ${route.url}`
      const request = (headers: Record<string, string>) => app.inject({ method: route.method as 'GET', url: probe(route.url), headers, ...(WRITE_METHODS.has(route.method) ? { payload: {} } : {}) })
      const answer = await request(broad)
      // A handler can only refuse on operator access once it runs, so a broad key that is not the host's operator key finds every route that requires one.
      if (refusal(answer.body)?.details?.reason !== 'operator-access-required') {
        if (route.operatorOnly) failures.push(`${name} declares operatorOnly but let a non-operator key through (${answer.statusCode})`)
        continue
      }
      enforced.push(name)
      if (!route.operatorOnly) failures.push(`${name} requires an operator key but does not declare operatorOnly`)
      const narrowAnswer = await request(narrow)
      if (JSON.stringify(refusal(narrowAnswer.body)) !== JSON.stringify(OPERATOR_REFUSAL)) failures.push(`${name} told a narrow key: ${refusal(narrowAnswer.body)?.message}`)
      // An approved operator key that lacks the route's scope is told which one it needs.
      if (WRITE_METHODS.has(route.method)) {
        const operatorAnswer = await request(operatorNarrow)
        const error = refusal(operatorAnswer.body)
        if (error?.details?.reason === 'scope-not-granted' && !error.details.requiredScope) failures.push(`${name} refused an approved operator key without naming the scope it needs`)
      }
    }
    expect(failures).toEqual([])
    // The five operator routes today: reading and reconciling an SEO task, the operational logs, and reading and setting telemetry.
    expect(enforced.length, enforced.join('\n')).toBeGreaterThanOrEqual(5)
  }, 60_000)

  it('names settings.write to an approved operator key that lacks it on the telemetry setting', async () => {
    const { app, key } = buildApp()
    await app.ready()
    const response = await app.inject({ method: 'PUT', url: '/api/v1/telemetry', headers: key(['seo.write'], OPERATOR_KEY_ID), payload: { enabled: false } })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toEqual({
      code: 'FORBIDDEN',
      message: 'This credential holds only "seo.write", and this operation needs the "settings.write" scope. Use a host-approved operator key that holds "settings.write" or "*". A new key works here only after the host approves it as an operator key.',
      details: {
        reason: 'scope-not-granted',
        grantedScopes: ['seo.write'],
        requiredScope: 'settings.write',
        remediation: 'Use a host-approved operator key that holds "settings.write" or "*". A new key works here only after the host approves it as an operator key.',
      },
    })
  })
})

describe('the query workspace carve-out', () => {
  it('names measurement-plan.write, the scope any caller other than an embedded dashboard needs', async () => {
    const { app, key } = buildApp()
    await app.ready()
    const response = await app.inject({ method: 'POST', url: '/api/v1/projects/demo/query-tracking/preview', headers: key(['seo.write']), payload: {} })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toMatchObject({
      code: 'FORBIDDEN',
      message: 'This credential holds only "seo.write", and this operation needs the "measurement-plan.write" scope. Use a key that holds "measurement-plan.write" or "*": `canonry key create --name <name> --scope measurement-plan.write`.',
      details: { reason: 'scope-not-granted', requiredScope: 'measurement-plan.write' },
    })

    // Following the advice gets past the gate: the request now fails only on its empty body.
    const advised = await app.inject({ method: 'POST', url: '/api/v1/projects/demo/query-tracking/preview', headers: key(['measurement-plan.write']), payload: {} })
    expect(advised.statusCode).toBe(400)
    expect(advised.json().error.message).toBe('Invalid query tracking preview payload')

    // The carve-out scope it used to name is refused for anything but a project-scoped embed key.
    const carveOut = await app.inject({ method: 'POST', url: '/api/v1/projects/demo/query-tracking/preview', headers: key(['embed.queries.write']), payload: {} })
    expect(carveOut.statusCode).toBe(403)
    expect(carveOut.json().error.message).toBe('An embedded query key must be scoped to one project.')
  })
})
