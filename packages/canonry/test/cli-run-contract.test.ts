import { describe, it, beforeAll, beforeEach, afterAll, expect, vi } from 'vitest'
import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { type DatabaseClient, runs } from '@canonry/canonry-db'
import { startServer } from './helpers/cli-server.js'
import type { ApiClient } from '../src/client.js'
import { JobRunner } from '../src/job-runner.js'
import { invokeCli } from './cli-test-utils.js'

beforeAll(() => { vi.stubEnv('CI', '1') })
afterAll(() => { vi.unstubAllEnvs() })

function seedProject(client: ApiClient) {
  return client.putProject('test-proj', {
    displayName: 'Test', canonicalDomain: 'example.com', country: 'US', language: 'en',
  })
}

describe('run lifecycle CLI contract', () => {
  let client: ApiClient
  let db: DatabaseClient
  let projectId: string

  startServer(async context => {
    client = context.client
    db = context.db
    projectId = (await seedProject(client)).id
    for (const word of ['get', 'show']) {
      await client.putProject(word, { displayName: word, canonicalDomain: `${word}.example`, country: 'US', language: 'en' })
    }
  }, { providers: { gemini: { apiKey: 'test-key' } } })

  function insertRun(status = 'queued', createdAt = new Date().toISOString()): string {
    const id = crypto.randomUUID()
    db.insert(runs).values({ id, projectId, status, createdAt }).run()
    return id
  }

  it('filters and limits the same mixed run history in JSON', async () => {
    const oldest = insertRun('completed', '2026-10-14T10:00:00.000Z')
    const active = insertRun('running', '2026-10-14T11:00:00.000Z')
    const latest = insertRun('queued', '2026-10-14T12:00:00.000Z')
    const list = async (...args: string[]) => {
      const result = await invokeCli(['runs', 'test-proj', ...args, '--format', 'json'])
      expect(result.exitCode).toBeUndefined()
      expect(result.stderr).toBe('')
      return JSON.parse(result.stdout) as Array<{ id: string; status: string }>
    }
    const history = await list()
    expect(history.map(row => row.id).sort()).toEqual([oldest, active, latest].sort())
    expect(history.find(row => row.id === latest)?.status).toBe('queued')
    expect(await list('--limit', '1')).toMatchObject([{ id: latest }])
    expect(await list('--status', 'running')).toMatchObject([{ id: active, status: 'running' }])
  })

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

  it('surfaces the server validation error for runs <project> --status with an unknown value', async () => {
    const result = await invokeCli(['runs', 'test-proj', '--status', 'bogus', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    const parsed = JSON.parse(result.stderr) as { error: { code: string; message: string } }
    expect(parsed.error.code).toBe('VALIDATION_ERROR')
    expect(parsed.error.message).toBe('"status" must be one of: queued, running, completed, partial, failed, cancelled')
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

  it.each(['get', 'show'])('points runs %s <id> to run show, and still lists a project of that name', async (word) => {
    const runId = insertRun()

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

describe('run submissions', () => {
  let client: ApiClient
  let db: DatabaseClient

  // The route persists the submission before dispatch. Provider retries would
  // outlive the request and hit the next suite's fetch handler.
  beforeEach(() => {
    const dispatch = vi.spyOn(JobRunner.prototype, 'executeRun').mockResolvedValue(undefined)
    return () => { dispatch.mockRestore() }
  })

  startServer(async context => {
    client = context.client
    db = context.db
    await seedProject(client)
  }, { providers: { gemini: { apiKey: 'test-key' } } })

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
})
