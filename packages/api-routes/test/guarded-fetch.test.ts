import type { AddressInfo } from 'node:net'
import tls from 'node:tls'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createGuardedFetch, EgressFailedError, EgressRefusedError, GUARDED_FETCH_MAX_REDIRECTS } from '../src/guarded-fetch.js'
import { resolveWebhookTarget, type ResolveWebhookTargetOptions, type ResolveWebhookTargetResult } from '../src/webhooks.js'
import { startRecordingSite, type RecordingSite } from './recording-site-fixture.js'

/**
 * Every test talks to a real socket. `site.example.test` never resolves in
 * real DNS, so a request that reaches the fixture under that name proves the
 * connection went to the address the policy checked.
 */
const PUBLIC_SITE = 'site.example.test'

/**
 * Treats the fixture as the public site `site.example.test`. It is dialed at
 * 0.0.0.0, which reaches the fixture's socket but, unlike 127.0.0.1, is not a
 * loopback address. Every other hop meets the real policy with `options`, so
 * by default loopback is refused, as on a cloud deployment.
 */
function publicFixturePolicy(options: ResolveWebhookTargetOptions = {}) {
  return async (url: string): Promise<ResolveWebhookTargetResult> => {
    const parsed = new URL(url)
    if (parsed.hostname === PUBLIC_SITE) return { ok: true, target: { url: parsed, address: '0.0.0.0', family: 4 } }
    return resolveWebhookTarget(url, options)
  }
}

let site: RecordingSite | undefined
let otherSite: RecordingSite | undefined

afterEach(async () => {
  await site?.close()
  await otherSite?.close()
  site = undefined
  otherSite = undefined
})

