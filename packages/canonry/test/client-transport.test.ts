import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiClient } from '../src/client.js'

afterEach(() => {
  vi.unstubAllGlobals()
})

function recordingFetch(requests: Request[]): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    requests.push(request)
    return new Response(JSON.stringify([]), { headers: { 'content-type': 'application/json' } })
  }
}

describe('ApiClient transport', () => {
  it('sends SDK requests through an injected fetch, with the same URL and headers', async () => {
    const globalFetch = vi.fn(async () => {
      throw new Error('the global fetch must not be used')
    })
    vi.stubGlobal('fetch', globalFetch)
    const requests: Request[] = []
    const client = new ApiClient('https://canonry.test/canonry', 'cnry_test', {
      skipProbe: true,
      surface: 'mcp-stdio',
      fetch: recordingFetch(requests),
    })

    await expect(client.listProjects()).resolves.toEqual([])

    expect(globalFetch).not.toHaveBeenCalled()
    expect(requests.map(request => new URL(request.url).pathname)).toEqual(['/canonry/api/v1/projects'])
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer cnry_test')
    expect(requests[0]?.headers.get('x-canonry-surface')).toBe('mcp-stdio')
  })

  it('sends its own requests through the injected fetch too: the probe, streams, exports and the update check', async () => {
    const globalFetch = vi.fn(async () => {
      throw new Error('the global fetch must not be used')
    })
    vi.stubGlobal('fetch', globalFetch)
    const paths: string[] = []
    const transport: typeof fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const { pathname } = new URL(request.url)
      paths.push(pathname)
      if (pathname.endsWith('/health')) return Response.json({ basePath: '/canonry', updateAvailable: null })
      if (pathname.endsWith('/export')) {
        return new Response('query,provider\n', { headers: { 'content-type': 'text/csv', 'content-disposition': 'attachment; filename="example.csv"' } })
      }
      if (pathname.endsWith('/stream')) return new Response('data: {}\n\n', { headers: { 'content-type': 'text/event-stream' } })
      return Response.json([])
    }
    // No skipProbe: the base-path probe is a request like any other.
    const client = new ApiClient('https://canonry.test', 'cnry_test', { fetch: transport })

    await expect(client.listProjects()).resolves.toEqual([])
    await client.getServerUpdateAvailable()
    await client.downloadResultsExport('example', { format: 'csv' })
    await client.streamPost('/projects/example/agent/stream', {})

    expect(globalFetch).not.toHaveBeenCalled()
    // The probe runs first, and the base path it found applies to every later request.
    expect(paths).toEqual([
      '/health',
      '/canonry/api/v1/projects',
      '/canonry/health',
      '/canonry/api/v1/projects/example/results/export',
      '/canonry/api/v1/projects/example/agent/stream',
    ])
  })

  it('uses the global fetch of the moment each request goes out when no transport is injected', async () => {
    // Built before the stub, so a client that kept the fetch it saw when built would miss it.
    const client = new ApiClient('https://canonry.test', 'cnry_test')
    const paths: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const { pathname } = new URL(request.url)
      paths.push(pathname)
      if (pathname.endsWith('/health')) return Response.json({ basePath: '/canonry', updateAvailable: null })
      return Response.json([])
    }))

    await expect(client.listProjects()).resolves.toEqual([])
    await client.getServerUpdateAvailable()

    // The SDK's request and the client's own (the probe, the update check).
    expect(paths).toEqual(['/health', '/canonry/api/v1/projects', '/canonry/health'])
  })
})
