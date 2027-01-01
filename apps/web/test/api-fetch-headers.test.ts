import { test, expect, onTestFinished, describe, vi } from 'vitest'
import { postApiV1ProjectsByNameQueryTrackingPreview } from '@canonry/canonry-api-client'

import { appendEmbedRenderToken, connectServerTrafficWordpress, fetchProjects, fetchSchedules, heyClient, installBacklinks, loginWithPassword, recordOnboardingEvent, triggerGscSync } from '../src/api.js'

/**
 * After the hey-api migration the SDK calls `fetch(new Request(...))` —
 * a single `Request` object instead of `(url, init)`. These helpers
 * normalize both call shapes so the assertions don't care which
 * transport built the request.
 */
interface Observed {
  url: string
  /** Path-only portion of `url` (drops scheme + host + basePath prefix). */
  path: string
  method: string | undefined
  body: BodyInit | null | undefined
  headers: Headers
}

function mockFetch(handler: (req: Observed) => Response | Promise<Response>) {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    let url: string
    let method: string | undefined
    let body: BodyInit | null | undefined
    let headers: Headers
    if (input instanceof Request) {
      url = input.url
      method = input.method
      body = init?.body ?? (await input.clone().text().then((t) => (t.length ? t : null)).catch(() => null))
      headers = new Headers(input.headers)
    } else {
      url = String(input)
      method = init?.method
      body = init?.body
      headers = new Headers(init?.headers as HeadersInit | undefined)
    }
    const path = url.replace(/^https?:\/\/[^/]+/, '') || url
    return handler({ url, path, method, body, headers })
  }) as typeof fetch
  return () => {
    globalThis.fetch = realFetch
  }
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function withEmbedRenderToken(token: string): () => void {
  const previous = window.__CANONRY_CONFIG__
  window.__CANONRY_CONFIG__ = { embed: { enabled: true, renderToken: token } }
  return () => {
    window.__CANONRY_CONFIG__ = previous
  }
}

test('the dashboard requests independent timers only for schedule lists', async () => {
  const capability = 'x-canonry-integration-schedules'
  const observed: Observed[] = []
  onTestFinished(mockFetch(request => {
    observed.push(request)
    return jsonResponse([])
  }))
  onTestFinished(withEmbedRenderToken('render-token'))
  await fetchSchedules('demo site')
  await fetchProjects()
  expect(observed.map(request => [request.path, request.headers.get(capability), request.headers.get('x-canonry-schedule-kinds')])).toEqual([
    ['/api/v1/projects/demo%20site/schedules?token=render-token', 'true', expect.stringContaining('social-stats-sync')],
    ['/api/v1/projects?token=render-token', null, null],
  ])
})

