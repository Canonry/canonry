import { describe, it, expect, vi } from 'vitest'
import type { CitationVisibilityResponse } from '@canonry/canonry-contracts'
import crypto from 'node:crypto'
import {
  type DatabaseClient,
  projects,
  queries,
  competitors,
  runs,
  querySnapshots,
} from '@canonry/canonry-db'

import { startServer } from './helpers/cli-server.js'
import { ApiClient } from '../src/client.js'
import { showCitationVisibility } from '../src/commands/citations.js'

function seedProject(db: DatabaseClient): { projectId: string; runId: string } {
  const projectId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: projectId,
    name: 'example',
    displayName: 'Example',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    providers: ['gemini', 'claude'],
    createdAt: now,
    updatedAt: now,
  }).run()

  db.insert(competitors).values({
    id: crypto.randomUUID(),
    projectId,
    domain: 'rival.com',
    createdAt: now,
  }).run()

  const qA = crypto.randomUUID()
  const qB = crypto.randomUUID()
  db.insert(queries).values({ id: qA, projectId, query: 'query A', createdAt: now }).run()
  db.insert(queries).values({ id: qB, projectId, query: 'query B', createdAt: now }).run()

  const runId = crypto.randomUUID()
  db.insert(runs).values({
    id: runId,
    projectId,
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'manual',
    createdAt: now,
  }).run()

  db.insert(querySnapshots).values({
    id: crypto.randomUUID(), runId, queryId: qA, provider: 'gemini',
    citationState: 'cited', citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
  }).run()
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(), runId, queryId: qA, provider: 'claude',
    citationState: 'not-cited', citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
  }).run()
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(), runId, queryId: qB, provider: 'gemini',
    citationState: 'not-cited', citedDomains: ['rival.com'], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
  }).run()
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(), runId, queryId: qB, provider: 'claude',
    citationState: 'not-cited', citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
  }).run()

  return { projectId, runId }
}

describe('citation visibility CLI + parity', () => {
  let client: ApiClient
  let db: DatabaseClient

  startServer(context => {
    client = context.client
    db = context.db
    seedProject(db)
  }, { providers: { gemini: { apiKey: 'test-key' } } })

  function captureStdout(fn: () => Promise<void>): Promise<string> {
    const logs: string[] = []
    const orig = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    return fn().finally(() => {
      console.log = orig
    }).then(() => logs.join('\n'))
  }

  it('human output includes both headlines, cross-tab buckets, and the per-query table', async () => {
    const out = await captureStdout(() => showCitationVisibility('example', {}))
    expect(out).toContain('AEO visibility (citations + mentions)')
    expect(out).toContain('Cited in sources:')
    expect(out).toContain('Mentioned in answers:')
    expect(out).toContain('cited + mentioned:')
    expect(out).toContain('cited only:')
    expect(out).toContain('mentioned only:')
    expect(out).toContain('invisible:')
    expect(out).toContain('query A')
    expect(out).toContain('query B')
    expect(out).toContain('Per-query coverage')
    expect(out).toContain('Competitor gaps')
    expect(out).toContain('rival.com')
  })

  it('prints an engine without sources as not measured and keeps it out of the cited base', async () => {
    // Local answers query A (naming the project) and is the only engine on query C.
    const project = db.select().from(projects).get()!
    db.update(projects).set({ providers: ['gemini', 'claude', 'local'] }).run()
    const runId = db.select().from(runs).get()!.id
    const queryA = db.select().from(queries).all().find(row => row.query === 'query A')!
    const queryC = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(queries).values({ id: queryC, projectId: project.id, query: 'query C', createdAt: now }).run()
    for (const queryId of [queryA.id, queryC]) {
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(), runId, queryId, provider: 'local', citationState: 'not-measured', retrievalStatus: 'not-applicable',
        answerMentioned: true, citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], createdAt: now,
      }).run()
    }

    const out = await captureStdout(() => showCitationVisibility('example', {}))
    // Gemini cites query A; Local's citations were never measured.
    expect(out).toContain('Cited in sources:     1/2 engines (1 not measured: no sources)')
    expect(out).toContain('Mentioned in answers: 1/3 engines')
    expect(out).toContain('citation not measured (no sources): 1')
    expect(out).toContain('·=not measured')
    const row = (query: string) => out.split('\n').find(line => line.startsWith(query))!
    // Columns: claude, gemini, local, then Cite and Ment.
    expect(row('query A').split(/\s{2,}/).slice(1)).toEqual(['cm', 'Cm', '·M', '1/2', '1/3'])
    expect(row('query C').split(/\s{2,}/).slice(1)).toEqual(['–', '–', '·M', '·', '1/1'])
  })

  it('reads every engine as checked from a server that predates the not-measured counts', async () => {
    // An older server sends none of the not-measured counts: it counted every engine as checked.
    const { summary: { providersCitationNotMeasured: _engines, queriesCitationNotMeasured: _queries, ...summary }, byQuery, ...rest } = await client.getCitationVisibility('example')
    const older = { ...rest, summary, byQuery: byQuery.map(({ citationNotMeasured: _answers, ...row }) => row) } as CitationVisibilityResponse
    const read = vi.spyOn(ApiClient.prototype, 'getCitationVisibility').mockResolvedValue(older)
    try {
      const out = await captureStdout(() => showCitationVisibility('example', {}))
      expect(out.split('\n')).toContain('Cited in sources:     1/2 engines')
      expect(out).not.toContain('citation not measured (no sources)')
      const row = (query: string) => out.split('\n').find(line => line.startsWith(query))!
      // Columns: claude, gemini, then Cite and Ment.
      expect(row('query A').split(/\s{2,}/).slice(1)).toEqual(['cm', 'Cm', '1/2', '0/2'])
      expect(row('query B').split(/\s{2,}/).slice(1)).toEqual(['cm', 'cm', '0/2', '0/2'])
      expect(out).not.toContain('NaN')
    } finally {
      read.mockRestore()
    }
  })

  it.each(['ready', 'no-queries', 'no-runs-yet'])('preserves the %s API response in JSON and JSONL', async state => {
    if (state === 'no-queries') db.delete(queries).run()
    if (state === 'no-runs-yet') db.delete(querySnapshots).run()
    const response = await client.getCitationVisibility('example')
    if (state === 'ready') {
      expect(response).toMatchObject({ status: 'ready', summary: { providersConfigured: 2 } })
      expect(response.byQuery).toHaveLength(2)
      expect(response.competitorGaps).toHaveLength(1)
    } else {
      expect(response).toMatchObject({ status: 'no-data', reason: state })
    }
    for (const format of ['json', 'jsonl']) {
      const output = await captureStdout(() => showCitationVisibility('example', { format }))
      expect(JSON.parse(output), format).toEqual(response)
    }
  })
})
