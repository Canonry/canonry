import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  auditLog,
  competitors,
  createClient,
  discoveryProbes,
  discoverySessions,
  domainClassifications,
  projects,
  queries,
  runs,
  users,
} from '@canonry/canonry-db'
import { apiRoutes, createUserSession, hashApiKey, USER_SESSION_COOKIE_NAME } from '../src/index.js'
import type { ApiRoutesOptions } from '../src/index.js'
import {
  buildCompetitorMap,
  classifyProbeBucket,
  executeDiscovery,
  pickCanonicalsWithStats,
  type DiscoveryDeps,
  type DiscoveryDomainClassification,
  type DiscoveryProjectContext,
} from '../src/discovery/index.js'
import type {
  DiscoveryCompetitorType,
  DiscoveryHarvestDto,
  DiscoveryPromotePreview,
  DiscoveryPromoteResult,
  DiscoverySessionDetailDto,
  DiscoverySessionDto,
  LocationContext,
} from '@canonry/canonry-contracts'

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-discovery-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)

  const app = Fastify()
  return { app, db, tmpDir }
}

const cleanups: Array<() => void> = []

afterEach(async () => {
  for (const fn of cleanups.splice(0)) fn()
})

function seedProject(
  db: ReturnType<typeof createClient>,
  opts: {
    icpDescription?: string
    locations?: LocationContext[]
    defaultLocation?: string
    canonicalDomain?: string
    ownedDomains?: string[]
  } = {},
) {
  const projectId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: projectId,
    name: 'harbor-iq',
    displayName: 'Harbor IQ',
    canonicalDomain: opts.canonicalDomain ?? 'harbor-iq.test',
    ownedDomains: opts.ownedDomains ?? [],
    country: 'US',
    language: 'en',
    icpDescription: opts.icpDescription ?? null,
    locations: opts.locations ?? [],
    defaultLocation: opts.defaultLocation ?? null,
    createdAt: now,
    updatedAt: now,
  }).run()
  db.insert(competitors).values({
    id: crypto.randomUUID(),
    projectId,
    domain: 'amberfield-solar.test',
    provenance: 'cli',
    createdAt: now,
  }).run()
  db.insert(competitors).values({
    id: crypto.randomUUID(),
    projectId,
    domain: 'emberflow.test',
    provenance: 'cli',
    createdAt: now,
  }).run()
  return { projectId }
}

describe('classifyProbeBucket', () => {
  const project: DiscoveryProjectContext = {
    id: 'p',
    name: 'harbor-iq',
    canonicalDomains: ['harbor-iq.test', 'www.harbor-iq.test'],
    competitorDomains: ['amberfield-solar.test'],
  }

  it('returns "cited" when any canonical domain is cited (case-insensitive)', () => {
    expect(classifyProbeBucket({
      citationState: 'cited',
      citedDomains: ['Harbor-IQ.test'],
      project,
    })).toBe('cited')
  })

  it('returns "wasted-surface" when a tracked competitor is cited but we are not', () => {
    expect(classifyProbeBucket({
      citationState: 'not-cited',
      citedDomains: ['amberfield-solar.test', 'random.com'],
      project,
    })).toBe('wasted-surface')
  })

  it('returns "aspirational" when neither we nor a tracked competitor is cited', () => {
    expect(classifyProbeBucket({
      citationState: 'not-cited',
      citedDomains: ['somerando.com'],
      project,
    })).toBe('aspirational')
  })

  it('returns "aspirational" on an empty cited list', () => {
    expect(classifyProbeBucket({
      citationState: 'not-cited',
      citedDomains: [],
      project,
    })).toBe('aspirational')
  })

  it('treats canonical hit as cited even when competitors are also present (cited takes precedence)', () => {
    expect(classifyProbeBucket({
      citationState: 'cited',
      citedDomains: ['harbor-iq.test', 'amberfield-solar.test'],
      project,
    })).toBe('cited')
  })

  // A competitor row stores the registrable domain (a promoted
  // offers.amberfield-solar.test is stored as amberfield-solar.test), so a
  // later session must still see a citation of that subdomain as the
  // competitor, and a project subdomain as the project.
  it('counts a subdomain of a project or competitor domain as that domain', () => {
    expect(classifyProbeBucket({ citationState: 'not-cited', citedDomains: ['offers.amberfield-solar.test'], project })).toBe('wasted-surface')
    expect(classifyProbeBucket({ citationState: 'cited', citedDomains: ['blog.harbor-iq.test', 'amberfield-solar.test'], project })).toBe('cited')
    // A different registrable domain that only ends in the same letters is not it.
    expect(classifyProbeBucket({ citationState: 'not-cited', citedDomains: ['notamberfield-solar.test'], project })).toBe('aspirational')
  })
})

describe('buildCompetitorMap', () => {
  const project: DiscoveryProjectContext = {
    id: 'p',
    name: 'harbor-iq',
    canonicalDomains: ['harbor-iq.test'],
    competitorDomains: ['amberfield-solar.test'],
  }

  it('counts each domain at most once per probe (within-probe dedup)', () => {
    const probes = [{ citedDomains: ['amberfield-solar.test', 'amberfield-solar.test', 'emberflow.test'] }]
    expect(buildCompetitorMap(probes, project)).toEqual([
      { domain: 'amberfield-solar.test', hits: 1, competitorType: 'unknown' },
      { domain: 'emberflow.test', hits: 1, competitorType: 'unknown' },
    ])
  })

  it('excludes the project canonical from the map', () => {
    const probes = [{ citedDomains: ['harbor-iq.test', 'emberflow.test'] }]
    expect(buildCompetitorMap(probes, project)).toEqual([
      { domain: 'emberflow.test', hits: 1, competitorType: 'unknown' },
    ])
  })

  it('aggregates and sorts by hits desc, then domain asc', () => {
    const probes = [
      { citedDomains: ['emberflow.test'] },
      { citedDomains: ['amberfield-solar.test'] },
      { citedDomains: ['emberflow.test', 'amberfield-solar.test'] },
      { citedDomains: ['emberflow.test', 'halopanel.test'] },
    ]
    expect(buildCompetitorMap(probes, project)).toEqual([
      { domain: 'emberflow.test', hits: 3, competitorType: 'unknown' },
      { domain: 'amberfield-solar.test', hits: 2, competitorType: 'unknown' },
      { domain: 'halopanel.test', hits: 1, competitorType: 'unknown' },
    ])
  })

  it('returns an empty array when no probes have citations', () => {
    expect(buildCompetitorMap([], project)).toEqual([])
    expect(buildCompetitorMap([{ citedDomains: [] }, { citedDomains: [] }], project)).toEqual([])
  })

  it('excludes subdomains of the project\'s domains, so the project\'s own blog never becomes a candidate', () => {
    const probes = [{ citedDomains: ['blog.harbor-iq.test', 'www.harbor-iq.test', 'offers.emberflow.test'] }]
    expect(buildCompetitorMap(probes, project)).toEqual([
      { domain: 'offers.emberflow.test', hits: 1, competitorType: 'unknown' },
    ])
  })

  it('canonical match is case-insensitive', () => {
    const probes = [{ citedDomains: ['Harbor-IQ.test', 'emberflow.test'] }]
    expect(buildCompetitorMap(probes, project)).toEqual([
      { domain: 'emberflow.test', hits: 1, competitorType: 'unknown' },
    ])
  })

  it('attaches competitorType from the classification map, defaulting unmapped domains to unknown', () => {
    const probes = [
      { citedDomains: ['emberflow.test'] },
      { citedDomains: ['emberflow.test', 'expedia.com'] },
      { citedDomains: ['timeout.com'] },
    ]
    const classification: DiscoveryDomainClassification = {
      'emberflow.test': 'direct-competitor',
      'expedia.com': 'ota-aggregator',
      // timeout.com intentionally omitted — must fall back to unknown.
    }
    expect(buildCompetitorMap(probes, project, classification)).toEqual([
      { domain: 'emberflow.test', hits: 2, competitorType: 'direct-competitor' },
      { domain: 'expedia.com', hits: 1, competitorType: 'ota-aggregator' },
      { domain: 'timeout.com', hits: 1, competitorType: 'unknown' },
    ])
  })
})

