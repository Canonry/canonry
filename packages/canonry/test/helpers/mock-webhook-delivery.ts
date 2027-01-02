import { beforeEach, vi } from 'vitest'
import * as routes from '@canonry/canonry-api-routes'

// Only replace DNS and delivery. The notifier still selects destinations,
// assembles payloads and persists delivery results in the test database.
export function mockWebhookDelivery(deliver?: typeof routes.deliverWebhook) {
  beforeEach(() => {
    const resolve = vi.spyOn(routes, 'resolveWebhookTarget').mockImplementation(async url => ({
      ok: true, target: { url: new URL(url), address: '203.0.113.1', family: 4 },
    }))
    const send = vi.spyOn(routes, 'deliverWebhook')
    if (deliver) send.mockImplementation(deliver)
    else send.mockResolvedValue({ status: 204, error: null, requestSent: true })
    return () => {
      send.mockRestore()
      resolve.mockRestore()
    }
  })
}
