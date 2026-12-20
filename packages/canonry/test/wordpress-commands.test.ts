import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys } from '@canonry/canonry-db'
import { parse } from 'yaml'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

interface WordpressSiteRequest {
  method: string
  path: string
  body: string
  headers: http.IncomingHttpHeaders
  rawBody: Buffer
}

/**
 * The WordPress site, as a real server on 127.0.0.1. The server reaches
 * WordPress only through its egress guard, which dials the address it checked
 * and never calls `globalThis.fetch`, and `canonry serve` admits loopback.
 */
async function startWordpressSite(
  respond: (request: WordpressSiteRequest, response: http.ServerResponse) => void,
): Promise<{ url: string; requests: WordpressSiteRequest[]; close: () => Promise<void> }> {
  const requests: WordpressSiteRequest[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks)
      const request: WordpressSiteRequest = {
        method: req.method ?? '',
        path: req.url ?? '',
        body: rawBody.toString('utf8'),
        headers: req.headers,
        rawBody,
      }
      requests.push(request)
      respond(request, res)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    }),
  }
}

function sendJson(response: http.ServerResponse, body: unknown, headers: Record<string, string> = {}): void {
  response.writeHead(200, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
}

function sendNotLoggedIn(response: http.ServerResponse): void {
  response.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({
    code: 'rest_not_logged_in',
    message: 'You are not currently logged in.',
    data: { status: 401 },
  }))
}

async function startHarness(opts?: {
  wordpress?: {
    connections?: Array<{
      projectName: string
      url: string
      stagingUrl?: string
      username: string
      appPassword: string
      defaultEnv: 'live' | 'staging'
      createdAt: string
      updatedAt: string
    }>
  }
}) {
  const tmpDir = path.join(os.tmpdir(), `canonry-wordpress-cmd-test-${crypto.randomUUID()}`)
  fs.mkdirSync(tmpDir, { recursive: true })

  const dbPath = path.join(tmpDir, 'data.db')
  const configPath = path.join(tmpDir, 'config.yaml')
  const db = createTestDatabase(dbPath)

  const apiKeyPlain = `cnry_${crypto.randomBytes(16).toString('hex')}`
  const hashed = crypto.createHash('sha256').update(apiKeyPlain).digest('hex')
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'test',
    keyHash: hashed,
    keyPrefix: apiKeyPlain.slice(0, 8),
    createdAt: new Date().toISOString(),
  }).run()

  const config = {
    apiUrl: 'http://localhost:0',
    database: dbPath,
    apiKey: apiKeyPlain,
    providers: {},
    ...(opts?.wordpress ? { wordpress: opts.wordpress } : {}),
  }

  fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

  const app = await createServer({
    configPath,
    config: config as Parameters<typeof createServer>[0]['config'],
    db,
    logger: false,
  })
  await app.listen({ host: '127.0.0.1', port: 0 })

  const addr = app.server.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  const serverUrl = `http://127.0.0.1:${port}`
  config.apiUrl = serverUrl
  fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

  const client = new ApiClient(serverUrl, apiKeyPlain)
  await client.putProject('test-proj', {
    displayName: 'Test Project',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
  })

  return {
    tmpDir,
    configPath,
    app,
    client,
    serverUrl,
    close: async () => {
      await app.close()
      db.$client.close()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    },
  }
}