describe('executeDiscovery', () => {
  function buildDeps(input: {
    candidates: string[]
    probeResults: Array<{ query: string; citationState: 'cited' | 'not-cited'; citedDomains: string[]; answerMentioned?: boolean }>
    classification?: DiscoveryDomainClassification
  }): DiscoveryDeps {
    const probeMap = new Map(input.probeResults.map(r => [r.query, r]))
    return {
      async seed() {
        return { candidates: input.candidates, provider: 'gemini-test' }
      },
      async embed(queries) {
        // Identity-ish embeddings: each query gets a one-hot vector keyed off its
        // first character, so queries starting with the same letter cluster
        // and queries with distinct first letters do not. Predictable for tests.
        return queries.map((q) => {
          const ch = q.toLowerCase().charCodeAt(0) - 97
          const vec = new Array(26).fill(0)
          vec[Math.max(0, ch)] = 1
          return vec
        })
      },
      async probe({ query }) {
        const hit = probeMap.get(query)
        if (!hit) {
          return { citationState: 'not-cited', citedDomains: [], answerMentioned: false, rawResponse: {} }
        }
        return {
          citationState: hit.citationState,
          citedDomains: hit.citedDomains,
          answerMentioned: hit.answerMentioned ?? false,
          rawResponse: { provider: 'gemini-test', query },
        }
      },
      async classifyDomains({ domains }) {
        // Echo back only the domains present in the supplied classification map;
        // anything else is left for the orchestrator to fall back to unknown.
        const map: DiscoveryDomainClassification = {}
        for (const domain of domains) {
          const type = input.classification?.[domain]
          if (type) map[domain] = type
        }
        return map
      },
    }
  }

  it('runs end-to-end: seed → embed/cluster → probe → bucket → write rows', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const { projectId } = seedProject(db, { icpDescription: 'solar contractors' })
    const sessionId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'queued',
      icpDescription: 'solar contractors',
      competitorMap: [],
      createdAt: now,
    }).run()
    db.insert(runs).values({
      id: runId,
      projectId,
      kind: 'aeo-discover-probe',
      status: 'queued',
      trigger: 'manual',
      createdAt: now,
    }).run()

    // Two pairs of candidates share their first letter, so the first-char
    // embedding trick produces 4 distinct clusters from 6 raw candidates.
    // Within each multi-candidate cluster, `pickClusterRepresentative` picks
    // the shortest string. The orchestrator therefore probes 4 canonicals.
    const deps = buildDeps({
      candidates: [
        'best solar software for installers', // 'b' cluster
        'best home solar quoting tool', // 'b' cluster — shorter, wins as rep
        'home solar quoting software', // 'h' cluster
        'ai quote tool', // 'a' cluster — shorter
        'amberfield solar alternatives', // 'a' cluster
        'compare solar quoting tools', // 'c' cluster
      ],
      probeResults: [
        {
          // 'b' cluster representative — shortest in cluster
          query: 'best home solar quoting tool',
          citationState: 'cited',
          citedDomains: ['harbor-iq.test'],
        },
        {
          query: 'home solar quoting software',
          citationState: 'not-cited',
          citedDomains: ['amberfield-solar.test'],
        },
        {
          // 'a' cluster representative — shortest in cluster
          query: 'ai quote tool',
          citationState: 'not-cited',
          citedDomains: ['random.com'],
        },
        {
          query: 'compare solar quoting tools',
          citationState: 'not-cited',
          citedDomains: ['emberflow.test', 'amberfield-solar.test'],
        },
      ],
      classification: {
        'amberfield-solar.test': 'direct-competitor',
        'emberflow.test': 'direct-competitor',
        'random.com': 'other',
      },
    })

    const result = await executeDiscovery({
      db,
      runId,
      sessionId,
      project: {
        id: projectId,
        name: 'harbor-iq',
        canonicalDomains: ['harbor-iq.test'],
        competitorDomains: ['amberfield-solar.test', 'emberflow.test'],
      },
      icpDescription: 'solar contractors',
      deps,
    })

    expect(result.seedCountRaw).toBe(6)
    expect(result.seedCount).toBe(4) // 6 candidates dedupe to 4 clusters via first-letter
    expect(result.buckets).toEqual({ cited: 1, aspirational: 1, 'wasted-surface': 2 })
    // The post-probe classification call types every recurring cited domain.
    expect(result.competitorMap).toEqual([
      { domain: 'amberfield-solar.test', hits: 2, competitorType: 'direct-competitor' },
      { domain: 'emberflow.test', hits: 1, competitorType: 'direct-competitor' },
      { domain: 'random.com', hits: 1, competitorType: 'other' },
    ])

    const sessionRow = db.select().from(discoverySessions).get()!
    expect(sessionRow.status).toBe('completed')
    expect(sessionRow.seedCount).toBe(4)
    expect(sessionRow.seedCountRaw).toBe(6)
    expect(sessionRow.citedCount).toBe(1)
    expect(sessionRow.aspirationalCount).toBe(1)
    expect(sessionRow.wastedCount).toBe(2)
    expect(sessionRow.competitorMap).toEqual([
      { domain: 'amberfield-solar.test', hits: 2, competitorType: 'direct-competitor' },
      { domain: 'emberflow.test', hits: 1, competitorType: 'direct-competitor' },
      { domain: 'random.com', hits: 1, competitorType: 'other' },
    ])
    expect(sessionRow.seedProvider).toBe('gemini-test')
    expect(sessionRow.warning).toBeNull() // healthy dedup ratio — no collapse warning
    // A seed dep that does not report the answer/grounding split leaves the
    // diagnostics null (unknown), never coerced to 0.
    expect(sessionRow.seedFromAnswerCount).toBeNull()
    expect(sessionRow.seedFromGroundingCount).toBeNull()
    expect(sessionRow.startedAt).not.toBeNull()
    expect(sessionRow.finishedAt).not.toBeNull()

    const probeRows = db.select().from(discoveryProbes).all()
    expect(probeRows).toHaveLength(4)
    // Every probe row is buckets-tagged.
    expect(new Set(probeRows.map(r => r.bucket))).toEqual(new Set(['cited', 'aspirational', 'wasted-surface']))

    // Each recurring cited domain is also upserted into the durable
    // domain_classifications table so the content winnabilityClass gate can read it
    // without re-running discovery. Own canonical domains are excluded.
    const classRows = db.select().from(domainClassifications).all()
    expect(
      classRows
        .map(r => ({ domain: r.domain, competitorType: r.competitorType, hits: r.hits, sessionId: r.sessionId }))
        .sort((a, b) => a.domain.localeCompare(b.domain)),
    ).toEqual([
      { domain: 'amberfield-solar.test', competitorType: 'direct-competitor', hits: 2, sessionId },
      { domain: 'emberflow.test', competitorType: 'direct-competitor', hits: 1, sessionId },
      { domain: 'random.com', competitorType: 'other', hits: 1, sessionId },
    ])
  })

  it('upserts domain_classifications across sessions (last-write-wins, no duplicates)', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const { projectId } = seedProject(db, { icpDescription: 'solar contractors' })
    const project = {
      id: projectId,
      name: 'harbor-iq',
      canonicalDomains: ['harbor-iq.test'],
      competitorDomains: ['amberfield-solar.test'],
    }
    const now = new Date().toISOString()

    async function runSession(classification: DiscoveryDomainClassification) {
      const sessionId = crypto.randomUUID()
      const runId = crypto.randomUUID()
      db.insert(discoverySessions).values({
        id: sessionId, projectId, status: 'queued', icpDescription: 'solar contractors', competitorMap: [], createdAt: now,
      }).run()
      db.insert(runs).values({
        id: runId, projectId, kind: 'aeo-discover-probe', status: 'queued', trigger: 'manual', createdAt: now,
      }).run()
      await executeDiscovery({
        db, runId, sessionId, project, icpDescription: 'solar contractors',
        deps: buildDeps({
          candidates: ['best solar quoting tool'],
          probeResults: [{ query: 'best solar quoting tool', citationState: 'not-cited', citedDomains: ['amberfield-solar.test'] }],
          classification,
        }),
      })
      return sessionId
    }

    await runSession({ 'amberfield-solar.test': 'editorial-media' })
    const secondSession = await runSession({ 'amberfield-solar.test': 'direct-competitor' })

    const rows = db.select().from(domainClassifications).all()
    expect(rows).toHaveLength(1) // unique (project_id, domain) — upsert, not duplicate
    expect(rows[0].competitorType).toBe('direct-competitor') // last write wins
    expect(rows[0].sessionId).toBe(secondSession)
  })

  it('respects maxProbes cap: candidates beyond the budget are not probed', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const { projectId } = seedProject(db)
    const sessionId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'queued',
      competitorMap: [],
      createdAt: now,
    }).run()
    db.insert(runs).values({
      id: crypto.randomUUID(),
      projectId,
      kind: 'aeo-discover-probe',
      status: 'queued',
      trigger: 'manual',
      createdAt: now,
    }).run()

    // Five candidates, each starting with a distinct letter → 5 clusters of 1.
    // Cap is 2, so only 2 probes fire and probeCount is 2.
    const deps = buildDeps({
      candidates: ['alpha q', 'beta q', 'gamma q', 'delta q', 'epsilon q'],
      probeResults: [
        { query: 'alpha q', citationState: 'cited', citedDomains: ['harbor-iq.test'] },
        { query: 'beta q', citationState: 'cited', citedDomains: ['harbor-iq.test'] },
        { query: 'gamma q', citationState: 'cited', citedDomains: ['harbor-iq.test'] },
      ],
    })

    const result = await executeDiscovery({
      db,
      runId: crypto.randomUUID(),
      sessionId,
      project: {
        id: projectId,
        name: 'harbor-iq',
        canonicalDomains: ['harbor-iq.test'],
        competitorDomains: [],
      },
      icpDescription: 'cap test',
      maxProbes: 2,
      deps,
    })

    expect(result.seedCountRaw).toBe(5)
    expect(result.seedCount).toBe(2)
    expect(result.buckets.cited + result.buckets.aspirational + result.buckets['wasted-surface']).toBe(2)
    expect(db.select().from(discoveryProbes).all()).toHaveLength(2)
    // The budget slice shrank the probed set (2 of 5), but the collapse guard
    // measures the canonical count BEFORE the slice — no warning.
    expect(db.select().from(discoverySessions).get()!.warning).toBeNull()
  })

  it('records a seed-collapse warning when dedup chains the whole seed set into one canonical', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const { projectId } = seedProject(db)
    const sessionId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'queued',
      competitorMap: [],
      createdAt: now,
    }).run()

    // Twelve candidates sharing a first letter — the first-char embedding
    // trick gives every pair cosine 1, so clustering collapses 12 raw seeds
    // into a single canonical (the homogeneous-vertical failure mode).
    const candidates = Array.from({ length: 12 }, (_, i) => `roof q${i + 1}`)
    const deps = buildDeps({
      candidates,
      probeResults: [
        { query: 'roof q1', citationState: 'cited', citedDomains: ['harbor-iq.test'] },
      ],
    })

    const result = await executeDiscovery({
      db,
      runId: crypto.randomUUID(),
      sessionId,
      project: {
        id: projectId,
        name: 'harbor-iq',
        canonicalDomains: ['harbor-iq.test'],
        competitorDomains: [],
      },
      icpDescription: 'collapse test',
      deps,
    })

    expect(result.seedCountRaw).toBe(12)
    expect(result.seedCount).toBe(1)

    // The session still completes, but carries the operator warning with the
    // exact pre-truncation counts and the threshold that produced them.
    const sessionRow = db.select().from(discoverySessions).get()!
    expect(sessionRow.status).toBe('completed')
    expect(sessionRow.warning).toBe(
      'Seed dedup collapsed 12 raw candidates into 1 canonical query at threshold 0.95. ' +
        'Distinct intents were likely merged into one cluster; re-run with a higher --dedup-threshold.',
    )
  })

  describe('bounded probe concurrency', () => {
    function deferred() {
      let resolve!: () => void
      const promise = new Promise<void>((res) => { resolve = res })
      return { promise, resolve }
    }

    function tick(): Promise<void> {
      return new Promise(resolve => setTimeout(resolve, 0))
    }

    function seedSessionRows(db: ReturnType<typeof createClient>, projectId: string) {
      const sessionId = crypto.randomUUID()
      const runId = crypto.randomUUID()
      const now = new Date().toISOString()
      db.insert(discoverySessions).values({
        id: sessionId, projectId, status: 'queued', competitorMap: [], createdAt: now,
      }).run()
      db.insert(runs).values({
        id: runId, projectId, kind: 'aeo-discover-probe', status: 'queued', trigger: 'manual', createdAt: now,
      }).run()
      return { sessionId, runId }
    }

    // Five candidates with distinct first letters → five singleton clusters,
    // so canonical order === candidate order under the first-char embedding.
    const QUERIES = ['alpha q', 'beta q', 'gamma q', 'delta q', 'epsilon q']

    function firstCharEmbed(queries: string[]): number[][] {
      return queries.map((q) => {
        const ch = q.toLowerCase().charCodeAt(0) - 97
        const vec = new Array(26).fill(0)
        vec[Math.max(0, ch)] = 1
        return vec
      })
    }

    it('runs probes through a bounded pool and persists rows in canonical order despite out-of-order completion', async () => {
      const { db, tmpDir } = buildApp()
      cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
      const { projectId } = seedProject(db)
      const { sessionId, runId } = seedSessionRows(db, projectId)

      const gates = new Map(QUERIES.map(q => [q, deferred()]))
      const started: string[] = []
      let inFlight = 0
      let maxInFlight = 0
      const deps: DiscoveryDeps = {
        async seed() {
          // Also exercises the seed-source diagnostics split end-to-end.
          return { candidates: QUERIES, provider: 'gemini-test', fromAnswerCount: 3, fromGroundingCount: 2 }
        },
        async embed(queries) { return firstCharEmbed(queries) },
        async probe({ query }) {
          started.push(query)
          inFlight++
          maxInFlight = Math.max(maxInFlight, inFlight)
          await gates.get(query)!.promise
          inFlight--
          return {
            citationState: query === 'alpha q' ? 'cited' as const : 'not-cited' as const,
            citedDomains: query === 'alpha q' ? ['harbor-iq.test'] : [],
            answerMentioned: query === 'alpha q',
            rawResponse: { query },
          }
        },
        async classifyDomains() { return {} },
      }

      const promise = executeDiscovery({
        db,
        runId,
        sessionId,
        project: { id: projectId, name: 'harbor-iq', canonicalDomains: ['harbor-iq.test'], competitorDomains: [] },
        icpDescription: 'pool test',
        probeConcurrency: 3,
        deps,
      })

      // Exactly the pool width starts; the cap is respected before any settle.
      await tick()
      expect(started).toEqual(['alpha q', 'beta q', 'gamma q'])

      // Resolve OUT of canonical order — completion order must not leak into
      // the persisted row order.
      gates.get('gamma q')!.resolve()
      await tick()
      expect(started).toEqual(['alpha q', 'beta q', 'gamma q', 'delta q'])
      gates.get('delta q')!.resolve()
      await tick()
      gates.get('epsilon q')!.resolve()
      gates.get('beta q')!.resolve()
      gates.get('alpha q')!.resolve()

      const result = await promise
      expect(maxInFlight).toBe(3)
      expect(result.buckets).toEqual({ cited: 1, aspirational: 4, 'wasted-surface': 0 })

      // Rows land in canonical order: unordered read, created_at-ordered read,
      // and per-row payload alignment all agree.
      const rows = db.select().from(discoveryProbes).all()
      expect(rows.map(r => r.query)).toEqual(QUERIES)
      const createdAts = rows.map(r => r.createdAt)
      expect([...createdAts].sort()).toEqual(createdAts)
      expect(new Set(createdAts).size).toBe(QUERIES.length) // strictly increasing, no ties
      expect(rows[0]!.bucket).toBe('cited')
      expect(rows[0]!.answerMentioned).toBe(true)
      expect(JSON.parse(rows[3]!.rawResponse!)).toEqual({ query: 'delta q' })

      // Seed-source diagnostics persisted from the seed dep's split.
      const sessionRow = db.select().from(discoverySessions).get()!
      expect(sessionRow.seedFromAnswerCount).toBe(3)
      expect(sessionRow.seedFromGroundingCount).toBe(2)
      expect(sessionRow.status).toBe('completed')
    })

    it('defaults to strictly serial probing when probeConcurrency is omitted', async () => {
      const { db, tmpDir } = buildApp()
      cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
      const { projectId } = seedProject(db)
      const { sessionId, runId } = seedSessionRows(db, projectId)

      let inFlight = 0
      let maxInFlight = 0
      const deps: DiscoveryDeps = {
        async seed() { return { candidates: QUERIES, provider: 'gemini-test' } },
        async embed(queries) { return firstCharEmbed(queries) },
        async probe() {
          inFlight++
          maxInFlight = Math.max(maxInFlight, inFlight)
          await tick()
          inFlight--
          return { citationState: 'not-cited' as const, citedDomains: [], answerMentioned: false, rawResponse: {} }
        },
        async classifyDomains() { return {} },
      }

      await executeDiscovery({
        db,
        runId,
        sessionId,
        project: { id: projectId, name: 'harbor-iq', canonicalDomains: ['harbor-iq.test'], competitorDomains: [] },
        icpDescription: 'serial default test',
        deps,
      })

      expect(maxInFlight).toBe(1) // unchanged default behaviour
      expect(db.select().from(discoveryProbes).all().map(r => r.query)).toEqual(QUERIES)
    })

    it('clamps probeConcurrency to the contract cap', async () => {
      const { db, tmpDir } = buildApp()
      cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
      const { projectId } = seedProject(db)
      const { sessionId, runId } = seedSessionRows(db, projectId)

      // 12 distinct-first-letter candidates, all blocked at once, so the pool
      // would exceed the cap if the clamp were missing.
      const queries = Array.from({ length: 12 }, (_, i) => `${String.fromCharCode(97 + i)} q`)
      let inFlight = 0
      let maxInFlight = 0
      const deps: DiscoveryDeps = {
        async seed() { return { candidates: queries, provider: 'gemini-test' } },
        async embed(qs) { return firstCharEmbed(qs) },
        async probe() {
          inFlight++
          maxInFlight = Math.max(maxInFlight, inFlight)
          await tick()
          inFlight--
          return { citationState: 'not-cited' as const, citedDomains: [], answerMentioned: false, rawResponse: {} }
        },
        async classifyDomains() { return {} },
      }

      await executeDiscovery({
        db,
        runId,
        sessionId,
        project: { id: projectId, name: 'harbor-iq', canonicalDomains: ['harbor-iq.test'], competitorDomains: [] },
        icpDescription: 'clamp test',
        probeConcurrency: 999,
        deps,
      })

      expect(maxInFlight).toBeLessThanOrEqual(8) // DISCOVERY_PROBE_CONCURRENCY_CAP
      expect(maxInFlight).toBeGreaterThan(1)
    })

    it('propagates a single probe failure (session fails, no partial probe rows persisted)', async () => {
      const { db, tmpDir } = buildApp()
      cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
      const { projectId } = seedProject(db)
      const { sessionId, runId } = seedSessionRows(db, projectId)

      const started: string[] = []
      const deps: DiscoveryDeps = {
        async seed() { return { candidates: QUERIES, provider: 'gemini-test' } },
        async embed(queries) { return firstCharEmbed(queries) },
        async probe({ query }) {
          started.push(query)
          await tick()
          if (query === 'beta q') throw new Error('provider 500 on beta q')
          return { citationState: 'not-cited' as const, citedDomains: [], answerMentioned: false, rawResponse: {} }
        },
        async classifyDomains() { return {} },
      }

      await expect(executeDiscovery({
        db,
        runId,
        sessionId,
        project: { id: projectId, name: 'harbor-iq', canonicalDomains: ['harbor-iq.test'], competitorDomains: [] },
        icpDescription: 'failure test',
        probeConcurrency: 2,
        deps,
      })).rejects.toThrow('provider 500 on beta q')

      // The pool stopped claiming new queries after the failure and the batch
      // insert never ran — no orphaned partial probe rows.
      expect(db.select().from(discoveryProbes).all()).toHaveLength(0)
      expect(started).not.toContain('epsilon q')
      // The error propagates to the caller (discovery-run), which is what marks
      // the session/run failed — same contract as the old serial loop.
      expect(db.select().from(discoverySessions).get()!.status).toBe('probing')
    })
  })

  it('deduplicates whitespace and case in raw candidates', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const { projectId } = seedProject(db)
    const sessionId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'queued',
      competitorMap: [],
      createdAt: now,
    }).run()

    const deps = buildDeps({
      candidates: ['alpha q', ' alpha q ', 'ALPHA Q', 'beta q'],
      probeResults: [],
    })

    const result = await executeDiscovery({
      db,
      runId: crypto.randomUUID(),
      sessionId,
      project: {
        id: projectId,
        name: 'harbor-iq',
        canonicalDomains: ['harbor-iq.test'],
        competitorDomains: [],
      },
      icpDescription: 'dedup test',
      deps,
    })

    // 4 raw → 2 after string dedup → 2 after clustering (different first-char)
    expect(result.seedCountRaw).toBe(2)
    expect(result.seedCount).toBe(2)
  })

  it('falls back to unknown competitor types when classifyDomains throws (best-effort)', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))

    const { projectId } = seedProject(db)
    const sessionId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'queued',
      competitorMap: [],
      createdAt: now,
    }).run()

    const deps = buildDeps({
      candidates: ['alpha q', 'beta q'],
      probeResults: [
        { query: 'alpha q', citationState: 'not-cited', citedDomains: ['emberflow.test'] },
        { query: 'beta q', citationState: 'not-cited', citedDomains: ['emberflow.test'] },
      ],
    })
    // Classification outage must degrade the competitor map, not fail the run.
    deps.classifyDomains = async () => {
      throw new Error('classification provider unavailable')
    }

    const result = await executeDiscovery({
      db,
      runId: crypto.randomUUID(),
      sessionId,
      project: {
        id: projectId,
        name: 'harbor-iq',
        canonicalDomains: ['harbor-iq.test'],
        competitorDomains: [],
      },
      icpDescription: 'classification failure test',
      deps,
    })

    expect(result.competitorMap).toEqual([
      { domain: 'emberflow.test', hits: 2, competitorType: 'unknown' },
    ])
    expect(db.select().from(discoverySessions).get()!.status).toBe('completed')
  })

  it('forwards the session locations to deps.seed (empty array when omitted)', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    const detroit: LocationContext = { label: 'michigan', city: 'Detroit', region: 'Michigan', country: 'US' }

    const project: DiscoveryProjectContext = {
      id: projectId,
      name: 'harbor-iq',
      canonicalDomains: ['harbor-iq.test'],
      competitorDomains: [],
    }

    function captureSeedLocations(): { deps: DiscoveryDeps; seen: LocationContext[][] } {
      const seen: LocationContext[][] = []
      const deps: DiscoveryDeps = {
        async seed(input) {
          seen.push(input.locations)
          return { candidates: [], provider: 'gemini-test' }
        },
        async embed() {
          return []
        },
        async probe() {
          return { citationState: 'not-cited', citedDomains: [], answerMentioned: false, rawResponse: {} }
        },
        async classifyDomains() {
          return {}
        },
      }
      return { deps, seen }
    }

    // Locations supplied — the exact resolved set reaches the seed dep.
    const withLocations = captureSeedLocations()
    const sessionWith = crypto.randomUUID()
    db.insert(discoverySessions).values({
      id: sessionWith,
      projectId,
      status: 'queued',
      competitorMap: [],
      createdAt: new Date().toISOString(),
    }).run()
    await executeDiscovery({
      db,
      runId: crypto.randomUUID(),
      sessionId: sessionWith,
      project,
      icpDescription: 'location forwarding test',
      locations: [detroit],
      deps: withLocations.deps,
    })
    expect(withLocations.seen).toEqual([[detroit]])

    // Locations omitted — the seed dep still receives a (well-typed) empty array.
    const withoutLocations = captureSeedLocations()
    const sessionWithout = crypto.randomUUID()
    db.insert(discoverySessions).values({
      id: sessionWithout,
      projectId,
      status: 'queued',
      competitorMap: [],
      createdAt: new Date().toISOString(),
    }).run()
    await executeDiscovery({
      db,
      runId: crypto.randomUUID(),
      sessionId: sessionWithout,
      project,
      icpDescription: 'location forwarding test',
      deps: withoutLocations.deps,
    })
    expect(withoutLocations.seen).toEqual([[]])
  })
})

