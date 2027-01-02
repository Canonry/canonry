import { describe, it, afterEach, expect, vi } from 'vitest'
import dns from 'node:dns/promises'
import http from 'node:http'
import { gzipSync } from 'node:zlib'
import { fetchAndParseSitemap } from '../src/sitemap-parser.js'
import { runFailure } from '../src/sync-outcome.js'

function createServer(routes: Record<string, string>): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const body = routes[req.url ?? '/']
      if (body) {
        res.writeHead(200, { 'Content-Type': 'application/xml' })
        res.end(body)
      } else {
        res.writeHead(404)
        res.end('Not found')
      }
    })
    server.listen(0, () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` })
    })
  })
}

describe('fetchAndParseSitemap', () => {
  let server: http.Server | null = null

  afterEach(() => {
    vi.restoreAllMocks()
    if (server) {
      server.close()
      server = null
    }
  })

  it('parses a simple sitemap with <loc> entries', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/</loc></url>
  <url><loc>https://example.com/about</loc></url>
  <url><loc>https://example.com/blog</loc></url>
</urlset>`

    const s = await createServer({ '/sitemap.xml': xml })
    server = s.server

    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)
    expect(urls.length).toBe(3)
    expect(urls.includes('https://example.com/')).toBeTruthy()
    expect(urls.includes('https://example.com/about')).toBeTruthy()
    expect(urls.includes('https://example.com/blog')).toBeTruthy()
  })

  it('deduplicates URLs', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/</loc></url>
  <url><loc>https://example.com/</loc></url>
  <url><loc>https://example.com/about</loc></url>
</urlset>`

    const s = await createServer({ '/sitemap.xml': xml })
    server = s.server

    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)
    expect(urls.length).toBe(2)
  })

  it('handles sitemap index files', async () => {
    const childSitemap = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/page1</loc></url>
  <url><loc>https://example.com/page2</loc></url>
</urlset>`

    // Use a dynamic handler so the index can reference itself
    const s = await new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.url === '/child-sitemap.xml') {
          res.writeHead(200, { 'Content-Type': 'application/xml' })
          res.end(childSitemap)
        } else if (req.url === '/sitemap.xml') {
          const addr = srv.address()
          const port = typeof addr === 'object' && addr ? addr.port : 0
          const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>http://127.0.0.1:${port}/child-sitemap.xml</loc></sitemap>
</sitemapindex>`
          res.writeHead(200, { 'Content-Type': 'application/xml' })
          res.end(indexXml)
        } else {
          res.writeHead(404)
          res.end('Not found')
        }
      })
      srv.listen(0, () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` })
      })
    })
    server = s.server

    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)
    expect(urls.length).toBe(2)
    expect(urls.includes('https://example.com/page1')).toBeTruthy()
    expect(urls.includes('https://example.com/page2')).toBeTruthy()
  })

  it('throws when sitemap returns 404', async () => {
    const s = await createServer({})
    server = s.server

    await expect(() => fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)).rejects.toThrow('404')
  })

  it('returns empty array for sitemap with no URLs', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
</urlset>`

    const s = await createServer({ '/sitemap.xml': xml })
    server = s.server

    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)
    expect(urls.length).toBe(0)
  })

  it('decompresses gzipped sitemap bodies', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/page1</loc></url>
  <url><loc>https://example.com/page2</loc></url>
</urlset>`
    const gz = gzipSync(xml)

    const srv = http.createServer((req, res) => {
      if (req.url === '/sitemap.xml.gz') {
        // Static .gz file at rest — no Content-Encoding header.
        res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
        res.end(gz)
      } else {
        res.writeHead(404)
        res.end()
      }
    })
    const s = await new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      srv.listen(0, () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` })
      })
    })
    server = s.server

    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml.gz`, s.baseUrl)
    expect(urls.length).toBe(2)
    expect(urls.includes('https://example.com/page1')).toBeTruthy()
    expect(urls.includes('https://example.com/page2')).toBeTruthy()
  })

  it('skips child sitemaps that 404 instead of failing the whole index', async () => {
    const childOk = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/page-from-good-child</loc></url>
</urlset>`

    const s = await new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.url === '/child-good.xml') {
          res.writeHead(200, { 'Content-Type': 'application/xml' })
          res.end(childOk)
        } else if (req.url === '/sitemap.xml') {
          const addr = srv.address()
          const port = typeof addr === 'object' && addr ? addr.port : 0
          const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>http://127.0.0.1:${port}/child-good.xml</loc></sitemap>
  <sitemap><loc>http://127.0.0.1:${port}/child-missing.xml</loc></sitemap>
</sitemapindex>`
          res.writeHead(200, { 'Content-Type': 'application/xml' })
          res.end(indexXml)
        } else {
          res.writeHead(404)
          res.end('Not found')
        }
      })
      srv.listen(0, () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` })
      })
    })
    server = s.server

    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)
    expect(urls).toEqual(['https://example.com/page-from-good-child'])
  })

  it('runs beforeRequest before each file it fetches, and stops the walk where it throws', async () => {
    const requested: string[] = []
    const s = await new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      const srv = http.createServer((req, res) => {
        requested.push(req.url ?? '')
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        res.writeHead(200, { 'Content-Type': 'application/xml' })
        if (req.url === '/sitemap.xml') {
          res.end(`<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${['a', 'b', 'c'].map((name) => `  <sitemap><loc>http://127.0.0.1:${port}/child-${name}.xml</loc></sitemap>`).join('\n')}
</sitemapindex>`)
          return
        }
        res.end(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com${req.url}/page</loc></url>
</urlset>`)
      })
      srv.listen(0, () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` })
      })
    })
    server = s.server
    const files = ['/sitemap.xml', '/child-a.xml', '/child-b.xml', '/child-c.xml']

    // While the hook allows it, it runs once per file and the walk reads every child.
    let checks = 0
    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl, { beforeRequest: () => { checks++ } })
    expect(checks).toBe(files.length)
    expect(requested).toEqual(files)
    expect(urls).toEqual(files.slice(1).map((file) => `https://example.com${file}/page`))

    // A refusal before the second child is thrown, not skipped like a failed
    // child, and no file after it is fetched.
    requested.length = 0
    const refusal = new Error('the run was cancelled')
    let calls = 0
    await expect(fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl, {
      beforeRequest: () => {
        if (++calls === 3) throw refusal
      },
    })).rejects.toBe(refusal)
    expect(requested).toEqual(files.slice(0, 2))
  })

  it('rejects sitemap URLs that resolve to private / metadata ranges (SSRF guard)', async () => {
    // Literal addresses exercise the egress policy without DNS.
    await expect(() => fetchAndParseSitemap('http://169.254.169.254/sitemap.xml')).rejects.toThrow(/rejected/)
    await expect(() => fetchAndParseSitemap('http://10.0.0.5/sitemap.xml')).rejects.toThrow(/rejected/)
    await expect(() => fetchAndParseSitemap('http://192.168.1.1/sitemap.xml')).rejects.toThrow(/rejected/)
    // Non-http(s) schemes are rejected too.
    await expect(() => fetchAndParseSitemap('file:///etc/passwd')).rejects.toThrow(/rejected/)
  })

  it('reports a sitemap host that does not resolve as a fetch failure, not a rejection', async () => {
    vi.spyOn(dns, 'resolve4').mockResolvedValue([])
    vi.spyOn(dns, 'resolve6').mockResolvedValue([])

    await expect(() => fetchAndParseSitemap('https://gone.example.test/sitemap.xml'))
      .rejects.toThrow(new Error('Failed to fetch sitemap at https://gone.example.test/sitemap.xml: Could not resolve gone.example.test'))
  })

  it('follows a same-origin redirect to the sitemap', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/moved</loc></url>
</urlset>`
    const srv = http.createServer((req, res) => {
      if (req.url === '/sitemap.xml') {
        res.writeHead(301, { Location: '/sitemap_index.xml' })
        res.end()
      } else if (req.url === '/sitemap_index.xml') {
        res.writeHead(200, { 'Content-Type': 'application/xml' })
        res.end(xml)
      } else {
        res.writeHead(404)
        res.end()
      }
    })
    const s = await new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` })
      })
    })
    server = s.server

    expect(await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)).toEqual(['https://example.com/moved'])
  })

  // The redirect is checked like the first request. 0.0.0.0 reaches this
  // host, so an unchecked redirect there would show up as a served request.
  it.each([
    ['the metadata address', () => 'http://169.254.169.254/latest/meta-data/'],
    ['the unspecified address', (port: number) => `http://0.0.0.0:${port}/internal.xml`],
  ])('refuses a sitemap that redirects to %s', async (_name, location) => {
    const served: string[] = []
    const srv = http.createServer((req, res) => {
      served.push(req.url ?? '')
      if (req.url === '/sitemap.xml') {
        const addr = srv.address()
        res.writeHead(302, { Location: location(typeof addr === 'object' && addr ? addr.port : 0) })
        res.end()
      } else {
        res.writeHead(200, { 'Content-Type': 'application/xml' })
        res.end('<urlset><url><loc>https://internal.example/secret</loc></url></urlset>')
      }
    })
    const s = await new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` })
      })
    })
    server = s.server

    const error = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl).catch((err: unknown) => err)
    expect(runFailure(error)).toMatchObject({ reasonCode: 'BLOCKED_UNSAFE_URL' })
    const port = Number(new URL(s.baseUrl).port)
    expect(error).toMatchObject({
      message: `Sitemap ${s.baseUrl}/sitemap.xml rejected: Refused to connect to ${new URL(location(port)).host}: outside the selected local site`,
    })
    expect(served).toEqual(['/sitemap.xml'])
  })

  it('limits local sitemap overrides and nested files to the selected local site', async () => {
    const served: string[] = []
    const routes: Record<string, string> = {}
    const s = await createServer(routes)
    server = s.server
    server.on('request', req => served.push(req.url ?? ''))
    const sitemapUrl = s.baseUrl + '/sitemap.xml'
    const alias = sitemapUrl.replace('127.0.0.1', 'external.example.com')
    vi.spyOn(dns, 'resolve4').mockResolvedValue(['127.0.0.1'])
    vi.spyOn(dns, 'resolve6').mockResolvedValue([])
    routes['/sitemap.xml'] = `<sitemapindex>
      <sitemap><loc>${s.baseUrl}/approved.xml</loc></sitemap>
      <sitemap><loc>${alias.replace('sitemap.xml', 'secret.xml')}</loc></sitemap>
    </sitemapindex>`
    routes['/approved.xml'] = '<urlset><url><loc>https://example.com/about</loc></url></urlset>'
    routes['/secret.xml'] = '<urlset><url><loc>https://internal.example/private</loc></url></urlset>'
    for (const url of [sitemapUrl, alias]) {
      const error = await fetchAndParseSitemap(url, new URL(alias).origin).catch((err: unknown) => err)
      expect(runFailure(error)).toMatchObject({ reasonCode: 'BLOCKED_UNSAFE_URL' })
    }
    expect(served).toEqual([])
    expect(await fetchAndParseSitemap(sitemapUrl, s.baseUrl)).toEqual(['https://example.com/about'])
    expect(served).toEqual(['/sitemap.xml', '/approved.xml'])
  })

  it('rejects a nested sitemap-index entry pointing at an internal host', async () => {
    // The index itself is on an allowed loopback host, but it references a
    // child sitemap on a blocked private IP — the child fetch must be guarded
    // too. A blocked child is treated like any other failing child (skipped),
    // so the run yields only the safe entries.
    const s = await new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.url === '/sitemap.xml') {
          const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>http://169.254.169.254/child.xml</loc></sitemap>
</sitemapindex>`
          res.writeHead(200, { 'Content-Type': 'application/xml' })
          res.end(indexXml)
        } else {
          res.writeHead(404)
          res.end()
        }
      })
      srv.listen(0, () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` })
      })
    })
    server = s.server

    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)
    expect(urls).toEqual([])
  })

  it('does not refetch a child sitemap referenced more than once', async () => {
    const childCalls: string[] = []
    const childXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://example.com/dedup-page</loc></url>
</urlset>`

    const s = await new Promise<{ server: http.Server; baseUrl: string }>((resolve) => {
      const srv = http.createServer((req, res) => {
        if (req.url === '/child.xml') {
          childCalls.push(req.url)
          res.writeHead(200, { 'Content-Type': 'application/xml' })
          res.end(childXml)
        } else if (req.url === '/sitemap.xml') {
          const addr = srv.address()
          const port = typeof addr === 'object' && addr ? addr.port : 0
          const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap><loc>http://127.0.0.1:${port}/child.xml</loc></sitemap>
  <sitemap><loc>http://127.0.0.1:${port}/child.xml</loc></sitemap>
</sitemapindex>`
          res.writeHead(200, { 'Content-Type': 'application/xml' })
          res.end(indexXml)
        } else {
          res.writeHead(404)
          res.end()
        }
      })
      srv.listen(0, () => {
        const addr = srv.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        resolve({ server: srv, baseUrl: `http://127.0.0.1:${port}` })
      })
    })
    server = s.server

    const urls = await fetchAndParseSitemap(`${s.baseUrl}/sitemap.xml`, s.baseUrl)
    expect(urls).toEqual(['https://example.com/dedup-page'])
    expect(childCalls.length).toBe(1)
  })
})
