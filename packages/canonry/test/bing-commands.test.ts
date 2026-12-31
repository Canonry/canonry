import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import { invokeCli } from './cli-test-utils.js'

describe('bing CLI commands', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let client: ApiClient
  let serverUrl: string
  let close: () => Promise<void>

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `canonry-bing-cmd-test-${crypto.randomUUID()}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    origConfigDir = process.env.CANONRY_CONFIG_DIR
    process.env.CANONRY_CONFIG_DIR = tmpDir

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
      publicUrl: 'https://canonry.example/app',
      database: dbPath,
      apiKey: apiKeyPlain,
      providers: {},
      bing: { apiKey: 'saved-bing-key' },
    }

    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

    const app = await createServer({
      config: config as Parameters<typeof createServer>[0]['config'],
      db,
      logger: false,
    })
    await app.listen({ host: '127.0.0.1', port: 0 })

    const addr = app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    serverUrl = `http://127.0.0.1:${port}`

    config.apiUrl = serverUrl
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

    close = async () => {
      await app.close()
      db.$client.close()
    }
    client = new ApiClient(serverUrl, apiKeyPlain)
  })

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    await close()
    if (origConfigDir === undefined) {
      delete process.env.CANONRY_CONFIG_DIR
    } else {
      process.env.CANONRY_CONFIG_DIR = origConfigDir
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('connects with the Settings key and retains the selected site without exposing the key', async () => {
    const project = 'test-proj'
    const url = 'https://example.com/'
    await client.putProject(project, { displayName: 'Test', canonicalDomain: 'example.com', country: 'US', language: 'en' })
    const bing = await import('@canonry/canonry-integration-bing')
    const sites = vi.spyOn(bing, 'getSites').mockResolvedValue([{ Url: url, IsVerified: true }])
    sites.mockRejectedValueOnce(new Error('Bing rejected saved-bing-key'))
    const refused = await invokeCli(['bing', 'connect', project, '--use-saved-key', '--format', 'json'])
    expect(refused.exitCode).toBe(1)
    expect(refused.stderr).toContain('Canonry Settings')
    expect(refused.stderr).not.toContain('saved-bing-key')

    const result = await invokeCli(['bing', 'connect', project, '--use-saved-key', '--format', 'json'])
    expect(result.exitCode).toBeUndefined()
    expect(JSON.parse(result.stdout)).toEqual({
      connected: true, domain: 'example.com', siteUrl: null, availableSites: [{ url, verified: true }],
    })
    expect(sites).toHaveBeenCalledWith('saved-bing-key')
    await client.bingSetSite(project, url)
    expect(await client.bingStatus(project)).toMatchObject({ connected: true, siteUrl: url, authMethod: 'api-key' })
    expect(await client.bingSites(project)).toEqual({ sites: [{ url, verified: true }] })
  })

  it('saves the Bing app people sign in with, and starts a sign-in with it', async () => {
    const project = 'test-proj'
    const redirectUri = 'https://canonry.example/app/api/v1/bing/callback'
    await client.putProject(project, { displayName: 'Test', canonicalDomain: 'example.com', country: 'US', language: 'en' })
    expect((await invokeCli(['bing', 'status', project])).stdout)
      .toContain('Run "canonry bing connect test-proj --sign-in" or "canonry bing connect test-proj --api-key <key>" to connect.')
    const signIn = ['bing', 'connect', project, '--sign-in']
    // Without an app of its own, the instance signs in with Canonry's.
    const builtIn = (await invokeCli(signIn)).stdout
    expect(builtIn).toContain('https://connect.canonry.ai/bing/start?')
    expect(builtIn).toContain("(Canonry's own Bing app, read-only.")
    expect((await invokeCli(['settings'])).stdout).toContain('Sign-in:      built in, read-only')

    // Half an app is refused before anything is sent.
    const app = ['settings', 'bing', '--client-id', 'bing-client-id', '--client-secret', 'bing-client-secret']
    const half = await invokeCli(app.slice(0, 4))
    expect(half.exitCode).toBe(1)
    expect(half.stderr).toContain('Pass --api-key, or --client-id and --client-secret together')
    const saved = await invokeCli(app)
    const shown = await invokeCli(['settings'])
    for (const { stdout } of [saved, shown]) {
      expect(stdout).toContain('Access:       configured\n  Sign-in:      configured\n')
      expect(stdout).toContain(`Redirect URI: ${redirectUri}`)
      expect(stdout).not.toContain('bing-client-secret')
    }

    const started = JSON.parse((await invokeCli([...signIn, '--format', 'json'])).stdout) as { authUrl: string }
    expect(started).toEqual({ project, redirectUri, authUrl: expect.stringMatching(/^https:\/\/www\.bing\.com\/webmasters\/oauth\/authorize\?/) })
    expect(new URL(started.authUrl).searchParams.get('client_id')).toBe('bing-client-id')
    expect((await invokeCli(signIn)).stdout).toContain('https://www.bing.com/webmasters/oauth/authorize?')
    expect((await invokeCli([...signIn, '--use-saved-key'])).stderr).toContain('Pass only one of --api-key, --use-saved-key and --sign-in.')

    // The sign-in can end while somebody waits for a sync, so the wait ends with the run's own reason.
    const queued = vi.spyOn(ApiClient.prototype, 'bingSync').mockResolvedValue({ id: 'run' } as never)
    const reason = 'The Bing sign-in ended. Sign in again.'
    vi.spyOn(ApiClient.prototype, 'getRun').mockResolvedValue({ status: 'failed', error: { message: reason } } as never)
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    const waiting = invokeCli(['bing', 'sync', project, '--wait', '--format', 'json'])
    await vi.waitUntil(() => queued.mock.calls.length > 0)
    await vi.advanceTimersByTimeAsync(3_000)
    const failed = await waiting
    expect(failed.exitCode).toBe(1)
    expect(failed.stderr).toContain(`The Bing data sync failed. ${reason}`)
  })

  it('lets a project writer select its own Bing site while protecting other sites and shared connections', async () => {
    const settings = { displayName: 'Project', canonicalDomain: 'WWW.Example.com', country: 'US', language: 'en' }
    const project = await client.putProject('scoped', settings)
    const key = await client.createApiKey({ name: 'project-writer', projectId: project.id, scopes: ['*'] })
    const scoped = new ApiClient(serverUrl, key.key)
    const bing = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bing, 'getSites').mockResolvedValue([{ Url: 'https://www.example.com/', IsVerified: true }])
    await scoped.bingConnect(project.name, { apiKey: 'project-owned-key' })
    await scoped.bingSetSite(project.name, 'https://www.example.com/')
    for (const site of ['https://example.com/', 'http://www.example.com/', 'https://www.example.com:8443/', 'https://www.example.com/shop/', 'https://another.example/']) {
      await expect(scoped.bingSetSite(project.name, site)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    }
    await client.putProject('shared', { ...settings, canonicalDomain: 'https://www.example.com/' })
    await expect(scoped.bingSetSite(project.name, 'https://www.example.com/')).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await client.bingStatus(project.name)).toMatchObject({ siteUrl: 'https://www.example.com/' })
    await client.putProject('shared', settings)
    await expect(scoped.bingConnect(project.name, { apiKey: 'replacement-fixture' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(scoped.bingDisconnect(project.name)).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await client.bingStatus('shared')).toMatchObject({ connected: true, siteUrl: 'https://www.example.com/' })
  })

  it('bingRefresh prints "No previously inspected URLs" when project has no inspections', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { bingRefresh } = await import('../src/commands/bing.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await bingRefresh('test-proj')
    } finally {
      console.log = origLog
    }

    expect(logs.join('\n')).toMatch(/No previously inspected URLs/)
  })

  it('bingRefresh outputs JSON when format is json and no inspections exist', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { bingRefresh } = await import('../src/commands/bing.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await bingRefresh('test-proj', 'json')
    } finally {
      console.log = origLog
    }

    const parsed = JSON.parse(logs.join('\n')) as { refreshed: number; message: string }
    expect(parsed.refreshed).toBe(0)
    expect(parsed.message).toMatch(/No previously inspected URLs/)
  })

  it('bingRefresh handles no inspections gracefully in text mode', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { bingRefresh } = await import('../src/commands/bing.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await bingRefresh('test-proj')
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/No previously inspected URLs/)
    expect(output).toMatch(/canonry bing inspect/)
  })
})