describe('discovery routes', () => {
  function buildAppWithRoutes(handlerCalls: Array<{ runId: string; sessionId: string; projectId: string; icp: string; dedup?: number; maxProbes?: number; locations?: LocationContext[] }>) {
    const { app, db, tmpDir } = buildApp()
    app.register(apiRoutes, {
      db,
      skipAuth: true,
      onDiscoveryRunRequested: ({ runId, sessionId, projectId, icpDescription, dedupThreshold, maxProbes, locations }) => {
        handlerCalls.push({ runId, sessionId, projectId, icp: icpDescription, dedup: dedupThreshold, maxProbes, locations })
      },
    } satisfies ApiRoutesOptions)
    return { app, db, tmpDir }
  }

  it('POST /discover/run inserts session + run rows and fires the callback', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'Boutique hotels in Williamsburg' },
    })
    expect(response.statusCode).toBe(201)
    const body = response.json() as { runId: string; sessionId: string; status: string }
    expect(body.status).toBe('running')

    expect(calls).toHaveLength(1)
    expect(calls[0]!.projectId).toBe(projectId)
    expect(calls[0]!.icp).toBe('Boutique hotels in Williamsburg')
    expect(calls[0]!.runId).toBe(body.runId)
    expect(calls[0]!.sessionId).toBe(body.sessionId)

    const sessionRow = db.select().from(discoverySessions).get()!
    expect(sessionRow.icpDescription).toBe('Boutique hotels in Williamsburg')
    expect(sessionRow.status).toBe('queued')
    // The session row must carry the run ID so the run-coordinator can find
    // the right session when two discovery runs overlap on the same project.
    expect(sessionRow.runId).toBe(body.runId)

    const runRow = db.select().from(runs).get()!
    expect(runRow.kind).toBe('aeo-discover-probe')
    expect(runRow.status).toBe('queued')
  })

  it('GET /discover/sessions/:id serializes the tri-state answerMentioned (true / false / null)', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes([] as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    const now = new Date().toISOString()
    const sessionId = crypto.randomUUID()
    db.insert(discoverySessions).values({
      id: sessionId, projectId, status: 'completed', competitorMap: [], createdAt: now,
    }).run()
    // mentioned, cited-not-mentioned, and a legacy row that never had the column set.
    db.insert(discoveryProbes).values({
      id: 'pr_t', sessionId, projectId, query: 'mentioned q',
      citationState: 'not-cited', answerMentioned: true, createdAt: now,
    }).run()
    db.insert(discoveryProbes).values({
      id: 'pr_f', sessionId, projectId, query: 'cited not mentioned q',
      citationState: 'cited', citedDomains: ['harbor-iq.test'], answerMentioned: false, createdAt: now,
    }).run()
    db.insert(discoveryProbes).values({
      id: 'pr_n', sessionId, projectId, query: 'legacy unknown q',
      citationState: 'not-cited', createdAt: now,
    }).run()

    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}` })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { probes: Array<{ query: string; citationState: string; answerMentioned: boolean | null }> }
    const by = (q: string) => body.probes.find((p) => p.query === q)!
    // camelCase answerMentioned, independent of citationState
    expect(by('mentioned q').answerMentioned).toBe(true)
    expect(by('cited not mentioned q').citationState).toBe('cited')
    expect(by('cited not mentioned q').answerMentioned).toBe(false)
    // legacy row: null (unknown), never coerced to false
    expect(by('legacy unknown q').answerMentioned).toBeNull()
  })

  it('POST /discover/run falls back to project.icpDescription when body omits it', async () => {
    const calls: Array<{ icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, { icpDescription: 'AEO analyst tooling' })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: {},
    })
    expect(response.statusCode).toBe(201)
    expect(calls).toHaveLength(1)
    expect(calls[0]!.icp).toBe('AEO analyst tooling')
  })

  it('POST /discover/run rejects when no ICP is available anywhere', async () => {
    const calls: Array<unknown> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db)

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: {},
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR' },
    })
    expect(calls).toHaveLength(0)
  })

  it('POST /discover/run rejects when no handler is registered', async () => {
    const { app, db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    app.register(apiRoutes, { db, skipAuth: true } satisfies ApiRoutesOptions)
    seedProject(db, { icpDescription: 'test' })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: {},
    })
    expect(response.statusCode).toBe(400)
    expect(response.json().error.details?.reason).toBe('no-discovery-handler')
  })

  const MICHIGAN: LocationContext = { label: 'michigan', city: 'Detroit', region: 'Michigan', country: 'US' }
  const FLORIDA: LocationContext = { label: 'florida', city: 'Miami', region: 'Florida', country: 'US' }

  it('POST /discover/run resolves a locations override to the named subset and hands it to the callback', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string; locations?: LocationContext[] }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, { icpDescription: 'spray foam installers', locations: [MICHIGAN, FLORIDA] })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { locations: ['florida'] },
    })
    expect(response.statusCode).toBe(201)
    expect(calls).toHaveLength(1)
    // Only the requested service area is forwarded — not the whole project set.
    expect(calls[0]!.locations).toEqual([FLORIDA])
  })

  it('POST /discover/run with no locations override forwards every project location', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string; locations?: LocationContext[] }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, { icpDescription: 'spray foam installers', locations: [MICHIGAN, FLORIDA] })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: {},
    })
    expect(response.statusCode).toBe(201)
    expect(calls[0]!.locations).toEqual([MICHIGAN, FLORIDA])
  })

  it('POST /discover/run forwards an empty locations array when the project has none', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string; locations?: LocationContext[] }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, { icpDescription: 'spray foam installers' })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: {},
    })
    expect(response.statusCode).toBe(201)
    expect(calls[0]!.locations).toEqual([])
  })

  it('POST /discover/run rejects an unknown location label with 400 and does not fire the handler', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string; locations?: LocationContext[] }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, { icpDescription: 'spray foam installers', locations: [MICHIGAN, FLORIDA] })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { locations: ['california'] },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    // No session/run rows written and the handler never fired.
    expect(calls).toHaveLength(0)
    expect(db.select().from(discoverySessions).all()).toHaveLength(0)
    expect(db.select().from(runs).all()).toHaveLength(0)
  })


  it('does NOT consolidate across different location sets; persists locations on the session', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, {
      locations: [
        { label: 'phoenix', city: 'Phoenix', region: 'Arizona', country: 'US' },
        { label: 'tucson', city: 'Tucson', region: 'Arizona', country: 'US' },
      ],
    })

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings', locations: ['phoenix'] },
    })
    expect(first.statusCode).toBe(201)
    db.update(discoverySessions).set({ status: 'probing' }).run()

    // Same ICP, different location subset: fresh session, never a reuse.
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings', locations: ['tucson'] },
    })
    expect(second.statusCode).toBe(201)
    expect((second.json() as { consolidated?: boolean }).consolidated).toBeFalsy()

    // Same ICP, same location subset: consolidates.
    const third = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings', locations: ['phoenix'] },
    })
    expect(third.statusCode).toBe(200)
    expect((third.json() as { consolidated: boolean }).consolidated).toBe(true)

    // Locations persist on the session row for auditability.
    const rows = db.select().from(discoverySessions).all()
    const labelSets = rows.map((r) => (r.locations ?? []).map((l) => l.label).join(',')).sort()
    expect(labelSets).toEqual(['phoenix', 'tucson'])
  })

  it('resolves probe geo like a sweep: project defaultLocation leads the resolved locations', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string; locations?: LocationContext[] }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, {
      locations: [
        { label: 'phoenix', city: 'Phoenix', region: 'Arizona', country: 'US' },
        { label: 'tucson', city: 'Tucson', region: 'Arizona', country: 'US' },
      ],
      defaultLocation: 'tucson',
    })

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(res.statusCode).toBe(201)
    // The orchestrator callback and the persisted session both carry the
    // default-first ordering, so probes (locations[0]) measure from the same
    // geo a sweep would (project.defaultLocation), not from config order.
    expect(calls[0]!.locations?.map((l) => l.label)).toEqual(['tucson', 'phoenix'])
    const row = db.select().from(discoverySessions).get()!
    expect((row.locations ?? []).map((l) => l.label)).toEqual(['tucson', 'phoenix'])
  })

  it('seed provider set is session identity; explicit gemini-only equals the omitted default', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db)

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(first.statusCode).toBe(201)
    db.update(discoverySessions).set({ status: 'probing' }).run()

    // Different provider set = fresh session (different phrasing distribution).
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings', seedProviders: ['openai', 'gemini'] },
    })
    expect(second.statusCode).toBe(201)
    expect((second.json() as { consolidated?: boolean }).consolidated).toBeFalsy()

    // Explicit ['gemini'] is normalized to the default identity: consolidates
    // onto the first (no-provider-field) session.
    const third = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings', seedProviders: ['gemini'] },
    })
    expect(third.statusCode).toBe(200)
    expect((third.json() as { sessionId: string }).sessionId).toBe((first.json() as { sessionId: string }).sessionId)

    // The composite set persists canonically on its session row.
    const rows = db.select().from(discoverySessions).all()
    expect(rows.map((r) => r.seedProviders).sort()).toEqual([null, ['gemini', 'openai']].sort())
  })

  it('legacy NULL-locations in-flight rows: reused on a no-location project, never on a located one', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    // No-location project: a pre-91 NULL row is unambiguous (geo was always
    // empty), so a fresh request consolidates onto it.
    seedProject(db)
    const legacyId = crypto.randomUUID()
    db.insert(discoverySessions).values({
      id: legacyId, projectId: db.select().from(projects).get()!.id, runId: crypto.randomUUID(),
      status: 'probing', icpDescription: 'legacy icp', competitorMap: [], createdAt: new Date().toISOString(),
    }).run()
    const reuse = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'legacy icp' },
    })
    expect(reuse.statusCode).toBe(200)
    expect((reuse.json() as { sessionId: string }).sessionId).toBe(legacyId)
  })

  it('POST /discover/run does NOT consolidate across different buyers (buyer is session identity)', async () => {
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db)

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings', buyerDescription: 'plant facility managers' },
    })
    expect(first.statusCode).toBe(201)
    db.update(discoverySessions).set({ status: 'probing' }).run()

    // Same ICP, DIFFERENT buyer: the probes seeded for the first buyer answer a
    // different question, so this must start a fresh session, never consolidate.
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings', buyerDescription: 'roofing distributors' },
    })
    expect(second.statusCode).toBe(201)
    expect((second.json() as { consolidated?: boolean }).consolidated).toBeFalsy()

    // Same ICP, NO buyer: still a different identity than a with-buyer session.
    const third = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(third.statusCode).toBe(201)

    // Same ICP + same buyer DOES consolidate onto the first session.
    const fourth = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings', buyerDescription: 'plant facility managers' },
    })
    expect(fourth.statusCode).toBe(200)
    expect((fourth.json() as { consolidated: boolean }).consolidated).toBe(true)
    expect((fourth.json() as { sessionId: string }).sessionId).toBe((first.json() as { sessionId: string }).sessionId)

    // Buyer is persisted on the session row for auditability.
    const rows = db.select().from(discoverySessions).all()
    expect(rows.map((r) => r.buyerDescription).sort()).toEqual([null, 'plant facility managers', 'roofing distributors'].sort())
  })

  it('POST /discover/run reuses an in-flight session with the same ICP (no new rows, no callback)', async () => {
    // The fragmentation bug in issue #498: back-to-back `canonry discover run`
    // commands today fire a fresh Gemini seed each time. Consolidation keeps
    // the in-flight session and tells the caller the existing IDs.
    const calls: Array<{ runId: string; sessionId: string; projectId: string; icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db)

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(first.statusCode).toBe(201)
    const firstBody = first.json() as { runId: string; sessionId: string; consolidated?: boolean }
    expect(firstBody.consolidated).toBeFalsy()

    // Simulate the orchestrator picking up the session — the row is now in a
    // non-terminal status, exactly when a second invocation would race in.
    db.update(discoverySessions).set({ status: 'probing' }).run()

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(second.statusCode).toBe(200)
    const secondBody = second.json() as {
      runId: string
      sessionId: string
      status: string
      consolidated: boolean
    }
    expect(secondBody.consolidated).toBe(true)
    expect(secondBody.sessionId).toBe(firstBody.sessionId)
    expect(secondBody.runId).toBe(firstBody.runId)

    // The expensive seed/probe pipeline must not be re-kicked.
    expect(calls).toHaveLength(1)
    expect(db.select().from(discoverySessions).all()).toHaveLength(1)
    expect(db.select().from(runs).all()).toHaveLength(1)
  })

  it('POST /discover/run reuses a queued session (status check covers the pre-orchestrator window)', async () => {
    const calls: Array<{ runId: string; sessionId: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db)

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    const firstBody = first.json() as { sessionId: string }

    // Sit it in `queued` — the orchestrator hasn't started yet. A second POST
    // racing in here must still consolidate.
    expect(db.select().from(discoverySessions).get()!.status).toBe('queued')

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    const secondBody = second.json() as { sessionId: string; consolidated: boolean }
    expect(secondBody.consolidated).toBe(true)
    expect(secondBody.sessionId).toBe(firstBody.sessionId)
    expect(calls).toHaveLength(1)
  })

  it('POST /discover/run does NOT consolidate a completed session — that path is for seed-reuse, not consolidation', async () => {
    const calls: Array<{ sessionId: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    db.insert(discoverySessions).values({
      id: 'old_completed',
      projectId,
      status: 'completed',
      icpDescription: 'industrial coatings',
      competitorMap: [],
      createdAt: new Date().toISOString(),
    }).run()

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(response.statusCode).toBe(201)
    const body = response.json() as { sessionId: string; consolidated?: boolean }
    expect(body.consolidated).toBeFalsy()
    expect(body.sessionId).not.toBe('old_completed')
    expect(calls).toHaveLength(1)
    expect(db.select().from(discoverySessions).all()).toHaveLength(2)
  })

  it('POST /discover/run does NOT consolidate a failed session', async () => {
    const calls: Array<{ sessionId: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    db.insert(discoverySessions).values({
      id: 'old_failed',
      projectId,
      status: 'failed',
      icpDescription: 'industrial coatings',
      competitorMap: [],
      error: 'gemini quota',
      createdAt: new Date().toISOString(),
    }).run()

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(response.statusCode).toBe(201)
    expect((response.json() as { consolidated?: boolean }).consolidated).toBeFalsy()
    expect(calls).toHaveLength(1)
  })

  it('POST /discover/run creates a new session when the ICP differs from the in-flight one', async () => {
    const calls: Array<{ icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db)

    await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    db.update(discoverySessions).set({ status: 'probing' }).run()

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'aerospace coatings' },
    })
    expect(second.statusCode).toBe(201)
    expect((second.json() as { consolidated?: boolean }).consolidated).toBeFalsy()
    expect(calls).toHaveLength(2)
    expect(db.select().from(discoverySessions).all()).toHaveLength(2)
  })

  it('POST /discover/run consolidates when the second call only differs by surrounding whitespace', async () => {
    // The route already trims; the consolidation key must use the same
    // normalized form so an operator who adds a stray space in a follow-up
    // command doesn't start a duplicate sweep.
    const calls: Array<{ icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db)

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    const firstBody = first.json() as { sessionId: string }
    db.update(discoverySessions).set({ status: 'probing' }).run()

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: '  industrial coatings  ' },
    })
    const secondBody = second.json() as { sessionId: string; consolidated: boolean }
    expect(secondBody.consolidated).toBe(true)
    expect(secondBody.sessionId).toBe(firstBody.sessionId)
    expect(calls).toHaveLength(1)
  })

  it('POST /discover/run consolidates when both calls fall back to project.icpDescription', async () => {
    const calls: Array<{ icp: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, { icpDescription: 'industrial coatings' })

    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: {},
    })
    const firstBody = first.json() as { sessionId: string }
    db.update(discoverySessions).set({ status: 'probing' }).run()

    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: {},
    })
    const secondBody = second.json() as { sessionId: string; consolidated: boolean }
    expect(secondBody.consolidated).toBe(true)
    expect(secondBody.sessionId).toBe(firstBody.sessionId)
    expect(calls).toHaveLength(1)
  })

  it('POST /discover/run does NOT consolidate onto a zombie session past the staleness threshold', async () => {
    // If the canonry-side handler is killed mid-run before its catch block
    // can call markSessionFailed, the row gets stuck in seeding/probing
    // forever. Without an age guard every subsequent discover-run for the
    // same (project, ICP) would consolidate onto that zombie and never
    // complete. We pick an age comfortably past the 2-hour threshold so
    // this test doesn't flake if the constant nudges later.
    const calls: Array<{ sessionId: string }> = []
    const { app, db, tmpDir } = buildAppWithRoutes(calls as never)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    const longAgoIso = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString()
    db.insert(discoverySessions).values({
      id: 'zombie_session',
      projectId,
      runId: 'zombie_run',
      status: 'probing',
      icpDescription: 'industrial coatings',
      competitorMap: [],
      createdAt: longAgoIso,
    }).run()

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(response.statusCode).toBe(201)
    const body = response.json() as { sessionId: string; consolidated: boolean }
    expect(body.consolidated).toBe(false)
    expect(body.sessionId).not.toBe('zombie_session')
    expect(calls).toHaveLength(1)
    // Stale row is left in place for an operator to inspect — we only
    // refuse to consolidate onto it; the new session is the second row.
    expect(db.select().from(discoverySessions).all()).toHaveLength(2)

    // A follow-up call now consolidates onto the fresh session (orderBy
    // desc + age guard pick the newest non-stale row), not the zombie.
    const followUp = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/discover/run',
      payload: { icpDescription: 'industrial coatings' },
    })
    expect(followUp.statusCode).toBe(200)
    const followUpBody = followUp.json() as { sessionId: string; consolidated: boolean }
    expect(followUpBody.consolidated).toBe(true)
    expect(followUpBody.sessionId).toBe(body.sessionId)
    expect(followUpBody.sessionId).not.toBe('zombie_session')
    expect(calls).toHaveLength(1)
  })

  it('GET /discover/sessions returns sessions newest-first', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes([])
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    db.insert(discoverySessions).values([
      {
        id: 'older',
        projectId,
        status: 'completed',
        competitorMap: [],
        createdAt: '2026-05-01T00:00:00Z',
      },
      {
        id: 'newer',
        projectId,
        status: 'completed',
        competitorMap: [],
        createdAt: '2026-05-10T00:00:00Z',
      },
    ]).run()

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/harbor-iq/discover/sessions?limit=1e2',
    })
    expect(response.statusCode).toBe(200)
    const sessions = response.json() as DiscoverySessionDto[]
    expect(sessions.map(s => s.id)).toEqual(['newer', 'older'])
  })

  it('GET /discover/sessions/:id 404s for a session that does not belong to the project', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes([])
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    // Wrong project — create a session for a different project ID
    const otherProjectId = crypto.randomUUID()
    db.insert(projects).values({
      id: otherProjectId,
      name: 'other',
      displayName: 'Other',
      canonicalDomain: 'other.com',
      country: 'US',
      language: 'en',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).run()
    db.insert(discoverySessions).values({
      id: 'sess_other',
      projectId: otherProjectId,
      status: 'completed',
      competitorMap: [],
      createdAt: new Date().toISOString(),
    }).run()
    // Use the wrong project to look up the session
    expect(projectId).not.toBe(otherProjectId)

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/harbor-iq/discover/sessions/sess_other',
    })
    expect(response.statusCode).toBe(404)
  })

  it('GET /discover/sessions/:id returns session + probe rows', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes([])
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    const sessionId = crypto.randomUUID()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'completed',
      seedProvider: 'gemini',
      seedCount: 2,
      seedCountRaw: 3,
      probeCount: 2,
      citedCount: 1,
      aspirationalCount: 0,
      wastedCount: 1,
      competitorMap: [{ domain: 'amberfield-solar.test', hits: 1, competitorType: 'unknown' }],
      warning: 'Seed dedup collapsed 12 raw candidates into 1 canonical query at threshold 0.85.',
      createdAt: new Date().toISOString(),
    }).run()
    db.insert(discoveryProbes).values([
      {
        id: 'probe_1',
        sessionId,
        projectId,
        query: 'best solar quoting',
        bucket: 'cited',
        citationState: 'cited',
        citedDomains: ['harbor-iq.test'],
        rawResponse: '{}',
        createdAt: new Date().toISOString(),
      },
      {
        id: 'probe_2',
        sessionId,
        projectId,
        query: 'amberfield alternatives',
        bucket: 'wasted-surface',
        citationState: 'not-cited',
        citedDomains: ['amberfield-solar.test'],
        rawResponse: '{}',
        createdAt: new Date().toISOString(),
      },
    ]).run()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}`,
    })
    expect(response.statusCode).toBe(200)
    const detail = response.json() as DiscoverySessionDetailDto
    expect(detail.probes).toHaveLength(2)
    expect(detail.probes!.map(p => p.bucket)).toEqual(expect.arrayContaining(['cited', 'wasted-surface']))
    // A competitor map persisted without competitorType normalizes to unknown.
    expect(detail.competitorMap).toEqual([
      { domain: 'amberfield-solar.test', hits: 1, competitorType: 'unknown' },
    ])
    // The persisted operator warning rides the session DTO.
    expect(detail.warning).toBe(
      'Seed dedup collapsed 12 raw candidates into 1 canonical query at threshold 0.85.',
    )
  })

  it('GET /discover/sessions/:id/promote returns bucketed queries + suggested new competitors of every type', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes([])
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db) // amberfield-solar.test and emberflow.test are already tracked

    const sessionId = crypto.randomUUID()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'completed',
      competitorMap: [
        { domain: 'amberfield-solar.test', hits: 3, competitorType: 'direct-competitor' }, // already tracked
        { domain: 'emberflow.test', hits: 2, competitorType: 'direct-competitor' }, // already tracked
        { domain: 'expedia.com', hits: 3, competitorType: 'ota-aggregator' }, // new + recurring aggregator
        { domain: 'halopanel.test', hits: 2, competitorType: 'direct-competitor' }, // new + recurring
        { domain: 'oneoff.example', hits: 1, competitorType: 'direct-competitor' }, // new but too noisy to suggest
      ],
      createdAt: new Date().toISOString(),
    }).run()
    db.insert(discoveryProbes).values([
      {
        id: crypto.randomUUID(),
        sessionId,
        projectId,
        query: 'q1',
        bucket: 'cited',
        citationState: 'cited',
        citedDomains: [],
        createdAt: new Date().toISOString(),
      },
      {
        id: crypto.randomUUID(),
        sessionId,
        projectId,
        query: 'q2',
        bucket: 'aspirational',
        citationState: 'not-cited',
        citedDomains: [],
        createdAt: new Date().toISOString(),
      },
      {
        id: crypto.randomUUID(),
        sessionId,
        projectId,
        query: 'q3',
        bucket: 'wasted-surface',
        citationState: 'not-cited',
        citedDomains: [],
        createdAt: new Date().toISOString(),
      },
    ]).run()

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as DiscoveryPromotePreview
    expect(body.queriesByBucket.cited).toEqual(['q1'])
    expect(body.queriesByBucket.aspirational).toEqual(['q2'])
    expect(body.queriesByBucket['wasted-surface']).toEqual(['q3'])
    // Recurring new domains of EVERY type are surfaced (sorted by hits desc) so
    // the operator can see what --competitor-types would unlock — tracked
    // domains are listed as skipped, one-off domains not at all.
    expect(body.suggestedCompetitors).toEqual([
      { domain: 'expedia.com', hits: 3, competitorType: 'ota-aggregator', sources: [{ domain: 'expedia.com', hits: 3, competitorType: 'ota-aggregator' }] },
      { domain: 'halopanel.test', hits: 2, competitorType: 'direct-competitor', sources: [{ domain: 'halopanel.test', hits: 2, competitorType: 'direct-competitor' }] },
    ])
    expect(body.skippedCompetitors.map(entry => [entry.domain, entry.reason])).toEqual([
      ['amberfield-solar.test', 'already-tracked'],
      ['emberflow.test', 'already-tracked'],
    ])
  })
})

