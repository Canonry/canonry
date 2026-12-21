import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { type DatabaseClient, runs } from '@canonry/canonry-db'
import { startServer } from './helpers/cli-server.js'
import { CliError } from '../src/cli-error.js'

describe('cancelRun command', () => {
  let projectId: string
  let timestamp: number
  let db: DatabaseClient

  startServer(async context => {
    timestamp = Date.now()
    db = context.db
    const project = await context.client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })
    projectId = project.id
  })

  function insertQueuedRun(kind = 'answer-visibility', status = 'queued'): string {
    const runId = crypto.randomUUID()
    db.insert(runs).values({
      id: runId,
      projectId,
      kind,
      status,
      createdAt: new Date(timestamp++).toISOString(),
    }).run()
    return runId
  }

  it('cancels a run by explicit run ID and outputs confirmation', async () => {
    const runId = insertQueuedRun()
    const auditId = insertQueuedRun('site-audit', 'running')

    const { cancelRun } = await import('../src/commands/run.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await cancelRun('test-proj', runId)
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toContain(runId)
    expect(output).toContain('cancelled')
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('cancelled')
    expect(db.select().from(runs).where(eq(runs.id, auditId)).get()?.status).toBe('running')
  })

  it.each(['site-audit', 'answer-visibility'])('requires a run ID when a sweep and another %s are active', async (kind) => {
    const sweepId = insertQueuedRun()
    const otherId = insertQueuedRun(kind, 'running')
    insertQueuedRun('ads-sync', 'completed')
    const { cancelRun } = await import('../src/commands/run.js')

    await expect(cancelRun('test-proj')).rejects.toMatchObject({
      code: 'MULTIPLE_ACTIVE_RUNS',
      message: expect.stringContaining('Specify a run ID'),
      displayMessage: expect.stringContaining(otherId),
      details: {
        project: 'test-proj',
        activeRuns: [
          { id: sweepId, kind: 'answer-visibility', status: 'queued' },
          { id: otherId, kind, status: 'running' },
        ],
        suggestedCommands: ['canonry run cancel test-proj <run-id>'],
      },
    })
    expect(db.select().from(runs).where(eq(runs.id, sweepId)).get()?.status).toBe('queued')
    expect(db.select().from(runs).where(eq(runs.id, otherId)).get()?.status).toBe('running')
  })

  it('auto-detects and cancels the active run when no run ID given', async () => {
    const runId = insertQueuedRun()

    const { cancelRun } = await import('../src/commands/run.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await cancelRun('test-proj')
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toContain(runId)
    expect(output).toContain('cancelled')

    const failure = await cancelRun('test-proj').catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(CliError)
    expect(failure).toMatchObject({
      code: 'NO_ACTIVE_RUN',
      message: expect.stringMatching(/No active run found/),
      displayMessage: expect.stringContaining('no active run found'),
    })
    expect((failure as CliError).displayMessage).toContain('canonry run cancel')
    expect((failure as CliError).displayMessage).toContain('canonry status')
  })

  it('outputs JSON with status cancelled when format is json', async () => {
    const runId = insertQueuedRun()

    const { cancelRun } = await import('../src/commands/run.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await cancelRun('test-proj', runId, 'json')
    } finally {
      console.log = origLog
    }

    const parsed = JSON.parse(logs.join('\n'))
    expect(parsed.id).toBe(runId)
    expect(parsed.status).toBe('cancelled')
  })
})
