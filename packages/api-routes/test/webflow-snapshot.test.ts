import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { RunStatuses, type WebflowSnapshotObservationDto } from '@canonry/canonry-contracts'
import { createClient, migrate, projects, WebflowSnapshotRepository } from '@canonry/canonry-db'
import { extractWebflowHtml } from '../src/webflow-seo-extract.js'
import { diffWebflowSnapshots } from '../src/webflow-snapshot-changes.js'
import { projectWebflowPublicEvidence } from '../src/webflow-snapshot-evidence.js'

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

function schemaObservation(headline: string | undefined, id: string, options: { legacy?: boolean; omitHeadlineHash?: boolean; type?: string } = {}) {
  const url = new URL(counted)
  const token = 'synthetic-webflow-snapshot-secret'
  const graph = JSON.stringify({ '@context': 'https://schema.org', '@type': options.type ?? 'BlogPosting', headline })
  const html = '<script type="application/ld+json">' + graph + '</script>'
  const contentHash = createHash('sha256').update(html).digest('hex')
  const sections = extractWebflowHtml(html, url, new Set([url.hostname]), contentHash, null)
  if (options.legacy) {
    sections.schema = sections.schema.map(block => ({
      ...block, entities: block.entities.map(({ factHashes: _factHashes, ...entity }) => entity),
    }))
  }
  if (options.omitHeadlineHash) {
    for (const block of sections.schema) {
      for (const entity of block.entities) {
        if (entity.factHashes) delete entity.factHashes.headline
      }
    }
  }
  const publicEvidence = projectWebflowPublicEvidence({
    ...sections, findings: [],
    transport: {
      source: 'server-html', state: 'available', coverage: 'complete', requestedUrl: counted,
      finalUrl: counted, observedAt: time, status: 200, contentType: 'text/html', contentHash, redirects: [],
    },
  }, counted, token)
  return { ...observation(id), contentHash, publicEvidence }
}

test('replays public JSON-LD facts from storage and reports a fact-only change with evidence IDs', () => {
  const repo = repository()
  const save = (row: WebflowSnapshotObservationDto, now: string) => {
    const claim = repo.claim({ scope, full: true, now })
    const run = repo.checkpoint(claim, {
      sourceRevision: 'provider-r1', nextCursor: null, catalogComplete: true, total: 1, observations: [row], now,
    })
    return repo.observations(scope, run.id)[0]!
  }
  const before = save(schemaObservation('First headline', 'before'), time)
  const after = save(schemaObservation('Revised headline', 'after'), later)
  const oldBlock = before.publicEvidence!.schema[0]!
  const newBlock = after.publicEvidence!.schema[0]!

  expect(oldBlock.entities[0]?.factHashes?.headline).toBe(createHash('sha256').update(JSON.stringify('First headline')).digest('hex'))
  expect(JSON.stringify(after)).not.toContain('Revised headline')
  expect(diffWebflowSnapshots([before], [after], true)).toEqual([
    expect.objectContaining({ fields: [{ field: 'structuredData', oldEvidenceIds: [oldBlock.id], newEvidenceIds: [newBlock.id] }],
      oldObservationId: 'before', newObservationId: 'after', urlChanged: false, publicationChanged: false }),
  ])
  expect(diffWebflowSnapshots([after], [schemaObservation('Revised headline', 'repeat')], true)).toEqual([])
})

test('a published headline appearing or disappearing changes structured data even when all shared facts match', () => {
  const withTitle = schemaObservation('Published headline', 'with-title')
  const withoutTitle = schemaObservation(undefined, 'no-title')
  for (const [oldRow, newRow] of [[withTitle, withoutTitle], [withoutTitle, withTitle]] as const) {
    expect(diffWebflowSnapshots([oldRow], [newRow], true)).toEqual([
      expect.objectContaining({ fields: [{ field: 'structuredData',
        oldEvidenceIds: [oldRow.publicEvidence.schema[0]!.id], newEvidenceIds: [newRow.publicEvidence.schema[0]!.id] }] }),
    ])
  }
})

test('legacy snapshots with unknown fact values still report observed graph structure changes', () => {
  const legacy = schemaObservation('Original headline', 'legacy', { legacy: true })
  const current = schemaObservation('Different headline', 'current')
  const changedType = schemaObservation('Different headline', 'changed-type', { type: 'Article' })

  expect(diffWebflowSnapshots([legacy], [current], true)).toEqual([])
  expect(diffWebflowSnapshots([current], [legacy], true)).toEqual([])
  const incompleteFacts = schemaObservation('Original headline', 'incomplete', { omitHeadlineHash: true })
  expect(diffWebflowSnapshots([incompleteFacts], [current], true)).toEqual([])
  expect(diffWebflowSnapshots([legacy], [changedType], true)).toEqual([
    expect.objectContaining({ fields: [{ field: 'structuredData',
      oldEvidenceIds: [legacy.publicEvidence.schema[0]!.id], newEvidenceIds: [changedType.publicEvidence.schema[0]!.id] }] }),
  ])
})