describe('queries.provenance is unaffected by route registration', () => {
  // Regression: discovery hooks must NOT silently set provenance on existing
  // writers. The `promote` route is what writes provenance='discovery:<id>';
  // merely registering the discovery routes must not change `queries` writes.
  it('inserting a query through POST /queries still records provenance="cli"', async () => {
    const { app, db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    app.register(apiRoutes, { db, skipAuth: true, onDiscoveryRunRequested: () => {} } satisfies ApiRoutesOptions)
    const { projectId } = seedProject(db)

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/harbor-iq/queries',
      payload: { queries: ['probe sanity check'] },
    })
    expect(response.statusCode).toBeLessThan(300)

    const rows = db.select().from(queries).all()
    const inserted = rows.find(r => r.projectId === projectId && r.query === 'probe sanity check')
    expect(inserted?.provenance).toBe('cli')
  })
})

describe('POST /discover/sessions/:id/promote', () => {
  function buildAppWithRoutes() {
    const { app, db, tmpDir } = buildApp()
    app.register(apiRoutes, { db, skipAuth: true, onDiscoveryRunRequested: () => {} } satisfies ApiRoutesOptions)
    return { app, db, tmpDir }
  }

  function seedSession(
    db: ReturnType<typeof createClient>,
    projectId: string,
    opts: {
      status?: string
      probes?: Array<{ query: string; bucket: string; citedDomains?: string[]; competitorCandidates?: string[] }>
      competitorMap?: Array<{ domain: string; hits: number; competitorType?: DiscoveryCompetitorType }>
    } = {},
  ): string {
    const sessionId = crypto.randomUUID()
    const now = new Date().toISOString()
    // Default a seeded competitor to `direct-competitor` — the promotable type
    // — so tests that don't exercise the type filter keep their original
    // "recurring competitor → promoted" intent. Tests for the type filter pass
    // explicit competitorType values.
    const competitorMap = (opts.competitorMap ?? []).map(entry => ({
      domain: entry.domain,
      hits: entry.hits,
      competitorType: entry.competitorType ?? ('direct-competitor' as DiscoveryCompetitorType),
    }))
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: opts.status ?? 'completed',
      competitorMap,
      createdAt: now,
    }).run()
    for (const p of opts.probes ?? []) {
      db.insert(discoveryProbes).values({
        id: crypto.randomUUID(),
        sessionId,
        projectId,
        query: p.query,
        bucket: p.bucket,
        citationState: p.bucket === 'cited' ? 'cited' : 'not-cited',
        citedDomains: p.citedDomains ?? [],
        competitorCandidates: p.competitorCandidates,
        createdAt: now,
      }).run()
    }
    return sessionId
  }

  function promote(app: ReturnType<typeof buildApp>['app'], sessionId: string, payload: Record<string, unknown> = {}) {
    return app.inject({ method: 'POST', url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`, payload })
  }

  function preview(app: ReturnType<typeof buildApp>['app'], sessionId: string) {
    return app.inject({ method: 'GET', url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote` })
  }

  it('promotes cited + aspirational by default, tags discovery provenance, and writes one audit log row', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db) // tracks amberfield-solar.test, emberflow.test

    const sessionId = seedSession(db, projectId, {
      probes: [
        { query: 'best solar quoting tool', bucket: 'cited' },
        { query: 'solar crm for installers', bucket: 'aspirational' },
        { query: 'amberfield solar alternatives', bucket: 'wasted-surface' },
      ],
      competitorMap: [
        { domain: 'amberfield-solar.test', hits: 3 }, // already tracked
        { domain: 'halopanel.test', hits: 2 }, // recurring new
        { domain: 'solarplot.test', hits: 1 }, // one-off new
      ],
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: {},
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.queries).toEqual([
      'best solar quoting tool',
      'solar crm for installers',
    ])
    expect(body.promoted.competitors).toEqual(['halopanel.test'])
    expect(body.skipped.queries).toEqual([])
    expect(body.skipped.competitors).toEqual(['amberfield-solar.test'])

    // Every promoted query carries discovery provenance.
    const queryRows = db.select().from(queries).all()
    expect(queryRows).toHaveLength(2)
    expect(new Set(queryRows.map(r => r.provenance))).toEqual(new Set([`discovery:${sessionId}`]))

    // Competitors: 2 seeded ('cli') + 1 promoted ('discovery:<id>').
    const compRows = db.select().from(competitors).all()
    expect(compRows).toHaveLength(3)
    const promotedComps = compRows.filter(c => c.provenance === `discovery:${sessionId}`)
    expect(promotedComps.map(c => c.domain).sort()).toEqual(['halopanel.test'])

    // Exactly one discovery.promoted audit row, pointed at the session.
    const promoteAudits = db.select().from(auditLog).all().filter(a => a.action === 'discovery.promoted')
    expect(promoteAudits).toHaveLength(1)
    expect(promoteAudits[0]!.entityId).toBe(sessionId)
  })

  it('drops a qualified alias that a promoted competitor now claims, and records it on the audit row', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    db.update(projects).set({ aliases: ['Halo Panel', 'HarborIQ NYC'], qualifiedAliases: ['Halo Panel', 'HarborIQ NYC'] })
      .where(eq(projects.id, projectId)).run()
    const sessionId = seedSession(db, projectId, { competitorMap: [{ domain: 'halopanel.test', hits: 2 }] })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: {},
    })
    expect(response.statusCode).toBe(200)
    expect((response.json() as DiscoveryPromoteResult).promoted.competitors).toEqual(['halopanel.test'])
    expect(db.select().from(projects).where(eq(projects.id, projectId)).get()!.qualifiedAliases).toEqual(['HarborIQ NYC'])
    const audit = db.select().from(auditLog).all().find(a => a.action === 'discovery.promoted')!
    expect(JSON.parse(audit.diff!)).toMatchObject({ droppedQualifiedAliases: ['Halo Panel'] })
  })

  it('leaves out a domain that identifies another competitor\'s curated alias and promotes the rest', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db) // tracks amberfield-solar.test, emberflow.test
    db.update(competitors).set({ aliases: ['Halo Panel'] })
      .where(eq(competitors.domain, 'amberfield-solar.test')).run()
    const sessionId = seedSession(db, projectId, {
      probes: [{ query: 'best solar quoting tool', bucket: 'cited' }],
      competitorMap: [{ domain: 'halopanel.test', hits: 2 }, { domain: 'solarplot.test', hits: 2 }],
    })
    const message = 'halopanel.test cannot be added while "Halo Panel" is a curated alias of amberfield-solar.test; remove or restate that alias first'

    // The preview says what the promote will do.
    const planned = (await preview(app, sessionId)).json() as DiscoveryPromotePreview
    expect(planned.suggestedCompetitors.map(entry => entry.domain)).toEqual(['solarplot.test'])
    expect(planned.skippedCompetitors.filter(entry => entry.reason === 'claimed-by-alias')).toEqual([
      { domain: 'halopanel.test', hits: 2, competitorType: 'direct-competitor', sources: [{ domain: 'halopanel.test', hits: 2, competitorType: 'direct-competitor' }], reason: 'claimed-by-alias', message },
    ])

    // One answer must never credit both, so halopanel.test stays out; the
    // queries and the other competitor still land.
    const response = await promote(app, sessionId)
    expect(response.statusCode, response.body).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted).toEqual({ queries: ['best solar quoting tool'], competitors: ['solarplot.test'] })
    expect(body.skipped.competitors).toEqual(['halopanel.test'])
    expect(body.competitorDetails.skipped.map(entry => [entry.domain, entry.reason, entry.message])).toEqual([['halopanel.test', 'claimed-by-alias', message]])
    expect(db.select({ domain: competitors.domain, aliases: competitors.aliases }).from(competitors).all()).toEqual([
      { domain: 'amberfield-solar.test', aliases: ['Halo Panel'] },
      { domain: 'emberflow.test', aliases: [] },
      { domain: 'solarplot.test', aliases: [] },
    ])
    const audit = db.select().from(auditLog).all().find(a => a.action === 'discovery.promoted')!
    expect(JSON.parse(audit.diff!)).toMatchObject({ skippedCompetitors: [{ domain: 'halopanel.test', reason: 'claimed-by-alias' }] })

    // With the alias removed the same promote adds it and keeps discovery provenance.
    db.update(competitors).set({ aliases: [] }).where(eq(competitors.domain, 'amberfield-solar.test')).run()
    const retried = await promote(app, sessionId)
    expect(retried.statusCode, retried.body).toBe(200)
    expect((retried.json() as DiscoveryPromoteResult).promoted.competitors).toEqual(['halopanel.test'])
    expect(db.select().from(competitors).all().find(c => c.domain === 'halopanel.test')!.provenance).toBe(`discovery:${sessionId}`)
  })

  it('excludes owned-only probes when combining a shared host and its subdomains for promotion', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    const sessionId = seedSession(db, projectId, {
      competitorMap: [{ domain: 'github.com', hits: 1 }, { domain: 'docs.github.com', hits: 1 }],
      probes: [
        { query: 'open source tooling', bucket: 'cited', citedDomains: ['github.com'], competitorCandidates: [] },
        { query: 'developer docs', bucket: 'aspirational', citedDomains: ['github.com', 'docs.github.com'] },
      ],
    })
    expect((await preview(app, sessionId)).json().suggestedCompetitors).toEqual([])
    expect((await promote(app, sessionId)).json().promoted.competitors).toEqual([])
  })

  it('stores a promoted subdomain as its registrable domain, so its aliases can be set', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db) // tracks amberfield-solar.test, emberflow.test
    const sessionId = seedSession(db, projectId, {
      competitorMap: [
        { domain: 'offers.halopanel.test', hits: 3 },
        { domain: 'shop.emberflow.test', hits: 2 }, // a tracked competitor's subdomain
      ],
    })

    const planned = (await preview(app, sessionId)).json() as DiscoveryPromotePreview
    expect(planned.suggestedCompetitors).toEqual([
      { domain: 'halopanel.test', hits: 3, competitorType: 'direct-competitor', sources: [{ domain: 'offers.halopanel.test', hits: 3, competitorType: 'direct-competitor' }] },
    ])

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: {},
    })
    expect(response.statusCode, response.body).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.competitors).toEqual(['halopanel.test'])
    expect(body.skipped.competitors).toEqual(['emberflow.test'])
    // The result names the cited host each stored domain came from.
    expect(body.competitorDetails.promoted.map(entry => [entry.domain, entry.sources.map(source => source.domain)])).toEqual([
      ['halopanel.test', ['offers.halopanel.test']],
    ])
    expect(db.select({ domain: competitors.domain }).from(competitors).all().map(row => row.domain).sort())
      .toEqual(['amberfield-solar.test', 'emberflow.test', 'halopanel.test'])

    for (const spelling of ['offers.halopanel.test', 'halopanel.test']) {
      const aliases = await app.inject({
        method: 'PUT',
        url: `/api/v1/projects/harbor-iq/competitors/${spelling}/aliases`,
        payload: { aliases: ['Halo Panel'] },
      })
      expect(aliases.statusCode, aliases.body).toBe(200)
      expect(aliases.json()).toMatchObject({ domain: 'halopanel.test', aliases: ['Halo Panel'] })
    }
  })

  it('leaves out a domain whose name is found inside another competitor\'s curated alias', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    db.update(competitors).set({ aliases: ['Halopanel Pros'] })
      .where(eq(competitors.domain, 'amberfield-solar.test')).run()
    const sessionId = seedSession(db, projectId, { competitorMap: [{ domain: 'halopanel.test', hits: 2 }] })

    const response = await promote(app, sessionId)
    expect(response.statusCode).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.competitors).toEqual([])
    expect(body.competitorDetails.skipped.map(entry => [entry.domain, entry.reason, entry.message])).toEqual([[
      'halopanel.test',
      'claimed-by-alias',
      'halopanel.test cannot be added while "Halopanel Pros" is a curated alias of amberfield-solar.test (it contains "halopanel", a name of halopanel.test, so one answer would count both competitors); remove or restate that alias first',
    ]])
    expect(db.select().from(competitors).all().map(row => row.domain).sort()).toEqual(['amberfield-solar.test', 'emberflow.test'])
    // Nothing was written, so no audit row.
    expect(db.select().from(auditLog).all().filter(a => a.action === 'discovery.promoted')).toEqual([])
  })

  // Reported: a promoted subdomain was stored as its registrable domain, so
  // different sites on one shared host merged silently into the host itself.
  it('never merges different subdomains of one host silently, and shows the host each stored domain came from', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    const sessionId = seedSession(db, projectId, {
      competitorMap: [
        { domain: 'rivalbikes.pagehost.example', hits: 4 },
        { domain: 'otherbikes.pagehost.example', hits: 3 },
        { domain: 'tunepros.sitebuilder.example', hits: 2 },
        { domain: 'www.yarrow.example', hits: 2 },
      ],
    })
    const sharedHost = 'pagehost.example was cited as 2 different subdomains (rivalbikes.pagehost.example, otherbikes.pagehost.example), '
      + 'which may be different sites on one shared host, so it is not merged into one competitor; if they are one competitor, add it with canonry competitor add <project> pagehost.example'

    const planned = (await preview(app, sessionId)).json() as DiscoveryPromotePreview
    expect(planned.suggestedCompetitors.map(entry => [entry.domain, entry.sources.map(source => source.domain)])).toEqual([
      ['sitebuilder.example', ['tunepros.sitebuilder.example']],
      ['yarrow.example', ['www.yarrow.example']],
    ])
    expect(planned.skippedCompetitors.map(entry => [entry.domain, entry.reason, entry.message])).toEqual([['pagehost.example', 'shared-host', sharedHost]])

    const response = await promote(app, sessionId)
    expect(response.statusCode, response.body).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.competitors).toEqual(['sitebuilder.example', 'yarrow.example'])
    expect(body.skipped.competitors).toEqual(['pagehost.example'])
    expect(body.competitorDetails.promoted.map(entry => [entry.domain, entry.sources.map(source => source.domain)])).toEqual([
      ['sitebuilder.example', ['tunepros.sitebuilder.example']],
      ['yarrow.example', ['www.yarrow.example']],
    ])
    expect(body.competitorDetails.skipped).toEqual([{
      domain: 'pagehost.example',
      hits: 4,
      competitorType: 'direct-competitor',
      sources: [
        { domain: 'rivalbikes.pagehost.example', hits: 4, competitorType: 'direct-competitor' },
        { domain: 'otherbikes.pagehost.example', hits: 3, competitorType: 'direct-competitor' },
      ],
      reason: 'shared-host',
      message: sharedHost,
    }])
    expect(db.select().from(competitors).all().map(row => row.domain).sort())
      .toEqual(['amberfield-solar.test', 'emberflow.test', 'sitebuilder.example', 'yarrow.example'])
  })

  // Reported: a cited subdomain of the project itself was promoted as the
  // project's own canonical domain.
  it('never promotes the project\'s own site, a subdomain of it, or a parent of an owned domain', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { ownedDomains: ['harbor-iq.pagehost.example'] })
    const sessionId = seedSession(db, projectId, {
      competitorMap: [
        { domain: 'blog.harbor-iq.test', hits: 4, competitorType: 'unknown' },
        { domain: 'pagehost.example', hits: 3, competitorType: 'unknown' },
        { domain: 'halopanel.test', hits: 2, competitorType: 'unknown' },
      ],
    })

    const response = await promote(app, sessionId, { competitorTypes: ['unknown'] })
    expect(response.statusCode, response.body).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.competitors).toEqual(['halopanel.test'])
    expect(body.competitorDetails.skipped.map(entry => [entry.domain, entry.reason, entry.message])).toEqual([
      ['harbor-iq.test', 'project-domain', 'harbor-iq.test overlaps the project domain harbor-iq.test, so every citation of the project would count for it'],
      ['pagehost.example', 'project-domain', 'pagehost.example overlaps the project domain harbor-iq.pagehost.example, so every citation of the project would count for it'],
    ])
    expect(db.select().from(competitors).all().map(row => row.domain).sort()).toEqual(['amberfield-solar.test', 'emberflow.test', 'halopanel.test'])
  })

  // Reported: the preview showed the busiest spelling's type while the
  // default promote filtered spellings by type first.
  it('previews the type the default promote matches when one competitor\'s hosts are typed differently', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    const sessionId = seedSession(db, projectId, {
      competitorMap: [
        { domain: 'blog.xenta.example', hits: 5, competitorType: 'editorial-media' },
        { domain: 'xenta.example', hits: 3, competitorType: 'direct-competitor' },
        { domain: 'blog.yarrow.example', hits: 4, competitorType: 'editorial-media' },
      ],
    })

    const planned = (await preview(app, sessionId)).json() as DiscoveryPromotePreview
    expect(planned.suggestedCompetitors.map(entry => [entry.domain, entry.hits, entry.competitorType])).toEqual([
      ['xenta.example', 5, 'direct-competitor'],
      ['yarrow.example', 4, 'editorial-media'],
    ])
    expect(planned.suggestedCompetitors[0]!.sources).toEqual([
      { domain: 'blog.xenta.example', hits: 5, competitorType: 'editorial-media' },
      { domain: 'xenta.example', hits: 3, competitorType: 'direct-competitor' },
    ])
    // The default promote adopts exactly the competitors previewed as direct-competitor.
    expect((await promote(app, sessionId)).json().promoted.competitors).toEqual(['xenta.example'])
  })

  // Reported: the cap and the hit floor applied per cited host, before
  // spellings merged.
  it('applies the hit floor and the cap to competitors, counting each probe once', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    const sessionId = seedSession(db, projectId, {
      probes: [
        // xenta.example: cited once on each of two hosts, in different probes.
        { query: 'q1', bucket: 'aspirational', citedDomains: ['xenta.example'] },
        { query: 'q2', bucket: 'aspirational', citedDomains: ['offers.xenta.example'] },
        // yarrow.example: both hosts in ONE probe, so one hit, not two.
        { query: 'q3', bucket: 'aspirational', citedDomains: ['yarrow.example', 'shop.yarrow.example'] },
      ],
      competitorMap: [
        { domain: 'offers.xenta.example', hits: 1 },
        { domain: 'xenta.example', hits: 1 },
        { domain: 'shop.yarrow.example', hits: 1 },
        { domain: 'yarrow.example', hits: 1 },
        // Twenty more competitors fill the cap; xenta.example still counts as one.
        ...Array.from({ length: 19 }, (_, i) => ({ domain: `comp-${String(i).padStart(2, '0')}.example`, hits: 3 })),
      ],
    })

    const planned = (await preview(app, sessionId)).json() as DiscoveryPromotePreview
    const xenta = planned.suggestedCompetitors.find(entry => entry.domain === 'xenta.example')
    expect(xenta?.hits).toBe(2)
    expect(planned.suggestedCompetitors.some(entry => entry.domain === 'yarrow.example')).toBe(false)

    const body = (await promote(app, sessionId, { buckets: ['cited'] })).json() as DiscoveryPromoteResult
    expect(body.promoted.competitors).toHaveLength(20)
    expect(body.promoted.competitors).toContain('xenta.example')
    expect(body.promoted.competitors).not.toContain('yarrow.example')
  })

  it('promotes only the requested buckets, including wasted-surface when explicit, and skips competitors when includeCompetitors is false', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    const sessionId = seedSession(db, projectId, {
      probes: [
        { query: 'cited query', bucket: 'cited' },
        { query: 'aspirational query', bucket: 'aspirational' },
        { query: 'wasted query', bucket: 'wasted-surface' },
      ],
      competitorMap: [{ domain: 'halopanel.test', hits: 1 }],
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: { buckets: ['wasted-surface'], includeCompetitors: false },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.queries).toEqual(['wasted query'])
    expect(body.promoted.competitors).toEqual([])

    // Only the explicitly requested wasted-surface query landed.
    expect(db.select().from(queries).all().map(r => r.query)).toEqual(['wasted query'])
    // includeCompetitors=false → halopanel.test was not merged.
    expect(db.select().from(competitors).all()).toHaveLength(2)
  })

  it('is idempotent — a second promote skips already-tracked rows and writes no audit log', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    const sessionId = seedSession(db, projectId, {
      probes: [{ query: 'best solar quoting tool', bucket: 'cited' }],
      competitorMap: [{ domain: 'halopanel.test', hits: 2 }],
    })
    const url = `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`

    const first = await app.inject({ method: 'POST', url, payload: {} })
    expect(first.statusCode).toBe(200)
    expect((first.json() as DiscoveryPromoteResult).promoted).toEqual({
      queries: ['best solar quoting tool'],
      competitors: ['halopanel.test'],
    })

    const second = await app.inject({ method: 'POST', url, payload: {} })
    expect(second.statusCode).toBe(200)
    const body = second.json() as DiscoveryPromoteResult
    expect(body.promoted).toEqual({ queries: [], competitors: [] })
    expect(body.skipped).toEqual({
      queries: ['best solar quoting tool'],
      competitors: ['halopanel.test'],
    })

    // No duplicate rows from the re-run.
    expect(db.select().from(queries).all()).toHaveLength(1)
    expect(db.select().from(competitors).all()).toHaveLength(3) // 2 seeded + 1 promoted
    // The empty second run must not write an audit row.
    expect(db.select().from(auditLog).all().filter(a => a.action === 'discovery.promoted')).toHaveLength(1)
  })

  it('dedupes case-insensitively against the existing basket', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    // Existing tracked query — same text, different casing from the probe.
    db.insert(queries).values({
      id: crypto.randomUUID(),
      projectId,
      query: 'Best Solar Quoting Tool',
      provenance: 'cli',
      createdAt: new Date().toISOString(),
    }).run()

    const sessionId = seedSession(db, projectId, {
      probes: [{ query: 'best solar quoting tool', bucket: 'cited' }],
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: { includeCompetitors: false },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.queries).toEqual([])
    expect(body.skipped.queries).toEqual(['best solar quoting tool'])
    // No near-duplicate row added.
    expect(db.select().from(queries).all()).toHaveLength(1)
  })

  it('stores a probe text trimmed and never a blank one', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    const sessionId = seedSession(db, projectId, {
      probes: [
        { query: '   ', bucket: 'cited' },
        { query: '  solar quote software  ', bucket: 'cited' },
        { query: 'Solar Quote Software', bucket: 'aspirational' },
      ],
    })

    const response = await promote(app, sessionId, { includeCompetitors: false })
    expect(response.statusCode, response.body).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.queries).toEqual(['solar quote software'])
    expect(body.skipped.queries).toEqual(['Solar Quote Software'])
    expect(db.select({ query: queries.query }).from(queries).all()).toEqual([{ query: 'solar quote software' }])
  })

  it('caps promoted competitors at the preview cap (20), highest-hit first', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    // 25 new competitor domains in intentionally unsorted order. The promote
    // route sorts defensively instead of relying on the orchestrator's persisted
    // order before applying the cap.
    const competitorMap = Array.from({ length: 25 }, (_, i) => ({
      domain: `comp-${String(i).padStart(2, '0')}.com`,
      hits: i + 2,
    }))
    const sessionId = seedSession(db, projectId, { competitorMap })

    const preview = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
    })
    expect(preview.statusCode).toBe(200)
    expect((preview.json() as DiscoveryPromotePreview).suggestedCompetitors[0]).toEqual({
      domain: 'comp-24.com',
      hits: 26,
      competitorType: 'direct-competitor',
      sources: [{ domain: 'comp-24.com', hits: 26, competitorType: 'direct-competitor' }],
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: {},
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    expect(body.promoted.competitors).toHaveLength(20)
    expect(body.promoted.competitors[0]).toBe('comp-24.com') // highest hits
    expect(body.promoted.competitors).not.toContain('comp-04.com') // beyond the cap
    expect(db.select().from(competitors).all()).toHaveLength(22) // 2 seeded + 20 promoted
  })

  it('promotes only direct-competitor domains by default, skipping aggregators / media / unknown', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    const sessionId = seedSession(db, projectId, {
      competitorMap: [
        { domain: 'rival-solar.com', hits: 4, competitorType: 'direct-competitor' },
        { domain: 'expedia.com', hits: 5, competitorType: 'ota-aggregator' },
        { domain: 'timeout.com', hits: 3, competitorType: 'editorial-media' },
        { domain: 'gov.example', hits: 2, competitorType: 'other' },
        { domain: 'legacy.example', hits: 2, competitorType: 'unknown' },
      ],
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: {},
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    // Only the direct-competitor is adopted; the aggregator, media, other, and
    // legacy-unknown domains are suppressed even though they clear the hit floor.
    expect(body.promoted.competitors).toEqual(['rival-solar.com'])
    expect(db.select().from(competitors).all().map(c => c.domain).sort()).toEqual([
      'amberfield-solar.test',
      'emberflow.test',
      'rival-solar.com',
    ])
  })

  it('competitorTypes request field widens the promote to the listed types', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    const sessionId = seedSession(db, projectId, {
      competitorMap: [
        { domain: 'rival-solar.com', hits: 4, competitorType: 'direct-competitor' },
        { domain: 'timeout.com', hits: 3, competitorType: 'editorial-media' },
        { domain: 'expedia.com', hits: 5, competitorType: 'ota-aggregator' },
        { domain: 'legacy.example', hits: 2, competitorType: 'unknown' },
      ],
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: { competitorTypes: ['direct-competitor', 'editorial-media'] },
    })
    expect(response.statusCode).toBe(200)
    const body = response.json() as DiscoveryPromoteResult
    // direct-competitor + editorial-media adopted (sorted by hits desc); the
    // aggregator and legacy-unknown domains stay suppressed.
    expect(body.promoted.competitors).toEqual(['rival-solar.com', 'timeout.com'])
  })

  it('competitorTypes: ["unknown"] recovers a legacy session promoted before classification existed', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    // A session whose competitor_map JSON predates classification: entries have
    // no competitorType field at all, so they normalize to `unknown`.
    const sessionId = crypto.randomUUID()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'completed',
      // Legacy fixture: entries deliberately lack `competitorType` to exercise
      // the unknown-normalization fallback. Cast bypasses the typed schema so
      // we can land malformed JSON like an older row would have.
      competitorMap: [
        { domain: 'halopanel.test', hits: 3 },
        { domain: 'solarplot.test', hits: 2 },
      ] as DiscoveryCompetitorMapEntry[],
      createdAt: new Date().toISOString(),
    }).run()

    const defaultRun = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: { buckets: ['cited'] },
    })
    expect((defaultRun.json() as DiscoveryPromoteResult).promoted.competitors).toEqual([])

    const recovered = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: { buckets: ['cited'], competitorTypes: ['unknown'] },
    })
    expect((recovered.json() as DiscoveryPromoteResult).promoted.competitors).toEqual([
      'halopanel.test',
      'solarplot.test',
    ])
  })

  it('rejects promotion of a session that is not completed', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)

    for (const status of ['queued', 'seeding', 'probing', 'failed']) {
      const sessionId = seedSession(db, projectId, {
        status,
        probes: [{ query: `q-${status}`, bucket: 'cited' }],
      })
      const response = await app.inject({
        method: 'POST',
        url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
        payload: {},
      })
      expect(response.statusCode).toBe(400)
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    }
    // Nothing promoted from any of the non-completed sessions.
    expect(db.select().from(queries).all()).toHaveLength(0)
  })

  it('rejects an invalid bucket value', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db)
    const sessionId = seedSession(db, projectId, {
      probes: [{ query: 'q', bucket: 'cited' }],
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: { buckets: ['not-a-bucket'] },
    })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  })

  it('404s for a session that does not belong to the project', async () => {
    const { app, db, tmpDir } = buildAppWithRoutes()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db)
    const otherProjectId = crypto.randomUUID()
    db.insert(projects).values({
      id: otherProjectId,
      name: 'other',
      displayName: 'Other',
      canonicalDomain: 'other.com',
      country: 'US',
      language: 'en',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    }).run()
    const sessionId = seedSession(db, otherProjectId, {
      probes: [{ query: 'q', bucket: 'cited' }],
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/promote`,
      payload: {},
    })
    expect(response.statusCode).toBe(404)
  })
})

describe('GET /discover/sessions/:id/harvest', () => {
  // A fake provider extractor: the route hands it the parsed rawResponse and a
  // provider; the test stores the issued queries under `searchQueries` so the
  // route wiring (per-probe extract → aggregate → gate) is exercised without a
  // real provider payload. The real per-provider extractor has its own tests.
  const fakeExtract = ({ rawResponse }: { provider: string; rawResponse: Record<string, unknown> }) =>
    Array.isArray(rawResponse.searchQueries) ? (rawResponse.searchQueries as string[]) : []

  function buildHarvestApp(
    extract?: typeof fakeExtract,
    embedQueries?: (queries: string[]) => Promise<number[][]>,
  ) {
    const { app, db, tmpDir } = buildApp()
    app.register(apiRoutes, {
      db,
      skipAuth: true,
      harvestSearchQueries: extract,
      embedQueries,
    } satisfies ApiRoutesOptions)
    return { app, db, tmpDir }
  }

  // Deterministic fake embedder: queries sharing an "intent keyword" map to the
  // same unit vector, so a synonym pair (cost/price) has cosine 1 and an
  // orthogonal intent (battery) has cosine 0 — no real model call.
  const fakeEmbed = (queries: string[]): Promise<number[][]> =>
    Promise.resolve(queries.map((q) => {
      if (q.includes('cost') || q.includes('price') || q.includes('pricing')) return [1, 0, 0]
      if (q.includes('battery')) return [0, 1, 0]
      return [0, 0, 1]
    }))

  function seedHarvestSession(
    db: ReturnType<typeof createClient>,
    projectId: string,
    probes: Array<{ id: string; searchQueries: string[] }>,
    // Production always stores a session ICP (POST /discover/run requires it), so
    // default to a descriptive one. Pass null to model a thin/terse-ICP session
    // and isolate the domain-label anchor.
    opts: { icpDescription?: string | null } = {},
  ) {
    const sessionId = crypto.randomUUID()
    db.insert(discoverySessions).values({
      id: sessionId,
      projectId,
      status: 'completed',
      seedProvider: 'gemini',
      icpDescription:
        opts.icpDescription === undefined ? 'residential solar panel installers' : opts.icpDescription,
      competitorMap: [],
      createdAt: new Date().toISOString(),
    }).run()
    db.insert(discoveryProbes).values(
      probes.map(p => ({
        id: p.id,
        sessionId,
        projectId,
        query: `probe ${p.id}`,
        bucket: 'aspirational' as const,
        citationState: 'not-cited' as const,
        citedDomains: [],
        rawResponse: JSON.stringify({ searchQueries: p.searchQueries }),
        createdAt: new Date().toISOString(),
      })),
    ).run()
    return sessionId
  }

  it('requires paid-read authority before harvesting queries with embeddings', async () => {
    const { app, db, tmpDir } = buildApp()
    onTestFinished(async () => {
      await app.close()
      db.$client.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    })
    const embedQueries = vi.fn(fakeEmbed)
    app.register(apiRoutes, { db, harvestSearchQueries: fakeExtract, embedQueries })
    const { projectId } = seedProject(db)
    const now = new Date().toISOString()
    db.insert(queries).values({
      id: 'tracked-query', projectId, query: 'solar panel cost', provenance: 'cli', createdAt: now,
    }).run()
    const sessionId = seedHarvestSession(db, projectId, [
      { id: 'harvest-probe', searchQueries: ['solar battery storage'] },
    ])
    for (const [id, scope] of [['reader', 'read'], ['ads-only', 'ads.write'], ['operator', '*']] as const) {
      const token = `cnry_harvest_${id}`
      db.insert(apiKeys).values({
        id, name: id, scopes: [scope], keyHash: hashApiKey(token), keyPrefix: token.slice(0, 9), createdAt: now,
      }).run()
    }
    const admin = { id: 'admin', name: 'Admin', nameKey: 'admin', passwordHash: 'unused', role: 'admin', createdAt: now } as const
    db.insert(users).values([admin, { ...admin, id: 'viewer', name: 'Viewer', nameKey: 'viewer', role: 'viewer' }]).run()

    const url = `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest`
    const bearer = (id: string) => ({ authorization: `Bearer cnry_harvest_${id}` })
    const cookie = (id: string) => ({ cookie: `${USER_SESSION_COOKIE_NAME}=${createUserSession(db, id)}` })
    for (const headers of [bearer('reader'), bearer('ads-only'), cookie('viewer')]) {
      const denied = await app.inject({ method: 'GET', url, headers })
      expect(denied.statusCode).toBe(403)
      expect(denied.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
    }
    const malformed = await app.inject({ method: 'GET', url: url + '?minProbeHits=2.5', headers: bearer('operator') })
    expect(malformed.statusCode).toBe(400)
    expect(malformed.json().error.code).toBe('VALIDATION_ERROR')
    expect(embedQueries).not.toHaveBeenCalled()

    for (const headers of [bearer('operator'), cookie('admin')]) {
      const allowed = await app.inject({ method: 'GET', url, headers })
      expect(allowed.statusCode).toBe(200)
      expect(allowed.json()).toMatchObject({
        semanticNoveltyApplied: true,
        candidates: [{ query: 'solar battery storage', probeHits: 1 }],
      })
    }
    expect(embedQueries).toHaveBeenCalledTimes(2)
  })

  it('extracts, aggregates, gates, and ranks issued queries by probe recurrence', async () => {
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'residential solar panel installers' })
    // One already-tracked query, to prove novelty filtering.
    db.insert(queries).values({
      id: crypto.randomUUID(),
      projectId,
      query: 'solar panel cost',
      provenance: 'cli',
      createdAt: new Date().toISOString(),
    }).run()

    const sessionId = seedHarvestSession(db, projectId, [
      { id: 'p1', searchQueries: ['best solar installer austin', 'solar panel cost', 'acme solar phone number'] },
      { id: 'p2', searchQueries: ['best solar installer austin', 'cbp global entry interview', 'best solar battery'] },
    ])

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    expect(harvest.minProbeHits).toBe(1)
    expect(harvest.provider).toBe('gemini')
    expect(harvest.anchorApplied).toBe(true)
    // Admitted: the recurring buyer-intent query (2 probes) ranks first; the
    // solar-related one-off is admitted; the navigational, the already-tracked,
    // and the off-subject acronym collision are all dropped.
    expect(harvest.candidates).toEqual([
      { query: 'best solar installer austin', probeHits: 2 },
      { query: 'best solar battery', probeHits: 1 },
    ])
    // Stats bookkeeping: every distinct candidate is accounted for exactly once.
    expect(harvest.stats.rawCandidates).toBe(5)
    expect(harvest.stats.admitted).toBe(2)
    expect(harvest.stats.rejected.navigational).toBe(1) // acme solar phone number
    expect(harvest.stats.rejected.duplicate).toBe(1)    // solar panel cost
    expect(harvest.stats.rejected.offAnchor).toBe(1)    // cbp global entry interview
    // No embedder wired here → semantic pass did not run.
    expect(harvest.semanticNoveltyApplied).toBe(false)
    const r = harvest.stats.rejected
    expect(
      harvest.stats.admitted +
        r.belowFloor + r.length + r.navigational + r.duplicate + r.offAnchor + r.semanticDuplicate,
    ).toBe(harvest.stats.rawCandidates)
  })

  it('drops semantic near-duplicates of tracked queries via the cosine embed pass', async () => {
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract, fakeEmbed)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'residential solar panel installers' })
    db.insert(queries).values({
      id: crypto.randomUUID(),
      projectId,
      query: 'solar panel cost',
      provenance: 'cli',
      createdAt: new Date().toISOString(),
    }).run()

    const sessionId = seedHarvestSession(db, projectId, [
      // "solar panel pricing" is a synonym of the tracked "solar panel cost" —
      // exact match can't see it, but the embed pass (cost/price share a vector)
      // must drop it. "solar battery storage" is a genuinely new intent.
      { id: 'p1', searchQueries: ['solar panel pricing', 'solar battery storage'] },
      { id: 'p2', searchQueries: ['solar panel pricing'] },
    ])

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    expect(harvest.semanticNoveltyApplied).toBe(true)
    expect(harvest.candidates).toEqual([{ query: 'solar battery storage', probeHits: 1 }])
    expect(harvest.stats.rejected.semanticDuplicate).toBe(1) // solar panel pricing
    expect(harvest.stats.rejected.duplicate).toBe(0)         // not an EXACT match
  })

  it('honors the minProbeHits recurrence floor', async () => {
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'residential solar panel installers' })
    const sessionId = seedHarvestSession(db, projectId, [
      { id: 'p1', searchQueries: ['best solar installer austin', 'solar battery rebate'] },
      { id: 'p2', searchQueries: ['best solar installer austin'] },
    ])

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest?minProbeHits=2`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    expect(harvest.minProbeHits).toBe(2)
    expect(harvest.candidates).toEqual([{ query: 'best solar installer austin', probeHits: 2 }])
    expect(harvest.stats.rejected.belowFloor).toBe(1) // solar battery rebate (1 probe)
  })

  it('anchor=false disables the subject filter so off-subject candidates pass', async () => {
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'residential solar panel installers' })
    const sessionId = seedHarvestSession(db, projectId, [
      { id: 'p1', searchQueries: ['cbp global entry interview'] },
    ])

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest?anchor=false`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    expect(harvest.anchorApplied).toBe(false)
    expect(harvest.candidates).toEqual([{ query: 'cbp global entry interview', probeHits: 1 }])
    expect(harvest.stats.rejected.offAnchor).toBe(0)
  })

  it('anchors a thin project (no tracked queries, no ICP) on its domain label', async () => {
    // The acronym-collision noise the anchor exists to drop peaks exactly on
    // thin/new projects — so the anchor must NOT disable itself there. With no
    // tracked queries and no session ICP, the project's domain label
    // ("solar-panel-pros" → solar/panel/pros) alone keeps the corpus above the
    // anchor floor, so the off-subject collision is still dropped. Issue #713.
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { canonicalDomain: 'solar-panel-pros.com' })
    // No session ICP and no tracked queries — the domain label is the ONLY
    // subject signal, proving it alone keeps the anchor engaged.
    const sessionId = seedHarvestSession(
      db,
      projectId,
      [{ id: 'p1', searchQueries: ['best solar installer', 'cbp global entry interview'] }],
      { icpDescription: null },
    )

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    // Anchor stays ON purely from the domain label (pre-fix this corpus was
    // empty → anchor disabled → the collision would have leaked through).
    expect(harvest.anchorApplied).toBe(true)
    expect(harvest.candidates).toEqual([{ query: 'best solar installer', probeHits: 1 }])
    expect(harvest.stats.rejected.offAnchor).toBe(1) // cbp global entry interview
  })

  it('anchors an abstract-brand project on a descriptive OWNED domain', async () => {
    // The canonical domain ("harbor-iq") is an abstract brand that yields no
    // subject term, so anchoring on it alone would drop the on-subject solar
    // candidate. Folding in the owned domain ("solar-leads.com") supplies the
    // real subject terms, so the anchor admits solar and still drops the
    // off-subject collision (issue #713 review — fold every owned domain).
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, {
      canonicalDomain: 'harbor-iq.test',
      ownedDomains: ['solar-leads.com'],
    })
    const sessionId = seedHarvestSession(
      db,
      projectId,
      [{ id: 'p1', searchQueries: ['best solar installer', 'cbp global entry interview'] }],
      { icpDescription: null },
    )

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    expect(harvest.anchorApplied).toBe(true)
    expect(harvest.candidates).toEqual([{ query: 'best solar installer', probeHits: 1 }])
    expect(harvest.stats.rejected.offAnchor).toBe(1) // cbp global entry interview
  })

  it('degrades to exact-match novelty when the embedder rejects (no Gemini key)', async () => {
    // Real server wiring with an embedder that rejects (the no-key path): the
    // semantic pass is skipped, semanticNoveltyApplied is false, and the lexical
    // result stands — a synonym that the embed pass would have dropped survives.
    const rejectingEmbed = () => Promise.reject(new Error('Gemini API key not configured'))
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract, rejectingEmbed)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'residential solar panel installers' })
    db.insert(queries).values({
      id: crypto.randomUUID(),
      projectId,
      query: 'solar panel cost',
      provenance: 'cli',
      createdAt: new Date().toISOString(),
    }).run()
    const sessionId = seedHarvestSession(db, projectId, [
      { id: 'p1', searchQueries: ['solar panel pricing', 'solar battery storage'] },
    ])

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    expect(harvest.semanticNoveltyApplied).toBe(false)
    // 'solar panel pricing' is a synonym of tracked 'solar panel cost' — the embed
    // pass would drop it, but it rejected, so the lexical result stands.
    expect(harvest.candidates.map(c => c.query).sort()).toEqual([
      'solar battery storage',
      'solar panel pricing',
    ])
    expect(harvest.stats.rejected.semanticDuplicate).toBe(0)
  })

  it('rejects an over-long (>12-word) issued query through the route', async () => {
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'residential solar panel installers' })
    const longQuery =
      'best solar installer for a three bedroom home with south facing roof in austin texas today' // 16 words
    const sessionId = seedHarvestSession(db, projectId, [
      { id: 'p1', searchQueries: [longQuery, 'best solar installer'] },
    ])

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    expect(harvest.candidates).toEqual([{ query: 'best solar installer', probeHits: 1 }])
    expect(harvest.stats.rejected.length).toBe(1) // the 16-word query
  })

  it('returns an empty harvest when no extractor is wired (cloud deployment)', async () => {
    const { app, db, tmpDir } = buildHarvestApp(undefined)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'residential solar panel installers' })
    const sessionId = seedHarvestSession(db, projectId, [
      { id: 'p1', searchQueries: ['best solar installer austin'] },
    ])

    const response = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/harbor-iq/discover/sessions/${sessionId}/harvest`,
    })
    expect(response.statusCode).toBe(200)
    const harvest = response.json() as DiscoveryHarvestDto
    expect(harvest.candidates).toEqual([])
    expect(harvest.stats.rawCandidates).toBe(0)
  })

  it('404s for a session that does not belong to the project', async () => {
    const { app, db, tmpDir } = buildHarvestApp(fakeExtract)
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    seedProject(db, { icpDescription: 'residential solar panel installers' })

    const response = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/harbor-iq/discover/sessions/does-not-exist/harvest',
    })
    expect(response.statusCode).toBe(404)
  })
})

