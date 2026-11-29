import { test, expect, onTestFinished } from 'vitest'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createClient, migrate, notifications, projects } from '@canonry/canonry-db'
import { verifyCanonryWebhook } from '@canonry/canonry-api-routes'
import { Notifier } from '../src/notifier.js'

// The stable event id is only real if a receiver can verify it on the wire:
// these tests deliver the four health events to a real local HTTP server and
// run the receiver-side verifier over the exact bytes and headers received.
// Nothing here mocks sendWebhook or deliverWebhook — the whole send path runs.
const SECRET = 'test-webhook-secret'

type Delivery = { path: string; headers: http.IncomingHttpHeaders; body: string }

async function harness() {
  const deliveries: Delivery[] = []
  const state = { failFirst: false }
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', chunk => chunks.push(chunk as Buffer))
    request.on('end', () => {
      deliveries.push({ path: request.url ?? '/', headers: request.headers, body: Buffer.concat(chunks).toString('utf8') })
      if (state.failFirst) { state.failFirst = false; response.writeHead(500).end('boom'); return }
      response.writeHead(200).end('ok')
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => server.close())
  const port = (server.address() as { port: number }).port

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cnry-health-event-id-'))
  onTestFinished(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const db = createClient(path.join(tmp, 'test.db'))
  migrate(db)
  const now = new Date().toISOString()
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name: 'eventidproj', displayName: 'EventId', canonicalDomain: 'example.com',
    country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
  }).run()
  const addWebhook = (url: string, events: string[]) => db.insert(notifications).values({
    id: crypto.randomUUID(), projectId, channel: 'webhook', webhookSecret: SECRET,
    config: { url, events }, enabled: true, createdAt: now, updatedAt: now,
  } as never).run()
  addWebhook(`http://127.0.0.1:${port}/general`, ['health.degraded', 'health.recovered'])
  addWebhook(`http://127.0.0.1:${port}/urgent`, ['health.urgent', 'health.urgent-resolved'])
  const notifier = new Notifier(db, 'https://canonry.test', { allowLoopbackWebhooks: true })
  return { notifier, projectId, deliveries, state }
}

const pass = (checkedAt: string, ...checks: object[]) => ({ checks: checks as never[], checkedAt })
const check = (id: string, status: string, code: string, summary = 'x') => ({ id, status, code, summary })

test('all four health events verify on the wire', async () => {
  const { notifier, projectId, deliveries } = await harness()
  const failing = check('traffic.source.sync-lag', 'fail', 'traffic.sync-lag.discarding', 'discarding now')
  const urgentFailing = { ...check('ga.data.recent-data', 'warn', 'ga.data.stale', 'GA4 syncs have stored nothing newer.'), urgent: true }
  const okTraffic = check('traffic.source.sync-lag', 'ok', 'traffic.sync-lag.ok', 'syncing again')
  const okGa = check('ga.data.recent-data', 'ok', 'ga.data.fresh', 'GA4 data is current.')

  await notifier.onHealthChecked(projectId, pass('2026-07-31T05:00:00.000Z', failing))
  await notifier.onHealthChecked(projectId, pass('2026-08-01T05:00:00.000Z', okTraffic))
  await notifier.onHealthChecked(projectId, pass('2026-08-02T05:00:00.000Z', urgentFailing))
  await notifier.onHealthChecked(projectId, pass('2026-08-03T05:00:00.000Z', okGa))

  const find = (path: string, event: string) => {
    const delivery = deliveries.find(d => d.path === path && (JSON.parse(d.body) as { event: string }).event === event)
    expect(delivery, `${event} to ${path}`).toBeDefined()
    return delivery!
  }
  for (const [path, event] of [
    ['/general', 'health.degraded'],
    ['/general', 'health.recovered'],
    ['/urgent', 'health.urgent'],
    ['/urgent', 'health.urgent-resolved'],
  ] as const) {
    const delivery = find(path, event)
    const body = JSON.parse(delivery.body) as { eventId?: string }
    expect(body.eventId).toMatch(/^evt_[a-f0-9]{64}$/)
    const eventId = delivery.headers['x-canonry-event-id']
    const timestamp = delivery.headers['x-canonry-timestamp']
    const signature = delivery.headers['x-canonry-signature-v2']
    expect(eventId).toBe(body.eventId)
    expect(delivery.headers['idempotency-key']).toBe(body.eventId)
    expect(timestamp).toMatch(/^\d{10}$/)
    expect(signature).toMatch(/^sha256=[a-f0-9]{64}$/)
    // The receiver-side verifier over the exact bytes received.
    expect(verifyCanonryWebhook(delivery.body, SECRET, {
      timestamp: timestamp as string,
      signature: signature as string,
      eventId: eventId as string,
    })).toBe(true)
  }
})

test('a retried delivery keeps the same event id', async () => {
  const { notifier, projectId, deliveries, state } = await harness()
  state.failFirst = true
  await notifier.onHealthChecked(projectId, pass(
    '2026-07-31T05:00:00.000Z',
    check('traffic.source.sync-lag', 'fail', 'traffic.sync-lag.discarding', 'discarding now'),
  ))

  const attempts = deliveries.filter(d => d.path === '/general')
  expect(attempts).toHaveLength(2)
  const ids = attempts.map(d => d.headers['x-canonry-event-id'])
  expect(ids[0]).toMatch(/^evt_[a-f0-9]{64}$/)
  // The retry is a redelivery of the same event, not a new one: a receiver
  // that saw the first attempt must recognize the second as its duplicate.
  expect(ids[1]).toBe(ids[0])
  const bodies = attempts.map(d => (JSON.parse(d.body) as { eventId?: string }).eventId)
  expect(bodies[0]).toBe(ids[0])
  expect(bodies[1]).toBe(ids[0])
})
