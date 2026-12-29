import { describe, it, expect } from 'vitest'
import { deriveIndexCoverage, latestPageInspections, lostIndexing } from '../src/index-coverage.js'

/**
 * The invariant that matters most here is the three-state one. Collapsing
 * "unknown" into "not-indexed" would turn every unmeasured page into a
 * reported problem the moment coverage stopped being truncated to 50 pages —
 * a fabricated regression at exactly the wrong moment.
 */
describe('deriveIndexCoverage', () => {
  it('treats an impression as proof of indexing, with no inspection needed', () => {
    const out = deriveIndexCoverage({
      pages: [
        { page: '/a', impressions: 90 },
        { page: '/b', impressions: 1 },
      ],
    })

    expect(out.states.get('/a')).toBe('indexed')
    expect(out.states.get('/b')).toBe('indexed')
    expect(out.indexed).toBe(2)
    expect(out.derivedFromImpressions).toBe(2)
    expect(out.verifiedByInspection).toBe(0)
  })

  it('reports a page with no impressions and no inspection as unknown, NOT not-indexed', () => {
    const out = deriveIndexCoverage({ pages: [{ page: '/quiet', impressions: 0 }] })

    expect(out.states.get('/quiet')).toBe('unknown')
    expect(out.unknown).toBe(1)
    expect(out.notIndexed).toBe(0)
  })

  it('uses the inspection verdict when there are no impressions to go on', () => {
    const out = deriveIndexCoverage({
      pages: [{ page: '/a', impressions: 0 }, { page: '/b', impressions: 0 }],
      inspections: [
        { url: '/a', indexingState: 'INDEXING_ALLOWED' },
        { url: '/b', indexingState: 'BLOCKED_BY_ROBOTS_TXT', coverageState: 'Blocked by robots.txt' },
      ],
    })

    expect(out.states.get('/a')).toBe('indexed')
    expect(out.states.get('/b')).toBe('not-indexed')
    expect(out.reasonBreakdown).toEqual({ 'Blocked by robots.txt': 1 })
    expect(out.verifiedByInspection).toBe(2)
  })

  it('lets impressions override a stale not-indexed inspection', () => {
    // The page was blocked, someone fixed it, and it now ranks. Google serving
    // it is newer and stronger evidence than an inspection from before the fix.
    const out = deriveIndexCoverage({
      pages: [{ page: '/fixed', impressions: 40 }],
      inspections: [{ url: '/fixed', indexingState: 'BLOCKED_BY_ROBOTS_TXT', coverageState: 'Blocked by robots.txt' }],
    })

    expect(out.states.get('/fixed')).toBe('indexed')
    expect(out.notIndexed).toBe(0)
    expect(out.reasonBreakdown).toEqual({})
  })

  it('includes pages that were inspected but never appeared in the window', () => {
    // Dropping these would silently shrink the denominator and flatter coverage.
    const out = deriveIndexCoverage({
      pages: [{ page: '/ranks', impressions: 10 }],
      inspections: [{ url: '/never-ranked', indexingState: 'INDEXING_ALLOWED' }],
    })

    expect(out.states.size).toBe(2)
    expect(out.states.get('/never-ranked')).toBe('indexed')
    expect(out.indexed).toBe(2)
  })

  it('sums impressions across the multiple rows one page produces', () => {
    // Search analytics is dimensioned by query, so one page arrives many times.
    const out = deriveIndexCoverage({
      pages: [
        { page: '/a', impressions: 0 },
        { page: '/a', impressions: 3 },
        { page: '/a', impressions: 0 },
      ],
    })

    expect(out.states.get('/a')).toBe('indexed')
    expect(out.indexed).toBe(1)
    expect(out.states.size).toBe(1)
    expect([out.notIndexed, out.unknown, out.derivedFromImpressions, out.verifiedByInspection]).toEqual([0, 0, 1, 0])
  })

  it('conserves every page across the three buckets', () => {
    const out = deriveIndexCoverage({
      pages: [
        { page: '/ranks', impressions: 5 },
        { page: '/quiet', impressions: 0 },
        { page: '/blocked', impressions: 0 },
      ],
      inspections: [{ url: '/blocked', indexingState: 'BLOCKED_BY_ROBOTS_TXT', coverageState: 'Blocked' }],
    })

    expect(out.indexed + out.notIndexed + out.unknown).toBe(out.states.size)
    expect(out.states.size).toBe(3)
    expect([out.indexed, out.notIndexed, out.unknown]).toEqual([1, 1, 1])
  })

  it('scales to a site far past the inspection quota without inspecting anything', () => {
    // 5,000 pages is 9.9 hours and 2.5x the daily quota to inspect. Derivation
    // resolves the ranked ones for free; the rest are honestly unknown.
    const pages = Array.from({ length: 5000 }, (_, i) => ({ page: `/p${i}`, impressions: i % 2 === 0 ? 1 : 0 }))
    const out = deriveIndexCoverage({ pages })

    expect(out.indexed).toBe(2500)
    expect(out.unknown).toBe(2500)
    expect(out.notIndexed).toBe(0)
    expect(out.verifiedByInspection).toBe(0)
  })

  it('returns empty rather than throwing on no data at all', () => {
    const out = deriveIndexCoverage({ pages: [] })
    expect([out.indexed, out.notIndexed, out.unknown]).toEqual([0, 0, 0])
    expect(out.states.size).toBe(0)
  })
})

