import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { RunStatuses, type WebflowSnapshotObservationDto } from '@canonry/canonry-contracts'
import { createClient, migrate, projects, WebflowSnapshotRepository } from '@canonry/canonry-db'
import { diffWebflowSnapshots } from '../src/webflow-snapshot-changes.js'

const time = '2026-12-07T18:00:00.000Z'
const later = '2026-12-07T18:03:00.000Z'
const counted = 'https://www.example.test/en/product'
const scope = {
  projectId: 'webflow-test', siteId: '1234567890abcdef12345678', connectionCreatedAt: time,
  localeId: null, host: 'www.example.test',
}

let folder: string | undefined
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true })
  folder = undefined
})

function repository() {
  folder = mkdtempSync(join(tmpdir(), 'webflow-snapshot-test-'))
  const db = createClient(join(folder, 'test.db'))
  migrate(db)
  db.insert(projects).values({
    id: scope.projectId, name: 'webflow-test', displayName: 'Test', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: time, updatedAt: time,
  }).run()
  return new WebflowSnapshotRepository(db)
}

function observation(id: string, identity = 'locale-en-product', authoredUrl = counted): WebflowSnapshotObservationDto {
  return {
    id, identity, kind: 'cms', resourceId: 'item-1', localeId: 'en', cmsLocaleId: 'cms-en',
    collectionId: 'products', title: 'Product', authoredUrl, resolvedUrl: authoredUrl,
    canonical: null, observedAt: time, sourceRevision: 'provider-r1', contentHash: 'html-r1',
    publication: 'live_api', coverage: 'complete', publicEvidence: null, signals: null,
  }
}

test('checkpoints immutable observations and ignores a stale lease holder after a resume', () => {
  const repo = repository()
  const claim = repo.claim({ scope, full: true, now: time })
  expect(() => repo.claim({ scope, full: true, now: time })).toThrow()
  const checkpoint = {
    sourceRevision: 'revision-1', nextCursor: 'next-inventory-page', catalogComplete: true, total: 2,
    observations: [observation('first')], now: time,
  }
  repo.checkpoint(claim, checkpoint)
  const previous = repo.get(scope, claim.run.id)
  expect(previous).toMatchObject({ status: RunStatuses.running, seen: 1, nextCursor: 'next-inventory-page' })
  const interrupted = repo.claim({ scope, resume: claim.run.resumeKey, now: time })
  const resumed = repo.claim({ scope, resume: claim.run.resumeKey, now: later })

  expect(() => repo.checkpoint(interrupted, checkpoint)).toThrow()
  repo.checkpoint(resumed, {
    ...checkpoint, now: later, nextCursor: null,
    observations: [observation('duplicate'), observation('second', 'fr-product')],
  })
  const stored = repo.get(scope, claim.run.id)
  expect(stored).toMatchObject({ status: RunStatuses.completed, seen: 2, nextCursor: null })
  expect(repo.observations(scope, stored!.id).map(row => row.id).sort()).toEqual(['first', 'second'])
  expect(repo.get({ ...scope, siteId: 'different-site' }, claim.run.id)).toBeUndefined()
  expect(() => repo.claim({ scope: { ...scope, projectId: 'another-project' }, resume: claim.run.resumeKey, now: later })).toThrow()
})

test('a partial sync never displaces the most recent completed snapshot', () => {
  const repo = repository()
  const good = repo.claim({ scope, full: true, now: time })
  repo.checkpoint(good, { sourceRevision: 'good', nextCursor: null, catalogComplete: true, total: 1, observations: [observation('first')], now: time })
  const partial = repo.claim({ scope, full: true, now: later })
  repo.checkpoint(partial, { sourceRevision: 'incomplete', nextCursor: null, catalogComplete: false, total: 0, observations: [], now: later })

  expect(repo.latest(scope, RunStatuses.completed)?.id).toBe(good.run.id)
  expect(repo.latest(scope)).toMatchObject({ id: partial.run.id, status: RunStatuses.partial })
})

test('changes preserve evidence IDs, recognize a slug edit and require full coverage for removal', () => {
  const before = [observation('old'), observation('removed', 'locale-en-discontinued')]
  const after = [observation('new', 'locale-en-product', 'https://www.example.test/en/new-product')]
  expect(diffWebflowSnapshots(before, before.map(row => ({ ...row, id: row.id + '-replayed' })), true)).toEqual([])
  expect(diffWebflowSnapshots(before, after, false)).toEqual([
    expect.objectContaining({ identity: 'locale-en-product', kind: 'changed', oldObservationId: 'old', newObservationId: 'new', urlChanged: true }),
  ])
  expect(diffWebflowSnapshots(before, after, true)).toEqual(expect.arrayContaining([
    expect.objectContaining({ identity: 'locale-en-discontinued', kind: 'removed', oldObservationId: 'removed', newObservationId: null }),
  ]))
})
