import * as webflow from '@canonry/canonry-integration-webflow'
import { afterAll, beforeAll, vi } from 'vitest'

/**
 * Exercise the production client with fixture responses. The upload suites
 * separately cover how Webflow wires its guarded transport for API and storage.
 */
export function useWebflowProvider() {
  const fetch = vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>()
  beforeAll(() => {
    const createClient = webflow.createWebflowClient
    const client = vi.spyOn(webflow, 'createWebflowClient').mockImplementation(options => createClient({
      ...options,
      fetchImpl: (url, init) => fetch(new URL(url), init),
    }))
    return () => { client.mockRestore() }
  })
  afterAll(() => { fetch.mockReset() })
  return fetch
}
