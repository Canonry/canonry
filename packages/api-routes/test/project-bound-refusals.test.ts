import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects } from '@canonry/canonry-db'
import { apiRoutes, registerAgentConversationRoutes, registerOAuthAdminRoutes } from '../src/index.js'

/**
 * A key bound to one project cannot leave it, whatever scopes it holds. So a
 * refusal must not send its holder after a scope: a key bound to the same
 * project with that scope is refused again. A project-bound key gets the
 * route's project-bound refusal whichever gate answers first.
 */

const cleanups: Array<() => void> = []
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup() })

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

interface RegisteredRoute { method: string; url: string; config: { projectBoundRefusal?: unknown; skipInstanceAuth?: boolean } }

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-bound-refusals-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const now = new Date().toISOString()
  const addProject = (id: string, name: string) => db.insert(projects).values({ id, name, displayName: name, canonicalDomain: `${name}.example`, country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  addProject('p-demo', 'demo')
  addProject('p-other', 'other')
  const app = Fastify()
  const routes: RegisteredRoute[] = []
  app.addHook('onRoute', route => {
    for (const method of Array.isArray(route.method) ? route.method : [route.method]) {
      routes.push({ method: method.toUpperCase(), url: route.url, config: (route.config ?? {}) as RegisteredRoute['config'] })
    }
  })
  app.register(apiRoutes, {
    db,
    skipAuth: false,
    // Aero's conversation routes and the OAuth client routes, as the local
    // server mounts them.
    registerAuthenticatedRoutes: scope => {
      registerAgentConversationRoutes(scope, {
        db,
        runtime: { isBusy: () => false, prepareConversationChange: () => {}, getOrCreate: () => ({}), reset: () => {} },
      })
      registerOAuthAdminRoutes(scope, { db })
    },
  })
  cleanups.push(() => { void app.close(); fs.rmSync(tmpDir, { recursive: true, force: true }) })
  const key = (scopes: string[], projectId: string | null = null) => {
    const raw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    const id = crypto.randomUUID()
    db.insert(apiKeys).values({
      id,
      name: id,
      keyHash: crypto.createHash('sha256').update(raw).digest('hex'),
      keyPrefix: raw.slice(0, 9),
      scopes,
      projectId,
      createdAt: now,
    }).run()
    return { authorization: `Bearer ${raw}` }
  }
  return { app, key, routes, addProject }
}

const CREATE_PROJECT_REFUSAL = {
  code: 'FORBIDDEN',
  message: 'This API key is limited to one project, and cannot create projects for this install.',
}

const OTHER_PROJECT_REFUSAL = {
  code: 'FORBIDDEN',
  message: 'This API key is scoped to a different project.',
}

const NEW_PROJECT = { name: 'launch', displayName: 'Launch', canonicalDomain: 'launch.example', country: 'US', language: 'en' }

describe('creating a project with a project-bound key', () => {
  it('refuses a narrow project-bound key as a project-bound key, without naming projects.write', async () => {
    const { app, key } = buildApp()
    await app.ready()
    // Before this fix the scope gate answered first and said the key needed
    // projects.write. A key bound to demo that holds projects.write is
    // refused too, so that advice could never work.
    const response = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: key(['research.run'], 'p-demo'), payload: NEW_PROJECT })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toEqual(CREATE_PROJECT_REFUSAL)
    expect(response.body).not.toContain('projects.write')
    expect(response.body).not.toContain('canonry key create')
  })

  it('gives a wildcard project-bound key the same refusal', async () => {
    const { app, key } = buildApp()
    await app.ready()
    const response = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: key(['*'], 'p-demo'), payload: NEW_PROJECT })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toEqual(CREATE_PROJECT_REFUSAL)
  })

  it.each([
    ['holding projects.write', ['projects.write']],
    ['that is read-only', ['read']],
    ['holding several named grants', ['seo.write', 'research.run']],
  ])('gives a project-bound key %s the same refusal', async (_label, scopes) => {
    const { app, key } = buildApp()
    await app.ready()
    const response = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: key(scopes, 'p-demo'), payload: NEW_PROJECT })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toEqual(CREATE_PROJECT_REFUSAL)
  })

  it('still tells an unbound narrow key it needs projects.write, and that key gets past the gate', async () => {
    const { app, key } = buildApp()
    await app.ready()
    const response = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: key(['research.run']), payload: NEW_PROJECT })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toEqual({
      code: 'FORBIDDEN',
      message: 'This credential holds only "research.run", and this operation needs the "projects.write" scope. Use a key that holds "projects.write" or "*": `canonry key create --name <name> --scope projects.write`.',
      details: {
        reason: 'scope-not-granted',
        grantedScopes: ['research.run'],
        requiredScope: 'projects.write',
        remediation: 'Use a key that holds "projects.write" or "*": `canonry key create --name <name> --scope projects.write`.',
      },
    })

    // Following the advice works for an unbound key: only the empty body is refused.
    const advised = await app.inject({ method: 'POST', url: '/api/v1/projects', headers: key(['projects.write']), payload: {} })
    expect(advised.statusCode).toBe(400)
    expect(advised.json().error.message).toBe('Invalid project payload')
  })
})

