import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CheckScopes } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gbpLocations, projects, schedules } from '@canonry/canonry-db'
import { ALL_CHECKS } from '../src/doctor/registry.js'
import { runChecks } from '../src/doctor/runner.js'
import type { DoctorContext } from '../src/doctor/types.js'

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
  const db = createTestDatabase(path.join(dir, 'test.db'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'p1', name: NAME, displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
  }).run()
  // A selected location with no connection, so the Business Profile checks have a command to give.
  db.insert(gbpLocations).values({
    id: 'loc1', projectId: 'p1', accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Acme', selected: true, createdAt: now, updatedAt: now,
  }).run()
  // Two stored crons the scheduler cannot run, one in a zone it does not know,
  // so the schedule check prints each of its commands: set, disable and remove.
  db.insert(schedules).values([
    {
      id: 's1', projectId: 'p1', kind: 'answer-visibility', cronExpr: '5/15 * * * *', timezone: 'UTC', recurrence: null,
      enabled: true, enabledAt: now, providers: [], createdAt: now, updatedAt: now,
    },
    {
      id: 's2', projectId: 'p1', kind: 'gbp-sync', cronExpr: '0 6 * * *', timezone: 'Mars/Olympus_Mons', recurrence: null,
      enabled: true, enabledAt: now, providers: [], createdAt: now, updatedAt: now,
    },
  ]).run()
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
    // The fixture stores what makes the schedule check print its fix.
    const schedule = report.checks.find(result => result.id === 'schedules.cron.runnable')
    expect(schedule).toMatchObject({ status: 'warn' })
    for (const verb of ['set', 'disable', 'remove']) expect(schedule!.remediation).toContain(`canonry schedule ${verb} `)
    // Enough commands name the project for this to read the class, not one check.
    expect(naming.length).toBeGreaterThanOrEqual(5)
    expect(naming.filter(command => !command.includes(QUOTED))).toEqual([])
  })
})