describe('apiFetch Content-Type header', () => {
  test('omits Content-Type on POST without body (Fastify rejects empty JSON bodies)', async () => {
    let observed: Observed | undefined
    const restore = mockFetch((req) => {
      observed = req
      return jsonResponse({ status: 'ok' })
    })
    onTestFinished(restore)

    await installBacklinks()

    expect(observed?.method).toBe('POST')
    expect(observed?.body).toBeFalsy()
    expect(observed?.headers.get('content-type')).toBeNull()
  })

  test('sets Content-Type on requests with a body', async () => {
    let observed: Observed | undefined
    const restore = mockFetch((req) => {
      observed = req
      return jsonResponse({ id: 'run-1', status: 'pending' })
    })
    onTestFinished(restore)

    await triggerGscSync('demo', { days: 7 })

    expect(observed?.method).toBe('POST')
    expect(observed?.body).toBeTruthy()
    expect(observed?.headers.get('content-type')).toBe('application/json')
  })

  test('posts WordPress traffic connects to the adapter-specific endpoint', async () => {
    let observed: Observed | undefined
    const restore = mockFetch((req) => {
      observed = req
      return jsonResponse({
        id: 'source-1',
        projectId: 'project-1',
        sourceType: 'wordpress',
        displayName: 'WordPress - example.com',
        status: 'connected',
        lastSyncedAt: null,
        lastCursor: null,
        lastError: null,
        archivedAt: null,
        config: { baseUrl: 'https://example.com', username: 'admin' },
        createdAt: '2026-05-14T00:00:00.000Z',
        updatedAt: '2026-05-14T00:00:00.000Z',
      })
    })
    onTestFinished(restore)

    await connectServerTrafficWordpress('demo project', {
      baseUrl: 'https://example.com',
      username: 'admin',
      applicationPassword: 'xxxx xxxx',
      displayName: 'WP logs',
    })

    expect(observed?.path).toBe('/api/v1/projects/demo%20project/traffic/connect/wordpress')
    expect(observed?.method).toBe('POST')
    expect(observed?.headers.get('content-type')).toBe('application/json')
    expect(JSON.parse(String(observed?.body))).toEqual({
      baseUrl: 'https://example.com',
      username: 'admin',
      applicationPassword: 'xxxx xxxx',
      displayName: 'WP logs',
    })
  })

  test('appends the embed render token to generated SDK API requests', async () => {
    let observed: Observed | undefined
    const restoreFetch = mockFetch((req) => {
      observed = req
      return jsonResponse([])
    })
    const restoreConfig = withEmbedRenderToken('render-token-123')
    onTestFinished(() => {
      restoreFetch()
      restoreConfig()
    })

    await fetchProjects()

    expect(observed?.path).toBe('/api/v1/projects?token=render-token-123')
  })

  test('appends the embed render token to generated SDK API requests with bodies', async () => {
    let observed: Observed | undefined
    const restoreFetch = mockFetch((req) => {
      observed = req
      return jsonResponse({ id: 'run-1', status: 'queued' })
    })
    const restoreConfig = withEmbedRenderToken('render-token-body')
    onTestFinished(() => {
      restoreFetch()
      restoreConfig()
    })

    await triggerGscSync('demo', { days: 7 })

    expect(observed?.path).toBe('/api/v1/projects/demo/google/gsc/sync?token=render-token-body')
    expect(observed?.method).toBe('POST')
    expect(observed?.headers.get('content-type')).toBe('application/json')
    expect(observed?.body).toBe('{"days":7}')
  })

  test('cancelling a save cancels the request that got the embed render token', async () => {
    const caller = new AbortController()
    let sentUrl = ''
    vi.stubGlobal('fetch', async (request: Request) => {
      sentUrl = request.url
      caller.abort()
      request.signal.throwIfAborted()
      return jsonResponse({})
    })
    const restoreConfig = withEmbedRenderToken('render-token-cancel')
    onTestFinished(() => {
      vi.unstubAllGlobals()
      restoreConfig()
    })

    const body = { additions: [], removals: [{ queryId: 'q-1' }], expectedWorkspaceVersion: `qtw_${'a'.repeat(64)}` }
    const result = await postApiV1ProjectsByNameQueryTrackingPreview({ client: heyClient, path: { name: 'demo' }, body, signal: caller.signal })

    expect(sentUrl).toContain('/query-tracking/preview?token=render-token-cancel')
    expect(result.error).toHaveProperty('name', 'AbortError')
  })

  test('only appends the embed render token to same-origin canonical API paths', () => {
    const restoreConfig = withEmbedRenderToken('render-token-safe')
    onTestFinished(restoreConfig)

    expect(appendEmbedRenderToken('/api/v1/projects')).toBe('/api/v1/projects?token=render-token-safe')
    expect(appendEmbedRenderToken('/nested/api/v1ish/projects')).toBe('/nested/api/v1ish/projects')
    expect(appendEmbedRenderToken('https://example.test/api/v1/projects')).toBe('https://example.test/api/v1/projects')
  })

  test('appends the embed render token to raw apiFetch requests', async () => {
    let observed: Observed | undefined
    const restoreFetch = mockFetch((req) => {
      observed = req
      return jsonResponse({ authenticated: true })
    })
    const restoreConfig = withEmbedRenderToken('render-token-456')
    onTestFinished(() => {
      restoreFetch()
      restoreConfig()
    })

    await loginWithPassword('pw')

    expect(observed?.path).toBe('/api/v1/session?token=render-token-456')
  })

  test('posts only the allowlisted onboarding event shape', async () => {
    let observed: Observed | undefined
    const restore = mockFetch((req) => {
      observed = req
      return jsonResponse({ accepted: true }, 202)
    })
    onTestFinished(restore)

    await recordOnboardingEvent({
      eventId: 'd34421e8-ff3a-45ad-baad-964180ae4120',
      flowVersion: 1,
      onboardingSessionId: '30ed4717-c740-433f-9d37-05421e3f1a75',
      event: 'onboarding.started',
      step: 'system',
      resumed: false,
    })

    expect(observed?.path).toBe('/api/v1/telemetry/onboarding')
    expect(observed?.method).toBe('POST')
    expect(JSON.parse(String(observed?.body))).toEqual({
      eventId: 'd34421e8-ff3a-45ad-baad-964180ae4120',
      flowVersion: 1,
      onboardingSessionId: '30ed4717-c740-433f-9d37-05421e3f1a75',
      event: 'onboarding.started',
      step: 'system',
      resumed: false,
    })
  })

  test('never lets telemetry delivery failure interrupt setup', async () => {
    const observedBodies: Array<BodyInit | null | undefined> = []
    const restore = mockFetch((request) => {
      observedBodies.push(request.body)
      return jsonResponse({
        error: { code: 'INTERNAL_ERROR', message: 'Unavailable' },
      }, 503)
    })
    onTestFinished(restore)

    await expect(recordOnboardingEvent({
      eventId: 'd34421e8-ff3a-45ad-baad-964180ae4120',
      flowVersion: 1,
      onboardingSessionId: '30ed4717-c740-433f-9d37-05421e3f1a75',
      event: 'onboarding.blocked',
      step: 'system',
      action: 'continue',
      reasonCode: 'api_unavailable',
    })).resolves.toBeUndefined()
    expect(observedBodies).toHaveLength(2)
    expect(observedBodies.map(body => JSON.parse(String(body)).eventId)).toEqual([
      'd34421e8-ff3a-45ad-baad-964180ae4120',
      'd34421e8-ff3a-45ad-baad-964180ae4120',
    ])
  })
})