describe('latestPageInspections', () => {
  const look = (url: string, inspectedAt: string, indexingState = 'INDEXING_ALLOWED') => ({ url, inspectedAt, indexingState })

  it('counts every address of a page once and lets the address the project serves speak for it', () => {
    const pages = latestPageInspections([
      look('http://www.site.example/booking', '2026-12-01'),
      look('https://site.example/booking', '2026-12-02', 'BLOCKED'),
      // Newer looks at other addresses of the pages above and below do not replace their answers.
      look('https://site.example/booking?start=2026-01-28', '2026-12-09', 'REDIRECT'),
      look('http://site.example/', '2026-12-09', 'REDIRECT'),
      look('https://old.example/', '2026-12-08', 'REDIRECT'),
      look('https://site.example', '2026-12-03'),
      look('https://old.example/moved/', '2026-12-04'),
      // The project's own host outranks https on another one.
      look('http://site.example/plain', '2026-12-01', 'BLOCKED'),
      look('https://old.example/plain', '2026-12-05'),
      // Nothing says whether www is served: the indexed address speaks, though the other is newer.
      look('https://www.site.example/www', '2026-12-01'),
      look('https://site.example/www', '2026-12-02', 'REDIRECT'),
    ], 'https://www.Site.example/')

    expect([...pages].map(([path, { latest }]) => [path, latest.url, latest.indexingState])).toEqual(expect.arrayContaining([
      ['/booking', 'https://site.example/booking', 'BLOCKED'],
      ['/', 'https://site.example', 'INDEXING_ALLOWED'],
      // No address on the project's own host: the page still counts.
      ['/moved', 'https://old.example/moved/', 'INDEXING_ALLOWED'],
      ['/plain', 'http://site.example/plain', 'BLOCKED'],
      ['/www', 'https://www.site.example/www', 'INDEXING_ALLOWED'],
    ]))
    expect(pages.size).toBe(5)
  })

  it('reports lost indexing from one address, never from two addresses of a page', () => {
    const lost = (rows: ReturnType<typeof look>[]) => [...latestPageInspections(rows, 'site.example').values()].filter(lostIndexing).map(page => page.latest.url)

    expect(lost([look('https://site.example/a', '2026-12-01'), look('https://site.example/a', '2026-12-02', 'BLOCKED')])).toEqual(['https://site.example/a'])
    expect(lost([look('https://old.example/a', '2026-12-01'), look('https://site.example/a', '2026-12-02', 'BLOCKED')])).toEqual([])
    // A newer look at an equal address that was never indexed does not hide the loss.
    expect(lost([look('https://www.site.example/a', '2026-12-01'), look('https://www.site.example/a', '2026-12-02', 'BLOCKED'), look('https://site.example/a', '2026-12-03', 'BLOCKED')])).toEqual(['https://www.site.example/a'])
    // Back in the index since: only the two latest inspections count.
    expect(lost([look('https://site.example/a', '2026-12-01'), look('https://site.example/a', '2026-12-02', 'BLOCKED'), look('https://site.example/a', '2026-12-03')])).toEqual([])
  })
})
