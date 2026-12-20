import { describe, it, beforeEach, afterEach, expect } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'

describe('location CLI commands', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let client: ApiClient
  let close: () => Promise<void>

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `canonry-location-cmd-test-${crypto.randomUUID()}`)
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
      database: dbPath,
      apiKey: apiKeyPlain,
      providers: { gemini: { apiKey: 'test-key' } },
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
    const serverUrl = `http://127.0.0.1:${port}`

    config.apiUrl = serverUrl
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

    close = () => app.close()
    client = new ApiClient(serverUrl, apiKeyPlain)
  })

  afterEach(async () => {
    await close()
    if (origConfigDir === undefined) {
      delete process.env.CANONRY_CONFIG_DIR
    } else {
      process.env.CANONRY_CONFIG_DIR = origConfigDir
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('project add-location adds a location and prints confirmation', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { addLocation } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/nyc/)
    expect(output).toMatch(/New York/)
  })

  it('project add-location outputs JSON when format is json', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { addLocation } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await addLocation('test-proj', {
        label: 'nyc',
        city: 'New York',
        region: 'NY',
        country: 'US',
        format: 'json',
      })
    } finally {
      console.log = origLog
    }

    const parsed = JSON.parse(logs.join('\n'))
    expect(parsed.label).toBe('nyc')
    expect(parsed.city).toBe('New York')
  })

  it('project locations lists configured locations', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })

    const { listLocations } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await listLocations('test-proj')
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/nyc/)
    expect(output).toMatch(/New York/)
  })

  it('project locations prints "No locations configured" when empty', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { listLocations } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await listLocations('test-proj')
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/No locations configured/)
  })

  it('project remove-location removes a location and prints confirmation', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })

    const { removeLocation } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await removeLocation('test-proj', 'nyc')
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/nyc/)

    // Verify it was actually removed
    const result = await client.listLocations('test-proj')
    expect(result.locations).toHaveLength(0)
  })

  it('project remove-location outputs JSON when format is json', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })

    const { removeLocation } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await removeLocation('test-proj', 'nyc', 'json')
    } finally {
      console.log = origLog
    }

    const parsed = JSON.parse(logs.join('\n'))
    expect(parsed.project).toBe('test-proj')
    expect(parsed.label).toBe('nyc')
    expect(parsed.removed).toBe(true)
  })

  it('project set-default-location sets the default location', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
    await client.addLocation('test-proj', { label: 'lax', city: 'Los Angeles', region: 'CA', country: 'US' })

    const { setDefaultLocation } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await setDefaultLocation('test-proj', 'nyc')
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/nyc/)

    // Verify default was actually set
    const result = await client.listLocations('test-proj')
    expect(result.defaultLocation).toBe('nyc')
  })

  it('project set-default-location outputs JSON when format is json', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
    await client.addLocation('test-proj', { label: 'lax', city: 'Los Angeles', region: 'CA', country: 'US' })

    const { setDefaultLocation } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await setDefaultLocation('test-proj', 'nyc', 'json')
    } finally {
      console.log = origLog
    }

    const parsed = JSON.parse(logs.join('\n'))
    expect(parsed.project).toBe('test-proj')
    expect(parsed.defaultLocation).toBe('nyc')
  })

  it('run --all-locations triggers one run per configured location', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.appendQueries('test-proj', ['location query'])
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
    await client.addLocation('test-proj', { label: 'lax', city: 'Los Angeles', region: 'CA', country: 'US' })

    const { triggerRun } = await import('../src/commands/run.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await triggerRun('test-proj', { allLocations: true })
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    // Should show 2 location sweeps with multiplier in the output
    expect(output).toMatch(/2 location sweep/)
    expect(output).toMatch(/nyc/)
    expect(output).toMatch(/lax/)
  })

  it('run --all-locations output includes API call multiplier', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.appendQueries('test-proj', ['location query'])
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
    await client.addLocation('test-proj', { label: 'lax', city: 'Los Angeles', region: 'CA', country: 'US' })
    await client.addLocation('test-proj', { label: 'chi', city: 'Chicago', region: 'IL', country: 'US' })

    const { triggerRun } = await import('../src/commands/run.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await triggerRun('test-proj', { allLocations: true })
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/3 location sweep/)
    expect(output).toMatch(/3× API calls/)
  })

  it('run --all-locations with format json outputs an array', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.appendQueries('test-proj', ['location query'])
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
    await client.addLocation('test-proj', { label: 'lax', city: 'Los Angeles', region: 'CA', country: 'US' })

    const { triggerRun } = await import('../src/commands/run.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await triggerRun('test-proj', { allLocations: true, format: 'json' })
    } finally {
      console.log = origLog
    }

    // Find the JSON line (may have background [Notifier] logs mixed in)
    const jsonLine = logs.find(l => {
      try { JSON.parse(l); return true } catch { return false }
    })
    expect(jsonLine, 'should have a JSON log line').toBeDefined()
    const parsed = JSON.parse(jsonLine) as Array<{ id: string; location: string; status: string }>
    expect(parsed, 'response should be an array').toBeInstanceOf(Array)
    expect(parsed).toHaveLength(2)
    const labels = parsed.map(r => r.location).sort()
    expect(labels).toEqual(['lax', 'nyc'])
    // Each run should have a valid id and status
    for (const r of parsed) {
      expect(r.id, 'each run should have an id').toBeDefined()
      expect(r.status, 'each run should have a status').toBeDefined()
    }
  })

  it('run --all-locations returns an error when no locations configured', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    await client.appendQueries('test-proj', ['location query'])

    const { triggerRun } = await import('../src/commands/run.js')
    await expect(() => triggerRun('test-proj', { allLocations: true })).rejects.toThrow(/No locations configured/)
  })

  it('run --all --all-locations handles mixed-config portfolios correctly', async () => {
    // Two regressions this case guards:
    //   1. 0-location projects (acme-iq, harborline-hotel in the original
    //      report) shouldn't 400 — the multi-project loop drops the flag
    //      per-project so they run a single locationless sweep.
    //   2. Projects with locations should still fan out and ALL their
    //      per-location runs should appear in the results, not collapse
    //      into a single `{ runId: undefined }` row. Pre-existing cast
    //      bug — the cast `as { id, status }` silently mishandled the
    //      207-array response shape.
    await client.putProject('no-loc', {
      displayName: 'No Loc',
      canonicalDomain: 'no-loc.example.com',
      country: 'US',
      language: 'en',
    })
    await client.putProject('with-loc', {
      displayName: 'With Loc',
      canonicalDomain: 'with-loc.example.com',
      country: 'US',
      language: 'en',
    })
    await client.appendQueries('no-loc', ['location query'])
    await client.appendQueries('with-loc', ['location query'])
    await client.addLocation('with-loc', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
    await client.addLocation('with-loc', { label: 'lax', city: 'Los Angeles', region: 'CA', country: 'US' })

    const { triggerRunAll } = await import('../src/commands/run.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await triggerRunAll({ allLocations: true, format: 'json' })
    } finally {
      console.log = origLog
    }

    const jsonLine = logs.find(l => {
      try { JSON.parse(l); return true } catch { return false }
    })
    expect(jsonLine, 'should have a JSON log line').toBeDefined()
    const parsed = JSON.parse(jsonLine) as Array<{ project: string; runId: string; status: string; location: string | null; error?: string }>

    // Three rows total: one for `no-loc` (locationless), two for
    // `with-loc` (one per configured location).
    expect(parsed).toHaveLength(3)

    const byKey = new Map(parsed.map(r => [`${r.project}:${r.location ?? '—'}`, r]))
    expect(byKey.get('no-loc:—')?.status, 'no-loc should not error').not.toBe('error')
    expect(byKey.get('no-loc:—')?.runId, 'no-loc should have a runId').toBeTruthy()
    expect(byKey.get('no-loc:—')?.error, 'no-loc should have no error').toBeUndefined()

    expect(byKey.get('with-loc:nyc')?.runId, 'with-loc nyc fan-out should have a runId').toBeTruthy()
    expect(byKey.get('with-loc:lax')?.runId, 'with-loc lax fan-out should have a runId').toBeTruthy()
    expect(byKey.get('with-loc:nyc')?.status, 'with-loc nyc should not error').not.toBe('error')
    expect(byKey.get('with-loc:lax')?.status, 'with-loc lax should not error').not.toBe('error')
  })
})
