import type { FastifyInstance } from 'fastify'
import { OutcomeSurfaces } from '@canonry/canonry-contracts'
import { ApiClient } from './client.js'

export const schedulerClientOptions = { skipProbe: true, surface: OutcomeSurfaces.system }

/**
 * Preserve the scheduler's async context across the authenticated API request.
 * Requests go through `app.inject`, so only the base path matters: the saved
 * apiUrl can be a proxy address, or not a URL at all, and is never read.
 */
export function createScheduledRefreshClient(app: FastifyInstance, basePath: string | undefined, apiKey: string): ApiClient {
  return new ApiClient(new URL(basePath ?? '/', 'http://127.0.0.1').href, apiKey, {
    ...schedulerClientOptions,
    sdkFetch: async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const response = await app.inject({
        method: request.method,
        url: url.pathname + url.search,
        headers: Object.fromEntries(request.headers),
        payload: request.body ? Buffer.from(await request.arrayBuffer()) : undefined,
        signal: request.signal,
      })
      const headers = new Headers()
      for (const [name, value] of Object.entries(response.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) headers.append(name, item)
        } else if (value !== undefined) {
          headers.set(name, String(value))
        }
      }
      return new Response(response.rawPayload.length ? new Uint8Array(response.rawPayload) : null, {
        status: response.statusCode,
        statusText: response.statusMessage,
        headers,
      })
    },
  })
}