describe('executeDiscovery seed hygiene', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!()
  })

  it('drops branded self-queries BEFORE seedCountRaw, records the diagnostic, and never probes them', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'solar contractors' })
    const sessionId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId, projectId, status: 'queued', icpDescription: 'solar contractors', competitorMap: [], createdAt: now,
    }).run()
    db.insert(runs).values({
      id: runId, projectId, kind: 'aeo-discover-probe', status: 'queued', trigger: 'manual', createdAt: now,
    }).run()

    let seedInput: { buyerDescription?: string } | null = null
    const deps: DiscoveryDeps = {
      async seed(input) {
        seedInput = input
        return {
          candidates: [
            'harbor iq reviews', // branded: phrase match on brand name
            'is harbor-iq.example.com legit', // branded: canonical domain
            'best solar quoting tool',
            'compare solar quoting tools',
          ],
          provider: 'gemini-test',
        }
      },
      async embed(queries) {
        return queries.map((q) => {
          const vec = new Array(26).fill(0)
          vec[Math.max(0, q.toLowerCase().charCodeAt(0) - 97)] = 1
          return vec
        })
      },
      async probe() {
        return { citationState: 'not-cited', citedDomains: [], answerMentioned: false, rawResponse: {} }
      },
      async classifyDomains() {
        return {}
      },
    }

    const result = await executeDiscovery({
      db, runId, sessionId,
      project: {
        id: projectId,
        name: 'harbor-iq',
        brandNames: ['Harbor IQ'],
        canonicalDomains: ['harbor-iq.example.com'],
        competitorDomains: [],
      },
      icpDescription: 'solar contractors',
      buyerDescription: 'solar sales managers comparing quoting tools',
      deps,
    })

    // Branded candidates never reach the denominator: 4 raw candidates from
    // the model, 2 branded, seedCountRaw records 2.
    expect(result.seedCountRaw).toBe(2)
    expect(seedInput?.buyerDescription).toBe('solar sales managers comparing quoting tools')

    const sessionRow = db.select().from(discoverySessions).get()!
    expect(sessionRow.seedCountRaw).toBe(2)
    expect(sessionRow.seedBrandFilteredCount).toBe(2)

    const probes = db.select().from(discoveryProbes).all()
    expect(probes.length).toBeGreaterThan(0)
    for (const probe of probes) {
      expect(probe.query.toLowerCase()).not.toContain('harbor iq')
      expect(probe.query.toLowerCase()).not.toContain('harbor-iq.example.com')
    }
  })
})

