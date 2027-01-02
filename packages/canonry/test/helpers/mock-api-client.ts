import { beforeEach, vi } from 'vitest'
import * as client from '../../src/client.js'

// For commands that look up the client at dispatch. A scoped spy restores that
// binding after the test, so the next file can reuse the real module graph.
export function mockApiClient(factory: () => Partial<client.ApiClient>) {
  beforeEach(() => {
    const spy = vi.spyOn(client, 'createApiClient').mockImplementation(() => factory() as client.ApiClient)
    return () => { spy.mockRestore() }
  })
}
