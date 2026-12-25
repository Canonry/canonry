import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SeoAdapterOutcomes, SeoCapabilities, SeoTargetKinds, countMarketRankings, marketRankingRow, type SeoAdapterRequest, type SeoMarketRankingContext,
} from '@canonry/canonry-contracts'
import { createCloroSeoAdapter } from '../src/index.js'

// Redacted shape of a live `POST /v1/monitor/google` answer (mobile, 2 pages), checked 2026-11-18.
// On mobile most links come back empty, with Google's `/goto` redirect beside them.
const credentials = { apiKey: 'private-key', creditMicros: 800 }
const domain = { kind: SeoTargetKinds.domain, value: 'example.com', includeSubdomains: true }
const market = (marketKey: string, queryId: string): SeoMarketRankingContext => ({ marketKey, marketLabel: `${marketKey}, Dallas`, regionKey: 'dallas', regionLabel: 'Dallas', queryId, queryText: 'best apartments in Dallas', queryClass: 'non-brand' })
const request: SeoAdapterRequest = {
  capability: SeoCapabilities['market-rankings'], target: domain, keywords: ['best apartments in Dallas'],
  locationCode: 1026339, languageCode: 'en', limit: 100, tag: 'local-task-1',
  // Two markets share this search but track different rivals.
  search: { device: 'mobile', depth: 20, locationLabel: 'Dallas, Texas, United States', markets: [
    { context: market('uptown', 'q1'), competitors: ['rival.com'] },
    { context: market('downtown', 'q2'), competitors: ['downtown-rival.com', 'rival.com'] },
  ] },
}
const redirect = 'https://www.google.com/goto?url=CAES&gsessionid=x'
// Position 1 shows no address at all: only its redirect names the site.
const forumRedirect = 'https://www.google.com/goto?url=CAEF&gsessionid=x'
const forumPage = 'https://forum.dallas-renters.org/thread/1'
/** A plain result that names its site directly. The fixture fills each position with one, so it has no gap. */
const listing = (position: number) => ({ position, page: Math.ceil(position / 10), link: `https://www.listing-${position}.com/dallas`, displayedLink: `https://www.listing-${position}.com` })
const organic = [
  { position: 1, page: 1, link: null, displayedLink: '', redirectLink: forumRedirect, title: 'Forum thread' },
  { position: 2, page: 1, link: null, displayedLink: 'https://www.rival.com', redirectLink: 'https://www.google.com/goto?url=CAER&gsessionid=x' },
  { position: 3, page: 1, link: 'https://www.downtown-rival.com/dallas', displayedLink: 'https://www.downtown-rival.com' },
  { position: 5, page: 1, link: redirect, displayedLink: 'https://www.example.com › dallas' },
  { position: 12, page: 2, link: 'https://blog.example.com/best-dallas', displayedLink: 'https://blog.example.com' },
  { position: 14, page: 2, link: 'https://rival.com/again', displayedLink: 'https://rival.com' },
  ...[4, 6, 7, 8, 9, 10, 11, 13].map(listing),
].sort((a, b) => a.position - b.position)
function answer(results: unknown[] | null, headers: Record<string, string> = { 'X-Credits-Charged': '5', 'X-Request-ID': 'request-1' }, status = 200): Response {
  return Response.json({ success: true, result: { organicResults: results } }, { status, headers })
}
const page = 'https://www.example.com/dallas/best'
function resolvedTo(url: string, status = 200): Response {
  return status === 200
    ? Response.json({ url }, { headers: { 'X-Credits-Charged': '0.1', 'X-Request-ID': 'goto-1' } })
    : new Response('{}', { status })
}
/** The forum result resolves to the forum, the site's redirect to `site`. */
const lookUp = (site: () => Response | Promise<Response> = () => resolvedTo(page)) =>
  (target: string) => target === forumRedirect ? resolvedTo(forumPage) : site()
