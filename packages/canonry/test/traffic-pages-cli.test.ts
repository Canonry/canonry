import { mockApiClient } from './helpers/mock-api-client.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrafficPageEntry, TrafficPagesResponse } from '@canonry/canonry-contracts'
import { CliError } from '../src/cli-error.js'
import { invokeCli } from './cli-test-utils.js'

const mockTrafficPages = vi.fn()

mockApiClient(() => ({ trafficPages: mockTrafficPages }))

const { trafficPages } = await import('../src/commands/traffic.js')

const noHops = { aiCrawler: 0, searchEngineCrawler: 0, aiUserFetch: 0, aiReferral: 0 }

function page(path: string, figures: Partial<TrafficPageEntry>): TrafficPageEntry {
  return {
    path, pathClass: 'content',
    aiCrawlerHits: 0, aiCrawlerVerifiedHits: 0, searchEngineCrawlerHits: 0, aiUserFetchHits: 0,
    aiReferralArrivals: 0, aiReferralOrganicArrivals: 0, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
    redirectHops: noHops, citedAnswers: { nonBrand: 0, branded: 0, unclassified: 0 }, citedHosts: [],
    ...figures,
  }
}

const response: TrafficPagesResponse = {
  window: { since: '2026-10-01T00:00:00.000Z', until: '2026-10-08T00:00:00.000Z' },
  filters: { sourceId: null, domain: null, path: null, pathClasses: [], sort: 'cited', engine: null },
  scope: { mode: 'simple', planRevision: null, queryClassBasis: 'brand-names', unavailableDimensions: [], engine: null },
  traffic: {
    aiCrawlerHits: 20, aiCrawlerVerifiedHits: 17, searchEngineCrawlerHits: 8, aiUserFetchHits: 4,
    aiReferralArrivals: 9, aiReferralOrganicArrivals: 6, aiReferralPaidArrivals: 3, aiReferralUnknownArrivals: 0,
    redirectHops: { aiCrawler: 2, searchEngineCrawler: 1, aiUserFetch: 1, aiReferral: 2 },
    coverageStart: '2026-10-03T00:00:00.000Z', recordedThrough: '2026-10-07T00:00:00.000Z',
    allSourcesRecordedThrough: '2026-10-07T00:00:00.000Z', sourcesNeverSynced: 0, partialFrom: '2026-10-07T00:00:00.000Z',
    aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: null,
  },
  citations: {
    latestRun: { id: 'run_2', createdAt: '2026-10-06T12:00:00.000Z' }, runCount: 2, sweepsWithPages: 2,
    answers: { nonBrand: 3, branded: 2, unclassified: 1 }, answersPagesNotCaptured: 1, answersPagesIncomplete: 0,
    answersInBothClasses: 0, citedHosts: ['acme.dev', 'acme.example'],
  },
  total: 3,
  returned: 2,
  truncated: true,
  nextCursor: 'eyJ2IjoxfQ',
  pagingUntil: null,
  pages: [
    page('/pricing', {
      aiCrawlerHits: 18, aiCrawlerVerifiedHits: 15, searchEngineCrawlerHits: 8, aiUserFetchHits: 4,
      aiReferralArrivals: 9, aiReferralOrganicArrivals: 6, aiReferralPaidArrivals: 3, aiReferralUnknownArrivals: 0,
      redirectHops: { aiCrawler: 2, searchEngineCrawler: 1, aiUserFetch: 1, aiReferral: 2 },
      citedAnswers: { nonBrand: 1, branded: 2, unclassified: 1 }, citedHosts: ['acme.example'],
    }),
    page('/blog/:id/launch', { aiCrawlerHits: 2, aiCrawlerVerifiedHits: 2, citedAnswers: { nonBrand: 1, branded: 0, unclassified: 0 }, citedHosts: ['acme.dev'] }),
  ],
}

function captureStdout(fn: () => Promise<void>): { run: Promise<void>; lines: () => string[] } {
  let buf = ''
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    buf += String(chunk)
    return true
  })
  const run = fn().finally(() => spy.mockRestore())
  return { run, lines: () => buf.split('\n').filter(Boolean) }
}

async function captureConsole(fn: () => Promise<void>): Promise<{ out: string[]; err: string[] }> {
  const out: string[] = []
  const err: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { out.push(args.join(' ')) })
  const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => { err.push(args.join(' ')) })
  try {
    await fn()
  } finally {
    log.mockRestore()
    error.mockRestore()
  }
  return { out, err }
}

/** A table row's cells, without its padding. */
function row(lines: string[], path: string): string[] | undefined {
  return lines.find((line) => line.trimStart().startsWith(`${path} `))?.trim().split(/\s+/)
}