describe('wordpress CLI commands', () => {
  let originalConfigDir: string | undefined
  let closeHarness: (() => Promise<void>) | null = null
  let closeSite: (() => Promise<void>) | null = null

  beforeEach(() => {
    // Keep the URL safety guard real without resolving external fixture hosts.
    vi.spyOn(dns, 'resolve4').mockImplementation(async (hostname) => (
      hostname === 'example.com' ? ['93.184.216.34'] : []
    ))
    vi.spyOn(dns, 'resolve6').mockResolvedValue([])
  })

  afterEach(async () => {
    const dnsHosts = [...vi.mocked(dns.resolve4).mock.calls, ...vi.mocked(dns.resolve6).mock.calls]
      .map(([hostname]) => hostname)
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    if (closeHarness) {
      await closeHarness()
      closeHarness = null
    }
    if (closeSite) {
      await closeSite()
      closeSite = null
    }
    if (originalConfigDir === undefined) {
      delete process.env.CANONRY_CONFIG_DIR
    } else {
      process.env.CANONRY_CONFIG_DIR = originalConfigDir
    }
    // The resolver catches errors, so unexpected fixture hosts must fail here.
    expect(dnsHosts.filter((hostname) => hostname !== 'example.com')).toEqual([])
  })

  it('requires a password source for wordpress connect', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const result = await invokeCli([
      'wordpress',
      'connect',
      'test-proj',
      '--url',
      'https://example.com',
      '--user',
      'admin',
      '--format',
      'json',
    ])

    expect(result.exitCode).toBe(1)
    const error = parseJsonOutput(result.stderr) as { error: { code: string; message: string } }
    expect(error.error.code).toBe('WORDPRESS_APP_PASSWORD_REQUIRED')
    expect(error.error.message).toContain('Application Password is required')
    expect(error.error.message).toContain('--app-password-env')
  })

  it('names every option wordpress connect requires when the project has no connection', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const result = await invokeCli(['wordpress', 'status', 'test-proj', '--format', 'text'])

    expect(result.exitCode).toBeUndefined()
    expect(result.stdout).toContain('Run "canonry wordpress connect test-proj --url <url> --user <user> --app-password-env WP_APP_PASSWORD" to connect.')
  })

  it.each([
    ['connect', 'env'],
    ['connect', 'legacy'],
    ['onboard', 'stdin'],
  ] as const)('stores an exact password for wordpress %s via %s without printing it', async (command, source) => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir
    const site = await startWordpressSite((request, response) => {
      if (request.path.startsWith('/wp-json/wp/v2/users/me?')) return sendJson(response, { id: 1, slug: 'admin' })
      if (request.path.startsWith('/wp-json/wp/v2/pages?')) return sendJson(response, [], { 'x-wp-total': '0', 'x-wp-totalpages': '0' })
      if (request.path.startsWith('/wp-json/wp/v2/plugins')) return sendJson(response, [])
      response.writeHead(200, { 'content-type': 'text/html' }).end('<html lang="en"></html>')
    })
    closeSite = site.close

    const secret = 'wp-canary exact password'
    const auth = `Basic ${Buffer.from(`admin:${secret}`).toString('base64')}`
    const stdin = new PassThrough()
    try {
      if (source === 'env') vi.stubEnv('WP_APP_PASSWORD', secret)
      if (source === 'stdin') {
        vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as typeof process.stdin)
        // Keep the pipe open so waiting for EOF would hang. The next line
        // must not be treated as part of the credential.
        stdin.write(`${secret}\r\nadditional input\n`)
      }
      const passwordArgs = source === 'env'
        ? ['--app-password-env', 'WP_APP_PASSWORD']
        : source === 'stdin' ? ['--app-password-stdin'] : ['--app-password', secret]
      const args = command === 'onboard' ? ['--skip-schema', '--skip-submit'] : []
      const { stdout, stderr, exitCode } = await invokeCli([
        'wordpress', command, 'test-proj', '--url', site.url, '--user', 'admin', '--format', 'json',
        ...passwordArgs, ...args,
      ])

      expect(exitCode).toBeUndefined()
      const receipt = command === 'connect'
        ? { connected: true, projectName: 'test-proj' }
        : { projectName: 'test-proj', steps: expect.arrayContaining([{ name: 'connect', status: 'completed', summary: `Connected to ${site.url}` }]) }
      expect(parseJsonOutput(stdout)).toMatchObject(receipt)
      expect(stdout + stderr).not.toContain(secret)
      expect(stdout + stderr).not.toContain(auth)
      const stored = parse(fs.readFileSync(harness.configPath, 'utf-8')) as {
        wordpress?: { connections: Array<{ projectName: string; appPassword: string }> }
      }
      expect(stored.wordpress?.connections).toEqual([
        expect.objectContaining({ projectName: 'test-proj', appPassword: secret }),
      ])
      expect(site.requests.find(({ path }) => path.startsWith('/wp-json/wp/v2/users/me?'))?.headers.authorization)
        .toBe(auth)
      if (source === 'legacy') {
        expect(stderr.trim().split('\n')).toHaveLength(1)
        expect(parseJsonOutput(stderr)).toMatchObject({ notice: {
          code: 'DEPRECATED_OPTION',
          message: expect.stringMatching(/--app-password is deprecated.*--app-password-stdin.*--app-password-env/u),
        } })
      } else {
        expect(stderr).toBe('')
      }
    } finally {
      stdin.destroy()
    }
  })

  it('refuses empty or conflicting password sources before WordPress setup contacts the site', async () => {
    const command = 'connect'
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir
    const site = await startWordpressSite((_request, response) => response.writeHead(500).end())
    closeSite = site.close

    const prefix = ['wordpress', command, 'test-proj', '--url', site.url, '--user', 'admin', '--format', 'json']
    const secret = 'wp-canary argument'
    vi.stubEnv('WP_APP_PASSWORD', undefined)

    for (const args of [
      ['--app-password-env', 'WP_APP_PASSWORD', '--app-password-stdin'],
      ['--app-password-stdin', '--app-password', secret],
    ]) {
      const result = await invokeCli([...prefix, ...args])
      expect(result.exitCode).toBe(1)
      expect(result.stdout).toBe('')
      expect(parseJsonOutput(result.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: expect.stringContaining('one WordPress Application Password source') } })
      expect(result.stderr).not.toContain(secret)
    }

    const missingEnv = await invokeCli([...prefix, '--app-password-env', 'WP_APP_PASSWORD'])
    expect(missingEnv.exitCode).toBe(1)
    expect(parseJsonOutput(missingEnv.stderr)).toMatchObject({ error: {
      code: 'WORDPRESS_APP_PASSWORD_REQUIRED', message: expect.stringContaining('environment variable'),
    } })

    const stdin = new PassThrough()
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as typeof process.stdin)
    stdin.end('\nignored password\n')
    const emptyStdin = await invokeCli([...prefix, '--app-password-stdin'])
    expect(emptyStdin.exitCode).toBe(1)
    expect(parseJsonOutput(emptyStdin.stderr)).toMatchObject({ error: {
      code: 'WORDPRESS_APP_PASSWORD_REQUIRED', message: expect.stringContaining('first line'),
    } })
    expect(emptyStdin.stderr).not.toContain('ignored password')
    expect(site.requests).toEqual([])
  })

  it('shows an actionable error when wordpress connect fails with invalid credentials', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const site = await startWordpressSite((request, response) => {
      if (request.path.startsWith('/wp-json/wp/v2/users/me?')) return sendNotLoggedIn(response)
      response.writeHead(404).end()
    })
    closeSite = site.close

    const result = await invokeCli([
      'wordpress',
      'connect',
      'test-proj',
      '--url',
      site.url,
      '--user',
      'admin',
      '--app-password',
      'app-pass',
    ])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('Authentication failed')
    expect(result.stderr).toContain('application password is incorrect')
    expect(site.requests.map(({ path }) => path)).toEqual(['/wp-json/wp/v2/users/me?_fields=id,slug'])

    const stored = parse(fs.readFileSync(harness.configPath, 'utf-8')) as {
      wordpress?: { connections?: Array<{ projectName: string }> }
    }
    expect(stored.wordpress?.connections ?? []).toHaveLength(0)
  })

  it('routes wordpress pages to the staging environment when --staging is provided', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const staging = await startWordpressSite((request, response) => {
      if (request.path.startsWith('/wp-json/wp/v2/pages?per_page=100&page=1')) {
        return sendJson(response, [
          {
            id: 1,
            slug: 'about',
            status: 'publish',
            link: `${staging.url}/about/`,
            modified: '2026-03-27T12:00:00Z',
            title: { rendered: 'About' },
          },
        ], { 'x-wp-totalpages': '1' })
      }
      response.writeHead(404).end()
    })
    closeSite = staging.close

    const now = new Date().toISOString()
    const harness = await startHarness({
      wordpress: {
        connections: [
          {
            projectName: 'test-proj',
            // Never dialed: the request names the staging environment.
            url: 'https://example.com',
            stagingUrl: staging.url,
            username: 'admin',
            appPassword: 'app-pass',
            defaultEnv: 'live',
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    })
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const result = await invokeCli([
      'wordpress',
      'pages',
      'test-proj',
      '--staging',
      '--format',
      'json',
    ])

    const body = parseJsonOutput(result.stdout) as {
      env: string
      pages: Array<{ slug: string; title: string; status: string }>
    }
    expect(body).toMatchObject({
      env: 'staging',
      pages: [{ slug: 'about', title: 'About', status: 'publish' }],
    })
    expect(staging.requests).toHaveLength(1)
  })

  it('reads create-page content from --content-file', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const site = await startWordpressSite((request, response) => {
      const page = {
        id: 5,
        slug: 'about',
        status: 'draft',
        link: `${site.url}/about/`,
        modified: '2026-03-27T12:00:00Z',
        title: { rendered: 'About' },
        content: { raw: '<p>From file</p>' },
        meta: {},
      }
      if (request.path === '/wp-json/wp/v2/pages' && request.method === 'POST') return sendJson(response, page)
      if (request.path.startsWith('/wp-json/wp/v2/pages?slug=about')) return sendJson(response, [page])
      if (request.path === '/about/') {
        return response.writeHead(200).end('<html><head><title>About</title></head><body>From file</body></html>')
      }
      response.writeHead(404).end('Not found')
    })
    closeSite = site.close

    const now = new Date().toISOString()
    const harness = await startHarness({
      wordpress: {
        connections: [
          {
            projectName: 'test-proj',
            url: site.url,
            username: 'admin',
            appPassword: 'app-pass',
            defaultEnv: 'live',
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    })
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const contentPath = path.join(harness.tmpDir, 'page.html')
    fs.writeFileSync(contentPath, '<p>From file</p>', 'utf-8')

    const result = await invokeCli([
      'wordpress',
      'create-page',
      'test-proj',
      '--title',
      'About',
      '--slug',
      'about',
      '--content-file',
      contentPath,
      '--format',
      'json',
    ])

    const body = parseJsonOutput(result.stdout) as { slug: string; content: string }
    expect(body.slug).toBe('about')
    expect(body.content).toBe('<p>From file</p>')
    const created = site.requests.find((request) => request.method === 'POST')
    expect(JSON.parse(created!.body)).toEqual({
      title: 'About',
      slug: 'about',
      content: '<p>From file</p>',
      status: 'draft',
    })
  })

  it('returns manual schema instructions instead of applying schema remotely', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const site = await startWordpressSite((request, response) => {
      if (request.path.startsWith('/wp-json/wp/v2/pages?slug=about')) {
        return sendJson(response, [
          {
            id: 5,
            slug: 'about',
            status: 'publish',
            link: 'https://example.com/about/',
            modified: '2026-03-27T12:00:00Z',
            title: { rendered: 'About' },
            content: { raw: '<p>About</p>' },
            meta: {},
          },
        ])
      }
      response.writeHead(404).end()
    })
    closeSite = site.close

    const now = new Date().toISOString()
    const harness = await startHarness({
      wordpress: {
        connections: [
          {
            projectName: 'test-proj',
            url: site.url,
            username: 'admin',
            appPassword: 'app-pass',
            defaultEnv: 'live',
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    })
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const result = await invokeCli([
      'wordpress',
      'set-schema',
      'test-proj',
      'about',
      '--type',
      'FAQPage',
      '--json',
      '{"@type":"FAQPage"}',
      '--format',
      'json',
    ])

    const body = parseJsonOutput(result.stdout) as {
      manualRequired: boolean
      targetUrl: string
      adminUrl: string
      content: string
    }
    expect(body.manualRequired).toBe(true)
    // The page's own link, and the admin URL of the connected site.
    expect(body.targetUrl).toBe('https://example.com/about/')
    expect(body.adminUrl).toBe(`${site.url}/wp-admin/`)
    expect(body.content).toBe('{"@type":"FAQPage"}')
  })

  it('bulk set-meta reports an error when the --from file does not exist', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const result = await invokeCli([
      'wordpress', 'set-meta', 'test-proj', '--from', '/does/not/exist.json',
    ])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('cannot read file')
  })

  it('bulk set-meta reports an error when the --from file is not valid JSON', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const metaFile = path.join(harness.tmpDir, 'meta.json')
    fs.writeFileSync(metaFile, 'not json', 'utf-8')

    const result = await invokeCli([
      'wordpress', 'set-meta', 'test-proj', '--from', metaFile,
    ])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('not valid JSON')
  })

  it('schema deploy reports an error when the --profile file does not exist', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const result = await invokeCli([
      'wordpress', 'schema', 'deploy', 'test-proj', '--profile', '/does/not/exist.yaml',
    ])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('cannot read file')
  })

  it('schema status outputs JSON with empty pages when no pages are published', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const site = await startWordpressSite((request, response) => {
      if (request.path.startsWith('/wp-json/wp/v2/pages?per_page=100&page=1')) {
        return sendJson(response, [], { 'x-wp-total': '0', 'x-wp-totalpages': '1' })
      }
      response.writeHead(404).end()
    })
    closeSite = site.close

    const now = new Date().toISOString()
    const harness = await startHarness({
      wordpress: {
        connections: [
          {
            projectName: 'test-proj',
            url: site.url,
            username: 'admin',
            appPassword: 'app-pass',
            defaultEnv: 'live',
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    })
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const result = await invokeCli([
      'wordpress', 'schema', 'status', 'test-proj', '--format', 'json',
    ])

    const body = parseJsonOutput(result.stdout) as { env: string; pages: unknown[] }
    expect(body.env).toBe('live')
    expect(body.pages).toEqual([])
  })

  it('onboard returns a failed connect step when WordPress credentials are invalid', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const harness = await startHarness()
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const site = await startWordpressSite((request, response) => {
      if (request.path.startsWith('/wp-json/wp/v2/users/me?')) return sendNotLoggedIn(response)
      response.writeHead(404).end()
    })
    closeSite = site.close

    const result = await invokeCli([
      'wordpress', 'onboard', 'test-proj',
      '--url', site.url,
      '--user', 'admin',
      '--app-password', 'wrong-pass',
      '--skip-schema',
      '--skip-submit',
      '--format', 'json',
    ])

    const body = parseJsonOutput(result.stdout) as { steps: Array<{ name: string; status: string; error?: string }> }
    expect(body.steps[0]).toMatchObject({ name: 'connect', status: 'failed' })
    expect(body.steps[0]!.error).toContain('Authentication failed')
  })

  it('renders actionable errors when SEO meta writes are unsupported', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const site = await startWordpressSite((request, response) => {
      if (request.path.startsWith('/wp-json/wp/v2/pages?slug=about')) {
        return sendJson(response, [
          {
            id: 5,
            slug: 'about',
            status: 'publish',
            link: `${site.url}/about/`,
            modified: '2026-03-27T12:00:00Z',
            title: { rendered: 'About' },
            content: { raw: '<p>About</p>' },
            meta: {},
          },
        ])
      }
      response.writeHead(404).end('Not found')
    })
    closeSite = site.close

    const now = new Date().toISOString()
    const harness = await startHarness({
      wordpress: {
        connections: [
          {
            projectName: 'test-proj',
            url: site.url,
            username: 'admin',
            appPassword: 'app-pass',
            defaultEnv: 'live',
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    })
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const result = await invokeCli([
      'wordpress',
      'set-meta',
      'test-proj',
      'about',
      '--title',
      'New SEO Title',
      '--format',
      'json',
    ])

    expect(result.exitCode).toBe(1)
    const error = parseJsonOutput(result.stderr) as { error: { message: string } }
    expect(error.error.message).toContain('does not expose writable SEO meta fields')
  })

  it('updates a page featured image via --featured-media and rejects invalid values', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR
    let featuredMedia = 4329

    const site = await startWordpressSite((request, response) => {
      const page = {
        id: 1306,
        slug: 'contact',
        status: 'publish',
        link: `${site.url}/contact/`,
        modified: '2026-12-05T12:00:00Z',
        title: { rendered: 'Contact' },
        content: { raw: '<p>Contact</p>' },
        featured_media: featuredMedia,
        meta: {},
      }
      if (request.path === '/wp-json/wp/v2/pages/1306' && request.method === 'POST') {
        const parsed = JSON.parse(request.body) as { featured_media?: number }
        if (typeof parsed.featured_media === 'number') featuredMedia = parsed.featured_media
        return sendJson(response, { ...page, featured_media: featuredMedia })
      }
      if (request.path === '/wp-json/wp/v2/pages' && request.method === 'POST') {
        const parsed = JSON.parse(request.body) as { featured_media?: number }
        if (typeof parsed.featured_media === 'number') featuredMedia = parsed.featured_media
        return sendJson(response, { ...page, status: 'draft', featured_media: featuredMedia })
      }
      if (request.path.startsWith('/wp-json/wp/v2/pages?slug=contact')) return sendJson(response, [page])
      if (request.path === '/contact/') {
        return response.writeHead(200).end('<html><head><title>Contact</title></head><body>Contact</body></html>')
      }
      response.writeHead(404).end('Not found')
    })
    closeSite = site.close

    const now = new Date().toISOString()
    const harness = await startHarness({
      wordpress: {
        connections: [
          {
            projectName: 'test-proj',
            url: site.url,
            username: 'admin',
            appPassword: 'app-pass',
            defaultEnv: 'live',
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    })
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const updated = await invokeCli([
      'wordpress',
      'update-page',
      'test-proj',
      'contact',
      '--featured-media',
      '1964',
      '--live',
      '--format',
      'json',
    ])
    expect(updated.exitCode).toBeUndefined()
    const body = parseJsonOutput(updated.stdout) as { slug: string; featuredMedia?: number }
    expect(body.slug).toBe('contact')
    expect(body.featuredMedia).toBe(1964)
    const postRequests = () => site.requests.filter((request) => request.method === 'POST')
    expect(JSON.parse(postRequests()[0]!.body)).toEqual({ featured_media: 1964 })

    // Clearing via 0 must work in both JSON and human-readable output (no falsy-0 trap).
    const cleared = await invokeCli([
      'wordpress',
      'update-page',
      'test-proj',
      'contact',
      '--featured-media',
      '0',
      '--live',
      '--format',
      'text',
    ])
    expect(cleared.exitCode).toBeUndefined()
    expect(cleared.stdout).toContain('Featured media:  0')
    expect(JSON.parse(postRequests()[1]!.body)).toEqual({ featured_media: 0 })

    // create-page --featured-media must map to featured_media without leaking format or featuredMedia.
    const created = await invokeCli([
      'wordpress',
      'create-page',
      'test-proj',
      '--title',
      'Contact',
      '--slug',
      'contact',
      '--content',
      '<p>Contact</p>',
      '--featured-media',
      '1964',
      '--live',
      '--format',
      'json',
    ])
    expect(created.exitCode).toBeUndefined()
    expect(parseJsonOutput(created.stdout)).toMatchObject({ slug: 'contact', featuredMedia: 1964 })
    expect(JSON.parse(postRequests()[2]!.body)).toEqual({
      title: 'Contact',
      slug: 'contact',
      content: '<p>Contact</p>',
      status: 'draft',
      featured_media: 1964,
    })

    const postsBeforeInvalid = postRequests().length
    for (const bad of ['--featured-media=-5', '--featured-media=1964abc', '--featured-media=', '--featured-media=1.5']) {
      const invalid = await invokeCli([
        'wordpress',
        'update-page',
        'test-proj',
        'contact',
        bad,
        '--format',
        'json',
      ])
      expect(invalid.exitCode).toBe(1)
      expect(invalid.stderr).toContain('--featured-media must be a non-negative integer')
    }
    expect(postRequests()).toHaveLength(postsBeforeInvalid)
  })

  it('uploads media end-to-end via wordpress upload-media and refuses missing or invalid files before calling WordPress', async () => {
    originalConfigDir = process.env.CANONRY_CONFIG_DIR

    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    ])
    let uploadedCount = 0

    const site = await startWordpressSite((request, response) => {
      if (request.path === '/wp-json/wp/v2/media' && request.method === 'POST') {
        uploadedCount += 1
        const contentType = String(request.headers['content-type'] ?? '')
        expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/i)
        const filenameMatch = /filename="([^"]+)"/.exec(request.body)
        const uploadedName = filenameMatch?.[1] ?? 'unknown.png'
        const hasTitle = request.body.includes('name="title"\r\n\r\nHero Banner')
        const hasAlt = request.body.includes('name="alt_text"\r\n\r\nClinic reception')
        return sendJson(response, {
          id: 900 + uploadedCount,
          source_url: `${site.url}/wp-content/uploads/2026/12/${uploadedName}`,
          mime_type: 'image/png',
          title: { raw: hasTitle ? 'Hero Banner' : uploadedName },
          alt_text: hasAlt ? 'Clinic reception' : '',
          media_details: { width: 1200, height: 630 },
        })
      }
      response.writeHead(404).end('Not found')
    })
    closeSite = site.close

    const now = new Date().toISOString()
    const harness = await startHarness({
      wordpress: {
        connections: [
          {
            projectName: 'test-proj',
            url: site.url,
            username: 'admin',
            appPassword: 'app-pass',
            defaultEnv: 'live',
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
    })
    closeHarness = harness.close
    process.env.CANONRY_CONFIG_DIR = harness.tmpDir

    const pngFile = path.join(harness.tmpDir, 'hero.png')
    fs.writeFileSync(pngFile, pngBytes)

    const jsonResult = await invokeCli([
      'wordpress',
      'upload-media',
      'test-proj',
      '--file',
      pngFile,
      '--title',
      'Hero Banner',
      '--alt',
      'Clinic reception',
      '--live',
      '--format',
      'json',
    ])

    expect(jsonResult.exitCode).toBeUndefined()
    expect(parseJsonOutput(jsonResult.stdout)).toEqual({
      id: 901,
      sourceUrl: `${site.url}/wp-content/uploads/2026/12/hero.png`,
      mimeType: 'image/png',
      title: 'Hero Banner',
      altText: 'Clinic reception',
      width: 1200,
      height: 630,
    })
    expect(site.requests).toHaveLength(1)
    expect(site.requests[0]?.rawBody.includes(pngBytes)).toBe(true)

    // Text format + explicit --filename override
    const textResult = await invokeCli([
      'wordpress',
      'upload-media',
      'test-proj',
      '--file',
      pngFile,
      '--filename',
      'custom-hero.png',
      '--live',
      '--format',
      'text',
    ])
    expect(textResult.exitCode).toBeUndefined()
    expect(textResult.stdout.trim()).toBe(`Uploaded media #902: ${site.url}/wp-content/uploads/2026/12/custom-hero.png`)
    expect(site.requests).toHaveLength(2)

    // Missing file -> fails locally before hitting WordPress
    const missingResult = await invokeCli([
      'wordpress',
      'upload-media',
      'test-proj',
      '--file',
      path.join(harness.tmpDir, 'does-not-exist.png'),
      '--format',
      'json',
    ])
    expect(missingResult.exitCode).toBe(1)
    const missingErr = parseJsonOutput(missingResult.stderr) as { error: { code: string } }
    expect(missingErr.error.code).toBe('FILE_READ_ERROR')

    // Bad file (non-image magic bytes disguised as .png) -> fails locally before hitting WordPress
    const badFile = path.join(harness.tmpDir, 'disguised.png')
    fs.writeFileSync(badFile, 'this is plain text, not a png', 'utf8')
    const badResult = await invokeCli([
      'wordpress',
      'upload-media',
      'test-proj',
      '--file',
      badFile,
      '--format',
      'json',
    ])
    expect(badResult.exitCode).toBe(1)
    const badErr = parseJsonOutput(badResult.stderr) as { error: { code: string; message: string } }
    expect(badErr.error.code).toBe('INVALID_MEDIA_FILE')
    expect(badErr.error.message).toContain('magic bytes')

    // Path traversal --filename -> fails locally before hitting WordPress
    const traversalResult = await invokeCli([
      'wordpress',
      'upload-media',
      'test-proj',
      '--file',
      pngFile,
      '--filename',
      '../evil.png',
      '--format',
      'json',
    ])
    expect(traversalResult.exitCode).toBe(1)
    const traversalErr = parseJsonOutput(traversalResult.stderr) as { error: { code: string } }
    expect(traversalErr.error.code).toBe('INVALID_MEDIA_FILE')

    expect(site.requests).toHaveLength(2)
  })
})