/** Answers the search with `search` and each `/goto` lookup with `goto`, given the redirect it resolves. */
function cloro(search: () => Response, goto: (redirect: string) => Response | Promise<Response> = lookUp()) {
  return vi.fn().mockImplementation((url: string, init: RequestInit) =>
    Promise.resolve(url.endsWith('/goto') ? goto((JSON.parse(init.body as string) as { url: string }).url) : search()))
}
/** The redirect each `/goto` lookup resolved, in call order. */
const lookups = (fetchMock: ReturnType<typeof vi.fn>) => (fetchMock.mock.calls as [string, RequestInit][])
  .filter(([url]) => url.endsWith('/goto')).map(([url, init]) => [url, (JSON.parse(init.body as string) as { url: string }).url])
afterEach(() => { vi.unstubAllGlobals() })

describe('cloro market rankings', () => {
  it('prices a sync search per page of 10 results and never calls cloro to estimate', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const adapter = createCloroSeoAdapter(credentials)
    // 3 credits for page 1 and 2 for each further page, with no sync surcharge since 2026-12-18 (3, 5 and 7 credits at 800 microUSD), and 0.1 credits (80 microUSD) for each result's possible redirect lookup.
    expect(adapter.estimate({ ...request, search: { ...request.search!, depth: 10 } })).toEqual({ maxCostMicros: 3_200, catalogRevision: 'cloro-google-sync-2026-12-18' })
    expect(adapter.estimate(request).maxCostMicros).toBe(5_600)
    // Each lookup receipt rounds 0.1 credits up to whole microUSD (80.5 to 81), so the estimate keeps the rounded amount: 5 × 805 + 10 × 81.
    expect(createCloroSeoAdapter({ ...credentials, creditMicros: 805 }).estimate({ ...request, search: { ...request.search!, depth: 10 } }).maxCostMicros).toBe(3_225)
    expect(adapter.estimate({ ...request, search: { ...request.search!, depth: 30 } }).maxCostMicros).toBe(8_000)
    expect(adapter.capabilities).toEqual([SeoCapabilities['market-rankings']])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('searches a city by its Google canonical name and a country by its criterion id', async () => {
    const fetchMock = cloro(() => answer(organic))
    vi.stubGlobal('fetch', fetchMock)
    const adapter = createCloroSeoAdapter(credentials)
    await adapter.execute(request)
    await adapter.execute({ ...request, locationCode: 2826, languageCode: 'en-GB', search: { ...request.search!, depth: 10, device: 'desktop', locationLabel: 'Location 2826' } })
    const searches = (fetchMock.mock.calls as [string, RequestInit][]).filter(([url]) => !url.endsWith('/goto'))
    const [url, init] = searches[0]!
    expect(url).toBe('https://api.cloro.dev/v1/monitor/google')
    expect(init.headers).toMatchObject({ Authorization: 'Bearer private-key' })
    expect(JSON.parse(init.body as string)).toEqual({ query: 'best apartments in Dallas', country: 'US', location: 'Dallas,Texas,United States', hl: 'en', device: 'mobile', pages: 2 })
    expect(JSON.parse(searches[1]![1].body as string)).toEqual({ query: 'best apartments in Dallas', country: 'GB', hl: 'en-GB', device: 'desktop' })
  })

  it('refuses a location cloro cannot target before any paid call', () => {
    const adapter = createCloroSeoAdapter(credentials)
    for (const locationLabel of ['Dallas-Ft. Worth, TX', 'Dallas', 'Location 1026339']) {
      expect(() => adapter.estimate({ ...request, search: { ...request.search!, locationLabel } })).toThrow(/Google canonical name/)
    }
    expect(() => adapter.estimate({ ...request, capability: SeoCapabilities['keyword-metrics'] })).toThrow(/market rankings only/)
    expect(() => adapter.estimate({ ...request, search: { ...request.search!, depth: 25 } })).toThrow(/depth/)
    // Since 2026-12-16 cloro answers a search past result 30 with a 400, so a deeper search is refused before it is sent.
    for (const depth of [40, 50, 100]) {
      expect(() => adapter.estimate({ ...request, search: { ...request.search!, depth } })).toThrow('cloro checks Google results up to position 30 only. Set a result depth of 10, 20 or 30 for this connection.')
    }
    expect(() => adapter.estimate({ ...request, keywords: ['a', 'b'] })).toThrow(/one tracked query/)
  })

  it('reports the best organic position of the site and of each market\'s own rivals, and the charged credits', async () => {
    const fetchMock = cloro(() => answer(organic))
    vi.stubGlobal('fetch', fetchMock)
    const result = await createCloroSeoAdapter(credentials).execute(request)
    expect(result).toMatchObject({ outcome: SeoAdapterOutcomes.completed, error: null, tasks: [
      { remoteTaskId: 'request-1', statusCode: 200, costMicros: 4_000 },
      { remoteTaskId: 'goto-1', statusCode: 200, costMicros: 80 },
      { remoteTaskId: 'goto-1', statusCode: 200, costMicros: 80 },
    ] })
    // The result with no address is looked up to name its site, and the site's own redirect for its page.
    // Results that display their site keep it without a lookup, so rivals keep their domain only.
    expect(lookups(fetchMock)).toEqual([
      ['https://api.cloro.dev/v1/monitor/google/goto', forumRedirect],
      ['https://api.cloro.dev/v1/monitor/google/goto', redirect],
    ])
    const expected = {
      searchText: 'best apartments in Dallas', locationLabel: 'Dallas, Texas, United States', target: domain, searchStatus: 'completed',
      // Position 5 hides its address behind a redirect: the site comes from the displayed link, the page from /goto.
      // cloro gives the organic position only, so the absolute rank stays empty.
      rankOrganic: 5, rankAbsolute: null, url: page, depth: 20,
      provenance: { provider: 'cloro', dataset: 'cloro-serp/google/market-rankings', engine: 'google', locationCode: 1026339, languageCode: 'en', device: 'mobile', sourceUpdatedAt: null },
    }
    expect(result.results.marketRankings).toMatchObject([
      { ...market('uptown', 'q1'), ...expected, competitors: [{ domain: 'rival.com', rankOrganic: 2 }] },
      { ...market('downtown', 'q2'), ...expected, competitors: [{ domain: 'rival.com', rankOrganic: 2 }, { domain: 'downtown-rival.com', rankOrganic: 3 }] },
    ])
  })

  it('keeps a direct link as the ranking page and reads an absent site as not ranked within the depth', async () => {
    vi.stubGlobal('fetch', cloro(() => answer(organic.map(item => item.position === 5 ? listing(5) : item))))
    const ranked = await createCloroSeoAdapter(credentials).execute(request)
    expect(ranked.results.marketRankings[0]).toMatchObject({ rankOrganic: 12, url: 'https://blog.example.com/best-dallas' })
    vi.stubGlobal('fetch', cloro(() => answer(organic.map(item => item.displayedLink.includes('example.com') ? listing(item.position) : item))))
    const absent = await createCloroSeoAdapter(credentials).execute(request)
    expect(absent.outcome).toBe(SeoAdapterOutcomes.completed)
    expect(absent.results.marketRankings[0]).toMatchObject({ searchStatus: 'completed', rankOrganic: null, rankAbsolute: null, url: null, depth: 20 })
  })

  it('marks a search partial, with the depth it reached, when cloro returns fewer pages than asked', async () => {
    // A depth-20 search that came back with page 1 only: results 1 to 10 were checked, 11 to 20 were not.
    const firstPage = organic.filter(item => item.page === 1)
    vi.stubGlobal('fetch', cloro(() => answer(firstPage)))
    const found = await createCloroSeoAdapter(credentials).execute(request)
    expect(found).toMatchObject({ outcome: SeoAdapterOutcomes.partial, error: 'Some SEO provider results could not be collected.', tasks: [{ costMicros: 4_000 }, { costMicros: 80 }, { costMicros: 80 }] })
    expect(found.results.marketRankings.map(row => [row.searchStatus, row.rankOrganic, row.depth])).toEqual([['partial', 5, 10], ['partial', 5, 10]])
    // Without the site on page 1, the row is not a top-20 miss: it checked 10 results only.
    vi.stubGlobal('fetch', cloro(() => answer(firstPage.map(item => item.position === 5 ? listing(5) : item))))
    const missing = await createCloroSeoAdapter(credentials).execute(request)
    expect(missing.outcome).toBe(SeoAdapterOutcomes.partial)
    expect(missing.results.marketRankings[0]).toMatchObject({ searchStatus: 'partial', rankOrganic: null, url: null, depth: 10 })
  })

  it('needs every requested page before it reports a miss, not only the last one', async () => {
    // A depth-30 search that came back with pages 1 and 3 but not page 2, and without the site.
    const depth30 = { ...request, search: { ...request.search!, depth: 30 } }
    const gapped = [
      ...organic.filter(item => item.page === 1).map(item => item.position === 5 ? listing(5) : item),
      { position: 24, page: 3, link: 'https://www.rival.com/third', displayedLink: 'https://www.rival.com' },
    ]
    vi.stubGlobal('fetch', cloro(() => answer(gapped)))
    const result = await createCloroSeoAdapter(credentials).execute(depth30)
    // Results 11 to 30 are not all proven: page 2 is missing, so the row is partial at depth 10, and cloro's charge stays on the receipt.
    expect(result).toMatchObject({ outcome: SeoAdapterOutcomes.partial, tasks: [{ remoteTaskId: 'request-1', costMicros: 4_000 }, { remoteTaskId: 'goto-1', costMicros: 80 }] })
    expect(result.results.marketRankings[0]).toMatchObject({ searchStatus: 'partial', rankOrganic: null, url: null, depth: 10 })
  })

  it('keeps a rival past a missing page, but not as ahead of the site', async () => {
    // Depth 30: page 1 without the site or a rival, no page 2, and rival.com 24th on page 3.
    const depth30 = { ...request, search: { ...request.search!, depth: 30 } }
    const gapped = [organic[0], { position: 24, page: 3, link: 'https://www.rival.com/third', displayedLink: 'https://www.rival.com' }]
    vi.stubGlobal('fetch', cloro(() => answer(gapped)))
    const { marketRankings } = (await createCloroSeoAdapter(credentials).execute(depth30)).results
    const rows = marketRankings.map(marketRankingRow)
    // The site can rank on page 2, so the rival's rank stays but the order is not known.
    expect(rows.map(row => [row.marketKey, row.depth, row.outcome, row.topCompetitor, row.rivalAhead])).toEqual([
      ['uptown', 1, 'partly-checked', { domain: 'rival.com', rankOrganic: 24 }, false],
      ['downtown', 1, 'partly-checked', { domain: 'rival.com', rankOrganic: 24 }, false],
    ])
    expect(countMarketRankings(rows)).toMatchObject({ queries: 2, partlyChecked: 2, rivalAhead: 0 })
  })

  it('stops the checked depth before a result whose site stays unknown', async () => {
    // Depth 10, page 1 complete: an unreadable #1, then rival.com at #2. The site can own #1.
    const depth10 = { ...request, search: { ...request.search!, depth: 10 } }
    const rivalSecond = { position: 2, page: 1, link: 'https://www.rival.com/best', displayedLink: 'https://www.rival.com' }
    for (const [first, goto] of [
      // A redirect that does not resolve.
      [{ position: 1, page: 1, link: null, displayedLink: '', redirectLink: 'https://www.google.com/goto?url=CAEX&gsessionid=x' }, () => resolvedTo('', 502)],
      // No address and no redirect: nothing to look up.
      [{ position: 1, page: 1, link: null, displayedLink: '' }, () => resolvedTo(page)],
    ] as const) {
      vi.stubGlobal('fetch', cloro(() => answer([first, rivalSecond]), goto))
      const result = await createCloroSeoAdapter(credentials).execute(depth10)
      expect(result.outcome).toBe(SeoAdapterOutcomes.partial)
      const rows = result.results.marketRankings.map(marketRankingRow)
      expect(rows.map(row => [row.depth, row.outcome, row.topCompetitor, row.rivalAhead, row.rankGap])).toEqual([
        [0, 'partly-checked', { domain: 'rival.com', rankOrganic: 2 }, false, null],
        [0, 'partly-checked', { domain: 'rival.com', rankOrganic: 2 }, false, null],
      ])
      expect(countMarketRankings(rows)).toMatchObject({ queries: 2, partlyChecked: 2, rivalAhead: 0 })
    }
  })

  it('stops the checked depth at a missing position, so no miss or rival lead is proven', async () => {
    // Depth 10, one market: position 1 is absent or malformed, and rival.com is 2nd. The site can own position 1.
    const depth10 = { ...request, search: { ...request.search!, depth: 10, markets: [request.search!.markets[0]!] } }
    const rivalSecond = { position: 2, page: 1, link: 'https://www.rival.com/best', displayedLink: 'https://www.rival.com' }
    for (const results of [[rivalSecond], [{ position: '1', page: 1, link: 'https://www.example.com/dallas' }, rivalSecond]]) {
      vi.stubGlobal('fetch', cloro(() => answer(results)))
      const result = await createCloroSeoAdapter(credentials).execute(depth10)
      expect(result.outcome).toBe(SeoAdapterOutcomes.partial)
      const rows = result.results.marketRankings.map(marketRankingRow)
      expect(rows.map(row => [row.depth, row.outcome, row.rivalAhead])).toEqual([[0, 'partly-checked', false]])
      expect(countMarketRankings(rows)).toMatchObject({ queries: 1, notRanked: 0, partlyChecked: 1, rivalAhead: 0 })
    }
  })

  it('fails a search with a repeated position before any redirect lookup, and keeps the search charge', async () => {
    // Depth 10: positions 1 to 10 and a second position 1, each behind its own redirect. 11 lookups would pass the 3,200 microUSD quote.
    const depth10 = { ...request, search: { ...request.search!, depth: 10 } }
    const hidden = (position: number, id: string) => ({ position, page: 1, link: null, displayedLink: '', redirectLink: `https://www.google.com/goto?url=${id}&gsessionid=x` })
    const results = [...Array.from({ length: 10 }, (_, index) => hidden(index + 1, `CA${index}`)), hidden(1, 'CADUP')]
    const fetchMock = cloro(() => answer(results, { 'X-Credits-Charged': '3', 'X-Request-ID': 'request-1' }), () => Response.json({ url: page }, { headers: { 'X-Credits-Charged': '1', 'X-Request-ID': 'goto-1' } }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await createCloroSeoAdapter(credentials).execute(depth10)
    expect(result).toMatchObject({ outcome: SeoAdapterOutcomes.failed, tasks: [{ remoteTaskId: 'request-1', statusCode: 200, costMicros: 2_400 }], results: { marketRankings: [] } })
    expect(result.tasks).toHaveLength(1)
    expect(lookups(fetchMock)).toEqual([])
  })

  it('keeps the request ID, status and charge of a paid answer whose body does not decode', async () => {
    const truncated = (id: string, charged: string) => new Response('{"success":true,"result":{"organ', { status: 200, headers: { 'X-Credits-Charged': charged, 'X-Request-ID': id } })
    vi.stubGlobal('fetch', cloro(() => truncated('paid-serp', '5')))
    const search = await createCloroSeoAdapter(credentials).execute(request)
    expect(search).toMatchObject({ outcome: SeoAdapterOutcomes.failed, tasks: [{ remoteTaskId: 'paid-serp', statusCode: 200, costMicros: 4_000 }] })
    // A redirect lookup with a truncated body keeps its receipt too, and the ranking stays without a page address.
    vi.stubGlobal('fetch', cloro(() => answer(organic), lookUp(() => truncated('paid-goto', '1'))))
    const looked = await createCloroSeoAdapter(credentials).execute(request)
    expect(looked).toMatchObject({ outcome: SeoAdapterOutcomes.completed, tasks: [{ costMicros: 4_000 }, { costMicros: 80 }, { remoteTaskId: 'paid-goto', statusCode: 200, costMicros: 800 }] })
    expect(looked.results.marketRankings[0]).toMatchObject({ rankOrganic: 5, url: null })
  })

  it('names a hidden result\'s site through its redirect, and reports a proven rival lead from a complete search', async () => {
    // The unreadable #1 resolves to the site itself: the site ranks first, with that page.
    const fetchMock = cloro(() => answer(organic), target => resolvedTo(target === forumRedirect ? 'https://www.example.com/dallas/top' : page))
    vi.stubGlobal('fetch', fetchMock)
    const first = await createCloroSeoAdapter(credentials).execute(request)
    expect(first.results.marketRankings[0]).toMatchObject({ searchStatus: 'completed', rankOrganic: 1, url: 'https://www.example.com/dallas/top', depth: 20 })
    // The lookups run in one round, so the redirect of the site's displayed #5 is looked up beside #1's.
    expect(lookups(fetchMock).map(([, target]) => target)).toEqual([forumRedirect, redirect])
    // With #1 a forum, the complete depth-20 search proves rival.com (2nd) ahead of the site (5th) by 3.
    vi.stubGlobal('fetch', cloro(() => answer(organic)))
    const rows = (await createCloroSeoAdapter(credentials).execute(request)).results.marketRankings.map(marketRankingRow)
    expect(rows.map(row => [row.depth, row.rankOrganic, row.rivalAhead, row.rankGap])).toEqual([[20, 5, true, 3], [20, 5, true, 3]])
    expect(countMarketRankings(rows)).toMatchObject({ queries: 2, page1: 2, rivalAhead: 2 })
  })

  it('keeps both ranks past a missing page, but no rival lead or gap', async () => {
    // Depth 30 with page 2 missing: rival.com 24th and the site 27th on page 3. The site can rank on page 2.
    const depth30 = { ...request, search: { ...request.search!, depth: 30 } }
    const gapped = [organic[0], listing(2), organic[2], { position: 24, page: 3, link: 'https://www.rival.com/third', displayedLink: 'https://www.rival.com' },
      { position: 27, page: 3, link: 'https://www.example.com/third', displayedLink: 'https://www.example.com' }]
    vi.stubGlobal('fetch', cloro(() => answer(gapped)))
    const rows = (await createCloroSeoAdapter(credentials).execute(depth30)).results.marketRankings.map(marketRankingRow)
    expect(rows.map(row => [row.depth, row.rankOrganic, row.topCompetitor, row.rivalAhead, row.rankGap])).toEqual([
      [3, 27, { domain: 'rival.com', rankOrganic: 24 }, false, null],
      [3, 27, { domain: 'downtown-rival.com', rankOrganic: 3 }, true, null],
    ])
    expect(countMarketRankings(rows)).toMatchObject({ queries: 2, ranks21Plus: 2, rivalAhead: 1 })
  })

  it('settles a fractional charge at whole microUSD, rounded up', async () => {
    // A successful redirect lookup costs 0.1 credits, and cloro sends it as `X-Credits-Charged: 0.1`.
    const charged = (credits: string) => () => Response.json({ url: page }, { headers: { 'X-Credits-Charged': credits, 'X-Request-ID': 'goto-1' } })
    for (const [creditMicros, credits, costMicros] of [
      [800, '0.1', 80], [805, '0.1', 81], [800, '0.10', 80], [805, '2.5', 2_013], [800, '1e-1', null], [800, '-0.1', null], [800, '0.1.0', null],
    ] as const) {
      vi.stubGlobal('fetch', cloro(() => answer(organic), lookUp(charged(credits))))
      const result = await createCloroSeoAdapter({ ...credentials, creditMicros }).execute(request)
      expect(result.tasks[2], `${credits} credits at ${creditMicros} microUSD`).toEqual({ remoteTaskId: 'goto-1', statusCode: 200, costMicros })
    }
  })

  it('gives the runner a deadline that covers a whole cloro search', () => {
    // Two 6-minute requests (the search and one redirect lookup) and two 30-second waits before retries.
    expect(createCloroSeoAdapter(credentials).requestTimeoutMs).toBe(780_000)
  })

  it('keeps the ranking when the redirect does not resolve, with the lookup on the receipts', async () => {
    for (const [goto, receipt] of [
      [() => resolvedTo('', 502), { statusCode: 502, costMicros: 0 }],
      [() => Promise.reject(new TypeError('socket hang up')), { statusCode: null, costMicros: null }],
      [() => resolvedTo(redirect), { statusCode: 200, costMicros: 80 }],
    ] as const) {
      vi.stubGlobal('fetch', cloro(() => answer(organic), lookUp(goto)))
      const result = await createCloroSeoAdapter(credentials).execute(request)
      expect(result).toMatchObject({ outcome: SeoAdapterOutcomes.completed, tasks: [{ costMicros: 4_000 }, { costMicros: 80 }, receipt] })
      expect(result.results.marketRankings[0]).toMatchObject({ rankOrganic: 5, url: null })
    }
  })

  it('fails a search that checked nothing but keeps the charge', async () => {
    for (const results of [null, [], [{ position: 1, link: null, displayedLink: '' }]]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(answer(results)))
      const result = await createCloroSeoAdapter(credentials).execute(request)
      expect(result).toMatchObject({ outcome: SeoAdapterOutcomes.failed, tasks: [{ costMicros: 4_000 }], results: { marketRankings: [] } })
      expect(result.retryable).toBeUndefined()
    }
  })

  it('records a refusal as free and retries only a throttle', async () => {
    const fetchMock = cloro(() => answer(organic))
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'Retry-After': '0' } }))
    vi.stubGlobal('fetch', fetchMock)
    expect((await createCloroSeoAdapter(credentials).execute(request)).outcome).toBe(SeoAdapterOutcomes.completed)
    // The throttled search, its retry, and two lookups.
    expect(fetchMock).toHaveBeenCalledTimes(4)
    for (const status of [400, 401, 403, 500]) {
      const refused = vi.fn().mockResolvedValue(new Response('{"error":"private upstream text"}', { status }))
      vi.stubGlobal('fetch', refused)
      const result = await createCloroSeoAdapter(credentials).execute(request)
      expect(result).toMatchObject({ outcome: SeoAdapterOutcomes.failed, error: 'SEO provider rejected the request.', tasks: [{ statusCode: status, costMicros: 0 }] })
      expect(refused).toHaveBeenCalledTimes(1)
    }
  })

  it('asks for reconciliation when the charge is unknown', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('socket hang up')))
    const lost = await createCloroSeoAdapter(credentials).execute(request)
    expect(lost).toMatchObject({ outcome: SeoAdapterOutcomes.unknown, tasks: [{ remoteTaskId: null, statusCode: null, costMicros: null }] })
    vi.stubGlobal('fetch', cloro(() => answer(organic, { 'X-Request-ID': 'request-2' })))
    const unpriced = await createCloroSeoAdapter(credentials).execute(request)
    expect(unpriced).toMatchObject({ outcome: SeoAdapterOutcomes.completed, tasks: [{ remoteTaskId: 'request-2', costMicros: null }, { remoteTaskId: 'goto-1', costMicros: 80 }, { remoteTaskId: 'goto-1', costMicros: 80 }] })
  })

  it('sends nothing when the refresh is cancelled first', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const controller = new AbortController()
    controller.abort()
    const result = await createCloroSeoAdapter(credentials).execute(request, { signal: controller.signal })
    expect(result).toMatchObject({ outcome: SeoAdapterOutcomes.failed, tasks: [{ costMicros: 0 }] })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keys the funding ledger to the API key without exposing it', () => {
    const first = createCloroSeoAdapter(credentials).accountKey
    expect(createCloroSeoAdapter({ ...credentials, apiKey: ' private-key ' }).accountKey).toBe(first)
    expect(createCloroSeoAdapter({ ...credentials, apiKey: 'other-key' }).accountKey).not.toBe(first)
    expect(first).not.toContain('private-key')
  })
})