describe('canonry traffic pages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('passes every filter to the API, with --source as sourceId', async () => {
    mockTrafficPages.mockResolvedValue(response)
    await captureConsole(() => trafficPages('demo', {
      since: '2026-10-01', until: '2026-10-08', source: 'src_1', domain: 'acme.dev', path: '/blog', pathClass: 'content,asset',
      sort: 'arrivals', engine: 'perplexity', limit: 50, cursor: 'next', format: 'json',
    }))
    expect(mockTrafficPages).toHaveBeenCalledWith('demo', {
      since: '2026-10-01', until: '2026-10-08', sourceId: 'src_1', domain: 'acme.dev', path: '/blog', pathClass: 'content,asset',
      sort: 'arrivals', engine: 'perplexity', limit: 50, cursor: 'next',
    })
  })

  it('format=json prints the API response unchanged', async () => {
    mockTrafficPages.mockResolvedValue(response)
    const { out } = await captureConsole(() => trafficPages('demo', { format: 'json' }))
    expect(JSON.parse(out.join('\n'))).toEqual(response)
  })

  it('format=jsonl prints a header with the totals, then one record per page with its project and window', async () => {
    mockTrafficPages.mockResolvedValue(response)
    let err: string[] = []
    const cap = captureStdout(async () => { err = (await captureConsole(() => trafficPages('demo', { format: 'jsonl' }))).err })
    await cap.run
    const [header, ...records] = cap.lines().map((line) => JSON.parse(line))
    const { pages, ...envelope } = response
    expect(header).toEqual({ kind: 'traffic-pages-header', project: 'demo', ...envelope })
    // The window as `traffic events` stamps it: its end is exclusive, so it is not named
    // `until`, which as a flag reads through the end of its hour.
    expect(records).toEqual(pages.map((entry) => ({
      kind: 'traffic-page', project: 'demo', windowStart: '2026-10-01T00:00:00.000Z', windowEnd: '2026-10-08T00:00:00.000Z', ...entry,
    })))
    // The paging hint goes to stderr, so stdout stays one JSON value per line.
    expect(err).toEqual(['Showing 2 of 3 pages. Next page: --cursor eyJ2IjoxfQ'])
  })

  it('format=text shows the totals, the coverage, the cited split and one row per page', async () => {
    mockTrafficPages.mockResolvedValue(response)
    const { out } = await captureConsole(() => trafficPages('demo', {}))
    expect(out[0]).toBe('AI traffic and cited answers per page for "demo"  2026-10-01T00:00:00.000Z  →  2026-10-08T00:00:00.000Z')
    expect(out).toContain('  AI crawler hits:              20  (17 verified)')
    expect(out).toContain('  Search-engine crawler hits:   8  (Googlebot, Bingbot, ...; not AI crawling)')
    expect(out).toContain('  AI user fetches:              4')
    expect(out).toContain('  AI referral arrivals:         9  (organic 6 · paid 3)')
    expect(out).toContain('  Redirect hops, counted apart: AI crawler 2 · search engines 1 · user fetches 1 · referrals 2')
    expect(out).toContain('  Traffic recording began 2026-10-03T00:00:00.000Z; earlier hours read 0 because nothing was recording.')
    expect(out).toContain('  Sources were read through 2026-10-07T00:00:00.000Z; from 2026-10-07T00:00:00.000Z the figures can miss traffic not read yet, so a 0 there is not measured.')
    expect(out).toContain('  Cited answers: 2 sweeps in window, latest 2026-10-06T12:00:00.000Z; answers with captured pages: non-brand 3 · branded 2 · unclassified 1')
    expect(out).toContain('    Left out: 1 answer stored before page capture, whose pages are unknown')
    expect(out).toContain('    Rows join pages of several own sites: acme.dev, acme.example')
    expect(row(out, 'PATH')).toEqual([
      'PATH', 'CLASS', 'AI', 'CRAWL', 'SEARCH', 'USER', 'FETCH', 'ORGANIC', 'ARRIVALS', 'PAID', 'ARRIVALS',
      'CITED', 'NON-BRAND', 'CITED', 'BRANDED', 'CITED', 'UNCLASSIFIED',
    ])
    expect(row(out, '/pricing')).toEqual(['/pricing', 'content', '18', '8', '4', '6', '3', '1', '2', '1'])
    expect(row(out, '/blog/:id/launch')).toEqual(['/blog/:id/launch', 'content', '2', '0', '0', '0', '0', '1', '0', '0'])
    expect(out.at(-1)).toBe('  Showing 2 of 3 pages. Next page: --cursor eyJ2IjoxfQ')
  })

  it('format=text warns when a source stopped syncing before the others, and only then', async () => {
    mockTrafficPages.mockResolvedValue({
      ...response,
      traffic: { ...response.traffic, allSourcesRecordedThrough: '2026-10-04T13:20:00.000Z', partialFrom: '2026-10-04T13:00:00.000Z' },
    } satisfies TrafficPagesResponse)
    const { out } = await captureConsole(() => trafficPages('demo', {}))
    expect(out).toContain('  Sources were read through 2026-10-07T00:00:00.000Z; from 2026-10-04T13:00:00.000Z the figures can miss traffic not read yet, so a 0 there is not measured.')
    expect(out).toContain('  Warning: a source was read only through 2026-10-04T13:20:00.000Z: after it the figures can miss its traffic.')

    // Every source read as far as the newest one: no warning beside the note above.
    mockTrafficPages.mockResolvedValue(response)
    expect((await captureConsole(() => trafficPages('demo', {}))).out.some((line) => line.includes('Warning:'))).toBe(false)

    // A window that ends before that source stopped was read by every source;
    // one whose last hour holds the stop was not.
    const endingAt = (until: string, partialFrom: string | null) => ({
      ...response,
      window: { since: '2026-10-01T00:00:00.000Z', until },
      traffic: { ...response.traffic, allSourcesRecordedThrough: '2026-10-04T13:20:00.000Z', partialFrom },
    }) satisfies TrafficPagesResponse
    mockTrafficPages.mockResolvedValue(endingAt('2026-10-04T13:00:00.000Z', null))
    expect((await captureConsole(() => trafficPages('demo', {}))).out.some((line) => line.includes('Warning:'))).toBe(false)
    mockTrafficPages.mockResolvedValue(endingAt('2026-10-04T14:00:00.000Z', '2026-10-04T13:00:00.000Z'))
    expect((await captureConsole(() => trafficPages('demo', {}))).out)
      .toContain('  Warning: a source was read only through 2026-10-04T13:20:00.000Z: after it the figures can miss its traffic.')

    // A Worker pushing as it goes has no sync point, so only the stopped source is named.
    mockTrafficPages.mockResolvedValue({
      ...response,
      traffic: { ...response.traffic, recordedThrough: null, allSourcesRecordedThrough: '2026-10-04T13:20:00.000Z', partialFrom: '2026-10-04T13:00:00.000Z' },
    } satisfies TrafficPagesResponse)
    const pushed = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(pushed.some((line) => line.includes('Sources were read through'))).toBe(false)
    expect(pushed).toContain('  From 2026-10-04T13:00:00.000Z the figures can miss traffic not read yet, so a 0 there is not measured.')
    expect(pushed).toContain('  Warning: a source was read only through 2026-10-04T13:20:00.000Z: after it the figures can miss its traffic.')
  })

  it('format=text names the first partial hour even when no source is behind, as when a queue can still bring earlier requests', async () => {
    // A Worker queue last pulled at 10:00:01: its next pull can bring requests from 09:00 on.
    mockTrafficPages.mockResolvedValue({
      ...response,
      traffic: { ...response.traffic, recordedThrough: '2026-10-06T10:00:01.000Z', allSourcesRecordedThrough: '2026-10-06T10:00:01.000Z', partialFrom: '2026-10-06T09:00:00.000Z' },
    } satisfies TrafficPagesResponse)
    const out = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(out).toContain('  Sources were read through 2026-10-06T10:00:01.000Z; from 2026-10-06T09:00:00.000Z the figures can miss traffic not read yet, so a 0 there is not measured.')
    expect(out.some((line) => line.includes('Warning:'))).toBe(false)
  })

  it('format=text warns when a selected source never synced, without giving it the hour of the one that stopped', async () => {
    const neverSynced = (count: number, recordedThrough: string, allSourcesRecordedThrough: string, partialFrom: string) => ({
      ...response,
      traffic: { ...response.traffic, recordedThrough, allSourcesRecordedThrough, sourcesNeverSynced: count, partialFrom },
    }) satisfies TrafficPagesResponse
    // A failing source was replaced: it was read through Oct 3 08:10, and the new one,
    // connected Oct 5, has not synced yet. The partial hours start with the old one.
    mockTrafficPages.mockResolvedValue(neverSynced(1, '2026-10-03T08:10:00.000Z', '2026-10-03T08:10:00.000Z', '2026-10-03T08:00:00.000Z'))
    const one = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(one).toContain('  Sources were read through 2026-10-03T08:10:00.000Z; from 2026-10-03T08:00:00.000Z the figures can miss traffic not read yet, so a 0 there is not measured.')
    expect(one.filter((line) => line.includes('never synced'))).toEqual([
      '  Warning: a selected source has never synced, so the figures can miss its traffic. Sync it with `canonry traffic sync demo --source <id>` once it is active; `canonry traffic sources demo` lists the sources and their status.',
    ])
    expect(one.some((line) => line.includes('read only through'))).toBe(false)

    // Two that never synced, and one that stopped: each gets its own line.
    mockTrafficPages.mockResolvedValue(neverSynced(2, '2026-10-07T00:00:00.000Z', '2026-10-04T13:20:00.000Z', '2026-10-01T00:00:00.000Z'))
    const more = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(more).toContain('  Sources were read through 2026-10-07T00:00:00.000Z; from 2026-10-01T00:00:00.000Z the figures can miss traffic not read yet, so a 0 there is not measured.')
    expect(more).toContain('  Warning: 2 selected sources have never synced, so the figures can miss their traffic. Sync each with `canonry traffic sync demo --source <id>` once it is active; `canonry traffic sources demo` lists the sources and their status.')
    expect(more).toContain('  Warning: a source was read only through 2026-10-04T13:20:00.000Z: after it the figures can miss its traffic.')
  })

  it('names the window to page while sources sync, in text and beside jsonl, only when the API gives one', async () => {
    mockTrafficPages.mockResolvedValue({ ...response, pagingUntil: '2026-10-06T23:00:00.000Z' } satisfies TrafficPagesResponse)
    const hint = 'A sync into this window can refuse the next page. To page while sources sync, read the first page again with --since 2026-10-01T00:00:00.000Z --until 2026-10-06T23:00:00.000Z.'
    const text = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(text.slice(-2)).toEqual(['  Showing 2 of 3 pages. Next page: --cursor eyJ2IjoxfQ', `  ${hint}`])
    const jsonl = await captureConsole(() => trafficPages('demo', { format: 'jsonl' }))
    expect(jsonl.err).toEqual(['Showing 2 of 3 pages. Next page: --cursor eyJ2IjoxfQ', hint])

    mockTrafficPages.mockResolvedValue(response)
    expect((await captureConsole(() => trafficPages('demo', {}))).out.some((line) => line.includes('refuse the next page'))).toBe(false)
  })

  it('format=text warns when hours in the window were counted by an older rule, and only then', async () => {
    const referralNote = '  AI-referral arrivals counted once per visit since 2026-10-03T00:00:00.000Z; earlier hours also counted later requests in a visit and read high.'
    const userFetchNote = '  AI user fetches count only the page loads of browser agents (Google-Agent, Claude-Agent) from 2026-10-04T06:00:00.000Z; earlier hours were counted differently and can read high or low.'
    mockTrafficPages.mockResolvedValue({
      ...response,
      traffic: { ...response.traffic, aiReferralCountingChangedAt: '2026-10-03T00:00:00.000Z', aiUserFetchCountingChangedAt: '2026-10-04T06:00:00.000Z' },
    } satisfies TrafficPagesResponse)
    const { out } = await captureConsole(() => trafficPages('demo', {}))
    expect(out).toContain(referralNote)
    expect(out).toContain(userFetchNote)

    // A change at or before the window's first hour leaves every hour in it counted the current way.
    mockTrafficPages.mockResolvedValue({
      ...response,
      traffic: { ...response.traffic, aiReferralCountingChangedAt: '2026-10-01T00:00:00.000Z', aiUserFetchCountingChangedAt: '2026-09-20T00:00:00.000Z' },
    } satisfies TrafficPagesResponse)
    const before = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(before.some((line) => line.includes('counted once per visit') || line.includes('counted differently'))).toBe(false)
  })

  it('format=text shows — in every cited column of a row whose citations were not measured', async () => {
    mockTrafficPages.mockResolvedValue({
      ...response,
      citations: { ...response.citations, sweepsWithPages: 0, answers: { nonBrand: 0, branded: 0, unclassified: 0 } },
      pages: [page('/pricing', { aiCrawlerHits: 3, citedAnswers: null })],
    } satisfies TrafficPagesResponse)
    const { out } = await captureConsole(() => trafficPages('demo', {}))
    expect(row(out, '/pricing')).toEqual(['/pricing', 'content', '3', '0', '0', '0', '0', '—', '—', '—'])
  })

  it('format=text shows arrivals stored before the paid/organic split in a column of their own', async () => {
    mockTrafficPages.mockResolvedValue({
      ...response,
      traffic: { ...response.traffic, aiReferralArrivals: 16, aiReferralUnknownArrivals: 7 },
      pages: [page('/legacy', { aiReferralArrivals: 7, aiReferralUnknownArrivals: 7 })],
    } satisfies TrafficPagesResponse)
    const { out } = await captureConsole(() => trafficPages('demo', {}))
    expect(out).toContain('  AI referral arrivals:         16  (organic 6 · paid 3 · unclassified 7, stored before the paid/organic split)')
    expect(row(out, 'PATH')?.slice(7, 13)).toEqual(['ORGANIC', 'ARRIVALS', 'PAID', 'ARRIVALS', 'UNCLASSIFIED', 'ARRIVALS'])
    expect(row(out, '/legacy')).toEqual(['/legacy', 'content', '0', '0', '0', '0', '0', '7', '0', '0', '0'])
  })

  it('format=text says when nothing was ever stored and no sweep ran, instead of reading zeros', async () => {
    const nothingStored = (sourcesNeverSynced: number) => ({
      ...response,
      traffic: { ...response.traffic, coverageStart: null, recordedThrough: null, allSourcesRecordedThrough: null, sourcesNeverSynced, partialFrom: sourcesNeverSynced > 0 ? '2026-10-01T00:00:00.000Z' : null },
      citations: { ...response.citations, latestRun: null, runCount: 0, sweepsWithPages: 0, answers: { nonBrand: 0, branded: 0, unclassified: 0 }, answersPagesNotCaptured: 0, citedHosts: [] },
      total: 0, returned: 0, truncated: false, nextCursor: null, pages: [],
    }) satisfies TrafficPagesResponse
    mockTrafficPages.mockResolvedValue(nothingStored(0))
    const { out } = await captureConsole(() => trafficPages('demo', {}))
    expect(out).toContain('  No traffic was ever stored for this selection: every traffic figure is unmeasured, not zero. Connect a source with `canonry traffic connect <provider> demo`, or check the connected ones with `canonry traffic sources demo`.')
    expect(out).toContain('  Cited answers: no sweep in this window, so no page has a cited figure. Run one with `canonry run demo`.')
    expect(out.at(-1)).toBe('  No page has traffic or cited answers in this window.')
    expect(out.some((line) => line.includes('Traffic recording began'))).toBe(false)

    // A source is connected but never synced: it needs a sync, not another source.
    mockTrafficPages.mockResolvedValue(nothingStored(1))
    const connected = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(connected).toContain('  No traffic was ever stored for this selection: every traffic figure is unmeasured, not zero. A selected source has never synced: sync it with `canonry traffic sync demo --source <id>` once it is active; `canonry traffic sources demo` lists the sources and their status.')
    expect(connected.some((line) => line.includes('traffic connect'))).toBe(false)

    // Ordinary Worker deliveries can span the window without producing an AI rollup.
    const empty = nothingStored(0)
    mockTrafficPages.mockResolvedValueOnce({
      ...empty, filters: { ...empty.filters, engine: 'grok' },
      scope: { ...empty.scope, engine: { label: 'Grok', operator: 'xAI', sweepProviders: [] } },
      traffic: {
        ...empty.traffic, webBotAuthCoverage: 'full',
        aiCrawlerHits: 0, aiCrawlerVerifiedHits: 0, searchEngineCrawlerHits: null, aiUserFetchHits: 0,
        aiReferralArrivals: 0, aiReferralOrganicArrivals: 0, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
        redirectHops: { ...noHops, searchEngineCrawler: null },
      },
    })
    const covered = (await captureConsole(() => trafficPages('demo', { engine: 'grok' }))).out.join('\n')
    expect(covered).toContain('Web Bot Auth coverage is full')
    expect(covered).toContain('AI user fetches:              0')
    expect(covered).not.toContain('every traffic figure is unmeasured')
  })

  it('format=text shows class columns as — when the project cannot classify, and notes Advanced scope and both-class answers', async () => {
    mockTrafficPages.mockResolvedValueOnce({
      ...response,
      scope: { mode: 'simple', planRevision: null, queryClassBasis: 'unavailable', unavailableDimensions: [], engine: null },
      citations: { ...response.citations, answers: { nonBrand: null, branded: null, unclassified: 6 } },
      pages: [page('/pricing', { aiCrawlerHits: 3, citedAnswers: { nonBrand: null, branded: null, unclassified: 4 } })],
    } satisfies TrafficPagesResponse)
    const unclassified = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(unclassified).toContain('  Cited answers: 2 sweeps in window, latest 2026-10-06T12:00:00.000Z; answers with captured pages: 6 unclassified: the project has no brand name or alias to split queries by')
    expect(row(unclassified, '/pricing')).toEqual(['/pricing', 'content', '3', '0', '0', '0', '0', '—', '—', '4'])

    mockTrafficPages.mockResolvedValueOnce({
      ...response,
      scope: { mode: 'advanced', planRevision: 4, queryClassBasis: 'plan-assignments', unavailableDimensions: ['property', 'target', 'market'], engine: null },
      citations: { ...response.citations, runCount: 1, answersInBothClasses: 2 },
    } satisfies TrafficPagesResponse)
    const advanced = (await captureConsole(() => trafficPages('demo', {}))).out
    expect(advanced).toContain('  Advanced portfolio, plan revision 4: project-wide, because traffic rows keep no host (no Property, Target or market split)')
    expect(advanced).toContain('  Cited answers: 1 sweep in window, latest 2026-10-06T12:00:00.000Z; answers with captured pages: non-brand 3 · branded 2 · unclassified 1')
    expect(advanced).toContain('    2 answers counted under both classes: the plan assigns the query with each')
  })

  // What ChatGPT reads: OpenAI runs no search-engine crawler, so that figure is not measured.
  const chatgpt = {
    ...response,
    filters: { ...response.filters, engine: 'chatgpt' },
    scope: { ...response.scope, engine: { label: 'ChatGPT', operator: 'OpenAI', sweepProviders: ['openai', 'cdp:chatgpt', 'cloro:chatgpt'] } },
    traffic: { ...response.traffic, searchEngineCrawlerHits: null, redirectHops: { ...response.traffic.redirectHops, searchEngineCrawler: null } },
    pages: response.pages.map((entry) => ({ ...entry, searchEngineCrawlerHits: null, redirectHops: { ...entry.redirectHops, searchEngineCrawler: null } })),
  } satisfies TrafficPagesResponse

  it('format=text names what stands for the engine in each half and explains unmeasured figures without assuming a cause', async () => {
    mockTrafficPages.mockResolvedValueOnce(chatgpt)
    const { out } = await captureConsole(() => trafficPages('demo', { engine: 'chatgpt' }))
    expect(out).toContain("  Engine ChatGPT: traffic from OpenAI's bots and referrals; cited answers from openai, cdp:chatgpt, cloro:chatgpt. A dash (—) marks an unmeasured figure.")
    expect(out).toContain('  AI crawler hits:              20  (17 verified)')
    expect(out).toContain('  Search-engine crawler hits:   —')
    expect(out).toContain('  Redirect hops, counted apart: AI crawler 2 · search engines — · user fetches 1 · referrals 2')
    expect(out).toContain('  Cited answers: 2 sweeps with a ChatGPT answer in window, latest 2026-10-06T12:00:00.000Z; answers with captured pages: non-brand 3 · branded 2 · unclassified 1')
    expect(row(out, '/pricing')).toEqual(['/pricing', 'content', '18', '—', '4', '6', '3', '1', '2', '1'])

    // Google runs a bot or sends a referral of every kind: no figure is unmeasured, so no legend.
    mockTrafficPages.mockResolvedValueOnce({
      ...response,
      filters: { ...response.filters, engine: 'gemini' },
      scope: { ...response.scope, engine: { label: 'Gemini', operator: 'Google', sweepProviders: ['gemini'] } },
    } satisfies TrafficPagesResponse)
    const gemini = (await captureConsole(() => trafficPages('demo', { engine: 'gemini' }))).out
    expect(gemini).toContain("  Engine Gemini: traffic from Google's bots and referrals; cited answers from gemini.")
    expect(gemini).not.toContain('A dash (—) marks an unmeasured figure.')
    expect(gemini).toContain('  Cited answers: 2 sweeps with a Gemini answer in window, latest 2026-10-06T12:00:00.000Z; answers with captured pages: non-brand 3 · branded 2 · unclassified 1')
  })

  it('format=text says when no sweep provider answers as the engine, or no sweep holds its answer, instead of reading zeros', async () => {
    const noSweep = { ...response.citations, latestRun: null, runCount: 0, sweepsWithPages: 0, answers: { nonBrand: 0, branded: 0, unclassified: 0 }, answersPagesNotCaptured: 0, citedHosts: [] }
    // Copilot: Bingbot and Copilot's referrals are Microsoft's, but Microsoft runs no AI crawler
    // or user fetcher, and no sweep provider answers as Copilot.
    const copilotHops = { aiCrawler: null, searchEngineCrawler: 0, aiUserFetch: null, aiReferral: 0 }
    mockTrafficPages.mockResolvedValueOnce({
      ...response,
      filters: { ...response.filters, engine: 'copilot' },
      scope: { ...response.scope, engine: { label: 'Copilot', operator: 'Microsoft', sweepProviders: [] } },
      traffic: {
        ...response.traffic, aiCrawlerHits: null, aiCrawlerVerifiedHits: null, searchEngineCrawlerHits: 5, aiUserFetchHits: null,
        aiReferralArrivals: 2, aiReferralOrganicArrivals: 2, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0, redirectHops: copilotHops,
      },
      citations: noSweep,
      total: 1, returned: 1, truncated: false, nextCursor: null,
      pages: [page('/pricing', {
        aiCrawlerHits: null, aiCrawlerVerifiedHits: null, searchEngineCrawlerHits: 5, aiUserFetchHits: null,
        aiReferralArrivals: 2, aiReferralOrganicArrivals: 2, redirectHops: copilotHops, citedAnswers: null,
      })],
    } satisfies TrafficPagesResponse)
    const copilot = (await captureConsole(() => trafficPages('demo', { engine: 'copilot' }))).out
    expect(copilot).toContain("  Engine Copilot: traffic from Microsoft's bots and referrals. A dash (—) marks an unmeasured figure.")
    expect(copilot).toContain('  AI crawler hits:              —')
    expect(copilot).toContain('  AI user fetches:              —')
    expect(copilot).toContain('  AI referral arrivals:         2  (organic 2 · paid 0)')
    expect(copilot).toContain('  Cited answers: no sweep provider answers as Copilot, so no page has a cited figure.')
    expect(row(copilot, '/pricing')).toEqual(['/pricing', 'content', '—', '5', '—', '2', '0', '—', '—', '—'])
    expect(copilot.join('\n')).not.toContain('Web Bot Auth coverage')

    // Grok's crawler is measurable even when only part of the window can identify its browser.
    const grokCounts = {
      aiCrawlerHits: 3, aiCrawlerVerifiedHits: 0, searchEngineCrawlerHits: null, aiUserFetchHits: null,
      aiReferralArrivals: 0, aiReferralOrganicArrivals: 0, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
      redirectHops: { ...noHops, searchEngineCrawler: null, aiUserFetch: null },
    }
    mockTrafficPages.mockResolvedValueOnce({
      ...response,
      filters: { ...response.filters, engine: 'grok' },
      scope: { ...response.scope, engine: { label: 'Grok', operator: 'xAI', sweepProviders: [] } },
      traffic: { ...response.traffic, ...grokCounts, webBotAuthCoverage: 'partial' },
      citations: noSweep,
      total: 1, returned: 1, truncated: false, nextCursor: null,
      pages: [page('/pricing', { ...grokCounts, citedAnswers: null })],
    } satisfies TrafficPagesResponse)
    const grok = (await captureConsole(() => trafficPages('demo', { engine: 'grok' }))).out
    expect(grok).toContain('  Web Bot Auth coverage is partial for this window. Only browser fetches with verified signatures count. Unsigned visits can look like Chrome traffic.')
    expect(grok).toContain('  AI user fetches:              —')
    expect(row(grok, '/pricing')).toEqual(['/pricing', 'content', '3', '—', '—', '0', '0', '—', '—', '—'])

    // DeepSeek sends no referral the rules know: arrivals are not measured, not 0.
    const arrivalsUnmeasured = { aiReferralArrivals: null, aiReferralOrganicArrivals: null, aiReferralPaidArrivals: null, aiReferralUnknownArrivals: null }
    mockTrafficPages.mockResolvedValueOnce({
      ...response,
      filters: { ...response.filters, engine: 'deepseek' },
      scope: { ...response.scope, engine: { label: 'DeepSeek', operator: 'DeepSeek', sweepProviders: [] } },
      traffic: {
        ...response.traffic, ...arrivalsUnmeasured, aiCrawlerHits: 3, aiCrawlerVerifiedHits: 3, searchEngineCrawlerHits: null, aiUserFetchHits: null,
        redirectHops: { aiCrawler: 0, searchEngineCrawler: null, aiUserFetch: null, aiReferral: null },
      },
      citations: noSweep,
      total: 1, returned: 1, truncated: false, nextCursor: null,
      pages: [page('/pricing', {
        ...arrivalsUnmeasured, aiCrawlerHits: 3, aiCrawlerVerifiedHits: 3, searchEngineCrawlerHits: null, aiUserFetchHits: null,
        redirectHops: { aiCrawler: 0, searchEngineCrawler: null, aiUserFetch: null, aiReferral: null }, citedAnswers: null,
      })],
    } satisfies TrafficPagesResponse)
    const deepseek = (await captureConsole(() => trafficPages('demo', { engine: 'deepseek' }))).out
    expect(deepseek).toContain('  AI referral arrivals:         —')
    expect(deepseek).toContain('  Redirect hops, counted apart: AI crawler 0 · search engines — · user fetches — · referrals —')
    expect(row(deepseek, '/pricing')).toEqual(['/pricing', 'content', '3', '—', '—', '—', '—', '—', '—', '—'])

    // ChatGPT has sweep providers, but no sweep in the window holds an answer from one.
    mockTrafficPages.mockResolvedValueOnce({ ...chatgpt, citations: noSweep } satisfies TrafficPagesResponse)
    const unswept = (await captureConsole(() => trafficPages('demo', { engine: 'chatgpt' }))).out
    expect(unswept).toContain("  Cited answers: no sweep in this window holds an answer from ChatGPT's sweep providers (openai, cdp:chatgpt, cloro:chatgpt), so no page has a cited figure.")
    expect(unswept.some((line) => line.includes('--provider'))).toBe(false)
  })

  it('refuses an --engine it does not know before calling the API, and names the ones it takes', async () => {
    mockTrafficPages.mockResolvedValue(response)
    for (const engine of ['bing', 'ChatGPT', 'openai']) {
      await expect(trafficPages('demo', { engine, format: 'json' })).rejects.toSatisfy((error: unknown) => error instanceof CliError
        && error.code === 'TRAFFIC_INVALID_ENGINE'
        && error.message === '--engine must be one of: chatgpt, perplexity, gemini, claude, copilot, grok, deepseek, meta-ai, phind, you-com')
    }
    expect(mockTrafficPages).not.toHaveBeenCalled()
    // The same call with an engine it knows reaches the API.
    await captureConsole(() => trafficPages('demo', { engine: 'copilot', format: 'json' }))
    expect(mockTrafficPages).toHaveBeenCalledWith('demo', expect.objectContaining({ engine: 'copilot' }))
  })

  it.each([
    ['--sort', { sort: 'answers' }, 'TRAFFIC_INVALID_SORT'],
    ['--path-class', { pathClass: 'content,pages' }, 'TRAFFIC_INVALID_PATH_CLASS'],
  ])('refuses an unknown %s before calling the API', async (_flag, opts, code) => {
    mockTrafficPages.mockResolvedValue(response)
    await expect(trafficPages('demo', { ...opts, format: 'json' })).rejects.toSatisfy((error: unknown) => error instanceof CliError && error.code === code)
    expect(mockTrafficPages).not.toHaveBeenCalled()
  })
})

