import { mockApiClient } from './helpers/mock-api-client.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WebAnalyticsAiReferralsResponse, WebAnalyticsConnectResponse, WebAnalyticsSyncResponse } from '@canonry/canonry-contracts'

const mockConnect = vi.fn()
const mockSync = vi.fn()
const mockAiReferrals = vi.fn()
const mockStatus = vi.fn()
const mockDisconnect = vi.fn()
const mockProviders = vi.fn()

mockApiClient(() => ({
  webAnalyticsConnect: mockConnect,
  webAnalyticsSync: mockSync,
  webAnalyticsAiReferrals: mockAiReferrals,
  webAnalyticsStatus: mockStatus,
  webAnalyticsDisconnect: mockDisconnect,
  webAnalyticsProviders: mockProviders,
}))

const { dispatchRegisteredCommand } = await import('../src/cli-dispatch.js')
const { WEB_ANALYTICS_CLI_COMMANDS } = await import('../src/cli-commands/web-analytics.js')

const CONNECTION: WebAnalyticsConnectResponse['connection'] = {
  provider: 'amplitude',
  targetKey: null,
  displayName: 'Amplitude',
  countUnit: 'page_views',
  settings: { region: 'eu', eventType: '[Amplitude] Page Viewed', pageProperty: '[Amplitude] Page URL', referrerProperty: 'referring_domain', utmSourceProperty: 'utm_source' },
  connectedAt: '2026-11-30T12:00:00.000Z',
  updatedAt: '2026-11-30T12:00:00.000Z',
  lastSync: null,
  dataFrom: null,
  dataThrough: null,
}

let tmpDir: string
let logs: string[]
let errors: string[]

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-analytics-cli-'))
  logs = []
  errors = []
  vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => { logs.push(parts.join(' ')) })
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    errors.push(String(chunk))
    return true
  }) as typeof process.stderr.write)
  for (const mock of [mockConnect, mockSync, mockAiReferrals, mockStatus, mockDisconnect, mockProviders]) mock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

const run = (args: string[]) => dispatchRegisteredCommand(args, 'text', WEB_ANALYTICS_CLI_COMMANDS)

describe('canonry web-analytics connect', () => {
  it('sends the credentials file merged with --credential pairs, and --setting pairs, to the API', async () => {
    const file = path.join(tmpDir, 'amplitude.json')
    fs.writeFileSync(file, JSON.stringify({ apiKey: 'from-file', secretKey: 'file-secret' }))
    mockConnect.mockResolvedValue({ connection: CONNECTION, verification: { trackedEventSeen: true, notes: [] }, clearedStoredData: false } satisfies WebAnalyticsConnectResponse)
    await run(['web-analytics', 'connect', 'site', '--provider', 'amplitude', '--credentials-file', file, '--credential', 'secretKey=a=b', '--setting', 'region=eu'])
    expect(mockConnect).toHaveBeenCalledWith('site', {
      provider: 'amplitude',
      credentials: { apiKey: 'from-file', secretKey: 'a=b' },
      settings: { region: 'eu' },
    })
    expect(logs[0]).toBe('Connected Amplitude to site for the whole project.')
    expect(logs).toContain(`  ${'For:'.padEnd(19)} the whole project`)
    expect(logs).toContain(`  ${'region:'.padEnd(19)} eu`)
    expect(logs).toContain(`  ${'utmSourceProperty:'.padEnd(19)} utm_source`)
    expect(logs.join('\n')).not.toContain('file-secret')
    expect(logs.at(-1)).toBe('  Next: canonry web-analytics sync site --provider amplitude')
  })

  it('requests a new connection only if the Property has none and names it in the next step', async () => {
    mockConnect.mockResolvedValue({ connection: { ...CONNECTION, targetKey: 'harbor' }, verification: { trackedEventSeen: true, notes: [] }, clearedStoredData: false } satisfies WebAnalyticsConnectResponse)
    await run(['web-analytics', 'connect', 'site', '--provider', 'amplitude', '--target-key', 'harbor', '--expected-revision', 'absent', '--credential', 'apiKey=k', '--credential', 'secretKey=s'])
    expect(mockConnect).toHaveBeenCalledWith('site', { provider: 'amplitude', targetKey: 'harbor', expectedRevision: 'absent', credentials: { apiKey: 'k', secretKey: 's' }, settings: {} })
    expect(logs[0]).toBe('Connected Amplitude to site for Property harbor.')
    expect(logs.at(-1)).toBe('  Next: canonry web-analytics sync site --provider amplitude --target-key harbor')
  })

  it('prints the verification notes and a cleared source', async () => {
    mockConnect.mockResolvedValue({ connection: CONNECTION, verification: { trackedEventSeen: false, notes: ['Amplitude lists no "Page Loaded" event.'] }, clearedStoredData: true } satisfies WebAnalyticsConnectResponse)
    await run(['web-analytics', 'connect', 'site', '--provider', 'amplitude', '--credential', 'apiKey=k', '--credential', 'secretKey=s'])
    expect(logs).toContain('  The data source changed, so the counts stored from the previous one were deleted.')
    expect(logs).toContain('  Note: Amplitude lists no "Page Loaded" event.')
  })

  it('refuses a pair without a key and a credentials file that is not a JSON object of strings, without echoing it', async () => {
    await expect(run(['web-analytics', 'connect', 'site', '--provider', 'amplitude', '--credential', '=secret'])).rejects.toMatchObject({ code: 'CLI_USAGE_ERROR' })
    const file = path.join(tmpDir, 'bad.json')
    fs.writeFileSync(file, '{"apiKey": 42, "secretKey": "do-not-print"}')
    const error = await run(['web-analytics', 'connect', 'site', '--provider', 'amplitude', '--credentials-file', file]).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ code: 'CLI_USAGE_ERROR' })
    expect(JSON.stringify(error)).not.toContain('do-not-print')
    expect(mockConnect).not.toHaveBeenCalled()
  })

  it('requires --provider', async () => {
    await expect(run(['web-analytics', 'connect', 'site', '--credential', 'apiKey=k'])).rejects.toMatchObject({ code: 'CLI_USAGE_ERROR' })
  })
})

