import { test, expect, onTestFinished } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { queries, projects, querySnapshots, runs } from '@canonry/canonry-db'
import { localAdapter } from '@canonry/canonry-provider-local'
import { JobRunner } from '../src/job-runner.js'
import { ProviderRegistry } from '../src/provider-registry.js'
import { startLocalRuntime } from './local-runtime-fixture.js'

// A local model has no web access, so its answers carry no sources and whether
// they cite the project is never observed. The sweep must record that as
// `not-measured`, not as a miss, while still measuring the answer-text mention.

const quotaPolicy = { maxConcurrency: 1, maxRequestsPerMinute: 60, maxRequestsPerDay: 1000 }

async function sweepWithLocal(answer: string) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-citation-measurability-'))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))

  const registry = new ProviderRegistry()
  registry.register(localAdapter, { provider: 'local', baseUrl: await startLocalRuntime(answer), model: 'llama3', quotaPolicy })

  const projectId = crypto.randomUUID()
  const runId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: projectId,
    name: 'local-project',
    displayName: 'Acme CRM',
    canonicalDomain: 'acme.example',
    country: 'US',
    language: 'en',
    providers: ['local'],
    createdAt: now,
    updatedAt: now,
  }).run()
  db.insert(queries).values({ id: crypto.randomUUID(), projectId, query: 'best crm for agencies', createdAt: now }).run()
  db.insert(runs).values({ id: runId, projectId, status: 'queued', createdAt: now }).run()

  await new JobRunner(db, registry).executeRun(runId, projectId)
  return db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()
}

test('a Local sweep records the citation as not measured and still measures the mention', async () => {
  // The answer writes the project's domain in its prose: a mention, never a citation.
  const snapshots = await sweepWithLocal('Acme CRM (acme.example) is a common pick for agencies.')

  expect(snapshots).toHaveLength(1)
  expect(snapshots[0]).toMatchObject({
    provider: 'local',
    citationState: 'not-measured',
    answerMentioned: true,
    retrievalStatus: 'not-applicable',
    citedDomains: [],
  })
})

test('a Local answer that does not name the project is not mentioned, and its citation is still not measured', async () => {
  const snapshots = await sweepWithLocal('HubSpot and Pipedrive are common picks for agencies.')

  expect(snapshots).toHaveLength(1)
  expect(snapshots[0]).toMatchObject({ citationState: 'not-measured', answerMentioned: false })
})
