import { mkdtempSync, rmSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createClient, migrate, projects, readerFile } from '@canonry/canonry-db'
import { VisibilityReportQueue } from '../src/visibility-report-queue.js'

it('drops disconnected waiters and never follows a reused name to a different project', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonry-report-queue-'))
  const db = createClient(join(dir, 'report.db'))
  const queue = new VisibilityReportQueue(readerFile(db)!)
  const response = () => new ServerResponse(new IncomingMessage(new Socket()))
  try {
    migrate(db)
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
    await queue.close()
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
