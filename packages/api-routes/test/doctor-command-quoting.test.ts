import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { CheckScopes } from '@canonry/canonry-contracts'
import { createClient, gbpLocations, migrate, projects } from '@canonry/canonry-db'
import { ALL_CHECKS } from '../src/doctor/registry.js'
import { runChecks } from '../src/doctor/runner.js'
import type { DoctorContext } from '../src/doctor/types.js'
import { apiRoutes } from '../src/index.js'

// The API accepts a project name with a space (`PUT /projects/:name` does not
// slug it), and a command that names the project unquoted then runs against a
// different project, or none. Every command a check prints must quote the
// name, so this runs every project check against such a project and reads
// each command it prints.

const NAME = 'acme site'
const QUOTED = `'${NAME}'`

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function context(): DoctorContext {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-doctor-quoting-'))
  const db = createClient(path.join(dir, 'test.db'))
  migrate(db)
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'p1', name: NAME, displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
  }).run()
  // A selected location with no connection, so the Business Profile checks have a command to give.
  db.insert(gbpLocations).values({
    id: 'loc1', projectId: 'p1', accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Acme', selected: true, createdAt: now, updatedAt: now,
  }).run()
  return {
    db,
    project: { id: 'p1', name: NAME, canonicalDomain: 'acme.example', displayName: 'Acme' },
    googleConnectionStore: { listConnections: () => [], getConnection: () => undefined, upsertConnection: record => record, updateConnection: () => undefined, deleteConnection: () => true },
    ga4CredentialStore: { getConnection: () => undefined, upsertConnection: record => record, deleteConnection: () => true },
    probeSiteReachability: async url => ({ state: 'up', url, finalUrl: url, httpStatus: 200, attempts: 1, durationMs: 1 }),
    probeApiHost: async host => ({ host, kind: 'reachable', addresses: ['192.0.2.1'], durationMs: 1 }),
  }
}

/** The commands a text prints: each backticked span that starts with the CLI's name. */
function commands(text: string): string[] {
  return [...text.matchAll(/`((?:canonry|cnry) [^`]+)`/g)].map(match => match[1]!)
}

describe('doctor commands quote the project name', () => {
  it('quotes a project name that needs it in every command a project check prints', async () => {
    const report = await runChecks(context(), ALL_CHECKS.filter(check => check.scope === CheckScopes.project))
    const printed = report.checks.flatMap(result => [result.summary, result.remediation ?? '', result.alert?.next ?? ''].flatMap(commands))
    const naming = printed.filter(command => command.includes(NAME))
    // Enough commands name the project for this to read the class, not one check.
    expect(naming.length).toBeGreaterThanOrEqual(5)
    expect(naming.filter(command => !command.includes(QUOTED))).toEqual([])
  })
})

// No quoting helps a name that starts with `-`: the CLI's parser reads `-acme`
// as options whatever the shell does. So the route that stores a name as given
// (the CLI's `project create`, the dashboard and MCP use it) refuses to create
// one. `POST /projects` strips leading dashes and `apply` refuses them.
describe('a project name the CLI reads as an option', () => {
  it('is refused when it would create a project, and a project stored with one still updates', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-doctor-quoting-'))
    const db = createClient(path.join(dir, 'test.db'))
    migrate(db)
    const app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true })
    await app.ready()
    try {
      const body = { displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en' }

      const refused = await app.inject({ method: 'PUT', url: '/api/v1/projects/-acme', payload: body })
      expect(refused.statusCode).toBe(400)
      expect(refused.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'name-leading-dash', name: '-acme' } } })
      expect(db.select().from(projects).all()).toEqual([])

      // Control: the same request without the dash creates the project.
      const created = await app.inject({ method: 'PUT', url: '/api/v1/projects/acme', payload: body })
      expect(created.statusCode, created.body).toBe(201)

      // A project stored with such a name before still updates through the API.
      const now = new Date().toISOString()
      db.insert(projects).values({
        id: 'legacy', name: '-legacy', displayName: 'Legacy', canonicalDomain: 'legacy.example', country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
      }).run()
      const updated = await app.inject({ method: 'PUT', url: '/api/v1/projects/-legacy', payload: { ...body, displayName: 'Legacy renamed', canonicalDomain: 'legacy.example' } })
      expect(updated.statusCode, updated.body).toBe(200)
      expect(db.select().from(projects).where(eq(projects.name, '-legacy')).get()?.displayName).toBe('Legacy renamed')
    } finally {
      await app.close()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
