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

describe('ApiClient SDK transport', () => {
  it('sends SDK requests through an injected fetch, with the same URL and headers', async () => {
    const globalFetch = vi.fn(async () => {
      throw new Error('the global fetch must not be used')
    })
    vi.stubGlobal('fetch', globalFetch)
    const requests: Request[] = []
    const client = new ApiClient('https://canonry.test/canonry', 'cnry_test', {
      skipProbe: true,
      surface: 'mcp-stdio',
      sdkFetch: recordingFetch(requests),
    })

    await expect(client.listProjects()).resolves.toEqual([])

    expect(globalFetch).not.toHaveBeenCalled()
    expect(requests.map(request => new URL(request.url).pathname)).toEqual(['/canonry/api/v1/projects'])
    expect(requests[0]?.headers.get('authorization')).toBe('Bearer cnry_test')
    expect(requests[0]?.headers.get('x-canonry-surface')).toBe('mcp-stdio')
  })

  it('uses the global fetch when no transport is injected', async () => {
    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn(recordingFetch(requests)))

    await expect(new ApiClient('https://canonry.test/canonry', 'cnry_test', { skipProbe: true }).listProjects()).resolves.toEqual([])

    expect(requests.map(request => new URL(request.url).pathname)).toEqual(['/canonry/api/v1/projects'])
  })
})