describe('executeDiscovery geo probes', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!()
  })

  const PHOENIX = { label: 'phoenix', city: 'Phoenix', region: 'Arizona', country: 'US' }
  const TUCSON = { label: 'tucson', city: 'Tucson', region: 'Arizona', country: 'US' }

  function geoDeps(probeLocations: Array<unknown>) {
    const deps: DiscoveryDeps = {
      async seed() {
        return { candidates: ['best roof coating phoenix', 'compare roof coatings'], provider: 'gemini-test' }
      },
      async embed(queries) {
        return queries.map((q) => {
          const vec = new Array(26).fill(0)
          vec[Math.max(0, q.toLowerCase().charCodeAt(0) - 97)] = 1
          return vec
        })
      },
      async probe(input) {
        probeLocations.push((input as { location?: unknown }).location)
        return { citationState: 'not-cited', citedDomains: [], answerMentioned: false, rawResponse: {} }
      },
      async classifyDomains() {
        return {}
      },
    }
    return deps
  }

  async function runWith(locations: Array<typeof PHOENIX> | undefined) {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'roof coatings' })
    const sessionId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId, projectId, status: 'queued', icpDescription: 'roof coatings', competitorMap: [], createdAt: now,
    }).run()
    db.insert(runs).values({
      id: runId, projectId, kind: 'aeo-discover-probe', status: 'queued', trigger: 'manual', createdAt: now,
    }).run()
    const probeLocations: Array<unknown> = []
    await executeDiscovery({
      db, runId, sessionId,
      project: { id: projectId, name: 'harbor-iq', canonicalDomains: ['harbor-iq.test'], competitorDomains: [] },
      icpDescription: 'roof coatings',
      locations,
      deps: geoDeps(probeLocations),
    })
    return probeLocations
  }

  it('probes from the FIRST resolved service area (same geo mechanism as sweeps)', async () => {
    const probeLocations = await runWith([PHOENIX, TUCSON])
    expect(probeLocations.length).toBeGreaterThan(0)
    for (const loc of probeLocations) expect(loc).toEqual(PHOENIX)
  })

  it('probes location-free when the session has no locations (unchanged behaviour)', async () => {
    const probeLocations = await runWith(undefined)
    expect(probeLocations.length).toBeGreaterThan(0)
    for (const loc of probeLocations) expect(loc).toBeUndefined()
  })
})

