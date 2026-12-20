import crypto from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, it, onTestFinished, vi } from 'vitest'
import { verifyCanonryWebhook } from '@canonry/canonry-api-routes'
import type { HealthWebhookPayload } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { notifications, projects } from '@canonry/canonry-db'
import { Notifier } from '../src/notifier.js'

// Receiver deduplication must identify the health pass and destination, not a
// delivery attempt or the wall clock; otherwise one alert starts several investigations.
it('delivers signed health identities unchanged on retry and separately per pass, event and destination', async () => {
  const projectId = 'health-project'
  const secret = 'local-health-webhook-test-secret'
  let clock = Date.parse('2026-11-29T12:00:00.000Z')
  const now = vi.spyOn(Date, 'now').mockImplementation(() => clock)
  onTestFinished(() => now.mockRestore())
  const received: Array<{
    notificationId: string
    payload: HealthWebhookPayload
    verified: boolean
    timestamp?: string
    eventId?: string
    idempotencyKey?: string
  }> = []
  const receiver = http.createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      const headers = {
        timestamp: request.headers['x-canonry-timestamp']?.toString(),
        signature: request.headers['x-canonry-signature-v2']?.toString(),
        eventId: request.headers['x-canonry-event-id']?.toString(),
      }
      received.push({
        notificationId: request.url!.slice(1), payload: JSON.parse(body) as HealthWebhookPayload,
        verified: verifyCanonryWebhook(body, secret, headers),
        timestamp: headers.timestamp, eventId: headers.eventId,
        idempotencyKey: request.headers['idempotency-key']?.toString(),
      })
      clock += 1_000
      response.writeHead(received.length === 1 ? 503 : 204).end()
    })
  })
  await new Promise<void>(resolve => receiver.listen(0, '127.0.0.1', resolve))
  onTestFinished(() => new Promise<void>(resolve => receiver.close(() => resolve())))
  const url = `http://127.0.0.1:${(receiver.address() as AddressInfo).port}`
  const db = createTestDatabase()
  onTestFinished(() => db.$client.close())
  const createdAt = '2026-11-01T00:00:00.000Z'
  db.insert(projects).values({
    id: projectId, name: 'health', displayName: 'Health', canonicalDomain: 'health.example',
    country: 'US', language: 'en', providers: [], createdAt, updatedAt: createdAt,
  }).run()
  for (const id of ['first', 'second']) {
    db.insert(notifications).values({
      id, projectId, channel: 'webhook', enabled: true, webhookSecret: secret,
      config: { url: `${url}/${id}`, events: ['health.degraded', 'health.recovered', 'health.urgent', 'health.urgent-resolved'] },
      createdAt, updatedAt: createdAt,
    }).run()
  }
  const notifier = new Notifier(db, 'https://canonry.test', { allowLoopbackWebhooks: true })
  const passes = [
    { checkedAt: createdAt, status: 'fail', code: 'gsc.sync.repeated-failures', events: ['health.degraded', 'health.urgent'] },
    { checkedAt: '2026-11-01T06:00:00.000Z', status: 'ok', code: 'gsc.sync.ok', events: ['health.recovered', 'health.urgent-resolved'] },
    { checkedAt: '2026-11-01T12:00:00.000Z', status: 'fail', code: 'gsc.sync.repeated-failures', events: ['health.degraded', 'health.urgent'] },
  ]
  for (const pass of passes) {
    await notifier.onHealthChecked(projectId, {
      checkedAt: pass.checkedAt,
      checks: [{ id: 'gsc.sync.recent-failures', status: pass.status, code: pass.code, summary: 'Search Console sync status.', urgent: pass.status !== 'ok' }],
    })
  }

  expect(received).toHaveLength(13)
  const logicalDeliveries = received.map(({ notificationId, payload }) => `${notificationId}:${payload.event}:${payload.health.checkedAt}`)
  expect([...new Set(logicalDeliveries)].sort()).toEqual(passes.flatMap(pass =>
    ['first', 'second'].flatMap(id => pass.events.map(event => `${id}:${event}:${pass.checkedAt}`))).sort())
  expect(new Set(received.map(delivery => delivery.payload.eventId)).size).toBe(12)
  for (const delivery of received) {
    const expectedId = 'evt_' + crypto.createHash('sha256')
      .update(JSON.stringify([projectId, delivery.notificationId, delivery.payload.event, delivery.payload.health.checkedAt]))
      .digest('hex')
    expect(delivery.payload.eventId).toBe(expectedId)
    expect(delivery.eventId).toBe(expectedId)
    expect(delivery.idempotencyKey).toBe(expectedId)
    expect(delivery.verified).toBe(true)
  }
  const firstUrgent = received.find(delivery => delivery.notificationId === 'first'
    && delivery.payload.event === 'health.urgent' && delivery.payload.health.checkedAt === createdAt)!
  expect(firstUrgent.eventId).toBe('evt_1b21f1969be6d9cf86f64c24fc40800d25533043a03fab0facd1ffeef865722d')
  const retried = received.filter(delivery => delivery.eventId === received[0]!.eventId)
  expect(retried).toHaveLength(2)
  expect(retried[1]!.timestamp).not.toBe(retried[0]!.timestamp)
})
