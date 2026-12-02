import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { apiKeys, createClient, migrate, projects } from '@canonry/canonry-db'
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

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'operator-refusals-'))
  const db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  const now = new Date().toISOString()
  db.insert(projects).values({ id: 'p-demo', name: 'demo', displayName: 'Demo', canonicalDomain: 'demo.example', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  const app = Fastify()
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
  return { app, key }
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
// of "create a key with this scope", so a route that calls requireOperator
// without declaring it would send a narrow key to make a key that is refused
// again. Every requireOperator call must sit in a route that declares it.
describe('operator route declarations', () => {
  it('declares operatorOnly on every route that calls requireOperator', () => {
    const srcDir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src')
    const files = (fs.readdirSync(srcDir, { recursive: true }) as string[]).filter(file => file.endsWith('.ts'))
    const undeclared: string[] = []
    let calls = 0
    for (const file of files) {
      const source = fs.readFileSync(path.join(srcDir, file), 'utf-8')
      for (const match of source.matchAll(/\brequireOperator\(request\)/g)) {
        calls += 1
        const before = source.slice(0, match.index)
        const registration = Math.max(...['get', 'post', 'put', 'patch', 'delete'].map(method => before.lastIndexOf(`app.${method}`)))
        const route = registration < 0 ? '' : before.slice(registration)
        if (!route.includes('operatorOnly: true')) undeclared.push(`${file}:${before.split('\n').length}`)
      }
    }
    expect(calls).toBeGreaterThanOrEqual(5)
    expect(undeclared).toEqual([])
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
