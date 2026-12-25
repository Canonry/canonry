import { AsyncLocalStorage } from 'node:async_hooks'
import { mkdtempSync, rmSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import type { Worker } from 'node:worker_threads'
import { expect, it } from 'vitest'
import { projects, readerFile } from '@canonry/canonry-db'
import { createTestDatabase } from '../../db/test/fixture.js'
import { VisibilityReportQueue } from '../src/visibility-report-queue.js'

it('drops disconnected waiters and never follows a reused name to a different project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonry-report-queue-'))
  const db = createTestDatabase(join(dir, 'report.db'))
  const queue = new VisibilityReportQueue(readerFile(db)!)
  const response = () => new ServerResponse(new IncomingMessage(new Socket()))
  try {
    const now = '2026-09-01T12:00:00.000Z'
    const name = 'northstar'
    db.insert(projects).values({
      id: 'current', name, displayName: 'Northstar', canonicalDomain: 'northstar.example',
      country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
    const current = { name, projectId: 'current', query: {} }
    const first = queue.read(current, response())
    const alreadyEnded = response()
    alreadyEnded.end()
    expect(alreadyEnded.destroyed).toBe(false)
    await expect(queue.read(current, alreadyEnded)).resolves.toBeUndefined()
    const closed = response()
    const cancelled = queue.read(current, closed)
    const stale = queue.read({ ...current, projectId: 'previous' }, response())
    const waiting = Array.from({ length: 14 }, () => queue.read(current, response()))
    closed.emit('close')
    const subsequent = queue.read(current, response())
    await expect(queue.read(current, response())).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED', statusCode: 429 })
    await expect(cancelled).resolves.toBeUndefined()
    await expect(first).resolves.toMatchObject({ selection: { run: { id: null } } })
    await expect(stale).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 })
    await Promise.all(waiting)
    await expect(subsequent).resolves.toMatchObject({ selection: { run: { id: null } } })
  } finally {
    try {
      await queue.close()
    } finally {
      db.$client.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}, 15_000)

it('attributes worker failure logs to the failing request scope instead of the request that booted the worker', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonry-report-queue-als-'))
  const db = createTestDatabase(join(dir, 'report.db'))
  const als = new AsyncLocalStorage<string>()
  const logged: Array<{ scope: string | undefined; reason: unknown }> = []
  const queue = new VisibilityReportQueue(readerFile(db)!, {
    error: (obj) => logged.push({ scope: als.getStore(), reason: obj.reason }),
  })
  const response = () => new ServerResponse(new IncomingMessage(new Socket()))
  try {
    const now = '2026-09-01T12:00:00.000Z'
    db.insert(projects).values({
      id: 'current', name: 'northstar', displayName: 'Northstar', canonicalDomain: 'northstar.example',
      country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
    const current = { name: 'northstar', projectId: 'current', query: {} }

    let spawned: Worker | undefined
    const capture = (worker: Worker) => { spawned = worker }
    process.once('worker', capture)
    try {
      await expect(als.run('req-1', () => queue.read(current, response()))).resolves.toMatchObject({ selection: { run: { id: null } } })
    } finally {
      process.off('worker', capture)
    }
    expect(spawned).toBeDefined()

    // Terminate the live worker while req-2 is active; log attribution must bind to req-2, never req-1.
    // It never receives req-2, so it cannot answer before the termination takes effect.
    spawned!.postMessage = () => {}
    const second = als.run('req-2', () => queue.read(current, response()))
    void spawned!.terminate()
    await expect(second).rejects.toMatchObject({ code: 'INTERNAL_ERROR', statusCode: 500 })
    expect(logged).toEqual([{ scope: 'req-2', reason: 'worker-exit' }])
  } finally {
    try {
      await queue.close()
    } finally {
      db.$client.close()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}, 15_000)