describe('canonry web-analytics disconnect', () => {
  it('does not send a conditional delete to a server that ignores revision checks', async () => {
    const { ApiClient } = await vi.importActual<typeof import('../src/client.js')>('../src/client.js')
    const methods: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      methods.push(request.method)
      if (request.method === 'GET') return Response.json({ connections: [{ ...CONNECTION, targetKey: 'harbor' }] })
      return Response.json({ provider: 'amplitude', targetKey: 'harbor', disconnected: true })
    })
    const client = new ApiClient('https://canonry.test/team', 'cnry_test', { skipProbe: true })
    await expect(client.webAnalyticsDisconnect('site', 'amplitude', 'harbor', 'absent')).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    await expect(client.webAnalyticsDisconnect('site', 'amplitude', 'other', 'outdated')).rejects.toMatchObject({
      code: 'CONFLICT', details: { reason: 'web-analytics-connection-changed' },
    })
    expect(await client.webAnalyticsDisconnect('site', 'amplitude', 'other', 'absent')).toEqual({
      provider: 'amplitude', targetKey: 'other', disconnected: false,
    })
    expect(methods).toEqual(['GET', 'GET', 'GET'])
  })

  it.each([undefined, 'v1:harbor+2026/12='])('removes only the selected Property with revision %s', async revision => {
    const { ApiClient } = await vi.importActual<typeof import('../src/client.js')>('../src/client.js')
    const requests: Request[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init))
      if (requests.at(-1)?.method === 'GET') {
        return Response.json({ connections: [CONNECTION, { ...CONNECTION, targetKey: 'harbor', revision }] })
      }
      return Response.json({ provider: 'amplitude', targetKey: 'harbor', disconnected: true })
    })
    const client = new ApiClient('https://canonry.test/team', 'cnry_test', { skipProbe: true })
    mockDisconnect.mockImplementationOnce(client.webAnalyticsDisconnect.bind(client))
    const flags = revision ? ['--expected-revision', revision] : []
    await run(['web-analytics', 'disconnect', 'site', '--provider', 'amplitude', '--target-key', 'harbor', ...flags])
    expect(requests.map(request => request.method)).toEqual(revision ? ['GET', 'DELETE'] : ['DELETE'])
    if (revision) expect(new URL(requests[0]!.url).pathname).toBe('/team/api/v1/projects/site/web-analytics/status')
    const url = new URL(requests.at(-1)!.url)
    expect(url.pathname).toBe('/team/api/v1/projects/site/web-analytics/connections/amplitude')
    expect(url.searchParams.get('targetKey')).toBe('harbor')
    expect(url.searchParams.get('expectedRevision')).toBe(revision ?? null)
    expect(logs).toEqual(['Disconnected amplitude for Property harbor from site and deleted its stored counts.'])
  })
})

describe('canonry web-analytics sync', () => {
  const syncs: WebAnalyticsSyncResponse = {
    syncs: [{
      provider: 'amplitude', targetKey: null, runId: 'run_1', startDate: '2026-06-04', endDate: '2026-11-30', days: 180, requestedDays: 400, clamped: true,
      totalDays: 180, incompleteDays: 0, droppedDays: 0, aiReferralRows: 1200, aiReferralCount: 4321, requests: 9, breakdownCapped: false, syncedAt: '2026-11-30T12:00:00.000Z',
    }],
  }

  it('forwards the provider and days, warns on stderr when clamped, and keeps JSON as the API returned it', async () => {
    mockSync.mockResolvedValue(syncs)
    await run(['web-analytics', 'sync', 'site', '--provider', 'amplitude', '--days', '400', '--format', 'json'])
    expect(mockSync).toHaveBeenCalledWith('site', { provider: 'amplitude', days: 400 })
    expect(errors.join('')).toBe('Warning: amplitude syncs at most 180 days; asked for 400.\n')
    expect(JSON.parse(logs.join('\n'))).toEqual(syncs)
  })

  it('syncs every connection when none is named, and one Property\'s with --target-key', async () => {
    mockSync.mockResolvedValue({ syncs: [] })
    await run(['web-analytics', 'sync', 'site'])
    expect(mockSync).toHaveBeenCalledWith('site', {})
    await run(['web-analytics', 'sync', 'site', '--target-key', 'harbor'])
    expect(mockSync).toHaveBeenLastCalledWith('site', { targetKey: 'harbor' })
  })
})