describe('executeDiscovery dedup diagnostics', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!()
  })

  it('persists raw candidates and similarity stats on the session (replayable fixture)', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'solar contractors' })
    const sessionId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId, projectId, status: 'queued', icpDescription: 'solar contractors', competitorMap: [], createdAt: now,
    }).run()
    db.insert(runs).values({
      id: runId, projectId, kind: 'aeo-discover-probe', status: 'queued', trigger: 'manual', createdAt: now,
    }).run()

    const deps: DiscoveryDeps = {
      async seed() {
        return { candidates: ['best solar tool', 'buy solar tool', 'compare solar tools'], provider: 'gemini-test' }
      },
      async embed(queries) {
        // 'b'-cluster (two members) + 'c' singleton via first-letter one-hots.
        return queries.map((q) => {
          const vec = new Array(26).fill(0)
          vec[Math.max(0, q.toLowerCase().charCodeAt(0) - 97)] = 1
          return vec
        })
      },
      async probe() {
        return { citationState: 'not-cited', citedDomains: [], answerMentioned: false, rawResponse: {} }
      },
      async classifyDomains() {
        return {}
      },
    }

    await executeDiscovery({
      db, runId, sessionId,
      project: { id: projectId, name: 'harbor-iq', canonicalDomains: ['harbor-iq.test'], competitorDomains: [] },
      icpDescription: 'solar contractors',
      deps,
    })

    const row = db.select().from(discoverySessions).get()!
    expect(row.seedRawCandidates).toEqual(['best solar tool', 'buy solar tool', 'compare solar tools'])
    // One multi-member cluster of identical one-hot vectors: min sim = 1.
    expect(row.dedupClusterMinSims).toEqual([1])
    expect(row.dedupPairsTotal).toBe(3)
    // One-hot vectors give pairwise sims of exactly 0 or 1 — nothing in band.
    expect(row.dedupBandPairFraction).toBe(0)
  })
})

