import { expect, it, onTestFinished, vi } from 'vitest'
import Fastify from 'fastify'
import { registerTelemetryCollectorRoutes } from '../src/routes/telemetry-collector.js'

it('diverts only the ghost event from a mixed telemetry stream to the test sink', async () => {
  const app = Fastify()
  onTestFinished(() => app.close())
  const writeTelemetryTest = vi.fn()
  registerTelemetryCollectorRoutes(app, { writeTelemetryTest })

  const ghost = { event: 'run.aborted', properties: { location: 'chi', providerCount: 0 } }
  const completed = { event: 'run.completed', properties: { location: 'nyc', providerCount: 1 } }
  const accepted = []
  for (const payload of [ghost, completed, null]) {
    const response = await app.inject({
      method: 'POST', url: '/api/telemetry',
      headers: { 'content-type': 'application/json' }, payload: JSON.stringify(payload),
    })
    expect(response.statusCode).toBe(200)
    const body = response.json()
    expect(body).toEqual({ ok: true, accepted: expect.any(Boolean) })
    accepted.push(body.accepted)
  }
  expect(accepted).toEqual([false, true, true])
  expect(writeTelemetryTest.mock.calls.map(([event]) => event)).toEqual([ghost])
})
