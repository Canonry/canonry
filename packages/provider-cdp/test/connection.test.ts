import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { CDPConnectionManager, waitForStabilization } from '../src/connection.js'
import { chatgptTarget } from '../src/targets/chatgpt.js'
import type CDP from 'chrome-remote-interface'

// Build a minimal mock CDP.Client for waitForStabilization testing
function makeMockClient(textSequence: (string | null)[]): CDP.Client {
  let callCount = 0
  return {
    Runtime: {
      evaluate: vi.fn().mockImplementation(async () => {
        const val = callCount < textSequence.length ? textSequence[callCount] : textSequence[textSequence.length - 1]
        callCount++
        return { result: { value: val } }
      }),
    },
  } as unknown as CDP.Client
}

// ─── CDPConnectionManager ────────────────────────────────────────────────────

describe('CDPConnectionManager.endpoint', () => {
  it('returns host:port for localhost', () => {
    const mgr = new CDPConnectionManager('localhost', 9222)
    expect(mgr.endpoint).toBe('localhost:9222')
  })

  it('returns host:port for a custom host and port', () => {
    const mgr = new CDPConnectionManager('my-host.tailnet', 9333)
    expect(mgr.endpoint).toBe('my-host.tailnet:9333')
  })
})

describe('CDPConnectionManager.getTabStatus', () => {
  it('returns an empty array when no tabs have been opened', () => {
    const mgr = new CDPConnectionManager('localhost', 9222)
    expect(mgr.getTabStatus()).toEqual([])
  })
})

describe('CDPConnectionManager.prepareForQuery', () => {
  it('registers Page.loadEventFired before Page.navigate and times out cleanly when load stalls', async () => {
    const mgr = new CDPConnectionManager('localhost', 9222)
    const callOrder: string[] = []
    const mockClient = {
      Page: {
        loadEventFired: vi.fn(() => {
          callOrder.push('loadEventFired')
          return new Promise<void>(() => {})
        }),
        navigate: vi.fn(async ({ url }: { url: string }) => {
          callOrder.push(`navigate ${url}`)
          return { frameId: 'f1' }
        }),
      },
    } as unknown as CDP.Client

    vi.spyOn(mgr, 'ensureTab').mockResolvedValue(mockClient)

    await expect(mgr.prepareForQuery(chatgptTarget, 25)).rejects.toMatchObject({
      code: 'CDP_TARGET_SELECTOR_FAILED',
      message: expect.stringContaining('timed out after 25ms'),
    })
    expect(callOrder).toEqual(['loadEventFired', 'navigate https://chatgpt.com/?model=auto'])
  })
})

// ─── waitForStabilization ────────────────────────────────────────────────────

describe('waitForStabilization', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('waits two seconds after the final change, even if the previous text paused', async () => {
    // Polls at 0, 500, 1000 and 1500ms, then the final answer stays put.
    const client = makeMockClient(['Loading', 'Loading', 'Paris', 'Paris is the capital.'])
    const start = Date.now()
    const completed = waitForStabilization(client, '.response').then(() => Date.now() - start)
    await vi.runAllTimersAsync()
    await expect(completed).resolves.toBe(3500)
  })

  it('times out after the default minute if the selector stays empty', async () => {
    const start = Date.now()
    const pending = waitForStabilization(makeMockClient(['']), '#my-selector')
    await Promise.all([
      expect(pending).rejects.toMatchObject({
        code: 'CDP_RESPONSE_TIMEOUT',
        message: expect.stringMatching(/60000ms.*#my-selector/),
      }),
      vi.runAllTimersAsync(),
    ])
    expect(Date.now() - start).toBe(60_000)
  })

  it.each([
    { scenario: 'null text', values: [null] },
    { scenario: 'changing text', values: ['Paris', 'Paris is', 'Paris is the', 'Paris is the capital.'] },
  ])('respects the configured timeout for $scenario', async ({ values }) => {
    const start = Date.now()
    const pending = waitForStabilization(makeMockClient(values), '.response', {
      pollIntervalMs: 100, stableMs: 200, timeoutMs: 400,
    })
    await Promise.all([
      expect(pending).rejects.toMatchObject({
        code: 'CDP_RESPONSE_TIMEOUT', message: expect.stringContaining('400ms'),
      }),
      vi.runAllTimersAsync(),
    ])
    expect(Date.now() - start).toBe(400)
  })

  it('continues polling after a DOM query error and still resolves', async () => {
    const evaluate = vi.fn()
      .mockRejectedValueOnce(new Error('Node not found'))
      .mockRejectedValueOnce(new Error('Node not found'))
      .mockResolvedValue({ result: { value: 'stable text' } })
    const client = { Runtime: { evaluate } } as unknown as CDP.Client
    const pending = waitForStabilization(client, '.response', { stableMs: 0 })
    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBeUndefined()
    expect(evaluate).toHaveBeenCalledTimes(4)
  })
})
