import { describe, it, beforeAll, afterAll, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { type DatabaseClient, auditLog, queries, querySnapshots, runs } from '@canonry/canonry-db'
import { startServer } from './helpers/cli-server.js'
import type { ApiClient } from '../src/client.js'
import { invokeCli } from './cli-test-utils.js'

beforeAll(() => { vi.stubEnv('CI', '1') })
afterAll(() => { vi.unstubAllEnvs() })

function seedProject(client: ApiClient) {
  return client.putProject('test-proj', {
    displayName: 'Test', canonicalDomain: 'example.com', country: 'US', language: 'en',
  })
}

describe('operator CLI contract', () => {
  let tmpDir: string
  let client: ApiClient
  let db: DatabaseClient
  let projectId: string

  startServer(async context => {
    client = context.client
    db = context.db
    tmpDir = context.dir
    projectId = (await seedProject(client)).id
  }, { providers: {} })

  it('identifies the command requiring a missing project in JSON', async () => {
    for (const command of ['status', 'history', 'analytics', 'sources']) {
      const result = await invokeCli([command, '--format', 'json'])
      expect(result.exitCode, command).toBe(1)
      expect(result.stdout, command).toBe('')
      const parsed = JSON.parse(result.stderr) as { error: { details: { usage?: string } } }
      expect(parsed.error).toMatchObject({
        code: 'CLI_USAGE_ERROR', message: 'project name is required', details: { command },
      })
      if (command === 'status') {
        expect(parsed.error.details.usage).toBe('canonry status <project>|--all [--problems] [--format json|jsonl]')
      }
    }
  })

  it('exposes a single location write in project history, filtered history and export', async () => {
    await client.addLocation('test-proj', { label: 'nyc', city: 'New York', region: 'NY', country: 'US' })
    const read = async (args: string[]) => {
      const result = await invokeCli([...args, '--format', 'json'])
      expect(result.exitCode, args.join(' ')).toBeUndefined()
      expect(result.stderr).toBe('')
      return JSON.parse(result.stdout) as unknown
    }
    const project = await read(['history', 'test-proj']) as Array<{ action: string; createdAt: string }>
    const locations = project.filter(entry => entry.action === 'location.added')
    expect(locations).toHaveLength(1)
    // An older match and a newer unrelated action make both flags observable.
    const at = Date.parse(locations[0]!.createdAt)
    db.insert(auditLog).values([
      { id: 'older', projectId, actor: 'system', action: 'location.added', entityType: 'location', createdAt: new Date(at - 1000).toISOString() },
      { id: 'newer', projectId, actor: 'system', action: 'location.removed', entityType: 'location', createdAt: new Date(at + 1000).toISOString() },
    ]).run()
    const filtered = await read(['history', '--all', '--action', 'location.added', '--limit', '1'])
    expect(filtered).toMatchObject([{ action: 'location.added', createdAt: locations[0]!.createdAt }])
    expect(await read(['export', 'test-proj'])).toMatchObject({
      metadata: { name: 'test-proj' },
      spec: { canonicalDomain: 'example.com', locations: [{ label: 'nyc' }] },
    })
  })

  it('prints project status to stdout in JSON mode', async () => {
    const result = await invokeCli(['status', 'test-proj', '--format', 'json'])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as {
      project: { name: string }
      runs: unknown[]
    }
    expect(parsed.project.name).toBe('test-proj')
    expect(parsed.runs).toBeInstanceOf(Array)
  })

  it('filters before limiting with combined legacy or comma-separated exclusions', async () => {
    const kinds = [
      ...Array.from({ length: 6 }, () => RunKinds['traffic-sync']),
      RunKinds['bing-inspect'], RunKinds['bing-inspect'],
      RunKinds['site-audit'], RunKinds['backlink-extract'], RunKinds['answer-visibility'],
      RunKinds['gsc-sync'], RunKinds['bing-inspect-sitemap'], RunKinds['ga-sync'],
    ]
    const ids = kinds.map(() => crypto.randomUUID())
    db.insert(runs).values(kinds.map((kind, index) => ({
      id: ids[index]!, projectId, kind,
      status: kind === RunKinds['answer-visibility'] ? RunStatuses.failed : RunStatuses.completed,
      trigger: kind === RunKinds['traffic-sync'] ? RunTriggers.scheduled : RunTriggers.manual,
      createdAt: `2026-10-07T21:${String(59 - index).padStart(2, '0')}:00.000Z`,
    }))).run()

    for (const flags of [
      ['--exclude-kind', 'bing-inspect', '--exclude-kinds', 'traffic-sync'],
      ['--exclude-kinds', 'bing-inspect,traffic-sync'],
    ]) {
      const result = await invokeCli(['runs', 'test-proj', ...flags, '--limit', '5', '--format', 'json'])

      expect(result.exitCode).toBe(undefined)
      expect(result.stderr).toBe('')
      const parsed = JSON.parse(result.stdout) as Array<{ id: string; kind: string; status: string }>
      expect(parsed.map(run => run.id)).toEqual(ids.slice(8, 13).reverse())
      expect(parsed.map(run => run.kind)).toEqual([
        RunKinds['bing-inspect-sitemap'], RunKinds['gsc-sync'], RunKinds['answer-visibility'],
        RunKinds['backlink-extract'], RunKinds['site-audit'],
      ])
      expect(parsed.find(run => run.kind === RunKinds['answer-visibility'])?.status).toBe(RunStatuses.failed)
    }
  })

  it('prints the most recent run in text mode', async () => {
    const olderRunId = crypto.randomUUID()
    const latestRunId = crypto.randomUUID()

    db.insert(runs).values({
      id: olderRunId,
      projectId,
      status: 'completed',
      createdAt: '2026-03-27T18:13:34.794Z',
      finishedAt: '2026-03-27T18:14:11.600Z',
    }).run()

    db.insert(runs).values({
      id: latestRunId,
      projectId,
      status: 'completed',
      createdAt: '2026-04-06T23:42:40.348Z',
      finishedAt: '2026-04-06T23:50:47.958Z',
    }).run()

    const result = await invokeCli(['status', 'test-proj'])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain(`ID:       ${latestRunId}`)
    expect(result.stdout).not.toContain(olderRunId)
    expect(result.stdout).toContain('Total runs: 2')
  })

  it('prints evidence to stdout in JSON mode', async () => {
    const queryId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const createdAt = new Date().toISOString()

    db.insert(queries).values({
      id: queryId,
      projectId,
      query: 'answer engine optimization',
      createdAt,
    }).run()

    db.insert(runs).values({
      id: runId,
      projectId,
      status: 'completed',
      createdAt,
      finishedAt: createdAt,
    }).run()

    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId,
      queryId,
      provider: 'gemini',
      citationState: 'cited',
      createdAt,
    }).run()

    const result = await invokeCli(['evidence', 'test-proj', '--format', 'json'])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as Array<{ query: string; cited: boolean }>
    expect(parsed).toBeInstanceOf(Array)
    expect(parsed[0]?.query).toBe('answer engine optimization')
    expect(parsed[0]?.cited).toBe(true)
  })

  it('prints a typed JSON error for unknown analytics feature', async () => {
    const result = await invokeCli(['analytics', 'test-proj', '--feature', 'bogus', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { feature: string; validFeatures: string[] } }
    }
    expect(parsed.error.code).toBe('INVALID_ANALYTICS_FEATURE')
    expect(parsed.error.message).toBe('Unknown analytics feature "bogus"')
    expect(parsed.error.details.feature).toBe('bogus')
    expect(parsed.error.details.validFeatures).toEqual(['metrics', 'gaps', 'sources'])
  })

  it('rejects a non-positive --limit for sources before hitting the API', async () => {
    const result = await invokeCli(['sources', 'test-proj', '--limit', '0', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as { error: { code: string; message: string } }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toMatch(/limit must be a positive integer/)
  })

  it('prints a typed JSON error for apply failures', async () => {
    const missingPath = path.join(tmpDir, 'missing.yaml')
    const result = await invokeCli(['apply', missingPath, '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const parsed = JSON.parse(result.stderr) as {
      error: {
        code: string
        message: string
        details: { appliedCount: number; errorCount: number; files: Array<{ filePath: string; errors: string[] }> }
      }
    }
    expect(parsed.error.code).toBe('APPLY_FAILED')
    expect(parsed.error.details.errorCount).toBe(1)
    expect(parsed.error.details.files[0]?.filePath).toBe(missingPath)
    expect(parsed.error.details.files[0]?.errors[0]).toMatch(/File not found/)
  })

  it('prints a JSON usage error for schedule set without a timing option', async () => {
    const result = await invokeCli(['schedule', 'set', 'test-proj', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { command: string; required: string[] } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toBe('exactly one of schedule preset, cron, or recurrence is required')
    expect(parsed.error.details.command).toBe('schedule.set')
    expect(parsed.error.details.required).toEqual(['preset | cron | recurrence'])
  })

  it('prints a JSON usage error for project add-location when required flags are missing', async () => {
    const result = await invokeCli(['project', 'add-location', 'test-proj', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { command: string; required: string[] } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toBe('location label, city, region, and country are required')
    expect(parsed.error.details.command).toBe('project.add-location')
    expect(parsed.error.details.required).toEqual(['label', 'city', 'region', 'country'])
  })

  it('supports JSON output for notify add/list/remove/events', async () => {
    const addResult = await invokeCli([
      'notify',
      'add',
      'test-proj',
      '--webhook',
      'https://1.1.1.1/canonry-webhook',
      '--events',
      'run.completed,run.failed',
      '--format',
      'json',
    ])
    const added = JSON.parse(addResult.stdout) as { id: string; url: string; events: string[] }
    expect(added.url).toBe('https://1.1.1.1/redacted')
    expect(added.events).toEqual(['run.completed', 'run.failed'])

    const listResult = await invokeCli(['notify', 'list', 'test-proj', '--format', 'json'])
    const listed = JSON.parse(listResult.stdout) as Array<{ id: string }>
    expect(listed).toHaveLength(1)
    expect(listed[0]?.id).toBe(added.id)

    const eventsResult = await invokeCli(['notify', 'events', '--format', 'json'])
    const events = JSON.parse(eventsResult.stdout) as Array<{ event: string }>
    expect(events.some(event => event.event === 'run.completed')).toBe(true)

    const removeResult = await invokeCli(['notify', 'remove', 'test-proj', added.id, '--format', 'json'])
    const removed = JSON.parse(removeResult.stdout) as { id: string; removed: boolean }
    expect(removed.id).toBe(added.id)
    expect(removed.removed).toBe(true)
  })

  it('prints a JSON usage error for notify add without required flags', async () => {
    const result = await invokeCli(['notify', 'add', 'test-proj', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { command: string; usage: string } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.details.command).toBe('notify.add')
    expect(parsed.error.message).toBe('--webhook is required')
  })

  it('supports JSON output for project location commands', async () => {
    const addResult = await invokeCli([
      'project',
      'add-location',
      'test-proj',
      '--label',
      'nyc',
      '--city',
      'New York',
      '--region',
      'NY',
      '--country',
      'US',
      '--format',
      'json',
    ])
    const added = JSON.parse(addResult.stdout) as { label: string; city: string }
    expect(added.label).toBe('nyc')
    expect(added.city).toBe('New York')

    const setDefaultResult = await invokeCli([
      'project',
      'set-default-location',
      'test-proj',
      'nyc',
      '--format',
      'json',
    ])
    const defaulted = JSON.parse(setDefaultResult.stdout) as { project: string; defaultLocation: string }
    expect(defaulted.project).toBe('test-proj')
    expect(defaulted.defaultLocation).toBe('nyc')

    const listResult = await invokeCli(['project', 'locations', 'test-proj', '--format', 'json'])
    const listed = JSON.parse(listResult.stdout) as {
      locations: Array<{ label: string }>
      defaultLocation: string | null
    }
    expect(listed.locations).toHaveLength(1)
    expect(listed.locations[0]?.label).toBe('nyc')
    expect(listed.defaultLocation).toBe('nyc')

    const removeResult = await invokeCli([
      'project',
      'remove-location',
      'test-proj',
      'nyc',
      '--format',
      'json',
    ])
    const removed = JSON.parse(removeResult.stdout) as { project: string; label: string; removed: boolean }
    expect(removed.project).toBe('test-proj')
    expect(removed.label).toBe('nyc')
    expect(removed.removed).toBe(true)
  })

  it('prints a JSON usage error for project create with missing name', async () => {
    const result = await invokeCli(['project', 'create', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { command: string; usage: string } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toBe('project name is required')
    expect(parsed.error.details.command).toBe('project.create')
  })

  it('supports JSON output for query add/import/list/remove', async () => {
    const queryFile = path.join(tmpDir, 'queries.txt')
    fs.writeFileSync(queryFile, ['site authority', 'answer engine roi'].join('\n'), 'utf-8')

    const addResult = await invokeCli([
      'query',
      'add',
      'test-proj',
      'answer engine optimization',
      'brand monitoring',
      '--format',
      'json',
    ])
    const added = JSON.parse(addResult.stdout) as { project: string; queries: string[]; addedCount: number }
    expect(added.project).toBe('test-proj')
    expect(added.addedCount).toBe(2)
    expect(added.queries).toEqual(['answer engine optimization', 'brand monitoring'])

    const importResult = await invokeCli(['query', 'import', 'test-proj', queryFile, '--format', 'json'])
    const imported = JSON.parse(importResult.stdout) as { filePath: string; importedCount: number; queries: string[] }
    expect(imported.filePath).toBe(queryFile)
    expect(imported.importedCount).toBe(2)
    expect(imported.queries).toEqual(['site authority', 'answer engine roi'])

    const listResult = await invokeCli(['query', 'list', 'test-proj', '--format', 'json'])
    const listed = JSON.parse(listResult.stdout) as Array<{ query: string }>
    expect(listed).toHaveLength(4)
    expect(listed.map(entry => entry.query)).toEqual(expect.arrayContaining([
      'answer engine optimization',
      'brand monitoring',
      'site authority',
      'answer engine roi',
    ]))

    // A second import of queries the basket holds, in any spelling, adds only the new one.
    const againFile = path.join(tmpDir, 'queries-again.txt')
    fs.writeFileSync(againFile, ['Site Authority', 'answer engine roi', 'new query', 'New Query'].join('\n'), 'utf-8')
    const againResult = await invokeCli(['query', 'import', 'test-proj', againFile, '--format', 'json'])
    expect(JSON.parse(againResult.stdout)).toMatchObject({ importedCount: 1 })
    expect((await client.listQueries('test-proj')).map(row => row.query).sort()).toEqual([
      'answer engine optimization',
      'answer engine roi',
      'brand monitoring',
      'new query',
      'site authority',
    ])

    const removeResult = await invokeCli([
      'query',
      'remove',
      'test-proj',
      'site authority',
      '--format',
      'json',
    ])
    const removed = JSON.parse(removeResult.stdout) as {
      removedQueries: string[]
      removedCount: number
    }
    expect(removed.removedQueries).toEqual(['site authority'])
    expect(removed.removedCount).toBe(1)
  })

  it('prints typed JSON errors for query usage and import failures', async () => {
    const missingResult = await invokeCli([
      'query',
      'import',
      'test-proj',
      path.join(tmpDir, 'missing-queries.txt'),
      '--format',
      'json',
    ])
    expect(missingResult.exitCode).toBe(1)
    const missingParsed = JSON.parse(missingResult.stderr) as {
      error: { code: string; message: string; details: { filePath: string } }
    }
    expect(missingParsed.error.code).toBe('QUERY_IMPORT_FILE_NOT_FOUND')
    expect(missingParsed.error.details.filePath).toMatch(/missing-queries\.txt$/)

    const usageResult = await invokeCli(['query', 'generate', 'test-proj', '--format', 'json'])
    expect(usageResult.exitCode).toBe(1)
    const usageParsed = JSON.parse(usageResult.stderr) as {
      error: { code: string; message: string; details: { command: string } }
    }
    expect(usageParsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(usageParsed.error.message).toBe('--provider is required (e.g. gemini, openai, claude, perplexity, muse, local)')
    expect(usageParsed.error.details.command).toBe('query.generate')
  })

  it('prints a JSON usage error for local settings provider without base-url', async () => {
    const result = await invokeCli(['settings', 'provider', 'local', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { command: string; required: string[] } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toBe('--base-url is required for the local provider')
    expect(parsed.error.details.command).toBe('settings.provider')
    expect(parsed.error.details.required).toEqual(['base-url'])
  })

  it('supports JSON output for google, bing, and cdp status-style commands', async () => {
    const googleStatusResult = await invokeCli(['google', 'status', 'test-proj', '--format', 'json'])
    const googleStatus = JSON.parse(googleStatusResult.stdout) as {
      connections: unknown[]
    }
    expect(googleStatus.connections).toEqual([])

    const bingStatusResult = await invokeCli(['bing', 'status', 'test-proj', '--format', 'json'])
    const bingStatus = JSON.parse(bingStatusResult.stdout) as {
      connected: boolean
      domain: string
    }
    expect(bingStatus.connected).toBe(false)
    expect(bingStatus.domain).toBe('example.com')

    const cdpStatusResult = await invokeCli(['cdp', 'status', '--format', 'json'])
    const cdpStatus = JSON.parse(cdpStatusResult.stdout) as {
      connected: boolean
      targets: unknown[]
    }
    expect(cdpStatus.connected).toBe(false)
    expect(cdpStatus.targets).toEqual([])
  })

  it('prints JSON usage errors for google/bing request-indexing and cdp screenshot', async () => {
    const googleResult = await invokeCli(['google', 'request-indexing', 'test-proj', '--format', 'json'])
    expect(googleResult.exitCode).toBe(1)
    const googleParsed = JSON.parse(googleResult.stderr) as {
      error: { code: string; message: string; details: { command: string } }
    }
    expect(googleParsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(googleParsed.error.message).toBe('provide a URL or use --all-unindexed')
    expect(googleParsed.error.details.command).toBe('google.request-indexing')

    const bingResult = await invokeCli(['bing', 'request-indexing', 'test-proj', '--format', 'json'])
    expect(bingResult.exitCode).toBe(1)
    const bingParsed = JSON.parse(bingResult.stderr) as {
      error: { code: string; message: string; details: { command: string } }
    }
    expect(bingParsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(bingParsed.error.message).toBe('provide a URL or use --all-unindexed')
    expect(bingParsed.error.details.command).toBe('bing.request-indexing')

    const cdpResult = await invokeCli(['cdp', 'screenshot', '--format', 'json'])
    expect(cdpResult.exitCode).toBe(1)
    const cdpParsed = JSON.parse(cdpResult.stderr) as {
      error: { code: string; message: string; details: { command: string } }
    }
    expect(cdpParsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(cdpParsed.error.message).toBe('query is required')
    expect(cdpParsed.error.details.command).toBe('cdp.screenshot')
  })

  it('explains bootstrap state and rerun behavior in contextual help', async () => {
    const result = await invokeCli(['bootstrap', '--help'])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('Usage:  canonry bootstrap [--ref <tag>] [--format json]')
    expect(result.stdout).toContain('local config, SQLite database, and default API key')
    expect(result.stdout).toContain('Provider credentials are optional')
    expect(result.stdout).toContain('Safe to rerun')
    expect(result.stdout).toContain('created, updated, or unchanged')
    expect(result.stdout).toContain('legacy --force/-f flag is accepted but has no effect')
  })

  it('prints a typed JSON error for init when Google OAuth credentials are incomplete', async () => {
    const result = await invokeCli([
      'init',
      '--force',
      '--google-client-id',
      'google-client-id',
      '--format',
      'json',
    ])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { required: string[] } }
    }
    expect(parsed.error.code).toBe('GOOGLE_OAUTH_CREDENTIALS_INCOMPLETE')
    expect(parsed.error.message).toBe('Google OAuth requires both a client ID and client secret when configured non-interactively.')
    expect(parsed.error.details.required).toEqual(['google-client-id', 'google-client-secret'])
  })

  it('prints a JSON usage error for unknown commands', async () => {
    const result = await invokeCli(['does-not-exist', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { command: string; usage: string } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toBe('unknown command: does-not-exist')
    expect(parsed.error.details.command).toBe('does-not-exist')
    expect(parsed.error.details.usage).toBe('cnry --help')
  })
})