describe('createGuardedFetch', () => {
  test('dials the checked address and follows a same-origin redirect with its credentials', async () => {
    site = await startRecordingSite((request, response) => {
      if (request.path === '/wp-json') {
        response.writeHead(301, { Location: '/wp-json/' }).end()
        return
      }
      response.writeHead(200, { 'Content-Type': 'text/plain' }).end('routes')
    })
    const guardedFetch = createGuardedFetch({ resolveTarget: publicFixturePolicy() })

    const response = await guardedFetch(`http://${PUBLIC_SITE}:${site.port}/wp-json`, {
      headers: { Authorization: 'Basic d3A6cGFzcw==' },
    })

    expect(response.status).toBe(200)
    expect(await response.text()).toBe('routes')
    expect(site.requests.map(({ path, headers }) => ({ path, host: headers.host, authorization: headers.authorization }))).toEqual([
      { path: '/wp-json', host: `${PUBLIC_SITE}:${site.port}`, authorization: 'Basic d3A6cGFzcw==' },
      { path: '/wp-json/', host: `${PUBLIC_SITE}:${site.port}`, authorization: 'Basic d3A6cGFzcw==' },
    ])
  })

  test('offers the hostname, not the pinned address, as the TLS server name', async () => {
    // The endpoint records the server name the client offers and ends the
    // handshake right there, so no certificate is needed to see it.
    const offered: string[] = []
    const server = tls.createServer({
      SNICallback: (servername, callback) => {
        offered.push(servername)
        callback(new Error('the fixture ends the handshake'))
      },
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo

    try {
      await expect(createGuardedFetch({ resolveTarget: publicFixturePolicy() })(`https://${PUBLIC_SITE}:${port}/`)).rejects.toThrow()
      expect(offered).toEqual([PUBLIC_SITE])
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  test('refuses a first hop the policy refuses without dialing it', async () => {
    site = await startRecordingSite((_request, response) => response.writeHead(200).end('internal'))

    await expect(createGuardedFetch()(`http://127.0.0.1:${site.port}/`))
      .rejects.toThrow(new EgressRefusedError(`Refused to connect to 127.0.0.1:${site.port}: must not resolve to a private or loopback address`, false))
    expect(site.requests).toEqual([])
  })

  test.each([
    ['an IPv4 loopback literal', (port: number) => `http://127.0.0.1:${port}/internal`, 'must not resolve to a private or loopback address'],
    ['an IPv6 loopback literal', (port: number) => `http://[::1]:${port}/internal`, 'must not resolve to a private or loopback address'],
    ['the unspecified address, which reaches this host', (port: number) => `http://0.0.0.0:${port}/internal`, 'must not resolve to a private or loopback address'],
    ['the metadata address', () => 'http://169.254.169.254/latest/meta-data/', 'must not resolve to a private or loopback address'],
    ['a file URL', () => 'file:///etc/passwd', 'must use http or https scheme'],
  ])('refuses a redirect to %s without dialing it', async (_name, location, reason) => {
    site = await startRecordingSite((request, response, port) => {
      if (request.path === '/start') {
        response.writeHead(302, { Location: location(port) }).end()
        return
      }
      response.writeHead(200).end('internal')
    })
    const guardedFetch = createGuardedFetch({ resolveTarget: publicFixturePolicy() })

    const refused = guardedFetch(`http://${PUBLIC_SITE}:${site.port}/start`)

    await expect(refused).rejects.toBeInstanceOf(EgressRefusedError)
    await expect(refused).rejects.toThrow(reason)
    // The site chose this target, so a caller reports it as the site's failure.
    await expect(refused).rejects.toMatchObject({ redirected: true })
    expect(site.requests.map(({ path }) => path)).toEqual(['/start'])
  })

  test('refuses a redirect from a public site to loopback even where loopback is admitted', async () => {
    // A service that listens only on loopback, such as an admin port.
    otherSite = await startRecordingSite((_request, response) => response.writeHead(200).end('loopback-only secret'))
    const loopbackService = `http://127.0.0.1:${otherSite.port}/admin`
    site = await startRecordingSite((_request, response) => response.writeHead(307, { Location: loopbackService }).end())
    // Loopback is admitted, as on `canonry serve`, so only the hop it came from can refuse it.
    const guardedFetch = createGuardedFetch({ resolveTarget: publicFixturePolicy({ allowLoopback: true }) })

    const refused = guardedFetch(`http://${PUBLIC_SITE}:${site.port}/wp-json/wp/v2/pages/7`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"content":"draft"}',
    })

    await expect(refused).rejects.toThrow(new EgressRefusedError(
      `Refused to connect to 127.0.0.1:${otherSite.port}: a redirect from a site that is not on loopback must not lead to loopback`,
      true,
    ))
    expect(site.requests.map(({ path }) => path)).toEqual(['/wp-json/wp/v2/pages/7'])
    expect(otherSite.requests).toEqual([])
  })

  test('reports a name with no address as a failure to reach the site, not a refusal', async () => {
    const guardedFetch = createGuardedFetch({
      resolveTarget: (url) => resolveWebhookTarget(url, { resolveAddresses: async () => [] }),
    })

    const failed = guardedFetch('https://gone.example.test:8443/wp-json/')

    await expect(failed).rejects.toBeInstanceOf(EgressFailedError)
    await expect(failed).rejects.toThrow('Could not resolve gone.example.test')
  })

  test('checks the name again on every request, so a name that rebinds to private space is refused', async () => {
    site = await startRecordingSite((_request, response) => response.writeHead(200).end('ok'))
    const answers = [{ address: '127.0.0.1', family: 4 as const }, { address: '10.0.0.5', family: 4 as const }]
    const guardedFetch = createGuardedFetch({
      resolveTarget: (url) => resolveWebhookTarget(url, { allowLoopback: true, resolveAddresses: async () => [answers.shift()!] }),
    })

    expect((await guardedFetch(`http://${PUBLIC_SITE}:${site.port}/a`)).status).toBe(200)
    await expect(guardedFetch(`http://${PUBLIC_SITE}:${site.port}/b`))
      .rejects.toThrow(new EgressRefusedError(`Refused to connect to ${PUBLIC_SITE}:${site.port}: must not resolve to a private or loopback address`, false))
    expect(site.requests.map(({ path }) => path)).toEqual(['/a'])
  })

  test('falls back to the next checked address when the first does not answer', async () => {
    // The fixture listens on 127.0.0.1 only, so the name's first address
    // (::1) refuses the connection, or is unreachable on a host without IPv6.
    site = await startRecordingSite((_request, response) => response.writeHead(200).end('ok'))
    const guardedFetch = createGuardedFetch({
      resolveTarget: (url) => resolveWebhookTarget(url, {
        allowLoopback: true,
        resolveAddresses: async () => [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }],
      }),
    })

    const response = await guardedFetch(`http://${PUBLIC_SITE}:${site.port}/dual-stack`)

    expect(await response.text()).toBe('ok')
    expect(site.requests.map(({ path, headers }) => ({ path, host: headers.host }))).toEqual([
      { path: '/dual-stack', host: `${PUBLIC_SITE}:${site.port}` },
    ])
  })

  test('reuses keep-alive connections while the name resolves to the same checked addresses', async () => {
    site = await startRecordingSite((_request, response) => response.writeHead(200).end('ok'))
    const guardedFetch = createGuardedFetch({ resolveTarget: publicFixturePolicy() })

    for (const page of [1, 2, 3, 4, 5, 6]) {
      await (await guardedFetch(`http://${PUBLIC_SITE}:${site.port}/page-${page}`)).text()
    }

    expect(site.requests).toHaveLength(6)
    // undici may open a second connection while it releases the first, but no
    // longer one per request.
    expect(new Set(site.requests.map(({ connection }) => connection)).size).toBeLessThanOrEqual(2)
  })

  test('never sends a request over a connection pooled for other checked addresses', async () => {
    site = await startRecordingSite((_request, response) => response.writeHead(200).end('ok'))
    // Both addresses reach the fixture, so only the connections tell them apart.
    const guardedFetch = createGuardedFetch({
      resolveTarget: async (url) => {
        const parsed = new URL(url)
        return { ok: true, target: { url: parsed, address: parsed.pathname.startsWith('/a') ? '127.0.0.1' : '0.0.0.0', family: 4 } }
      },
    })

    for (const path of ['/a1', '/a2', '/a3', '/b1', '/b2', '/b3']) {
      await (await guardedFetch(`http://${PUBLIC_SITE}:${site.port}${path}`)).text()
    }

    const servedOn = (prefix: string) => new Set(site!.requests.filter(({ path }) => path.startsWith(prefix)).map(({ connection }) => connection))
    const checkedAsA = servedOn('/a')
    expect([...servedOn('/b')].filter((connection) => checkedAsA.has(connection))).toEqual([])
  })

  test('drops credentials on a cross-origin redirect and keeps the method and body of a 307', async () => {
    otherSite = await startRecordingSite((_request, response) => response.writeHead(200).end('landed'))
    const landing = `http://127.0.0.1:${otherSite.port}/landing`
    site = await startRecordingSite((_request, response) => response.writeHead(307, { Location: landing }).end())
    const guardedFetch = createGuardedFetch({ allowLoopback: true })

    const response = await guardedFetch(`http://127.0.0.1:${site.port}/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic d3A6cGFzcw==',
        Cookie: 'session=1',
        'Proxy-Authorization': 'Basic cHJveHk=',
        'Content-Type': 'application/json',
      },
      body: '{"a":1}',
    })

    expect(await response.text()).toBe('landed')
    expect(site.requests[0]!.headers.authorization).toBe('Basic d3A6cGFzcw==')
    const [landed] = otherSite.requests
    expect({
      method: landed!.method,
      body: landed!.body,
      contentType: landed!.headers['content-type'],
      authorization: landed!.headers.authorization,
      cookie: landed!.headers.cookie,
      proxyAuthorization: landed!.headers['proxy-authorization'],
    }).toEqual({
      method: 'POST',
      body: '{"a":1}',
      contentType: 'application/json',
      authorization: undefined,
      cookie: undefined,
      proxyAuthorization: undefined,
    })
  })

  test('does not send a redirected write when redirect is set to error', async () => {
    site = await startRecordingSite((request, response) => {
      if (request.path === '/start') {
        response.writeHead(307, { Location: '/next' }).end()
        return
      }
      response.writeHead(200).end('ok')
    })

    await expect(createGuardedFetch({ allowLoopback: true, honorErrorRedirect: true })(`http://127.0.0.1:${site.port}/start`, {
      method: 'POST',
      redirect: 'error',
      body: 'draft',
    })).rejects.toBeInstanceOf(EgressFailedError)
    expect(site.requests.map(({ path, method, body }) => ({ path, method, body }))).toEqual([
      { path: '/start', method: 'POST', body: 'draft' },
    ])
  })

  test.each([
    [301, 'POST', 'GET', ''],
    [302, 'POST', 'GET', ''],
    [303, 'PUT', 'GET', ''],
    [302, 'PUT', 'PUT', '{"a":1}'],
    [308, 'PUT', 'PUT', '{"a":1}'],
  ])('follows a %i after a %s as a %s', async (status, method, followedMethod, followedBody) => {
    site = await startRecordingSite((request, response) => {
      if (request.path === '/start') {
        response.writeHead(status, { Location: '/next' }).end()
        return
      }
      response.writeHead(200).end('ok')
    })
    const guardedFetch = createGuardedFetch({ allowLoopback: true })

    await guardedFetch(`http://127.0.0.1:${site.port}/start`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: '{"a":1}',
    })

    const followed = site.requests[1]!
    expect({ method: followed.method, body: followed.body, contentType: followed.headers['content-type'] }).toEqual({
      method: followedMethod,
      body: followedBody,
      contentType: followedBody ? 'application/json' : undefined,
    })
  })

  test("gives up on a slow name lookup when the caller's signal times out", async () => {
    let lateAnswer: ReturnType<typeof setTimeout> | undefined
    const guardedFetch = createGuardedFetch({
      // A resolver that answers long after the caller's timeout.
      resolveTarget: () => new Promise((resolve) => {
        lateAnswer = setTimeout(() => resolve({ ok: false, message: '"url" hostname could not be resolved' }), 2_000)
      }),
    })

    try {
      await expect(guardedFetch(`http://${PUBLIC_SITE}/slow`, { signal: AbortSignal.timeout(20) }))
        .rejects.toMatchObject({ name: 'TimeoutError' })
    } finally {
      clearTimeout(lateAnswer)
    }
  })

  test('looks nothing up for a signal that has already aborted', async () => {
    const reason = new Error('caller gave up')
    const resolveTarget = vi.fn(publicFixturePolicy())

    await expect(createGuardedFetch({ resolveTarget })(`http://${PUBLIC_SITE}/`, { signal: AbortSignal.abort(reason) }))
      .rejects.toBe(reason)
    expect(resolveTarget).not.toHaveBeenCalled()
  })

  test(`stops after ${GUARDED_FETCH_MAX_REDIRECTS} redirects`, async () => {
    site = await startRecordingSite((_request, response) => {
      response.writeHead(302, { Location: `/hop-${site!.requests.length}` }).end()
    })
    const guardedFetch = createGuardedFetch({ allowLoopback: true })

    // A redirect loop is the site's failure, not a refused target.
    const failed = guardedFetch(`http://127.0.0.1:${site.port}/hop-0`)
    await expect(failed).rejects.toBeInstanceOf(EgressFailedError)
    await expect(failed).rejects.toThrow(`127.0.0.1:${site.port} redirected more than ${GUARDED_FETCH_MAX_REDIRECTS} times`)
    expect(site.requests).toHaveLength(GUARDED_FETCH_MAX_REDIRECTS + 1)
  })

  test('does not materialize FormData when the target is refused or the signal is already aborted', async () => {
    const arrayBufferSpy = vi.spyOn(Response.prototype, 'arrayBuffer')
    try {
      const refusedForm = new FormData()
      refusedForm.append('file', new Blob(['secret'], { type: 'image/png' }), 'hero.png')
      await expect(createGuardedFetch()('http://127.0.0.1:1/upload', {
        method: 'POST',
        body: refusedForm,
      })).rejects.toBeInstanceOf(EgressRefusedError)
      expect(arrayBufferSpy).not.toHaveBeenCalled()

      const abortReason = new Error('caller aborted')
      const abortedForm = new FormData()
      abortedForm.append('file', new Blob(['secret'], { type: 'image/png' }), 'hero.png')
      await expect(createGuardedFetch({ allowLoopback: true })('http://127.0.0.1:1/upload', {
        method: 'POST',
        body: abortedForm,
        signal: AbortSignal.abort(abortReason),
      })).rejects.toBe(abortReason)
      expect(arrayBufferSpy).not.toHaveBeenCalled()
    } finally {
      arrayBufferSpy.mockRestore()
    }
  })

  test('materializes FormData with a multipart boundary content-type and strips stale content-length', async () => {
    site = await startRecordingSite((_request, response) => response.writeHead(200).end('uploaded'))
    const guardedFetch = createGuardedFetch({ allowLoopback: true })
    const form = new FormData()
    form.append('file', new Blob(['png-bytes'], { type: 'image/png' }), 'hero.png')
    form.append('title', 'Hero')

    const res = await guardedFetch(`http://127.0.0.1:${site.port}/wp-json/wp/v2/media`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': '99999',
      },
      body: form,
    })

    expect(res.status).toBe(200)
    const [req] = site.requests
    expect(req!.headers['content-type']).toMatch(/^multipart\/form-data;\s*boundary=/i)
    expect(Number(req!.headers['content-length'])).toBe(Buffer.byteLength(req!.body, 'utf8'))
    expect(req!.body).toContain('filename="hero.png"')
    expect(req!.body).toContain('png-bytes')
    expect(req!.body).toContain('name="title"')
  })

  test('drops FormData body and content-type on 301/302 and strips Authorization cross-origin on 307', async () => {
    for (const status of [301, 302] as const) {
      site = await startRecordingSite((request, response) => {
        if (request.path === '/upload') {
          response.writeHead(status, { Location: '/after' }).end()
          return
        }
        response.writeHead(200).end('ok')
      })
      const guardedFetch = createGuardedFetch({ allowLoopback: true })
      const form = new FormData()
      form.append('file', new Blob(['payload'], { type: 'image/png' }), 'hero.png')

      const res = await guardedFetch(`http://127.0.0.1:${site.port}/upload`, {
        method: 'POST',
        body: form,
      })
      expect(res.status).toBe(200)
      const followed = site.requests[1]!
      expect(followed.method).toBe('GET')
      expect(followed.body).toBe('')
      expect(followed.headers['content-type']).toBeUndefined()
      await site.close()
      site = undefined
    }

    otherSite = await startRecordingSite((_request, response) => response.writeHead(200).end('landed'))
    const landing = `http://127.0.0.1:${otherSite.port}/landing`
    site = await startRecordingSite((_request, response) => response.writeHead(307, { Location: landing }).end())
    const guardedFetch = createGuardedFetch({ allowLoopback: true })
    const form = new FormData()
    form.append('file', new Blob(['multipart-bytes'], { type: 'image/png' }), 'hero.png')

    const res = await guardedFetch(`http://127.0.0.1:${site.port}/start`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic d3A6cGFzcw==',
        Cookie: 'session=1',
      },
      body: form,
    })

    expect(await res.text()).toBe('landed')
    expect(site.requests[0]!.headers.authorization).toBe('Basic d3A6cGFzcw==')
    const [landed] = otherSite.requests
    expect(landed!.method).toBe('POST')
    expect(landed!.headers['content-type']).toMatch(/^multipart\/form-data;\s*boundary=/i)
    expect(landed!.body).toContain('multipart-bytes')
    expect(landed!.headers.authorization).toBeUndefined()
    expect(landed!.headers.cookie).toBeUndefined()
  })
})

test('checks the per-request destination boundary before DNS at every redirect', async () => {
  site = await startRecordingSite((_request, response) => {
    response.writeHead(302, { Location: 'https://outside.example.test/asset' }).end()
  })
  const resolveTarget = vi.fn(publicFixturePolicy())
  const guarded = createGuardedFetch({ resolveTarget })
  await expect(guarded(`http://${PUBLIC_SITE}:${site.port}/asset`, {}, {
    allowTarget: url => url.hostname === PUBLIC_SITE,
  })).rejects.toMatchObject({ redirected: true })
  expect(resolveTarget).toHaveBeenCalledTimes(1)
  expect(site.requests.map(request => request.path)).toEqual(['/asset'])
})
