import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { SearchCrawlers, type LocalBlockCheck } from '@canonry/canonry-contracts'
import { describe, expect, it, onTestFinished } from 'vitest'
import { checkSiteBlocks } from '../src/discoverability.js'
import { SyncRunStopped } from '../src/sync-claim.js'

const SITE = 'https://example.com'
const clear = { localBlocked: false, localBlockReason: null }
const unknown = { localBlocked: null, localBlockReason: null }
const blockedBy = (localBlockReason: string) => ({ localBlocked: true, localBlockReason })
type Reply = () => Response
const html = (body = '', headers: Record<string, string> = {}): Reply => () => new Response(body, { headers: { 'content-type': 'text/html', ...headers } })
const status = (code: number, headers?: Record<string, string>): Reply => () => new Response('', { status: code, headers })

/** Checks `paths` against a site that answers from `routes` (404 otherwise); an array answers in turn. */
async function check(paths: string[], routes: Record<string, Reply | Reply[]>, extra: Partial<Parameters<typeof checkSiteBlocks>[0]> = {}) {
  const requests: string[] = []
  const waits: number[] = []
  const saved: Record<string, LocalBlockCheck> = {}
  const counts = await checkSiteBlocks({
    urls: paths.map((path) => SITE + path),
    crawler: SearchCrawlers.googlebot,
    connectedSite: SITE,
    assertRunning: () => {},
    save: (url, result) => { saved[url.slice(SITE.length)] = result },
    fetchImpl: async (url) => {
      const path = url.slice(SITE.length)
      requests.push(path)
      const route = routes[path] ?? status(404)
      return (Array.isArray(route) ? route.shift()! : route)()
    },
    sleep: async (ms) => { waits.push(ms) },
    ...extra,
  })
  return { saved, requests, waits, counts }
}