describe("another project's route", () => {
  it('tells a narrow project-bound key the route is outside its project, not which scope it lacks', async () => {
    const { app, key } = buildApp()
    await app.ready()
    // Before this fix: "needs the measurement-plan.write scope". A key bound
    // to demo that holds it is refused on other's routes all the same.
    const narrow = await app.inject({ method: 'POST', url: '/api/v1/projects/other/query-tracking/preview', headers: key(['seo.write'], 'p-demo'), payload: {} })
    expect(narrow.statusCode).toBe(403)
    expect(narrow.json().error).toEqual(OTHER_PROJECT_REFUSAL)

    const wildcard = await app.inject({ method: 'POST', url: '/api/v1/projects/other/query-tracking/preview', headers: key(['*'], 'p-demo'), payload: {} })
    expect(wildcard.statusCode).toBe(403)
    expect(wildcard.json().error).toEqual(OTHER_PROJECT_REFUSAL)
  })

  it('still names the scope on its own project, where that scope works', async () => {
    const { app, key } = buildApp()
    await app.ready()
    const response = await app.inject({ method: 'POST', url: '/api/v1/projects/demo/query-tracking/preview', headers: key(['seo.write'], 'p-demo'), payload: {} })
    expect(response.statusCode).toBe(403)
    expect(response.json().error).toEqual({
      code: 'FORBIDDEN',
      message: 'This credential holds only "seo.write", and this operation needs the "measurement-plan.write" scope. Use a key that holds "measurement-plan.write" or "*": `canonry key create --name <name> --scope measurement-plan.write`.',
      details: {
        reason: 'scope-not-granted',
        grantedScopes: ['seo.write'],
        requiredScope: 'measurement-plan.write',
        remediation: 'Use a key that holds "measurement-plan.write" or "*": `canonry key create --name <name> --scope measurement-plan.write`.',
      },
    })

    // Following the advice with a key bound to the same project gets past the gate.
    const advised = await app.inject({ method: 'POST', url: '/api/v1/projects/demo/query-tracking/preview', headers: key(['measurement-plan.write'], 'p-demo'), payload: {} })
    expect(advised.statusCode).toBe(400)
    expect(advised.json().error.message).toBe('Invalid query tracking preview payload')
  })
})

// The scope gate answers a narrow key before the handler runs. Only
// `config.projectBoundRefusal` lets it give a project-bound key the handler's
// own refusal instead of a scope that cannot help. These probe every
// registered write route and find the ones a project-bound key can never use
// by what they answer, not by how their code is spelled.
describe('project-bound route declarations', () => {
  const refusalOf = (body: string): unknown => {
    try {
      return (JSON.parse(body) as { error?: unknown }).error
    } catch {
      return undefined
    }
  }
  const describeRefusal = (body: string) => (refusalOf(body) as { message?: string } | undefined)?.message ?? body.slice(0, 120)

  it('every write a project-bound key can never make declares its refusal, and a narrow key gets that refusal', async () => {
    const { app, key, routes, addProject } = buildApp()
    await app.ready()
    const unbound = key(['*'])
    const failures: string[] = []
    const refusing: string[] = []
    let index = 0
    for (const route of routes.filter(candidate => WRITE_METHODS.has(candidate.method) && candidate.config.skipInstanceAuth !== true)) {
      // Each route gets its own project, so a write a probe lets through cannot disturb the next one.
      index += 1
      const projectName = `bound-${index}`
      addProject(`p-bound-${index}`, projectName)
      const wildcard = key(['*'], `p-bound-${index}`)
      const narrow = key(['seo.write'], `p-bound-${index}`)
      const url = route.url.replace(/\/projects\/:\w+/, `/projects/${projectName}`).replace(/:\w+/g, 'probe').replace(/\*$/, 'probe')
      const send = (headers: Record<string, string>) => app.inject({ method: route.method as 'POST', url, headers, payload: {} })
      const name = `${route.method} ${route.url}`
      const declared = typeof route.config.projectBoundRefusal === 'function'

      // The narrow key goes first: the wildcard key may delete the project
      // both keys are bound to.
      const narrowAnswer = await send(narrow)
      const onOtherProject = /^\/api\/v1\/projects\/:\w+/.test(route.url)
        ? await app.inject({ method: route.method as 'POST', url: url.replace(`/projects/${projectName}`, '/projects/other'), headers: narrow, payload: {} })
        : undefined
      const wildcardAnswer = await send(wildcard)
      const unboundAnswer = await send(unbound)

      // A route refuses project-bound keys when even a wildcard one is refused
      // on its own project with an answer an unbound wildcard key does not get.
      const boundOnly = wildcardAnswer.statusCode === 403
        && !(unboundAnswer.statusCode === 403 && unboundAnswer.body === wildcardAnswer.body)
      if (boundOnly) {
        refusing.push(name)
        if (!declared) failures.push(`${name} refuses a project-bound key but does not declare projectBoundRefusal`)
        if (narrowAnswer.body !== wildcardAnswer.body) failures.push(`${name} told a narrow project-bound key: ${describeRefusal(narrowAnswer.body)}`)
      } else if (declared) {
        failures.push(`${name} declares projectBoundRefusal but a project-bound wildcard key got ${wildcardAnswer.statusCode}: ${describeRefusal(wildcardAnswer.body)}`)
      }

      // On another project's route, a narrow project-bound key is told the
      // route is outside its project (or the route's own project-bound
      // refusal), never a scope.
      if (onOtherProject) {
        const expected = declared ? refusalOf(wildcardAnswer.body) : OTHER_PROJECT_REFUSAL
        if (onOtherProject.statusCode !== 403 || JSON.stringify(refusalOf(onOtherProject.body)) !== JSON.stringify(expected)) {
          failures.push(`${name} on another project told a narrow project-bound key (${onOtherProject.statusCode}): ${describeRefusal(onOtherProject.body)}`)
        }
      }
    }
    expect(failures).toEqual([])
    // Today: creating a project, accounts and invitations, the provider
    // disconnect, reload and test, sentiment configuration and backfill,
    // Aero's conversations, and revoking an OAuth client.
    expect(refusing.length, refusing.join('\n')).toBeGreaterThanOrEqual(14)
    expect(refusing).toContain('DELETE /api/v1/oauth/clients/:id')
  }, 120_000)
})
