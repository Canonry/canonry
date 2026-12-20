import { describe, it, expect, vi } from 'vitest'
import { startServer } from './helpers/cli-server.js'
import type { ApiClient } from '../src/client.js'

describe('location CLI commands', () => {
  let client: ApiClient

  startServer(context => {
    client = context.client
  }, { providers: { gemini: { apiKey: 'test-key' } }, isolated: true })

  it('marks only the selected default and persists location removals', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test', canonicalDomain: 'example.com', country: 'US', language: 'en',
    })
    const { addLocation, listLocations, removeLocation, setDefaultLocation } = await import('../src/commands/project.js')
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      await addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/nyc.*New York/))
      await client.addLocation('test-proj', { label: 'lax', city: 'Los Angeles', region: 'CA', country: 'US' })
      await setDefaultLocation('test-proj', 'nyc')
      expect(log).toHaveBeenCalledWith('Default location set to: nyc')
      log.mockClear()
      await listLocations('test-proj')
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/nyc\s+New York.*\*$/))
      expect(log).toHaveBeenCalledWith(expect.stringMatching(/lax\s+Los Angeles.*US\s*$/))

      await removeLocation('test-proj', 'lax')
      expect(log).toHaveBeenCalledWith('Location removed: lax')
      expect(await client.listLocations('test-proj')).toMatchObject({
        locations: [{ label: 'nyc' }], defaultLocation: 'nyc',
      })
      await removeLocation('test-proj', 'nyc')
      await listLocations('test-proj')
      expect(log).toHaveBeenCalledWith('No locations configured for "test-proj".')
    } finally {
      log.mockRestore()
    }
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
    for (const label of ['nyc', 'lax', 'chi']) expect(output).toContain(label)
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