// Through the command line itself, so a flag the spec drops or renames fails here.
describe('canonry traffic pages on the command line', () => {
  let dir: string

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-traffic-pages-cli-'))
    fs.writeFileSync(path.join(dir, 'config.yaml'), `apiUrl: http://127.0.0.1:9\ndatabase: ${path.join(dir, 'data.db')}\napiKey: cnry_traffic_pages\nproviders: {}\n`)
    vi.stubEnv('CANONRY_CONFIG_DIR', dir)
    vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
    vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
    vi.stubEnv('CANONRY_NO_AUTO_SKILLS_SYNC', '1')
  })

  afterAll(() => {
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('passes every flag to the read', async () => {
    mockTrafficPages.mockResolvedValue(response)
    const result = await invokeCli([
      'traffic', 'pages', 'demo', '--since', '2026-10-01', '--until', '2026-10-07', '--source', 'src_edge',
      '--domain', 'acme.dev', '--path', '/pricing', '--path-class', 'content,robots', '--sort', 'user-fetches',
      '--engine', 'gemini', '--limit', '25', '--cursor', 'next', '--format', 'json',
    ])
    expect(result.exitCode).toBeUndefined()
    expect(mockTrafficPages).toHaveBeenCalledTimes(1)
    expect(mockTrafficPages).toHaveBeenCalledWith('demo', {
      since: '2026-10-01', until: '2026-10-07', sourceId: 'src_edge', domain: 'acme.dev', path: '/pricing',
      pathClass: 'content,robots', sort: 'user-fetches', engine: 'gemini', limit: 25, cursor: 'next',
    })
    expect(JSON.parse(result.stdout)).toEqual(response)
  })

  it('refuses a --limit that is not an integer before calling the API', async () => {
    mockTrafficPages.mockResolvedValue(response)
    const result = await invokeCli(['traffic', 'pages', 'demo', '--limit', 'ten', '--format', 'json'])
    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', details: { option: 'limit', value: 'ten' } } })
    expect(mockTrafficPages).not.toHaveBeenCalled()
  })
})