describe('canonry web-analytics ai-referrals', () => {
  const response: WebAnalyticsAiReferralsResponse = {
    provider: 'amplitude',
    targetKey: null,
    attribution: 'connection',
    unattributedAiReferrals: null,
    displayName: 'Amplitude',
    countUnit: 'page_views',
    range: { startDate: '2026-11-29', endDate: '2026-11-30', window: '30d' },
    lastSyncedAt: '2026-11-30T12:00:00.000Z',
    measuredDays: 1,
    incompleteDays: 0,
    totals: { aiReferrals: 13, siteTotal: 980, aiShare: 0.01326531 },
    engines: [
      { engine: 'chatgpt', label: 'ChatGPT', count: 11, share: 0.84615385 },
      { engine: 'perplexity', label: 'Perplexity', count: 2, share: 0.15384615 },
    ],
    sources: [{ signal: 'referrer', source: 'chatgpt.com', engine: 'chatgpt', count: 11 }],
    days: [
      { date: '2026-11-29', measured: false, complete: false, aiReferrals: null, siteTotal: null, byEngine: {} },
      { date: '2026-11-30', measured: true, complete: true, aiReferrals: 13, siteTotal: 980, byEngine: { chatgpt: 11, perplexity: 2 } },
    ],
    landingPages: [{ host: 'www.example.com', landingPage: '/pricing', count: 7, share: 0.53846154, engines: [{ engine: 'chatgpt', count: 7 }] }],
    landingPagesTotal: 3,
  }

  it('forwards the range and prints the server figures, naming unmeasured days instead of counting them as zero', async () => {
    mockAiReferrals.mockResolvedValue(response)
    await run(['web-analytics', 'ai-referrals', 'site', '--start', '2026-11-29', '--end', '2026-11-30', '--limit', '1'])
    expect(mockAiReferrals).toHaveBeenCalledWith('site', { startDate: '2026-11-29', endDate: '2026-11-30', limit: '1' })
    expect(logs).toContain('Amplitude AI referrals for site, 2026-11-29 to 2026-11-30 (page views)')
    expect(logs).toContain('  AI referrals:  13 of 980 page views (1.3%)')
    expect(logs).toContain('  Not synced:    1 of 2 days, left out (never counted as zero)')
    expect(logs.some(line => /^ {2}ChatGPT +11 {2}84\.6%$/.test(line))).toBe(true)
    expect(logs).toContain('  www.example.com/pricing  7  53.8%  ChatGPT 7')
  })

  it('reads one Property with --target-key and says when its count comes from URL matchers', async () => {
    mockAiReferrals.mockResolvedValue({
      ...response,
      targetKey: 'harbor',
      attribution: 'url-matchers',
      unattributedAiReferrals: 2,
      totals: { aiReferrals: 13, siteTotal: null, aiShare: null },
    } satisfies WebAnalyticsAiReferralsResponse)
    await run(['web-analytics', 'ai-referrals', 'site', '--target-key', 'harbor'])
    expect(mockAiReferrals).toHaveBeenCalledWith('site', { targetKey: 'harbor' })
    expect(logs).toContain('Amplitude AI referrals for site, Property harbor, 2026-11-29 to 2026-11-30 (page views)')
    expect(logs).toContain('  From the project-wide connection: pages this Property\'s URL matchers cover.')
    expect(logs).toContain('  AI referrals:  13 page views (no share: the site total covers every Property)')
    expect(logs).toContain('  Unattributed:  2 page views on pages no URL matcher could test, so the count above is a lower bound')
  })

  it('keeps the full page count when --fields selects a limited list of landing pages', async () => {
    const { runCli } = await import('../src/cli.js')
    mockAiReferrals.mockResolvedValue(response)
    const code = await runCli(['web-analytics', 'ai-referrals', 'site', '--limit', '1', '--format', 'json', '--fields', 'landingPages.landingPage'])
    expect(code).toBe(0)
    expect(JSON.parse(logs.join('\n'))).toEqual({ landingPages: [{ landingPage: '/pricing' }], landingPagesTotal: 3 })
    expect(errors).toEqual([])
  })

  it('streams the day series as JSONL', async () => {
    mockAiReferrals.mockResolvedValue(response)
    const writes: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      writes.push(String(chunk))
      return true
    }) as typeof process.stdout.write)
    await run(['web-analytics', 'ai-referrals', 'site', '--format', 'jsonl'])
    expect(writes.join('').trim().split('\n').map(line => JSON.parse(line) as unknown)).toEqual(response.days)
  })
})
