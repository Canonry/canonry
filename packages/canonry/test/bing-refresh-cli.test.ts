import { mockApiClient } from './helpers/mock-api-client.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CliError } from '../src/cli-error.js'
import { invokeCli } from './cli-test-utils.js'

const mocks = vi.hoisted(() => ({ bingInspections: vi.fn(), bingInspectUrl: vi.fn(), bingCoverage: vi.fn() }))

mockApiClient(() => ({
  bingInspections: mocks.bingInspections,
  bingInspectUrl: mocks.bingInspectUrl,
  bingCoverage: mocks.bingCoverage,
}))

let dir: string

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-bing-refresh-cli-'))
  fs.writeFileSync(path.join(dir, 'config.yaml'), `apiUrl: http://127.0.0.1:9\ndatabase: ${path.join(dir, 'data.db')}\napiKey: cnry_bing_refresh\nproviders: {}\n`)
  vi.stubEnv('CANONRY_CONFIG_DIR', dir)
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  vi.stubEnv('CANONRY_NO_AUTO_SKILLS_SYNC', '1')
})

afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

const URLS = ['https://acme.com/', 'https://acme.com/pricing', 'https://acme.com/blog']

const coverage = {
  summary: { total: 3, indexed: 2, notIndexed: 1, unknown: 0, percentage: 66.7 },
  lastInspectedAt: '2026-12-03T10:00:00.000Z',
  indexed: [
    { url: URLS[0], inIndex: true, lastCrawledDate: '2026-12-01T00:00:00.000Z' },
    { url: URLS[1], inIndex: true, lastCrawledDate: '2026-12-01T00:00:00.000Z' },
  ],
  notIndexed: [{ url: URLS[2], inIndex: false, httpCode: 200 }],
  unknown: [],
}

// What the API client throws when Bing refuses one inspection (4xx: exit 1
// from `bing inspect`) and when the server fails one (5xx: exit 2).
const refused = () => new CliError({
  code: 'VALIDATION_ERROR',
  message: 'URL is not under the verified Bing site',
  exitCode: 1,
  details: { httpStatus: 400 },
})
const serverFailed = () => new CliError({
  code: 'PROVIDER_ERROR',
  message: 'Bing Webmaster Tools returned 503',
  exitCode: 2,
  details: { httpStatus: 502 },
})

/** `bingInspectUrl` that inspects every URL except the ones given, which throw. */
function inspectsExcept(failures: Record<string, () => unknown> = {}) {
  return async (_project: string, url: string) => {
    const failure = failures[url]
    if (failure) throw failure()
    return { url, inIndex: true, httpCode: 200, inspectedAt: '2026-12-03T10:00:00.000Z' }
  }
}

function errorOf(stderr: string): { code: string; message: string; details?: Record<string, unknown> } {
  return (JSON.parse(stderr) as { error: { code: string; message: string; details?: Record<string, unknown> } }).error
}

beforeEach(() => {
  mocks.bingInspections.mockReset()
  mocks.bingInspectUrl.mockReset()
  mocks.bingCoverage.mockReset()
  // Two inspections of the home page: refresh re-inspects each URL once.
  mocks.bingInspections.mockResolvedValue([{ url: URLS[0] }, ...URLS.map(url => ({ url }))])
  mocks.bingCoverage.mockResolvedValue(coverage)
  mocks.bingInspectUrl.mockImplementation(inspectsExcept())
})

/**
 * `bing refresh` re-inspects every URL Bing inspected before. A URL that
 * failed used to cost one stderr line and exit 0. Each URL now counts as
 * `bing inspect <project> <url>` would exit for it, and once coverage is
 * printed the command exits with the most severe of those codes.
 */
describe('canonry bing refresh exit code', () => {
  it.each(['json', 'jsonl'])('exits 0 with --format %s when every URL is re-inspected, stderr empty', async format => {
    const result = await invokeCli(['bing', 'refresh', 'acme', '--format', format])

    expect(result.exitCode).toBeUndefined()
    expect(mocks.bingInspectUrl.mock.calls.map(call => call[1])).toEqual(URLS)
    expect(JSON.parse(result.stdout)).toEqual(coverage)
    expect(result.stderr).toBe('')
  })

  it('exits 1 with BING_REFRESH_INCOMPLETE when Bing refuses a URL, after printing coverage', async () => {
    mocks.bingInspectUrl.mockImplementation(inspectsExcept({ [URLS[1]!]: refused }))

    const result = await invokeCli(['bing', 'refresh', 'acme', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(JSON.parse(result.stdout)).toEqual(coverage)
    expect(errorOf(result.stderr)).toEqual({
      code: 'BING_REFRESH_INCOMPLETE',
      message: `1 of 3 URLs failed to re-inspect: ${URLS[1]}: URL is not under the verified Bing site`,
      details: {
        project: 'acme',
        total: 3,
        failed: [{ url: URLS[1], code: 'VALIDATION_ERROR', exitCode: 1, error: 'URL is not under the verified Bing site' }],
      },
    })
  })

  it('exits 2 when one failure may pass on a retry, even beside a refusal', async () => {
    mocks.bingInspectUrl.mockImplementation(inspectsExcept({ [URLS[0]!]: refused, [URLS[2]!]: serverFailed }))

    const result = await invokeCli(['bing', 'refresh', 'acme', '--format', 'json'])

    expect(result.exitCode).toBe(2)
    expect(errorOf(result.stderr).details).toEqual({
      project: 'acme',
      total: 3,
      failed: [
        { url: URLS[0], code: 'VALIDATION_ERROR', exitCode: 1, error: 'URL is not under the verified Bing site' },
        { url: URLS[2], code: 'PROVIDER_ERROR', exitCode: 2, error: 'Bing Webmaster Tools returned 503' },
      ],
    })
  })

  it('says a reason every URL shares once, and lists every URL in details', async () => {
    mocks.bingInspectUrl.mockImplementation(async () => { throw serverFailed() })

    const result = await invokeCli(['bing', 'refresh', 'acme', '--format', 'jsonl'])

    expect(result.exitCode).toBe(2)
    const error = errorOf(result.stderr)
    expect(error.message).toBe('3 of 3 URLs failed to re-inspect: 3 URLs: Bing Webmaster Tools returned 503')
    expect((error.details!.failed as Array<{ url: string }>).map(f => f.url)).toEqual(URLS)
  })

  it('prints coverage in text, then the reason on stderr instead of a bare count', async () => {
    mocks.bingInspectUrl.mockImplementation(inspectsExcept({ [URLS[1]!]: refused }))

    const result = await invokeCli(['bing', 'refresh', 'acme'])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('Bing Index Coverage for "acme"')
    expect(result.stderr).toContain(`Error: 1 of 3 URLs failed to re-inspect: ${URLS[1]}: URL is not under the verified Bing site`)
    expect(result.stderr).not.toContain('URL(s) failed to re-inspect')
  })

  it('a URL that fails exits as `bing inspect` does for it', async () => {
    for (const [failure, expected] of [[refused, 1], [serverFailed, 2]] as const) {
      mocks.bingInspectUrl.mockImplementation(inspectsExcept({ [URLS[1]!]: failure }))

      const single = await invokeCli(['bing', 'inspect', 'acme', URLS[1]!, '--format', 'json'])
      const refresh = await invokeCli(['bing', 'refresh', 'acme', '--format', 'json'])

      expect(single.exitCode).toBe(expected)
      expect(refresh.exitCode).toBe(expected)
      expect(errorOf(refresh.stderr).details!.failed).toEqual([
        expect.objectContaining({ code: errorOf(single.stderr).code, exitCode: expected }),
      ])
    }
  })
})