describe('pickCanonicalsWithStats monotonic multi-provider merge (the robustness guarantee)', () => {
  // A 2D unit vector at `deg` degrees; the cosine of two such vectors is
  // exactly cos(delta deg), so tests dial exact similarity relationships.
  const vec = (deg: number): number[] => {
    const r = (deg * Math.PI) / 180
    return [Math.cos(r), Math.sin(r)]
  }
  const embedFrom =
    (map: Record<string, number[]>): DiscoveryDeps['embed'] =>
    async (qs: string[]) =>
      qs.map((q) => map[q]!)

  // Deterministic PRNG (mulberry32) so the property test never flakes.
  function mulberry32(seed: number): () => number {
    let a = seed
    return () => {
      a |= 0
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  it('single-provider path is byte-identical when no primaryMask is passed', async () => {
    const map = { a: vec(0), b: vec(2), c: vec(90) }
    const { canonicals } = await pickCanonicalsWithStats(['a', 'b', 'c'], { embed: embedFrom(map) }, 0.99)
    expect(canonicals.sort()).toEqual(['a', 'c'])
  })

  it('holds the FLOOR invariant where naive pooling would collapse (the homogeneous-local case)', async () => {
    // Primary has two DISTINCT intents (0 and 40 deg). Secondary drops dense
    // bridge points (15, 25 deg) that chain them under single-link pooling.
    const map = { p0: vec(0), p1: vec(40), s0: vec(15), s1: vec(25) }
    const cands = ['p0', 'p1', 's0', 's1']
    const mask = [true, true, false, false]
    const thr = 0.9
    const pooled = await pickCanonicalsWithStats(cands, { embed: embedFrom(map) }, thr)
    const mono = await pickCanonicalsWithStats(cands, { embed: embedFrom(map) }, thr, mask)
    const primaryOnly = await pickCanonicalsWithStats(['p0', 'p1'], { embed: embedFrom(map) }, thr)
    expect(primaryOnly.canonicals.length).toBe(2)
    expect(pooled.canonicals.length).toBeLessThan(2) // the collapse the fix prevents
    expect(mono.canonicals.length).toBeGreaterThanOrEqual(primaryOnly.canonicals.length)
    for (const c of primaryOnly.canonicals) expect(mono.canonicals).toContain(c)
  })

  it('keeps genuinely novel secondary candidates (heterogeneous upside preserved)', async () => {
    const map = { p0: vec(0), p1: vec(90), sNew: vec(180) }
    const mono = await pickCanonicalsWithStats(
      ['p0', 'p1', 'sNew'],
      { embed: embedFrom(map) },
      0.9,
      [true, true, false],
    )
    expect(mono.canonicals.sort()).toEqual(['p0', 'p1', 'sNew'])
  })

  it('drops a redundant secondary (a near-dup of a primary is never added)', async () => {
    const map = { p0: vec(0), sDup: vec(3) }
    const mono = await pickCanonicalsWithStats(['p0', 'sDup'], { embed: embedFrom(map) }, 0.95, [true, false])
    expect(mono.canonicals).toEqual(['p0'])
  })

  it('property: across 200 random configs, monotonic never drops below primary-only and keeps every primary canonical', async () => {
    const rng = mulberry32(0x1234abcd)
    let checked = 0
    for (let trial = 0; trial < 200; trial++) {
      const n = 3 + Math.floor(rng() * 12)
      const map: Record<string, number[]> = {}
      const cands: string[] = []
      const mask: boolean[] = []
      let anyP = false
      let anyS = false
      for (let i = 0; i < n; i++) {
        const name = `q${i}_${trial}`
        map[name] = vec(rng() * 360)
        cands.push(name)
        const isP = rng() < 0.5
        mask.push(isP)
        anyP ||= isP
        anyS ||= !isP
      }
      if (!anyP || !anyS) continue
      const thr = 0.7 + rng() * 0.29
      const embed = embedFrom(map)
      const mono = await pickCanonicalsWithStats(cands, { embed }, thr, mask)
      const primaryOnly = await pickCanonicalsWithStats(
        cands.filter((_, i) => mask[i]),
        { embed },
        thr,
      )
      expect(mono.canonicals.length).toBeGreaterThanOrEqual(primaryOnly.canonicals.length)
      for (const c of primaryOnly.canonicals) expect(mono.canonicals).toContain(c)
      checked++
    }
    expect(checked).toBeGreaterThan(150)
  })
})

describe('executeDiscovery multi-provider monotonic merge (end-to-end)', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => {
    while (cleanups.length) cleanups.pop()!()
  })

  it('anchors on the primary provider and never regresses below its canonical count', async () => {
    const { db, tmpDir } = buildApp()
    cleanups.push(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
    const { projectId } = seedProject(db, { icpDescription: 'roof coatings' })
    const sessionId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(discoverySessions).values({
      id: sessionId, projectId, status: 'queued', icpDescription: 'roof coatings', competitorMap: [], createdAt: now,
    }).run()
    db.insert(runs).values({
      id: runId, projectId, kind: 'aeo-discover-probe', status: 'queued', trigger: 'manual', createdAt: now,
    }).run()

    // gemini (primary) has TWO distinct intents; openai (secondary) supplies a
    // dense bridge that would chain them if pooled+clustered together.
    const seedCandidates = ['g roof coating', 'g inspect schedule', 'o bridge one', 'o bridge two']
    const seedProviders = ['gemini', 'gemini', 'openai', 'openai']
    const vecByCandidate: Record<string, number[]> = {
      'g roof coating': [1, 0],
      'g inspect schedule': [Math.cos((40 * Math.PI) / 180), Math.sin((40 * Math.PI) / 180)],
      'o bridge one': [Math.cos((15 * Math.PI) / 180), Math.sin((15 * Math.PI) / 180)],
      'o bridge two': [Math.cos((25 * Math.PI) / 180), Math.sin((25 * Math.PI) / 180)],
    }
    const deps: DiscoveryDeps = {
      async seed() {
        return { candidates: seedCandidates, candidateProviders: seedProviders, provider: 'gemini+openai' }
      },
      async embed(queries) {
        return queries.map((q) => vecByCandidate[q]!)
      },
      async probe() {
        return { citationState: 'not-cited', citedDomains: [], answerMentioned: false, rawResponse: {} }
      },
      async classifyDomains() {
        return {}
      },
    }

    const result = await executeDiscovery({
      db, runId, sessionId,
      project: { id: projectId, name: 'harbor-iq', canonicalDomains: ['harbor-iq.test'], competitorDomains: [] },
      icpDescription: 'roof coatings',
      seedProviders: ['gemini', 'openai'],
      // wide threshold so the bridges WOULD chain the two primary intents if pooled
      dedupThreshold: 0.9,
      maxProbes: 100,
      deps,
    })

    // The two primary intents survive (floor = 2); the dense openai bridges are
    // dropped as redundant rather than collapsing the primaries.
    expect(result.seedCount).toBe(2)
  })
})
