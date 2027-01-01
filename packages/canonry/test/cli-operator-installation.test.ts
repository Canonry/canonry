import { captureCommandDatabases } from './helpers/command-databases.js'
import { describe, it, beforeAll, afterAll, expect, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { startServer } from './helpers/cli-server.js'
import type { ApiClient } from '../src/client.js'
import { loadConfig } from '../src/config.js'
import { invokeCli } from './cli-test-utils.js'

beforeAll(() => { vi.stubEnv('CI', '1') })
afterAll(() => { vi.unstubAllEnvs() })

function seedProject(client: ApiClient) {
  return client.putProject('test-proj', {
    displayName: 'Test', canonicalDomain: 'example.com', country: 'US', language: 'en',
  })
}

// These cases write configuration or trigger background jobs.
describe('operator CLI installation changes', () => {
  let client: ApiClient
  let tmpDir: string

  startServer(async context => {
    client = context.client
    tmpDir = context.dir
    await seedProject(client)
  }, { providers: {}, isolated: true })

  it('supports JSON output for query replace and competitor remove', async () => {
    const saved = ['Hotels near "Union Square"', 'Is breakfast included?']
    await client.appendQueries('test-proj', saved)
    const stale = await invokeCli([
      'query', 'replace', 'test-proj', 'answer visibility', 'ai citations',
      '--expected-queries', JSON.stringify(saved.slice(0, 1)), '--format', 'json',
    ])
    expect(stale.exitCode).toBe(1)
    expect(JSON.parse(stale.stderr).error.code).toBe('CONFLICT')
    expect((await client.listQueries('test-proj')).map(row => row.query).sort()).toEqual(saved)

    const replaceResult = await invokeCli([
      'query',
      'replace',
      'test-proj',
      'answer visibility',
      'ai citations',
      '--expected-queries',
      JSON.stringify(saved),
      '--format',
      'json',
    ])

    expect(replaceResult.exitCode).toBe(undefined)
    expect(replaceResult.stderr).toBe('')
    expect(JSON.parse(replaceResult.stdout)).toMatchObject({
      project: 'test-proj',
      queries: ['answer visibility', 'ai citations'],
      replacedCount: 2,
    })
    expect((await client.listQueries('test-proj')).map(row => row.query).sort()).toEqual(['ai citations', 'answer visibility'])

    await client.appendCompetitors('test-proj', ['rival.com', 'other-rival.com'])
    const removeResult = await invokeCli([
      'competitor',
      'remove',
      'test-proj',
      'rival.com',
      '--format',
      'json',
    ])

    expect(removeResult.exitCode).toBe(undefined)
    expect(removeResult.stderr).toBe('')
    expect(JSON.parse(removeResult.stdout)).toMatchObject({
      project: 'test-proj',
      domains: ['other-rival.com'],
      removedDomains: ['rival.com'],
      removedCount: 1,
    })
  })

  it('applies a config file and prints a JSON summary', async () => {
    const applyPath = path.join(tmpDir, 'apply.yaml')
    fs.writeFileSync(applyPath, [
      'apiVersion: canonry/v1',
      'kind: Project',
      'metadata:',
      '  name: applied-proj',
      '  labels: {}',
      'spec:',
      '  displayName: Applied',
      '  canonicalDomain: applied.example.com',
      '  country: US',
      '  language: en',
      '  queries:',
      '    - answer engine optimization',
      '  competitors: []',
      '  providers: []',
      '  locations: []',
      '  notifications: []',
    ].join('\n'))

    const result = await invokeCli(['apply', applyPath, '--format', 'json'])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as {
      appliedCount: number
      errorCount: number
      files: Array<{ filePath: string; applied: Array<{ name: string }> }>
    }
    expect(parsed.appliedCount).toBe(1)
    expect(parsed.errorCount).toBe(0)
    expect(parsed.files[0]?.filePath).toBe(applyPath)
    expect(parsed.files[0]?.applied[0]?.name).toBe('applied-proj')

    const project = await client.getProject('applied-proj') as { name: string }
    expect(project.name).toBe('applied-proj')
  })

  it('supports JSON output for project create/update/list/delete', async () => {
    const createResult = await invokeCli([
      'project',
      'create',
      'created-proj',
      '--domain',
      'created.example.com',
      '--owned-domain',
      'www.created.example.com',
      '--owned-url',
      'https://www.github.com/Created/site/',
      '--owned-url',
      'github.com/Created/old',
      '--display-name',
      'Created Project',
      '--format',
      'json',
    ])
    expect(createResult.exitCode).toBe(undefined)
    expect(createResult.stderr).toBe('')
    const created = JSON.parse(createResult.stdout) as {
      name: string
      canonicalDomain: string
      displayName: string
      ownedDomains: string[]
      ownedUrlPrefixes: string[]
    }
    expect(created.name).toBe('created-proj')
    expect(created.canonicalDomain).toBe('created.example.com')
    expect(created.displayName).toBe('Created Project')
    expect(created.ownedDomains).toEqual(['www.created.example.com'])

    expect(created.ownedUrlPrefixes).toEqual(['github.com/Created/site', 'github.com/Created/old'])

    const updateResult = await invokeCli([
      'project',
      'update',
      'created-proj',
      '--add-domain',
      'blog.created.example.com',
      '--add-owned-url',
      'github.com/created/SITE',
      '--add-owned-url',
      'npmjs.com/package/@created/site',
      '--remove-owned-url',
      'https://GITHUB.com/created/OLD/',
      '--display-name',
      'Created Project V2',
      '--format',
      'json',
    ])
    const updated = JSON.parse(updateResult.stdout) as {
      displayName: string
      ownedDomains: string[]
      ownedUrlPrefixes: string[]
    }
    expect(updated.displayName).toBe('Created Project V2')
    expect(updated.ownedDomains).toContain('blog.created.example.com')

    expect(updated.ownedUrlPrefixes).toEqual(['github.com/Created/site', 'npmjs.com/package/@created/site'])
    const show = await invokeCli(['project', 'show', 'created-proj', '--format', 'text'])
    expect(show.stdout).toContain('Owned URL prefixes: github.com/Created/site, npmjs.com/package/@created/site')

    const invalid = await invokeCli(['project', 'update', 'created-proj', '--remove-owned-url', 'github.com', '--format', 'json'])
    expect(invalid.exitCode).toBe(1)
    expect(JSON.parse(invalid.stderr)).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    const replaced = await invokeCli(['project', 'update', 'created-proj', '--owned-url', 'github.com/Created', '--format', 'json'])
    expect(JSON.parse(replaced.stdout)).toMatchObject({ ownedUrlPrefixes: ['github.com/Created'] })

    const listResult = await invokeCli(['project', 'list', '--format', 'json'])
    const listed = JSON.parse(listResult.stdout) as Array<{ name: string }>
    expect(listed.some(project => project.name === 'created-proj')).toBe(true)

    const deleteResult = await invokeCli(['project', 'delete', 'created-proj', '--format', 'json'])
    const deleted = JSON.parse(deleteResult.stdout) as { name: string; deleted: boolean }
    expect(deleted.name).toBe('created-proj')
    expect(deleted.deleted).toBe(true)
  })

  it('supports JSON output for competitor add/list', async () => {
    const addResult = await invokeCli([
      'competitor',
      'add',
      'test-proj',
      'comp-a.example',
      'comp-b.example',
      '--format',
      'json',
    ])
    const added = JSON.parse(addResult.stdout) as {
      addedDomains: string[]
      addedCount: number
      domains: string[]
    }
    expect(added.addedDomains).toEqual(['comp-a.example', 'comp-b.example'])
    expect(added.addedCount).toBe(2)
    expect(added.domains).toEqual(['comp-a.example', 'comp-b.example'])

    const listResult = await invokeCli(['competitor', 'list', 'test-proj', '--format', 'json'])
    const listed = JSON.parse(listResult.stdout) as Array<{ domain: string }>
    expect(listed.map(entry => entry.domain)).toEqual(['comp-a.example', 'comp-b.example'])
  })

  it('supports JSON output for settings show/provider/google', async () => {
    const showBeforeResult = await invokeCli(['settings', '--format', 'json'])
    const before = JSON.parse(showBeforeResult.stdout) as {
      providers: Array<{ name: string; configured: boolean }>
      google: { configured: boolean }
    }
    expect(before.providers).toBeInstanceOf(Array)
    expect(before.google.configured).toBe(false)

    const providerResult = await invokeCli([
      'settings',
      'provider',
      'openai',
      '--api-key',
      'sk-test',
      '--model',
      'gpt-4.1',
      '--max-concurrent',
      '3',
      '--max-per-minute',
      '30',
      '--max-per-day',
      '300',
      '--format',
      'json',
    ])
    const provider = JSON.parse(providerResult.stdout) as {
      name: string
      configured: boolean
      model: string
      quota: { maxConcurrency: number; maxRequestsPerMinute: number; maxRequestsPerDay: number }
    }
    expect(provider.name).toBe('openai')
    expect(provider.configured).toBe(true)
    expect(provider.model).toBe('gpt-4.1')
    expect(provider.quota.maxConcurrency).toBe(3)
    expect(provider.quota.maxRequestsPerMinute).toBe(30)
    expect(provider.quota.maxRequestsPerDay).toBe(300)

    const googleResult = await invokeCli([
      'settings',
      'google',
      '--client-id',
      'google-client-id',
      '--client-secret',
      'google-client-secret',
      '--format',
      'json',
    ])
    const google = JSON.parse(googleResult.stdout) as {
      configured: boolean
      configPath: string
      restartRequired: boolean
    }
    expect(google.configured).toBe(true)
    expect(google.restartRequired).toBe(true)
    expect(google.configPath).toMatch(/config\.yaml$/)

    const config = loadConfig()
    expect(config.google?.clientId).toBe('google-client-id')
    expect(config.google?.clientSecret).toBe('google-client-secret')

    const showAfterResult = await invokeCli(['settings', '--format', 'json'])
    const after = JSON.parse(showAfterResult.stdout) as {
      providers: Array<{ name: string; configured: boolean; model?: string }>
      google: { configured: boolean }
    }
    const openai = after.providers.find(entry => entry.name === 'openai')
    expect(openai?.configured).toBe(true)
    expect(openai?.model).toBe('gpt-4.1')
    // Local setup requests a restart; it must not overwrite the remote status.
    expect(after.google.configured).toBe(false)
    const remoteGoogleResult = await invokeCli([
      'settings', 'google', '--target', 'server', '--client-id', 'google-client-id',
      '--client-secret', 'google-client-secret', '--format', 'json',
    ])
    expect(JSON.parse(remoteGoogleResult.stdout)).toEqual({ configured: true, builtInSources: ['gsc', 'ga4'] })
    const remoteAfter = await invokeCli(['settings', '--format', 'json'])
    expect(JSON.parse(remoteAfter.stdout).google.configured).toBe(true)
  })

  it('supports JSON output for cdp connect and persists the endpoint locally', async () => {
    const result = await invokeCli([
      'cdp',
      'connect',
      '--host',
      'localhost',
      '--port',
      '9333',
      '--format',
      'json',
    ])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as {
      host: string
      port: number
      endpoint: string
      restartRequired: boolean
    }
    expect(parsed.host).toBe('localhost')
    expect(parsed.port).toBe(9333)
    expect(parsed.endpoint).toBe('ws://localhost:9333')
    expect(parsed.restartRequired).toBe(true)

    const config = loadConfig()
    expect(config.cdp?.host).toBe('localhost')
    expect(config.cdp?.port).toBe(9333)
  })

  it('supports JSON output for telemetry status, disable, and enable', async () => {
    const originalTelemetryDisabled = process.env.CANONRY_TELEMETRY_DISABLED
    const originalCi = process.env.CI
    delete process.env.CANONRY_TELEMETRY_DISABLED
    delete process.env.CI

    try {
      const statusResult = await invokeCli(['telemetry', 'status', '--format', 'json'])
      expect(statusResult.exitCode).toBe(undefined)
      expect(statusResult.stderr).toBe('')
      const statusParsed = JSON.parse(statusResult.stdout) as {
        enabled: boolean
        configPath: string
      }
      expect(statusParsed.enabled).toBe(true)
      expect(statusParsed.configPath).toMatch(/config\.yaml$/)

      const disableResult = await invokeCli(['telemetry', 'disable', '--format', 'json'])
      expect(disableResult.exitCode).toBe(undefined)
      const disableParsed = JSON.parse(disableResult.stdout) as { enabled: boolean }
      expect(disableParsed.enabled).toBe(false)
      expect(loadConfig().telemetry).toBe(false)

      const enableResult = await invokeCli(['telemetry', 'enable', '--format', 'json'])
      expect(enableResult.exitCode).toBe(undefined)
      const enableParsed = JSON.parse(enableResult.stdout) as { enabled: boolean }
      expect(enableParsed.enabled).toBe(true)
      expect(loadConfig().telemetry).toBe(true)
    } finally {
      if (originalTelemetryDisabled === undefined) {
        delete process.env.CANONRY_TELEMETRY_DISABLED
      } else {
        process.env.CANONRY_TELEMETRY_DISABLED = originalTelemetryDisabled
      }
      if (originalCi === undefined) {
        delete process.env.CI
      } else {
        process.env.CI = originalCi
      }
    }
  })
})

describe('operator CLI without an installation', () => {
  it('reports an actionable CONFIG_REQUIRED for both doctor and telemetry', async ({ onTestFinished }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-missing-config-'))
    const previous = process.env.CANONRY_CONFIG_DIR
    process.env.CANONRY_CONFIG_DIR = dir
    onTestFinished(() => {
      if (previous === undefined) delete process.env.CANONRY_CONFIG_DIR
      else process.env.CANONRY_CONFIG_DIR = previous
      fs.rmSync(dir, { recursive: true, force: true })
    })
    const doctor = await invokeCli(['doctor', '--format', 'json'])
    expect(doctor.exitCode).toBe(1)
    expect(doctor.stdout).toBe('')
    expect(JSON.parse(doctor.stderr)).toMatchObject({
      error: {
        code: 'CONFIG_REQUIRED',
        message: expect.stringMatching(/^Config not found at .*config\.yaml\.\nRun "canonry bootstrap"/),
        details: { configPath: path.join(dir, 'config.yaml') },
      },
    })
    const telemetry = await invokeCli(['telemetry', 'enable', '--format', 'json'])
    expect(telemetry.exitCode).toBe(1)
    expect(telemetry.stdout).toBe('')
    expect(JSON.parse(telemetry.stderr)).toMatchObject({
      error: {
        code: 'CONFIG_REQUIRED', message: 'No config found. Run "canonry bootstrap" first.',
        details: { command: 'telemetry.enable' },
      },
    })
  })

  it('supports JSON output for bootstrap and stop', async () => {
    const isolatedConfigDir = path.join(os.tmpdir(), `canonry-cli-bootstrap-${crypto.randomUUID()}`)
    fs.mkdirSync(isolatedConfigDir, { recursive: true })
    const originalConfigDir = process.env.CANONRY_CONFIG_DIR
    const originalGeminiApiKey = process.env.GEMINI_API_KEY
    const originalApiUrl = process.env.CANONRY_API_URL
    process.env.CANONRY_CONFIG_DIR = isolatedConfigDir
    process.env.GEMINI_API_KEY = 'test-gemini-key'
    process.env.CANONRY_API_URL = 'http://127.0.0.1:1'

    const closeDatabases = captureCommandDatabases()
    try {
      const bootstrapResult = await invokeCli(['bootstrap', '--format', 'json'])
      expect(bootstrapResult.exitCode).toBe(undefined)
      expect(bootstrapResult.stderr).toBe('')
      const bootstrapParsed = JSON.parse(bootstrapResult.stdout) as {
        bootstrapped: boolean
        status: string
        changed: boolean
        providers: string[]
        configPath: string
        nextSteps: string[]
      }
      expect(bootstrapParsed.bootstrapped).toBe(true)
      expect(bootstrapParsed.nextSteps).toEqual(['Start `canonry serve` to use the saved configuration.'])
      expect(bootstrapParsed.status).toBe('created')
      expect(bootstrapParsed.changed).toBe(true)
      expect(bootstrapParsed.providers).toContain('gemini')
      expect(bootstrapParsed.configPath).toMatch(/config\.yaml$/)

      const repeatedBootstrap = await invokeCli(['bootstrap', '--format', 'json'])
      expect(JSON.parse(repeatedBootstrap.stdout)).toMatchObject({
        bootstrapped: true,
        status: 'unchanged',
        changed: false,
      })

      for (const legacyForceFlag of ['--force', '-f']) {
        const compatibleBootstrap = await invokeCli(['bootstrap', legacyForceFlag, '--format', 'json'])
        expect(compatibleBootstrap.exitCode).toBe(undefined)
        expect(JSON.parse(compatibleBootstrap.stdout)).toMatchObject({
          bootstrapped: true,
          status: 'unchanged',
          changed: false,
        })
      }

      const stopResult = await invokeCli(['stop', '--format', 'json'])
      expect(stopResult.exitCode).toBe(undefined)
      expect(stopResult.stderr).toBe('')
      const stopParsed = JSON.parse(stopResult.stdout) as {
        stopped: boolean
        reason: string
      }
      expect(stopParsed.stopped).toBe(false)
      expect(stopParsed.reason).toBe('not_running')
    } finally {
      closeDatabases()
      if (originalConfigDir === undefined) {
        delete process.env.CANONRY_CONFIG_DIR
      } else {
        process.env.CANONRY_CONFIG_DIR = originalConfigDir
      }
      if (originalGeminiApiKey === undefined) {
        delete process.env.GEMINI_API_KEY
      } else {
        process.env.GEMINI_API_KEY = originalGeminiApiKey
      }
      if (originalApiUrl === undefined) {
        delete process.env.CANONRY_API_URL
      } else {
        process.env.CANONRY_API_URL = originalApiUrl
      }
      fs.rmSync(isolatedConfigDir, { recursive: true, force: true })
    }
  })
})
