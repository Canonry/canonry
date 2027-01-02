import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { REGISTERED_CLI_COMMANDS } from '../src/cli-commands.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'

describe('stored CLI operations through the generated client', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'canonry-stored-'))
    vi.stubEnv('CANONRY_CONFIG_DIR', dir)
    vi.stubEnv('CANONRY_BASE_PATH', '/team/')
    vi.stubEnv('CANONRY_STORED_ONLY', '1')
    writeFileSync(join(dir, 'config.yaml'), 'apiUrl: https://example.test\napiKey: cnry_test\ndatabase: test.db\n')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  })

  async function dispatch(args: string[], response: unknown, format: 'json' | 'text' = 'json') {
    const requests: Request[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      requests.push(input instanceof Request ? input : new Request(input, init))
      return Response.json(response)
    })
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    await dispatchRegisteredCommand(args, format, REGISTERED_CLI_COMMANDS)
    expect(requests).toHaveLength(1)
    const request = requests[0]!
    expect(request.headers.get('authorization')).toBe('Bearer cnry_test')
    expect(request.headers.get('x-canonry-stored-only')).toBe('1')
    const output = log.mock.calls.map(call => call.join(' ')).join('\n')
    log.mockRestore()
    if (format === 'json') expect(JSON.parse(output)).toEqual(response)
    return { request, url: new URL(request.url), output }
  }

  it.each([
    {
      args: ['snapshots', 'acme', '--limit', '7', '--offset', '14', '--location', ''],
      path: 'snapshots', query: { limit: '7', offset: '14', location: '' },
      response: { snapshots: [], total: 14 },
    },
    {
      args: ['snapshots', 'diff', 'acme', 'run-before', 'run-after'],
      path: 'snapshots/diff', query: { run1: 'run-before', run2: 'run-after' },
      response: { run1: 'run-before', run2: 'run-after', diff: [] },
    },
    {
      args: ['insights', 'get', 'acme', 'i-7'], path: 'insights/i-7',
      response: { id: 'i-7', dismissed: true, title: 'Citation coverage fell in London' },
    },
    {
      args: ['traffic', 'source', 'acme', 's-3'], path: 'traffic/sources/s-3',
      response: { id: 's-3', totals24h: { crawlerHits: 6 }, latestRun: null },
    },
    {
      args: ['conversion-tracking', 'options', 'acme'], path: 'conversion-tracking/options',
      response: {
        googleAds: { customerId: null, syncedAt: null, conversionActions: [] },
        gtm: { containerId: '111', syncedAt: '2026-06-11T12:00:00Z', tags: [{ id: '27', name: 'Booking', detail: 'GA4', active: false }] },
      },
    },
  ])('reads $path and preserves the API response', async ({ args, path, query, response }) => {
    const { request, url } = await dispatch(args, response)
    expect(request.method).toBe('GET')
    expect(url.pathname).toBe(`/team/api/v1/projects/acme/${path}`)
    expect(Object.fromEntries(url.searchParams)).toEqual(query ?? {})
  })

  it('rejects rounded counts and empty offsets before stored reads, while allowing fractional ratios', async () => {
    const mentions = ['answer-mentions', 'acme']
    const assessment = ['traffic', 'referral-assessment', 'acme', '--start', '2026-10-01', '--end', '2026-10-31', '--ratio-threshold', '2.5']
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
    const rounded = '1.0000000000000001'
    await expect.soft(dispatchRegisteredCommand([...mentions, '--limit', rounded, '--offset='], 'json', REGISTERED_CLI_COMMANDS))
      .rejects.toMatchObject({ code: 'CLI_USAGE_ERROR', details: { issues: [{ path: ['limit'] }, { path: ['offset'] }] } })
    await expect.soft(dispatchRegisteredCommand([...assessment, '--limit', rounded, '--burst-threshold', rounded], 'json', REGISTERED_CLI_COMMANDS))
      .rejects.toMatchObject({ code: 'TRAFFIC_INVALID_ASSESSMENT', message: expect.stringMatching(/burstThreshold: .*limit:/) })
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockRestore()
    const page = await dispatch([...mentions, '--limit', '1', '--offset=0'], { rows: [] })
    expect(Object.fromEntries(page.url.searchParams)).toMatchObject({ limit: '1', offset: '0' })
    const report = await dispatch([...assessment, '--limit', '1', '--burst-threshold', '1'], { totals: {} })
    expect(Object.fromEntries(report.url.searchParams)).toMatchObject({ limit: '1', burstThreshold: '1', ratioThreshold: '2.5' })
  })

  it.each(['compile-preview', 'diff-preview'])('sends the supplied plan only to %s without saving a draft or publishing', async operation => {
    const plan = {
      schemaVersion: 1,
      targets: [{ stableKey: 'ny', label: 'New York', urls: [{ kind: 'host', host: 'ny.acme.com' }], aliases: ['Acme NY'] }],
      groups: [], targetQuerySelections: [],
    }
    const file = join(dir, 'plan.json')
    writeFileSync(file, JSON.stringify(plan))
    const { request, url } = await dispatch(['measurement-plan', operation, 'acme', file], {
      ok: false, checks: [{ message: 'No queries selected' }], ...(operation === 'diff-preview' ? { diff: null } : {}),
    })
    expect(request.method).toBe('POST')
    expect(url.pathname).toBe(`/team/api/v1/projects/acme/measurement-plan/${operation}`)
    expect(await request.json()).toEqual(plan)
  })

  it('shows an unchecked stored mention differently from a checked negative', async () => {
    const { output } = await dispatch(['snapshots', 'acme'], {
      total: 2, snapshots: [
        { runId: 'r1', query: 'early check-in', provider: 'gemini', citationState: 'cited', answerMentioned: null },
        { runId: 'r2', query: 'late checkout', provider: 'gemini', citationState: 'cited', answerMentioned: false },
      ],
    }, 'text')
    expect(output).toContain('C–  r1  gemini  –  early check-in')
    expect(output).toContain('Cm  r2  gemini  –  late checkout')
  })

  it('keeps unmeasured citations, absent answers and mentions distinct across runs', async () => {
    const { output } = await dispatch(['snapshots', 'diff', 'acme', 'a', 'b'], {
      run1: 'a', run2: 'b', diff: [
        { query: 'hotel near the park', run1State: 'not-measured', run1AnswerMentioned: true, run2State: 'cited', run2AnswerMentioned: false },
        { query: 'late checkout', run1State: null, run1AnswerMentioned: null, run2State: 'not-cited', run2AnswerMentioned: true },
        {
          query: 'homes by the water', run1State: 'cited', run1AnswerMentioned: false, run2State: null, run2AnswerMentioned: null,
          measurement: {
            revision: 3, executionId: 'exec-nearby', provider: 'gemini', model: null, executionChecksum: 'stable',
            targetKey: 'harbor', label: 'Harbor Homes', marketKeys: ['coast'], queryClass: 'non-brand',
            run1SnapshotId: 's1', run2SnapshotId: 's2', run1Unchecked: false, run2Unchecked: true,
          },
        },
      ],
    }, 'text')
    expect(output).toContain('·M → Cm  hotel near the park')
    expect(output).toContain('–– → cM  late checkout')
    expect(output).toContain('Cm → ?–  homes by the water  gemini · revision 3 · exec-nearby · harbor · non-brand · coast')
  })
})
