import { describe, it, beforeEach, afterEach, expect } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, apiKeys, runs } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import { invokeCli } from './cli-test-utils.js'

describe('run lifecycle CLI contract', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let origTelemetryDisabled: string | undefined
  let origCi: string | undefined
  let client: ApiClient
  let db: ReturnType<typeof createClient>
  let close: () => Promise<void>

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `canonry-cli-run-contract-${crypto.randomUUID()}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    origConfigDir = process.env.CANONRY_CONFIG_DIR
    origTelemetryDisabled = process.env.CANONRY_TELEMETRY_DISABLED
    origCi = process.env.CI
    process.env.CANONRY_CONFIG_DIR = tmpDir
    process.env.CANONRY_TELEMETRY_DISABLED = '1'
    process.env.CI = '1'

    const dbPath = path.join(tmpDir, 'data.db')
    const configPath = path.join(tmpDir, 'config.yaml')

    db = createTestDatabase(dbPath)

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

    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
  })

  afterEach(async () => {
    await close()
    if (origConfigDir === undefined) {
      delete process.env.CANONRY_CONFIG_DIR
    } else {
      process.env.CANONRY_CONFIG_DIR = origConfigDir
    }
    if (origTelemetryDisabled === undefined) {
      delete process.env.CANONRY_TELEMETRY_DISABLED
    } else {
      process.env.CANONRY_TELEMETRY_DISABLED = origTelemetryDisabled
    }
    if (origCi === undefined) {
      delete process.env.CI
    } else {
      process.env.CI = origCi
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  async function insertRun(opts?: { status?: string; createdAt?: string }): Promise<string> {
    const project = await client.getProject('test-proj') as { id: string }
    const runId = crypto.randomUUID()
    db.insert(runs).values({
      id: runId,
      projectId: project.id,
      status: opts?.status ?? 'queued',
      createdAt: opts?.createdAt ?? new Date().toISOString(),
    }).run()
    return runId
  }

  it('prints a JSON usage error for run cancel with missing project', async () => {
    const result = await invokeCli(['run', 'cancel', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { command: string; usage: string } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toBe('project name is required')
    expect(parsed.error.details.command).toBe('run.cancel')
    expect(parsed.error.details.usage).toBe('canonry run cancel <project> [run-id] [--format json]')
  })

  it('prints a JSON error envelope when run cancel has no active run', async () => {
    const result = await invokeCli(['run', 'cancel', 'test-proj', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const parsed = JSON.parse(result.stderr) as {
      error: {
        code: string
        message: string
        details: { project: string; suggestedCommands: string[] }
      }
    }
    expect(parsed.error.code).toBe('NO_ACTIVE_RUN')
    expect(parsed.error.message).toBe('No active run found for project "test-proj"')
    expect(parsed.error.details.project).toBe('test-proj')
    expect(parsed.error.details.suggestedCommands).toContain('canonry status test-proj')
  })

  it('prints a JSON usage error when run --all is combined with a project name', async () => {
    const result = await invokeCli(['run', '--all', 'test-proj', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { usage: string } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toBe('--all cannot be combined with a project name')
    expect(parsed.error.details.usage).toMatch(/canonry run --all/)
  })

  it('prints JSON to stdout for runs <project> --format json', async () => {
    await insertRun()

    const result = await invokeCli(['runs', 'test-proj', '--format', 'json'])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as Array<{ id: string; status: string }>
    expect(parsed).toBeInstanceOf(Array)
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.status).toBe('queued')
  })

  it('supports runs <project> --limit <n> in JSON mode', async () => {
    const olderRunId = await insertRun({
      status: 'completed',
      createdAt: new Date(Date.now() + 10_000).toISOString(),
    })
    const latestRunId = await insertRun({
      status: 'completed',
      createdAt: new Date(Date.now() + 20_000).toISOString(),
    })

    const result = await invokeCli(['runs', 'test-proj', '--limit', '1', '--format', 'json'])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as Array<{ id: string }>
    expect(parsed).toHaveLength(1)
    expect(parsed[0]?.id).toBe(latestRunId)
    expect(parsed[0]?.id).not.toBe(olderRunId)
  })

  it('supports runs <project> --status <status> in JSON mode', async () => {
    await insertRun({ status: 'completed' })
    const runningRunId = await insertRun({ status: 'running' })
    await insertRun({ status: 'queued' })

    const result = await invokeCli(['runs', 'test-proj', '--status', 'running', '--format', 'json'])

    expect(result.exitCode).toBe(undefined)
    expect(result.stderr).toBe('')
    const parsed = JSON.parse(result.stdout) as Array<{ id: string; status: string }>
    expect(parsed.map(run => ({ id: run.id, status: run.status }))).toEqual([{ id: runningRunId, status: 'running' }])
  })

  it('surfaces the server validation error for runs <project> --status with an unknown value', async () => {
    const result = await invokeCli(['runs', 'test-proj', '--status', 'bogus', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const parsed = JSON.parse(result.stderr) as { error: { code: string; message: string } }
    expect(parsed.error.code).toBe('VALIDATION_ERROR')
    expect(parsed.error.message).toBe('"status" must be one of: queued, running, completed, partial, failed, cancelled')
  })

  it('forwards repeatable --query flags as a queries[] body field', async () => {
    await client.appendQueries('test-proj', ['alpha', 'beta', 'gamma'])

    const result = await invokeCli([
      'run', 'test-proj',
      '--query', 'alpha',
      '--query', 'beta',
      '--format', 'json',
    ])

    expect(result.exitCode).toBe(undefined)
    const parsed = JSON.parse(result.stdout) as { id: string; queries: string[] }
    expect(parsed.queries).toEqual(['alpha', 'beta'])

    const row = db.select().from(runs).where(eq(runs.id, parsed.id)).get()
    expect(row).toBeTruthy()
    expect(row!.queries).toEqual(['alpha', 'beta'])
  })

  it('returns 400 when --query lists an untracked query', async () => {
    await client.appendQueries('test-proj', ['alpha'])

    const result = await invokeCli([
      'run', 'test-proj',
      '--query', 'untracked',
      '--format', 'json',
    ])

    expect(result.exitCode).toBe(1)
    expect(result.stderr).toContain('untracked')
  })

  it('rejects --query when combined with --all', async () => {
    const result = await invokeCli([
      'run', '--all',
      '--query', 'alpha',
      '--format', 'json',
    ])

    expect(result.exitCode).toBe(1)
    const parsed = JSON.parse(result.stderr) as { error: { code: string; message: string } }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toContain('--query cannot be combined with --all')
  })

  it("--probe flag persists the run with trigger='probe' (operator/agent test runs)", async () => {
    // Probe runs are operator/agent tests — they write a snapshot so the
    // operator can inspect provider behavior, but they must never poison
    // the dashboard / analytics / report aggregates. The filter lives in
    // RunCoordinator + read endpoints; here we just verify the CLI flag
    // gets the trigger value all the way through to the DB.
    await client.appendQueries('test-proj', ['probe-query'])

    const result = await invokeCli([
      'run', 'test-proj',
      '--probe',
      '--query', 'probe-query',
      '--no-location',
      '--format', 'json',
    ])

    expect(result.exitCode).toBe(undefined)
    const parsed = JSON.parse(result.stdout) as { id: string; trigger: string }
    expect(parsed.trigger).toBe('probe')

    const row = db.select().from(runs).where(eq(runs.id, parsed.id)).get()
    expect(row?.trigger).toBe('probe')
  })

  it.each(['get', 'show'])('points runs %s <id> to run show, and still lists a project of that name', async (word) => {
    const runId = await insertRun()

    const guess = await invokeCli(['runs', word, runId, '--format', 'json'])
    expect(guess.exitCode).toBe(1)
    expect(guess.stdout).toBe('')
    expect((JSON.parse(guess.stderr) as { error: unknown }).error).toMatchObject({
      code: 'CLI_USAGE_ERROR',
      message: `"canonry runs <project>" lists the runs of a project. To show one run, use: canonry run show ${runId}`,
      details: { command: 'runs', suggestion: `canonry run show ${runId}` },
    })
    // The command it names shows that run.
    const shown = await invokeCli(['run', 'show', runId, '--format', 'json'])
    expect((JSON.parse(shown.stdout) as { id: string }).id).toBe(runId)

    // A project named like the word still lists with the word alone.
    await client.putProject(word, { displayName: word, canonicalDomain: `${word}.example`, country: 'US', language: 'en' })
    const listed = await invokeCli(['runs', word, '--format', 'json'])
    expect(listed.exitCode).toBe(undefined)
    expect(JSON.parse(listed.stdout)).toEqual([])
  })

  it('prints a JSON usage error for runs <project> --limit with a non-integer value', async () => {
    const result = await invokeCli(['runs', 'test-proj', '--limit', 'bogus', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const parsed = JSON.parse(result.stderr) as {
      error: { code: string; message: string; details: { command: string; usage: string; option: string; value: string } }
    }
    expect(parsed.error.code).toBe('CLI_USAGE_ERROR')
    expect(parsed.error.message).toBe('--limit must be an integer')
    expect(parsed.error.details.command).toBe('runs')
    expect(parsed.error.details.option).toBe('limit')
    expect(parsed.error.details.value).toBe('bogus')
  })
})
