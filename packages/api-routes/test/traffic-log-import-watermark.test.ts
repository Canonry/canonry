import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, trafficSources } from '@canonry/canonry-db'
import { trafficLogImportResponseSchema, type TrafficLogImportResponse } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { combinedLine, GPTBOT_IP, GPTBOT_UA } from '../../integration-traffic/test/fixtures/access-log-fixture.js'

const DAY_MS = 86_400_000
const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(closers.splice(0).map(close => close()))
})

describe('access-log import watermark', () => {
  it('keeps a newer watermark that another process recorded during the import', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-log-watermark-'))
    const db = createTestDatabase(path.join(tmpDir, 'test.db'))
    const other = createClient(path.join(tmpDir, 'test.db'))
    const app = Fastify()
    app.register(apiRoutes, { db, skipAuth: true })
    await app.ready()
    closers.push(async () => { await app.close(); other.$client.close(); db.$client.close(); fs.rmSync(tmpDir, { recursive: true, force: true }) })
    expect((await app.inject({
      method: 'PUT', url: '/api/v1/projects/site',
      payload: { displayName: 'Site', canonicalDomain: 'https://www.example.com/', country: 'US', language: 'en' },
    })).statusCode).toBe(201)
    const importAt = async (at: number): Promise<TrafficLogImportResponse> => {
      const text = combinedLine({ client: GPTBOT_IP, at, request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: GPTBOT_UA })
      const res = await app.inject({ method: 'POST', url: '/api/v1/projects/site/traffic/import', payload: { text } })
      expect(res.statusCode, res.body).toBe(200)
      return trafficLogImportResponseSchema.parse(res.json())
    }
    const watermark = (sourceId: string) => db.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()!.lastSyncedAt

    // Log times have whole seconds.
    const day = Math.floor((Date.now() - 5 * DAY_MS) / 1000) * 1000
    const first = await importAt(day)
    expect(watermark(first.sourceId!)).toBe(new Date(day).toISOString())

    // An older file is imported while another process commits a newer one.
    const newer = new Date(day + 2 * DAY_MS).toISOString()
    const transaction = db.transaction.bind(db)
    let injectNewer = true
    vi.spyOn(db, 'transaction').mockImplementation((run, options) => {
      // A separate process can commit after any pre-transaction source read.
      if (injectNewer && options?.behavior === 'immediate') {
        injectNewer = false
        other.update(trafficSources).set({ lastSyncedAt: newer }).where(eq(trafficSources.id, first.sourceId!)).run()
      }
      return transaction(run, options)
    })
    const older = await importAt(day - DAY_MS)
    expect(older).toMatchObject({ linesImported: 1, recordedThrough: newer })
    expect(watermark(first.sourceId!)).toBe(newer)
  })
})
