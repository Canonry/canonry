import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  assertFieldPaths,
  assertPageFieldPaths,
  FieldSelectionError,
  LIST_COMPLETENESS_KEYS,
  parseFieldSelection,
  pickFields,
  type FieldPath,
} from '../src/field-selection.js'

/** A cursor-paged envelope as list reads return it: rows plus the fields that say more exist. */
const page = {
  project: 'demo',
  rows: [
    { query: 'emergency dentist near me', mentioned: 3, checked: 4, providers: [{ provider: 'openai', mentioned: true }] },
    { query: 'teeth whitening cost', mentioned: 0, checked: 4, providers: [{ provider: 'gemini', mentioned: false }], note: 'no answer text' },
  ],
  total: 120,
  nextCursor: 'opaque-next',
  truncated: false,
}

function select(value: unknown, spec: string, keep?: readonly string[]): unknown {
  const paths = parseFieldSelection(spec)
  assertFieldPaths(value, paths)
  return pickFields(value, paths, { keep })
}

describe('parseFieldSelection', () => {
  it('splits commas and dots, trims spaces, and skips blank entries', () => {
    expect(parseFieldSelection(' id, rows.query ,, status ')).toEqual([['id'], ['rows', 'query'], ['status']])
  })

  it.each(['a..b', '.a', 'rows.', 'rows. .query'])('refuses %j, whose path has an empty segment', spec => {
    let error: unknown
    try {
      parseFieldSelection(spec)
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(FieldSelectionError)
    expect(error).toMatchObject({ field: spec, message: expect.stringContaining('Join field names with dots') })
  })

  it.each(['', ' , '])('refuses %j, which names no field', spec => {
    expect(() => parseFieldSelection(spec)).toThrow('No field named')
  })
})

describe('pickFields', () => {
  it('keeps only the selected keys of an object, in the order asked', () => {
    const selected = select({ id: 'r1', status: 'completed', kind: 'answer-visibility' }, 'status,id')
    expect(selected).toEqual({ status: 'completed', id: 'r1' })
    expect(Object.keys(selected as object)).toEqual(['status', 'id'])
  })

  it('applies a path to every element of a top-level list', () => {
    const runs = [{ id: 'r1', status: 'completed', createdAt: '2026-11-30' }, { id: 'r2', status: 'failed', createdAt: '2026-12-01' }]
    expect(select(runs, 'id,status')).toEqual([{ id: 'r1', status: 'completed' }, { id: 'r2', status: 'failed' }])
  })

  it('opens lists inside an envelope, at any depth', () => {
    expect(select(page, 'rows.query,rows.providers.provider')).toEqual({
      rows: [
        { query: 'emergency dentist near me', providers: [{ provider: 'openai' }] },
        { query: 'teeth whitening cost', providers: [{ provider: 'gemini' }] },
      ],
    })
  })

  it('keeps the whole value when a path ends on it, and a shorter path wins over a longer one', () => {
    expect(select(page, 'rows.providers')).toEqual({ rows: page.rows.map(row => ({ providers: row.providers })) })
    expect(select(page, 'rows.query,rows')).toEqual({ rows: page.rows })
    expect(select(page, 'rows,rows.query')).toEqual({ rows: page.rows })
  })

  it('leaves a key out of the rows that lack it instead of inventing a value', () => {
    expect(select(page, 'rows.note')).toEqual({ rows: [{}, { note: 'no answer text' }] })
  })

  it('keeps null and other non-object values a path runs into', () => {
    const value = { owner: null, rows: [{ meta: null }, { meta: { by: 'api' } }] }
    expect(select(value, 'owner.name,rows.meta.by')).toEqual({ owner: null, rows: [{ meta: null }, { meta: { by: 'api' } }] })
  })

  it('keeps the list-completeness keys of the top level and of every object that holds a selected list', () => {
    const nested = { summary: { total: 9, rows: [] }, total: 120, nextCursor: null }
    expect(select(page, 'rows.query', LIST_COMPLETENESS_KEYS)).toEqual({
      rows: [{ query: 'emergency dentist near me' }, { query: 'teeth whitening cost' }],
      total: 120,
      truncated: false,
      nextCursor: 'opaque-next',
    })
    // A null cursor is a fact (no next page) and survives; a key the envelope lacks is not invented.
    expect(select(nested, 'summary.rows', LIST_COMPLETENESS_KEYS)).toEqual({ summary: { rows: [], total: 9 }, total: 120, nextCursor: null })
  })

  it('keeps the cursor of a page nested inside the document, as Advanced property evidence nests it', () => {
    const evidence = {
      property: { key: 'harbor-view', label: 'Harbor View' },
      evidence: {
        items: [{ url: 'https://example.com/a', cited: true }, { url: 'https://example.com/b', cited: false }],
        nextCursor: 'page-2',
        totalEstimate: 140,
      },
    }
    expect(select(evidence, 'evidence.items.url', LIST_COMPLETENESS_KEYS)).toEqual({
      evidence: { items: [{ url: 'https://example.com/a' }, { url: 'https://example.com/b' }], nextCursor: 'page-2', totalEstimate: 140 },
    })
    // A page nested in every row of a list keeps its own cursor too.
    const rows = { properties: [{ key: 'a', evidence: { items: [{ url: 'u1' }], nextCursor: 'a-2' } }, { key: 'b', evidence: { items: [], nextCursor: null } }] }
    expect(select(rows, 'properties.evidence.items.url', LIST_COMPLETENESS_KEYS)).toEqual({
      properties: [{ evidence: { items: [{ url: 'u1' }], nextCursor: 'a-2' } }, { evidence: { items: [], nextCursor: null } }],
    })
  })

  it('keeps a page record that sits beside the list it pages', () => {
    const events = {
      eventRows: { total: 812, returned: 2, truncated: true, nextCursor: 'hour-9' },
      events: [{ path: '/a', hits: 3 }, { path: '/b', hits: 1 }],
      totals: { hits: 4, bots: 2 },
    }
    expect(select(events, 'events.path', LIST_COMPLETENESS_KEYS)).toEqual({
      events: [{ path: '/a' }, { path: '/b' }],
      eventRows: { total: 812, returned: 2, truncated: true, nextCursor: 'hour-9' },
    })
    // An object that holds a list or a nested object is data, not a page record.
    const notRecords = { rows: [{ id: 1 }], other: { nextCursor: 'x', rows: [] }, deep: { nextCursor: 'x', meta: { a: 1 } } }
    expect(select(notRecords, 'rows.id', LIST_COMPLETENESS_KEYS)).toEqual({ rows: [{ id: 1 }] })
  })

  it('adds no page context to an object that holds no selected list, or when nothing asks for it', () => {
    const summary = { summary: { total: 9, label: 'nine' }, rows: [{ id: 1, total: 4 }] }
    expect(select(summary, 'summary.label', LIST_COMPLETENESS_KEYS)).toEqual({ summary: { label: 'nine' } })
    // Rows themselves hold no selected list, so a row's own total is data and stays out.
    expect(select(summary, 'rows.id', LIST_COMPLETENESS_KEYS)).toEqual({ rows: [{ id: 1 }] })
    // Without keep (JSONL rows), only the selected fields come back, at every level.
    expect(select({ evidence: { items: [{ url: 'u' }], nextCursor: 'n' } }, 'evidence.items.url')).toEqual({ evidence: { items: [{ url: 'u' }] } })
    // A top-level-only keep key such as a JSONL header's kind is not kept on nested objects.
    expect(select({ kind: 'header', group: { kind: 'data', items: [{ id: 1 }], total: 1 } }, 'group.items.id', ['kind', ...LIST_COMPLETENESS_KEYS]))
      .toEqual({ group: { items: [{ id: 1 }], total: 1 }, kind: 'header' })
  })

  it('never changes a selected value', () => {
    const paths: FieldPath[] = [['project'], ['rows', 'checked'], ['rows', 'providers', 'mentioned'], ['total']]
    const picked = pickFields(page, paths) as typeof page
    expect(picked.project).toBe(page.project)
    expect(picked.total).toBe(page.total)
    expect(picked.rows.map(row => row.checked)).toEqual(page.rows.map(row => row.checked))
    expect(picked.rows.map(row => row.providers.map(p => p.mentioned))).toEqual([[true], [false]])
    // The input is not mutated.
    expect(page.rows[0]).toHaveProperty('mentioned', 3)
  })

  it('keeps a "__proto__" key as data instead of setting a prototype', () => {
    const value = JSON.parse('{"__proto__":{"polluted":true},"a":1}') as unknown
    const picked = select(value, '__proto__') as Record<string, unknown>
    expect(Object.getPrototypeOf(picked)).toBe(Object.prototype)
    expect(JSON.stringify(picked)).toBe('{"__proto__":{"polluted":true}}')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('assertFieldPaths', () => {
  it('names an unknown top-level field and lists the fields that exist', () => {
    let error: unknown
    try {
      assertFieldPaths(page, parseFieldSelection('rows.query,totl'))
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(FieldSelectionError)
    expect(error).toMatchObject({
      field: 'totl',
      available: ['nextCursor', 'project', 'rows', 'total', 'truncated'],
      message: 'Unknown field "totl". Fields: nextCursor, project, rows, total, truncated',
    })
  })

  it('names an unknown nested field with the fields of every row at that level', () => {
    expect(() => assertFieldPaths(page, parseFieldSelection('rows.qury'))).toThrow(
      'Unknown field "rows.qury". Fields under rows: checked, mentioned, note, providers, query',
    )
  })

  it('accepts a field that only some rows carry', () => {
    expect(() => assertFieldPaths(page, parseFieldSelection('rows.note'))).not.toThrow()
  })

  it('cannot check a level with no object in it, so the path passes', () => {
    expect(() => assertFieldPaths({ rows: [] }, parseFieldSelection('rows.query'))).not.toThrow()
    expect(() => assertFieldPaths([], parseFieldSelection('id'))).not.toThrow()
    expect(() => assertFieldPaths({ owner: null }, parseFieldSelection('owner.name'))).not.toThrow()
  })

  it('still refuses the first segment when the document is an object', () => {
    expect(() => assertFieldPaths({ rows: [] }, parseFieldSelection('row.query'))).toThrow('Unknown field "row". Fields: rows')
  })

})

describe('a key whose value is undefined, which never prints', () => {
  // A command that spreads an unset option, `{ window: opts.window, ...row }`,
  // holds the key with no value; JSON.stringify drops it.
  const rows = [{ project: 'demo', window: undefined, startDate: undefined, sessions: 12 }]

  it('is not a field: selecting it is refused, and the fields listed are the ones that print', () => {
    let error: unknown
    try {
      assertFieldPaths(rows, parseFieldSelection('window'))
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(FieldSelectionError)
    expect(error).toMatchObject({ field: 'window', available: ['project', 'sessions'], message: 'Unknown field "window". Fields: project, sessions' })
    expect(() => assertFieldPaths(rows, parseFieldSelection('sesions'))).toThrow('Unknown field "sesions". Fields: project, sessions')
  })

  it('counts on a JSONL header only when it has a value', () => {
    const header = { kind: 'ga-header', window: undefined, total: 1 }
    expect(() => assertPageFieldPaths(header, rows, parseFieldSelection('window'))).toThrow('Unknown field "window". Fields: kind, project, sessions, total')
  })

  it('is never picked or kept as page context', () => {
    const envelope = { rows: [{ id: 'a', note: undefined }], total: undefined, nextCursor: 'next' }
    const picked = pickFields(envelope, parseFieldSelection('rows.id,rows.note'), { keep: LIST_COMPLETENESS_KEYS })
    expect(picked).toStrictEqual({ rows: [{ id: 'a' }], nextCursor: 'next' })
  })
})

describe('paths into values that have no fields', () => {
  it('refuses a path that runs into a string, a number or a boolean', () => {
    const runs = [{ id: 'run-1', attempts: 2, done: true }, { id: 'run-2', attempts: 1, done: false }]
    expect(() => assertFieldPaths(runs, parseFieldSelection('id.typo'))).toThrow('Unknown field "id.typo": id is a string, which has no fields')
    expect(() => assertFieldPaths(runs, parseFieldSelection('attempts.count'))).toThrow('attempts is a number')
    expect(() => assertFieldPaths(runs, parseFieldSelection('done.at'))).toThrow('done is a boolean')
    expect(() => assertFieldPaths({ tags: ['a', 'b'] }, parseFieldSelection('tags.name'))).toThrow('tags is a string')
    expect(() => assertFieldPaths('completed', parseFieldSelection('status'))).toThrow('Unknown field "status": this output is a string, which has no fields')
  })

  it('still accepts what it cannot see: an empty list, null, or a level where some rows hold an object', () => {
    expect(() => assertFieldPaths({ owner: null, rows: [] }, parseFieldSelection('owner.name,rows.query'))).not.toThrow()
    expect(() => assertFieldPaths({ rows: [{ meta: 'none' }, { meta: { by: 'api' } }] }, parseFieldSelection('rows.meta.by'))).not.toThrow()
  })
})

describe('paging fields a trimmed envelope keeps', () => {
  it('keeps a post list’s token and estimates alongside the projected rows', () => {
    const envelope = { posts: [{ name: 'post-1', summary: 'Open late' }], nextPageToken: 'next', totalEstimate: 12, returned: 1 }
    expect(select(envelope, 'posts.name', LIST_COMPLETENESS_KEYS)).toEqual({
      posts: [{ name: 'post-1' }], nextPageToken: 'next', totalEstimate: 12, returned: 1,
    })
  })

  // Each shape is a real DTO's, cut to the list and the fields that say how
  // much of it came back. Selecting a field of the list keeps them all.
  it.each([
    ['a sentiment job and its attempt page', 'attempts.id', {
      id: 'job-1', state: 'running', attempts: [{ id: 'a1', errorCode: null }], attemptCount: 120, nextAttemptCursor: 'older',
    }, { attempts: [{ id: 'a1' }], attemptCount: 120, nextAttemptCursor: 'older' }],
    ['an SEO run and its cut results', 'results.keyword', {
      id: 'run-1', results: [{ keyword: 'dentist', volume: 10 }], resultsTruncated: true,
    }, { results: [{ keyword: 'dentist' }], resultsTruncated: true }],
    ['a portfolio summary and its cut markets', 'markets.label', {
      markets: [{ label: 'Detroit', mentionRate: 0.4 }], totalMarkets: 48, marketsTruncated: true, totalProperties: 300, truncated: true, nextCursor: 'm2',
    }, { markets: [{ label: 'Detroit' }], totalMarkets: 48, marketsTruncated: true, totalProperties: 300, truncated: true, nextCursor: 'm2' }],
    ['a ranked source list cut to its limit', 'entries.domain', {
      totalCitedSlots: 90, domainTotal: 30, entries: [{ domain: 'example.com', count: 12 }], truncatedDomainCount: 29, truncatedCitedSlots: 78,
    }, { entries: [{ domain: 'example.com' }], domainTotal: 30, truncatedDomainCount: 29, truncatedCitedSlots: 78 }],
    ['an offset-paged journey list', 'visitors.visitorId', {
      project: 'demo', totalVisitors: 412, limit: 50, offset: 100, visitors: [{ visitorId: 'v1', visitCount: 3 }],
    }, { visitors: [{ visitorId: 'v1' }], totalVisitors: 412, offset: 100 }],
    ['an agent journey and its events', 'events.path', {
      journey: { id: 'j1' }, totalEvents: 900, limit: 100, offset: 0, events: [{ path: '/pricing', status: 200 }],
    }, { events: [{ path: '/pricing' }], totalEvents: 900, offset: 0 }],
    ['a sampled link graph', 'nodes.url', {
      totalNodes: 20000, totalEdges: 500000, totalTemplateEdges: 400000, nodes: [{ url: 'https://example.com/', depth: 0 }], omittedNodes: 19999, omittedEdges: 500000, sampled: true,
    }, { nodes: [{ url: 'https://example.com/' }], totalNodes: 20000, totalEdges: 500000, omittedNodes: 19999, omittedEdges: 500000, sampled: true }],
  ])('keeps the page context of %s', (_name, spec, value, expected) => {
    expect(select(value, spec, LIST_COMPLETENESS_KEYS)).toEqual(expected)
  })

  it('keeps a nested row\'s named totals beside the list it cuts', () => {
    const competitors = { competitors: [{ name: 'Rival', providers: ['openai'], providerTotal: 4, providersTruncated: true, questions: ['q1'], questionTotal: 9, questionsTruncated: true }], total: 1, truncated: false }
    expect(select(competitors, 'competitors.providers', LIST_COMPLETENESS_KEYS)).toEqual({
      competitors: [{ providers: ['openai'], providerTotal: 4, providersTruncated: true, questionTotal: 9, questionsTruncated: true }],
      total: 1,
      truncated: false,
    })
  })

  it('keeps a page record that points at the next attempts', () => {
    const value = { attempts: [{ id: 'a1', usage: 3 }], attemptPage: { returned: 1, nextAttemptCursor: 'older' } }
    expect(select(value, 'attempts.id', LIST_COMPLETENESS_KEYS)).toEqual({ attempts: [{ id: 'a1' }], attemptPage: { returned: 1, nextAttemptCursor: 'older' } })
  })
})

// Every key in this package's DTOs that reads like page context: a total, a
// cut flag, an omitted count, a cursor or an offset. Each is kept by
// LIST_COMPLETENESS_KEYS or named here as something else, with why, so a new
// DTO cannot add a paging field that --fields drops.
const NOT_PAGE_CONTEXT: Readonly<Record<string, string>> = {
  answerTotal: 'a denominator: answers whose sources were checked',
  citedTotal: 'a cited count in a metric row',
  dedupPairsTotal: 'a discovery dedup statistic',
  messageTruncated: 'a clipped message string, not a list',
  pairsTotal: 'an embeddings statistic',
  rawTruncated: 'a clipped raw provider body, not a list',
  secondaryCategoryTotal: 'a profile completeness count',
  shareOfCompetitiveTotal: 'a share, in percent',
  siteTotal: 'the web analytics denominator for AI share',
  snapshotsTotal: 'the mention share denominator',
  totalAiReferralSessions: 'a traffic metric',
  totalChecks: 'an agent evaluation score',
  totalChildUrlCount: 'a per-URL count on a Bing row',
  totalCitedSlots: 'citation volume over the whole scope; truncatedCitedSlots says what a cut left out',
  totalComparisons: 'a snapshot summary count',
  totalContentEdges: 'a split of totalEdges by link kind',
  totalCount: 'a run or overview metric',
  totalDays: 'the number of days stored by a web analytics sync',
  totalDirectSessions: 'a traffic metric',
  totalDiscovered: 'equals the location list, which is never cut',
  totalEstimatedTraffic: 'a ranked-keyword page metric: the estimated traffic of its keywords, summed',
  totalHosts: 'a backlink summary metric',
  totalLinkingDomains: 'a backlink summary metric',
  totalMentions: 'the mention share denominator across the project and all detected competitors',
  totalOrganicSessions: 'a traffic metric',
  totalPaidSessions: 'a traffic metric',
  totalPairs: 'the health denominator: query and provider pairs',
  totalProviders: 'a count in a summary row',
  totalQueries: 'a count of tracked queries',
  totalRuns: 'a count of runs',
  totalSearchCount: 'how many searches the saved update measured, beside how many the monthly chart sums',
  totalSelected: 'how many locations are selected',
  totalSessions: 'a traffic metric',
  totalTemplateEdges: 'a split of totalEdges by link kind',
  totalUsers: 'a traffic metric',
}

const PAGE_CONTEXT_NAME = /^total$|^total[A-Z]|Total$|^next\w*(?:Cursor|Offset|PageToken)$|[Tt]runcated|[Oo]mitted|Capped$|^offset$|^returned$|^sampled$|^has(?:More|Next)/
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src')

/** Every object key written in this package's source: `name:` and `name?:`, in schemas, types and literals. */
function keysInSource(): Set<string> {
  const keys = new Set<string>()
  for (const file of fs.readdirSync(SRC).filter(name => name.endsWith('.ts'))) {
    for (const match of fs.readFileSync(path.join(SRC, file), 'utf-8').matchAll(/\b([a-z_$][\w$]*)\??\s*:/gi)) keys.add(match[1]!)
  }
  return keys
}

describe('the keys LIST_COMPLETENESS_KEYS keeps', () => {
  const keys = keysInSource()

  it('names every DTO key that reads like page context, kept or explained', () => {
    const unclassified = [...keys].filter(key => PAGE_CONTEXT_NAME.test(key) && !LIST_COMPLETENESS_KEYS.includes(key) && !(key in NOT_PAGE_CONTEXT)).sort()
    expect(unclassified).toEqual([])
  })

  it('lists only keys some DTO has, once each', () => {
    expect(LIST_COMPLETENESS_KEYS.filter(key => !keys.has(key))).toEqual([])
    expect(Object.keys(NOT_PAGE_CONTEXT).filter(key => !keys.has(key))).toEqual([])
    expect(new Set(LIST_COMPLETENESS_KEYS).size).toBe(LIST_COMPLETENESS_KEYS.length)
    expect(Object.keys(NOT_PAGE_CONTEXT).filter(key => LIST_COMPLETENESS_KEYS.includes(key))).toEqual([])
  })
})

describe('assertPageFieldPaths', () => {
  const header = { kind: 'crawl-pages-header', runId: 'run-9', inventorySummary: { pages: 2 }, total: 2, nextCursor: null }
  const rows = [{ url: 'https://example.com/', score: 91 }, { url: 'https://example.com/about', score: 74 }]

  it('accepts a field the header has and a field a row has', () => {
    expect(() => assertPageFieldPaths(header, rows, parseFieldSelection('inventorySummary,url'))).not.toThrow()
  })

  it('refuses a field neither has, listing the fields of both', () => {
    expect(() => assertPageFieldPaths(header, rows, parseFieldSelection('scroe'))).toThrow('Unknown field "scroe". Fields: inventorySummary, kind, nextCursor, runId, score, total, url')
  })

  it('with no rows, checks only what the header has and lets a row field pass unseen', () => {
    expect(() => assertPageFieldPaths(header, [], parseFieldSelection('url'))).not.toThrow()
    expect(() => assertPageFieldPaths(header, [], parseFieldSelection('inventorySummary.typo'))).toThrow('Unknown field "inventorySummary.typo"')
  })
})