describe('checkSiteBlocks', () => {
  it('names the signal that blocks each page, reading robots.txt once and never a page it disallows', async () => {
    const { saved, requests, counts } = await check(['/hidden/a', '/open', '/meta', '/header', '/file.pdf'], {
      '/robots.txt': () => new Response('User-agent: *\nDisallow: /hidden/'),
      '/open': html('<title>Open</title>'),
      '/meta': html('<meta name="robots" content="noindex">'),
      '/header': html('', { 'x-robots-tag': 'noindex' }),
      '/file.pdf': () => new Response('<meta name="robots" content="noindex">', { headers: { 'content-type': 'application/pdf' } }),
    })
    expect(saved).toEqual({
      '/hidden/a': blockedBy('robots-disallow'), '/open': clear, '/meta': blockedBy('meta-noindex'),
      '/header': blockedBy('x-robots-tag-noindex'), '/file.pdf': clear,
    })
    expect(requests.filter((path) => path === '/robots.txt')).toHaveLength(1)
    expect(requests).not.toContain('/hidden/a')
    expect(counts).toEqual({ checked: 5, blocked: 3, unknown: 0 })
  })

  it('reports a page it could not read as unknown, and a missing robots.txt as no rules', async () => {
    const { saved, requests } = await check(['/gone', '/refused', '/open'], { '/refused': status(403), '/open': html() })
    expect(saved).toEqual({ '/gone': unknown, '/refused': unknown, '/open': clear })
    expect(requests.filter((path) => path === '/gone')).toHaveLength(1)
  })

  it.each([403, 429, 503])('does not clear a page while robots.txt answers %i, but still reports a proven block', async (code) => {
    const { saved } = await check(['/open', '/meta'], {
      '/robots.txt': status(code), '/open': html(), '/meta': html('<meta name="robots" content="noindex">'),
    })
    expect(saved).toEqual({ '/open': unknown, '/meta': blockedBy('meta-noindex') })
  })

  it.each([429, 503])('waits as long as a %i asks, then reads the page', async (code) => {
    const { saved, waits } = await check(['/busy'], { '/busy': [status(code, { 'retry-after': '60' }), html()] })
    expect(saved).toEqual({ '/busy': clear })
    expect(waits).toEqual([60_000])
  })

  it('does not hold the run for a longer wait', async () => {
    const { saved, waits } = await check(['/busy'], { '/busy': status(503, { 'retry-after': '3600' }) })
    expect(saved).toEqual({ '/busy': unknown })
    expect(waits).toEqual([])
  })

  it('reads robots.txt again for the address a page redirects to', async () => {
    const landed = (path: string): Reply => () => Object.defineProperty(html()(), 'url', { value: SITE + path })
    const { saved } = await check(['/moved', '/kept'], {
      '/robots.txt': () => new Response('User-agent: *\nDisallow: /hidden/'), '/moved': landed('/hidden/a'), '/kept': landed('/new'),
    })
    expect(saved).toEqual({ '/moved': blockedBy('robots-disallow'), '/kept': clear })
  })

  it('does not clear a page or a robots.txt longer than it reads, or a page in an encoding it cannot', async () => {
    const pages = await check(['/long', '/utf16'], {
      '/long': html('x'.repeat(2 * 1024 * 1024 + 1)),
      '/utf16': () => new Response(Buffer.from('<meta name="robots" content="noindex">', 'utf16le'), { headers: { 'content-type': 'text/html' } }),
    })
    expect(pages.saved).toEqual({ '/long': unknown, '/utf16': unknown })
    // The cut falls inside the last rule, which would otherwise read "Disallow: /".
    const rules = 'User-agent: *\nDisallow: /early\n'
    const cut = '\nDisallow: /'
    const long = `${rules}#${'x'.repeat(500 * 1024 - rules.length - cut.length - 1)}${cut}private`
    const robots = await check(['/early', '/open'], { '/robots.txt': () => new Response(long), '/open': html() })
    expect(robots.saved).toEqual({ '/early': blockedBy('robots-disallow'), '/open': unknown })
  })

  it('reads a status, not the words of an address', async () => {
    const paths = Array.from({ length: 20 }, (_, i) => `/throttle-${i}`)
    const { counts, waits } = await check(paths, {})
    expect(counts.checked).toBe(20)
    expect(waits).toEqual([])
  })

  it('passes over an address it cannot parse, and a result it cannot store', async () => {
    const seen: string[] = []
    const urls = [...Array.from({ length: 9 }, () => '/relative'), `${SITE}/open`]
    const { counts } = await check([], {}, { urls, save: (url) => { seen.push(url); throw new Error('database is locked') } })
    expect(seen).toEqual(urls)
    expect(counts.checked).toBe(10)
  })

  it('stops asking a site that is down, and leaves the remaining pages unchecked', async () => {
    const paths = Array.from({ length: 40 }, (_, i) => `/p${i}`)
    const { counts } = await check(paths, {}, { fetchImpl: async () => { throw new Error('connect ECONNREFUSED') } })
    expect(counts.checked).toBeLessThan(10)
    expect(counts.unknown).toBe(counts.checked)
    // Failures count only in a row: a page that answers starts the count again.
    const flaky = await check(paths, {}, { fetchImpl: async (url) => {
      if (Number(/\d+$/u.exec(url)?.[0]) % 2) throw new Error('connect ECONNREFUSED')
      return html()()
    } })
    expect(flaky.counts.checked).toBe(40)
    // A 404 is an answer, so a sitemap full of missing pages is still read to its end.
    expect((await check(paths, {})).counts.checked).toBe(40)
  })

  it('stops at its time budget', async () => {
    let clock = 0
    const { counts } = await check(Array.from({ length: 40 }, (_, i) => `/p${i}`), {}, { now: () => (clock += 60_000) })
    expect(counts.checked).toBeLessThan(12)
  })

  it('ends with the stop of a cancelled run, sending nothing more', async () => {
    let requests = 0
    await expect(check(['/a', '/b'], {}, {
      assertRunning: () => { if (requests > 0) throw new SyncRunStopped() },
      fetchImpl: async () => { requests += 1; return new Response('', { status: 404 }) },
    })).rejects.toBeInstanceOf(SyncRunStopped)
    expect(requests).toBe(1)
  })

  it('ends a long wait soon after the run is cancelled', async () => {
    let running = true
    await expect(check(['/busy'], { '/busy': status(503, { 'retry-after': '60' }) }, {
      assertRunning: () => { if (!running) throw new SyncRunStopped() },
      sleep: () => { running = false; return new Promise(() => {}) },
    })).rejects.toBeInstanceOf(SyncRunStopped)
  })

  it('ends a request still under way when its time runs out, and reports the page as unknown', async () => {
    let clock = 0
    const { saved } = await check(['/stuck'], {}, {
      now: () => clock,
      fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
        clock = 11 * 60_000
        signal!.addEventListener('abort', () => reject(signal!.reason as Error))
      }),
    })
    expect(saved).toEqual({ '/stuck': unknown })
  })

  it('reads a local site only for the project connected to it', async () => {
    const requests: string[] = []
    const server = http.createServer((req, res) => {
      requests.push(req.url!)
      res.writeHead(req.url === '/robots.txt' ? 404 : 200, { 'content-type': 'text/html' }).end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    onTestFinished(() => { server.close() })
    const local = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const real = { urls: [`${local}/admin`], fetchImpl: undefined }

    const outsider = await check([], {}, real)
    expect(requests).toEqual([])
    expect(outsider).toMatchObject({ counts: { unknown: 1 }, waits: [] })
    expect((await check([], {}, { ...real, connectedSite: local })).counts).toEqual({ checked: 1, blocked: 0, unknown: 0 })
    expect(requests).toEqual(['/robots.txt', '/admin'])
  })
})
