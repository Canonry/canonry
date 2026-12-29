import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { emptySeoResults, RunStatuses, SeoAdapterOutcomes, SeoCapabilities, SeoProviders, SeoRunStatuses, type SeoTarget, type WebflowSnapshotObservationDto } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { backlinkDomains, backlinkSummaries, gscDailyTotals, projects, SeoRepository, seoTasks, WebflowSnapshotRepository } from '@canonry/canonry-db'
import { extractWebflowHtml } from '../src/webflow-seo-extract.js'
import { captureWebflowSeoSignals } from '../src/webflow-seo-signals.js'
import { seedSeoEvidence, seoProfileFixture } from './seo-fixture.js'
import { diffWebflowSnapshots } from '../src/webflow-snapshot-changes.js'
import { readWebflowSeoContext } from '../src/webflow-snapshot-reads.js'
import { webflowSnapshotSourceRevision } from '../src/webflow-snapshot-source-revision.js'
import { collectWebflowSnapshot } from '../src/webflow-sync.js'
import { projectWebflowPublicEvidence, snapshotSignals, snapshotUrl } from '../src/webflow-snapshot-evidence.js'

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

function testDatabase() {
  folder = mkdtempSync(join(tmpdir(), 'webflow-snapshot-test-'))
  const db = createTestDatabase(join(folder, 'test.db'))
  db.insert(projects).values({
    id: scope.projectId, name: 'webflow-test', displayName: 'Test', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: time, updatedAt: time,
  }).run()
  return db
}

function repository() {
  return new WebflowSnapshotRepository(testDatabase())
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

test('locale context uses the newest covering snapshot and still reports a later partial attempt', () => {
  const repo = repository()
  const en = { ...scope, localeId: 'en' }
  const old = repo.claim({ scope: en, now: time })
  repo.checkpoint(old, { sourceRevision: 'old', nextCursor: null, catalogComplete: true, total: 1,
    observations: [observation('old-en')], now: time })
  const all = repo.claim({ scope, now: later })
  repo.checkpoint(all, { sourceRevision: 'all', nextCursor: null, catalogComplete: true, total: 2,
    observations: [observation('fresh-en'), { ...observation('fresh-fr', 'fr-product'), localeId: 'fr' }], now: later })
  const after = '2026-12-07T18:05:00.000Z'
  const attempt = repo.claim({ scope, now: after })
  repo.checkpoint(attempt, { sourceRevision: 'partial', nextCursor: null, catalogComplete: false, total: 0,
    observations: [], now: after })

  const result = readWebflowSeoContext(repo, en, 'webflow-test', { localeId: 'en' })
  expect(result.snapshot?.id).toBe(all.run.id)
  expect(result.latestAttempt?.id).toBe(attempt.run.id)
  expect(result.rows.map(row => row.id)).toEqual(['fresh-en'])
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

test('changes do not report error-page HTML as edits to successfully delivered content', () => {
  const healthy = schemaObservation('Published headline', 'healthy')
  const outage = schemaObservation('Temporary outage', 'outage')
  outage.publicEvidence.transport.status = 503
  expect(diffWebflowSnapshots([healthy], [outage], true)).toEqual([])
  expect(diffWebflowSnapshots([outage], [healthy], true)).toEqual([])

  const missing = schemaObservation('Page not found', 'missing')
  missing.publicEvidence.transport.status = 404
  expect(diffWebflowSnapshots([healthy], [missing], true)).toEqual([
    expect.objectContaining({ oldObservationId: 'healthy', newObservationId: 'missing', publicationChanged: true, fields: [] }),
  ])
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

test('resumes an implicitly selected host and replays its terminal result without admitting a different host', () => {
  const repo = repository()
  const claim = repo.claim({ scope: { ...scope, host: null }, now: time })
  const resume = claim.run.resumeKey
  const checkpoint = { sourceRevision: 'r1', catalogComplete: true, total: 1, observations: [], host: scope.host, now: time }
  repo.checkpoint(claim, { ...checkpoint, nextCursor: 'next' })
  const wrongScope = { ...scope, host: 'other.example.test' }
  expect(() => repo.claim({ scope: wrongScope, resume, now: time })).toThrow()
  const resumed = repo.claim({ scope, resume, now: time })
  repo.checkpoint(resumed, { ...checkpoint, nextCursor: null, observations: [observation('seen')] })
  expect(repo.terminalResume({ scope, resume, now: later })?.id).toBe(claim.run.id)
  expect(() => repo.terminalResume({ scope: wrongScope, resume, now: later })).toThrow()
})

test.each(['connection', 'analysis'])('releases ownership after an unexpected %s error without advancing the cursor', async failure => {
  const repo = repository()
  const now = new Date().toISOString()
  const claim = repo.claim({ scope, now })
  await expect(collectWebflowSnapshot({
    repo, claim, token: 'secret',
    inventory: async () => ({
      section: 'urls', rows: [], total: 0, truncated: false, nextCursor: null,
      projectName: 'webflow-test', siteId: scope.siteId, source: 'webflow-data-api', observedAt: time,
      localeId: null, cmsLocaleId: null, host: scope.host, hostState: 'selected', revision: 'r1', coverage: 'complete', warnings: [],
    }),
    publicRead: async () => { throw new Error('unexpected read') },
    captureAnalysis: () => { throw new Error('analysis') },
    assertCurrentConnection: () => { if (failure === 'connection') throw new Error('connection') },
  })).rejects.toThrow(failure)
  const resumed = repo.claim({ scope, resume: claim.run.resumeKey, now })
  expect(resumed.run).toMatchObject({ seen: 0, nextCursor: null, id: claim.run.id })
})

test('invalid percent escapes cannot hide an encoded credential or discard ordinary policy links', () => {
  const token = 'sample-token'
  expect(snapshotSignals({ text: '50% off %FF %2573ample-token' }, token)).toBeNull()
  expect(snapshotSignals({ text: '50% off %3FX-Amz-Signature%3Dcanary' }, token)).toBeNull()
  const publicData = { text: '50% off https://example.com/?policy=privacy' }
  expect(snapshotSignals(publicData, token)).toEqual(publicData)
  expect(snapshotUrl('https://example.com/?policy=privacy')).toBe('https://example.com/?policy=privacy')
  const opaque = 'https://example.com/?Policy=' + 'abC123'.repeat(12)
  expect(snapshotSignals({ url: opaque }, token)).toBeNull()
  expect(snapshotUrl(opaque)).toBeNull()
})

test('missing analytics leaves complete HTML changes visible while truncated HTML stays incomparable', () => {
  const before = schemaObservation('old', 'old')
  const after = { ...schemaObservation('new', 'new'), coverage: 'partial' as const }
  expect(diffWebflowSnapshots([before], [after], true)[0]?.fields.map(row => row.field)).toEqual(['structuredData'])
  after.publicEvidence.transport.coverage = 'partial'
  expect(diffWebflowSnapshots([before], [after], true)).toEqual([])
})

test('pins in-place backlink and search total updates even with unchanged row counts and timestamps', () => {
  const db = testDatabase()
  const base = { projectId: scope.projectId, release: 'cc-main-2026-aug-sep-oct', targetDomain: 'example.test', createdAt: time }
  db.insert(backlinkSummaries).values({ ...base, id: 'summary', queriedAt: time,
    totalLinkingDomains: 1, totalHosts: 2, top10HostsShare: '1' }).run()
  db.insert(backlinkDomains).values({ ...base, id: 'domains', numHosts: 2, linkingDomain: 'other.example' }).run()
  const revision = () => webflowSnapshotSourceRevision(db, scope.projectId, later)
  const original = revision()
  db.update(backlinkSummaries).set({ totalHosts: 3 }).run()
  const revised = revision()
  expect(revised).not.toEqual(original)
  db.update(backlinkDomains).set({ numHosts: 3 }).run()
  expect(revision()).not.toEqual(revised)
  // Every part of a long search sync writes its daily totals under one timestamp.
  db.insert(gscDailyTotals).values({ id: 'day', projectId: scope.projectId, date: later.slice(0, 10), clicks: 1, impressions: 2, position: '1', createdAt: time }).run()
  const collected = revision()
  db.update(gscDailyTotals).set({ clicks: 2 }).run()
  const clicked = revision()
  expect(clicked).not.toEqual(collected)
  db.update(gscDailyTotals).set({ impressions: 3 }).run()
  expect(revision()).not.toEqual(clicked)
})

test('operator reconciliation invalidates pinned ranking inputs even when completion times did not change', () => {
  const db = testDatabase()
  const capability = SeoCapabilities['ranked-keywords']
  const target: SeoTarget = { kind: 'host', value: scope.host, includeSubdomains: false }
  seedSeoEvidence(db, {
    id: 'ranking', projectId: scope.projectId, profileId: 'ranking-profile',
    profile: { ...seoProfileFixture, capabilities: [capability], targets: [target] },
    createdAt: time, finishedAt: time, status: SeoRunStatuses.completed,
    tasks: [{
      request: { capability, target, keywords: [], locationCode: 2840, languageCode: 'en', limit: 1, tag: 'ranking' },
      results: { ...emptySeoResults(), rankedKeywords: [{
        target, keyword: 'product', url: counted, rankOrganic: 3, rankAbsolute: 4, searchVolume: null, estimatedTraffic: null,
        cpcUsd: null, keywordDifficulty: null, serpFeatures: [], provenance: {
          provider: SeoProviders.dataforseo, dataset: 'google-labs-ranked-keywords', engine: 'google', locationCode: 2840,
          languageCode: 'en', device: 'unspecified', collectedAt: time, sourceUpdatedAt: null,
        },
      }] },
    }],
  })
  // The rankings arrived without a reported charge; the operator then finds the provider failed the task.
  db.update(seoTasks).set({ collectionOutcome: SeoAdapterOutcomes.completed, actualMicros: null }).run()
  const revision = () => webflowSnapshotSourceRevision(db, scope.projectId, later)
  const rankings = () => captureWebflowSeoSignals(db, { projectId: scope.projectId, capturedAt: later, urls: [counted] })[counted]!.rankings.rows
  const before = revision()
  expect(rankings()).toEqual([expect.objectContaining({ observedAt: time, result: expect.objectContaining({ rankOrganic: 3 }) })])

  new SeoRepository(db).reconcile('ranking-task-0', {
    actualCostMicros: 100, remoteTaskId: 'upstream', outcome: SeoAdapterOutcomes.failed, note: 'Verified provider receipt',
  })

  expect(rankings()).toEqual([])
  expect(revision()).not.toBe(before)
})

test.each(['redacted', 'truncated'])('%s titles cannot make unrelated public pages look duplicated', mode => {
  const repo = repository()
  const claim = repo.claim({ scope, now: time })
  const observations = ['first', 'second'].map(identity => {
    const row = schemaObservation('title', identity)
    const value = mode === 'redacted' ? 'private-token' : 'x'.repeat(4200) + identity
    row.publicEvidence.metadata.push({ id: identity, location: null, kind: 'title', name: null, value, resolvedUrl: null })
    const authoredUrl = counted + '/' + identity
    return { ...row, identity, authoredUrl, publicEvidence: projectWebflowPublicEvidence(row.publicEvidence, authoredUrl, 'private-token') }
  })
  repo.checkpoint(claim, { observations, sourceRevision: 'r1', total: 2, nextCursor: null, catalogComplete: true, now: later })
  const result = readWebflowSeoContext(repo, scope, 'webflow-test', { include: ['metadata'] })
  expect(result.rows.map(row => row.duplicates?.title)).toEqual([[], []])
})
