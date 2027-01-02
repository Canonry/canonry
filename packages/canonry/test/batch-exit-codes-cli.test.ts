import { mockApiClient } from './helpers/mock-api-client.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CliError } from '../src/cli-error.js'
import { invokeCli } from './cli-test-utils.js'

const mocks = vi.hoisted(() => ({
  googleRequestIndexing: vi.fn(),
  gscInspect: vi.fn(),
  bingRequestIndexing: vi.fn(),
  gscSubmitSitemaps: vi.fn(),
  gscSitemaps: vi.fn(),
  wordpressSchemaDeploy: vi.fn(),
}))

mockApiClient(() => mocks)

let dir: string
let profilePath: string

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-batch-exit-codes-'))
  fs.writeFileSync(path.join(dir, 'config.yaml'), `apiUrl: http://127.0.0.1:9\ndatabase: ${path.join(dir, 'data.db')}\napiKey: cnry_batch_exit_codes\nproviders: {}\n`)
  profilePath = path.join(dir, 'profile.json')
  fs.writeFileSync(profilePath, JSON.stringify({
    business: { name: 'Acme' },
    pages: { home: ['Organization'], pricing: ['Organization'], blog: ['Organization'] },
  }))
  vi.stubEnv('CANONRY_CONFIG_DIR', dir)
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  vi.stubEnv('CANONRY_NO_AUTO_SKILLS_SYNC', '1')
})

afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset()
})

type ErrorEnvelope = { code: string; message: string; details?: { project: string; total: number; failed: Array<Record<string, unknown>> } }

function errorOf(stderr: string): ErrorEnvelope {
  return (JSON.parse(stderr) as { error: ErrorEnvelope }).error
}

const URLS = ['https://acme.com/', 'https://acme.com/pricing', 'https://acme.com/blog'] as const
const NOTIFIED = '2026-12-03T10:00:00.000Z'

/** `sent` is on an item only when the test gives one: a server older than the field sends none. */
function indexingResponse(results: Array<{ url: string; error?: string; code?: string; sent?: boolean }>) {
  const items = results.map(({ url, error, code, sent }) => error
    ? { url, type: 'URL_UPDATED', notifiedAt: NOTIFIED, status: 'error', error, ...(code ? { code } : {}), ...(sent === undefined ? {} : { sent }) }
    : { url, type: 'URL_UPDATED', notifiedAt: NOTIFIED, status: 'success', ...(sent === undefined ? {} : { sent }) })
  const failed = items.filter(item => item.status === 'error').length
  return { summary: { total: items.length, succeeded: items.length - failed, failed }, results: items }
}

/**
 * `google request-indexing` answered 200 with a result per URL, printed the
 * failures and exited 0. It now exits with the most severe failed URL's code
 * (`GOOGLE_REQUEST_INDEXING_INCOMPLETE`), after printing every result.
 */
describe('canonry google request-indexing exit code', () => {
  it('exits 0 when every URL is accepted, with no code on any result and stderr empty', async () => {
    const response = indexingResponse(URLS.map(url => ({ url })))
    mocks.googleRequestIndexing.mockResolvedValue(response)

    const result = await invokeCli(['google', 'request-indexing', 'acme', '--all-unindexed', '--format', 'json'])

    expect(result.exitCode).toBeUndefined()
    expect(JSON.parse(result.stdout)).toEqual(response)
    expect(result.stderr).toBe('')
  })

  it('exits 2 when a rate-limited URL sits beside a refused one, naming each with its code and whether it was sent', async () => {
    const response = indexingResponse([
      { url: URLS[0], sent: true },
      { url: URLS[1], error: 'GSC API error (403): Permission denied. Failed to verify the URL ownership.', code: 'FORBIDDEN', sent: true },
      { url: URLS[2], error: 'Google API rate limit exceeded', code: 'PROVIDER_ERROR', sent: false },
    ])
    mocks.googleRequestIndexing.mockResolvedValue(response)

    const result = await invokeCli(['google', 'request-indexing', 'acme', '--all-unindexed', '--format', 'json'])

    expect(result.exitCode).toBe(2)
    // The full result is printed first, each failed URL with its code.
    expect(JSON.parse(result.stdout)).toEqual(response)
    expect(errorOf(result.stderr)).toEqual({
      code: 'GOOGLE_REQUEST_INDEXING_INCOMPLETE',
      message: `2 of 3 indexing requests failed: ${URLS[1]}: FORBIDDEN: GSC API error (403): Permission denied. Failed to verify the URL ownership.; ${URLS[2]}: PROVIDER_ERROR: Google API rate limit exceeded`,
      details: {
        project: 'acme',
        total: 3,
        failed: [
          { url: URLS[1], code: 'FORBIDDEN', exitCode: 1, error: 'GSC API error (403): Permission denied. Failed to verify the URL ownership.', sent: true },
          { url: URLS[2], code: 'PROVIDER_ERROR', exitCode: 2, error: 'Google API rate limit exceeded', sent: false },
        ],
      },
    })
  })

  it('exits 1 when every failure is the caller\'s to fix', async () => {
    mocks.googleRequestIndexing.mockResolvedValue(indexingResponse([
      { url: URLS[0], error: 'GSC API error (404): Not Found', code: 'NOT_FOUND' },
      { url: URLS[1] },
      { url: URLS[2], error: 'URL must be an HTTP or HTTPS URL', code: 'VALIDATION_ERROR' },
    ]))

    const result = await invokeCli(['google', 'request-indexing', 'acme', '--all-unindexed', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(errorOf(result.stderr).details!.failed.map(f => [f.url, f.code, f.exitCode])).toEqual([
      [URLS[0], 'NOT_FOUND', 1],
      [URLS[2], 'VALIDATION_ERROR', 1],
    ])
  })

  it('says a reason every URL shares once when every request failed', async () => {
    mocks.googleRequestIndexing.mockResolvedValue(indexingResponse(URLS.map(url => ({ url, error: 'Google API rate limit exceeded', code: 'PROVIDER_ERROR' }))))

    const result = await invokeCli(['google', 'request-indexing', 'acme', '--all-unindexed', '--format', 'jsonl'])

    expect(result.exitCode).toBe(2)
    const error = errorOf(result.stderr)
    expect(error.message).toBe('3 of 3 indexing requests failed: 3 indexing requests: PROVIDER_ERROR: Google API rate limit exceeded')
    expect(error.details!.failed.map(f => f.url)).toEqual([...URLS])
  })

  it('names each failed URL and its code in text, marks the one Google never took, then counts them by code', async () => {
    mocks.googleRequestIndexing.mockResolvedValue(indexingResponse([
      { url: URLS[0], sent: true },
      { url: URLS[1], error: 'Access token expired or revoked', code: 'FORBIDDEN', sent: true },
      { url: URLS[2], error: 'Google API rate limit exceeded', code: 'PROVIDER_ERROR', sent: false },
    ]))

    const result = await invokeCli(['google', 'request-indexing', 'acme', '--all-unindexed'])

    expect(result.exitCode).toBe(2)
    expect(result.stdout).toContain(`Indexing requested: ${URLS[0]}`)
    expect(result.stdout).toContain('Summary: 1 succeeded, 2 failed (3 total)')
    // Only `sent: false` gets a line: a refusal says nothing about sending.
    expect(result.stderr).toContain([
      `Failed: ${URLS[1]}`,
      '  Code: FORBIDDEN',
      '  Error: Access token expired or revoked',
      `Failed: ${URLS[2]}`,
      '  Code: PROVIDER_ERROR',
      '  Error: Google API rate limit exceeded',
      '  Sent: no (asking again cannot submit it twice)',
    ].join('\n'))
    expect(result.stderr).toContain('Error: 2 of 3 indexing requests failed (1 FORBIDDEN, 1 PROVIDER_ERROR).')
  })

  it('prints no Sent line and carries no sent field when the server is older than the field', async () => {
    mocks.googleRequestIndexing.mockResolvedValue(indexingResponse([{ url: URLS[0], error: 'Google API rate limit exceeded', code: 'PROVIDER_ERROR' }]))

    const text = await invokeCli(['google', 'request-indexing', 'acme', URLS[0]])
    expect(text.exitCode).toBe(2)
    expect(text.stderr).toContain(`Failed: ${URLS[0]}\n  Code: PROVIDER_ERROR\n  Error: Google API rate limit exceeded`)
    expect(text.stderr).not.toContain('Sent:')

    const json = await invokeCli(['google', 'request-indexing', 'acme', URLS[0], '--format', 'json'])
    expect(errorOf(json.stderr).details!.failed).toEqual([
      { url: URLS[0], code: 'PROVIDER_ERROR', exitCode: 2, error: 'Google API rate limit exceeded' },
    ])
  })

  it('counts a failure from a server that sends no code as unclassified: CLI_ERROR, exit 2', async () => {
    mocks.googleRequestIndexing.mockResolvedValue(indexingResponse([{ url: URLS[0], error: 'URL must be an HTTP or HTTPS URL' }]))

    const result = await invokeCli(['google', 'request-indexing', 'acme', URLS[0], '--format', 'json'])

    expect(result.exitCode).toBe(2)
    expect(errorOf(result.stderr).details!.failed).toEqual([
      { url: URLS[0], code: 'CLI_ERROR', exitCode: 2, error: 'URL must be an HTTP or HTTPS URL' },
    ])
  })

  it('with --wait, a confirmation timeout carries the failed URLs, whether each was sent, and their most severe exit code', async () => {
    mocks.googleRequestIndexing.mockResolvedValue(indexingResponse([
      { url: URLS[0], sent: true },
      { url: URLS[1], error: 'Google API rate limit exceeded', code: 'PROVIDER_ERROR', sent: false },
    ]))
    mocks.gscInspect.mockResolvedValue({ verdict: 'NEUTRAL', coverageState: 'Discovered - currently not indexed', indexingState: 'INDEXING_ALLOWED' })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const { googleRequestIndexing } = await import('../src/commands/google.js')

    try {
      const error = await googleRequestIndexing('acme', { allUnindexed: true, wait: true, format: 'json', waitTimeoutMs: 30, waitPollIntervalMs: 10 })
        .then(() => undefined, (err: unknown) => err)

      expect(error).toBeInstanceOf(CliError)
      expect(error).toMatchObject({
        code: 'GOOGLE_INDEXING_CONFIRMATION_TIMEOUT',
        exitCode: 2,
        details: {
          project: 'acme',
          urls: [URLS[0]],
          failed: [{ url: URLS[1], code: 'PROVIDER_ERROR', exitCode: 2, error: 'Google API rate limit exceeded', sent: false }],
        },
      })
      expect((error as CliError).message).toContain(`Separately, 1 of 2 indexing requests failed: ${URLS[1]}: PROVIDER_ERROR: Google API rate limit exceeded.`)
    } finally {
      stderr.mockRestore()
    }
  })

  it('with --wait and no failed URL, a confirmation timeout still exits 1 and carries no failed list', async () => {
    mocks.googleRequestIndexing.mockResolvedValue(indexingResponse([{ url: URLS[0] }]))
    mocks.gscInspect.mockResolvedValue({ verdict: 'NEUTRAL' })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const { googleRequestIndexing } = await import('../src/commands/google.js')

    try {
      const error = await googleRequestIndexing('acme', { url: URLS[0], wait: true, format: 'json', waitTimeoutMs: 30, waitPollIntervalMs: 10 })
        .then(() => undefined, (err: unknown) => err) as CliError

      expect(error.code).toBe('GOOGLE_INDEXING_CONFIRMATION_TIMEOUT')
      expect(error.exitCode).toBe(1)
      expect(error.details).not.toHaveProperty('failed')
    } finally {
      stderr.mockRestore()
    }
  })
})

/**
 * `bing request-indexing` printed failures and exited 0, including URLs Bing
 * throttled and URLs past the site's remaining allowance. It now exits with
 * the most severe failed URL's code (`BING_REQUEST_INDEXING_INCOMPLETE`).
 */
describe('canonry bing request-indexing exit code', () => {
  const SUBMITTED = '2026-12-03T10:00:00.000Z'
  const throttled = 'Bing API error (400): {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}'
  const unauthorized = 'Bing API key is invalid or unauthorized'

  function bingResponse(results: Array<{ url: string; error?: string; code?: string; sent?: boolean }>) {
    const items = results.map(({ url, error, code, sent }) => error
      ? { url, status: 'error', submittedAt: SUBMITTED, error, ...(code ? { code } : {}), ...(sent === undefined ? {} : { sent }) }
      : { url, status: 'success', submittedAt: SUBMITTED, ...(sent === undefined ? {} : { sent }) })
    const failed = items.filter(item => item.status === 'error').length
    return { summary: { total: items.length, succeeded: items.length - failed, failed }, results: items, quota: null }
  }

  it('exits 0 when Bing takes every URL', async () => {
    const response = bingResponse(URLS.map(url => ({ url })))
    mocks.bingRequestIndexing.mockResolvedValue(response)

    const result = await invokeCli(['bing', 'request-indexing', 'acme', '--all-unindexed', '--format', 'json'])

    expect(result.exitCode).toBeUndefined()
    expect(JSON.parse(result.stdout)).toEqual(response)
    expect(result.stderr).toBe('')
  })

  it('exits 2 when Bing throttles one URL with its 400 ThrottleHost answer beside a refused key', async () => {
    const response = bingResponse([
      { url: URLS[0], error: unauthorized, code: 'FORBIDDEN', sent: true },
      { url: URLS[1], error: throttled, code: 'PROVIDER_ERROR', sent: false },
      { url: URLS[2], sent: true },
    ])
    mocks.bingRequestIndexing.mockResolvedValue(response)

    const result = await invokeCli(['bing', 'request-indexing', 'acme', '--all-unindexed', '--format', 'jsonl'])

    expect(result.exitCode).toBe(2)
    // jsonl prints the same single document as json for this command.
    expect(JSON.parse(result.stdout)).toEqual(response)
    expect(errorOf(result.stderr)).toEqual({
      code: 'BING_REQUEST_INDEXING_INCOMPLETE',
      message: `2 of 3 Bing submissions failed: ${URLS[0]}: FORBIDDEN: ${unauthorized}; ${URLS[1]}: PROVIDER_ERROR: ${throttled}`,
      details: {
        project: 'acme',
        total: 3,
        failed: [
          { url: URLS[0], code: 'FORBIDDEN', exitCode: 1, error: unauthorized, sent: true },
          { url: URLS[1], code: 'PROVIDER_ERROR', exitCode: 2, error: throttled, sent: false },
        ],
      },
    })
  })

  it('exits 1 when Bing refused every failed URL for a reason a retry cannot fix', async () => {
    mocks.bingRequestIndexing.mockResolvedValue(bingResponse([{ url: URLS[0], error: unauthorized, code: 'FORBIDDEN' }]))

    const result = await invokeCli(['bing', 'request-indexing', 'acme', URLS[0], '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(errorOf(result.stderr).message).toBe(`1 of 1 Bing submission failed: ${URLS[0]}: FORBIDDEN: ${unauthorized}`)
  })

  it('names each failed URL and its code in text, and marks the ones Bing never took', async () => {
    mocks.bingRequestIndexing.mockResolvedValue(bingResponse([
      { url: URLS[0], sent: true },
      { url: URLS[1], error: throttled, code: 'PROVIDER_ERROR', sent: false },
      { url: URLS[2], error: 'Bing API error (503): Service Unavailable', code: 'PROVIDER_ERROR', sent: true },
    ]))

    const result = await invokeCli(['bing', 'request-indexing', 'acme', '--all-unindexed'])

    expect(result.exitCode).toBe(2)
    expect(result.stdout).toContain(`Submitted to Bing: ${URLS[0]}`)
    // A 5xx may have been taken, so it gets no Sent line; only the throttled URL does.
    expect(result.stderr).toContain([
      `Failed: ${URLS[1]}`,
      '  Code: PROVIDER_ERROR',
      `  Error: ${throttled}`,
      '  Sent: no (asking again cannot submit it twice)',
      `Failed: ${URLS[2]}`,
      '  Code: PROVIDER_ERROR',
      '  Error: Bing API error (503): Service Unavailable',
    ].join('\n'))
    expect(result.stderr.match(/Sent:/g)).toHaveLength(1)
    expect(result.stderr).toContain('Error: 2 of 3 Bing submissions failed (2 PROVIDER_ERROR).')
  })
})

/**
 * `google submit-sitemap` printed a failed sitemap and exited 0. It now exits
 * with the most severe failed sitemap's code (`GOOGLE_SUBMIT_SITEMAP_INCOMPLETE`).
 */
describe('canonry google submit-sitemap exit code', () => {
  const SITEMAPS = ['https://acme.com/sitemap.xml', 'https://acme.com/news.xml', 'https://acme.com/blog.xml'] as const

  function sitemapResponse(results: Array<{ sitemapUrl: string; error?: string; code?: string }>) {
    const items = results.map(({ sitemapUrl, error, code }) => error
      ? { sitemapUrl, status: 'error', error, ...(code ? { code } : {}) }
      : { sitemapUrl, status: 'accepted', submittedAt: NOTIFIED })
    const failed = items.filter(item => item.status === 'error').length
    return { summary: { total: items.length, accepted: items.length - failed, failed }, results: items }
  }

  it('exits 0 when Google accepts every sitemap', async () => {
    mocks.gscSubmitSitemaps.mockResolvedValue(sitemapResponse(SITEMAPS.map(sitemapUrl => ({ sitemapUrl }))))

    const result = await invokeCli(['google', 'submit-sitemap', 'acme', ...SITEMAPS, '--format', 'json'])

    expect(result.exitCode).toBeUndefined()
    expect(result.stderr).toBe('')
  })

  it('exits 2 for a mix of a Google 5xx and a missing sitemap, each jsonl line carrying its code', async () => {
    const response = sitemapResponse([
      { sitemapUrl: SITEMAPS[0] },
      { sitemapUrl: SITEMAPS[1], error: 'GSC API error (404): Requested entity was not found.', code: 'NOT_FOUND' },
      { sitemapUrl: SITEMAPS[2], error: 'GSC API error (503): The service is currently unavailable.', code: 'PROVIDER_ERROR' },
    ])
    mocks.gscSubmitSitemaps.mockResolvedValue(response)

    // jsonl streams through process.stdout.write rather than console.log.
    let streamed = ''
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      streamed += String(chunk)
      return true
    })
    const result = await invokeCli(['google', 'submit-sitemap', 'acme', ...SITEMAPS, '--format', 'jsonl']).finally(() => stdout.mockRestore())

    expect(result.exitCode).toBe(2)
    expect(streamed.trimEnd().split('\n').map(line => JSON.parse(line))).toEqual(response.results.map(item => ({ project: 'acme', ...item })))
    expect(errorOf(result.stderr)).toEqual({
      code: 'GOOGLE_SUBMIT_SITEMAP_INCOMPLETE',
      message: `2 of 3 sitemap submissions failed: ${SITEMAPS[1]}: NOT_FOUND: GSC API error (404): Requested entity was not found.; ${SITEMAPS[2]}: PROVIDER_ERROR: GSC API error (503): The service is currently unavailable.`,
      details: {
        project: 'acme',
        total: 3,
        failed: [
          { sitemapUrl: SITEMAPS[1], code: 'NOT_FOUND', exitCode: 1, error: 'GSC API error (404): Requested entity was not found.' },
          { sitemapUrl: SITEMAPS[2], code: 'PROVIDER_ERROR', exitCode: 2, error: 'GSC API error (503): The service is currently unavailable.' },
        ],
      },
    })
  })

  it('exits 1 when the only failure is a sitemap Google refused as invalid, and says so in text', async () => {
    mocks.gscSubmitSitemaps.mockResolvedValue(sitemapResponse([
      { sitemapUrl: SITEMAPS[0] },
      { sitemapUrl: SITEMAPS[1], error: 'GSC API error (400): Invalid sitemap URL', code: 'VALIDATION_ERROR' },
    ]))

    const result = await invokeCli(['google', 'submit-sitemap', 'acme', SITEMAPS[0], SITEMAPS[1]])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('Summary: 1 accepted, 1 failed (2 total)')
    expect(result.stderr).toContain(`Failed to submit sitemap: ${SITEMAPS[1]}\n  Code: VALIDATION_ERROR\n  Error: GSC API error (400): Invalid sitemap URL`)
    expect(result.stderr).toContain('Error: 1 of 2 sitemap submissions failed (1 VALIDATION_ERROR).')
  })

  it('a stopped multi-batch submission exits 2 when an earlier batch had a retryable failure, though the stop alone was a refusal', async () => {
    const children = Array.from({ length: 60 }, (_, index) => `https://acme.com/child-${index}.xml`)
    mocks.gscSitemaps.mockImplementation(async (_project: string, params?: { sitemapIndex?: string }) => params?.sitemapIndex
      ? { sitemaps: children.map(sitemapPath => ({ path: sitemapPath })), preferredSubmissionUrls: [] }
      : { sitemaps: [{ path: 'https://acme.com/index.xml', isSitemapsIndex: true }], preferredSubmissionUrls: ['https://acme.com/index.xml'] })
    mocks.gscSubmitSitemaps
      .mockImplementationOnce(async (_project: string, body: { sitemapUrls: string[] }) => sitemapResponse(body.sitemapUrls.map((sitemapUrl, index) => index === 0
        ? { sitemapUrl, error: 'Google API rate limit exceeded', code: 'PROVIDER_ERROR' }
        : { sitemapUrl })))
      .mockRejectedValueOnce(new CliError({ code: 'FORBIDDEN', message: 'Search Console access was revoked', exitCode: 1, details: { httpStatus: 403 } }))

    const result = await invokeCli(['google', 'submit-sitemap', 'acme', '--all-files', '--format', 'json'])

    expect(result.exitCode).toBe(2)
    expect(errorOf(result.stderr)).toMatchObject({
      code: 'GOOGLE_SITEMAP_SUBMISSION_PARTIAL',
      details: { project: 'acme', accepted: 49, failed: 1, unconfirmed: 10, remaining: 0 },
    })
  })

  it('a stopped multi-batch submission keeps the stop\'s exit 1 when nothing earlier failed', async () => {
    const children = Array.from({ length: 60 }, (_, index) => `https://acme.com/child-${index}.xml`)
    mocks.gscSitemaps.mockImplementation(async (_project: string, params?: { sitemapIndex?: string }) => params?.sitemapIndex
      ? { sitemaps: children.map(sitemapPath => ({ path: sitemapPath })), preferredSubmissionUrls: [] }
      : { sitemaps: [{ path: 'https://acme.com/index.xml', isSitemapsIndex: true }], preferredSubmissionUrls: ['https://acme.com/index.xml'] })
    mocks.gscSubmitSitemaps
      .mockImplementationOnce(async (_project: string, body: { sitemapUrls: string[] }) => sitemapResponse(body.sitemapUrls.map(sitemapUrl => ({ sitemapUrl }))))
      .mockRejectedValueOnce(new CliError({ code: 'FORBIDDEN', message: 'Search Console access was revoked', exitCode: 1, details: { httpStatus: 403 } }))

    const result = await invokeCli(['google', 'submit-sitemap', 'acme', '--all-files', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(errorOf(result.stderr).code).toBe('GOOGLE_SITEMAP_SUBMISSION_PARTIAL')
  })
})

/**
 * `wordpress schema deploy` printed STRIPPED, skipped and FAILED pages and
 * exited 0. Every page whose schema is not live now counts, and the command
 * exits with the most severe such page's code (`WORDPRESS_SCHEMA_DEPLOY_INCOMPLETE`).
 */
describe('canonry wordpress schema deploy exit code', () => {
  const stripped = {
    slug: 'home',
    status: 'stripped',
    code: 'FORBIDDEN',
    schemasInjected: ['Organization'],
    manualAssist: { manualRequired: true, targetUrl: 'https://acme.com/', adminUrl: 'https://acme.com/wp-admin/', content: '{}', nextSteps: ['Grant the user Administrator.'] },
  }
  const skipped = { slug: 'pricing', status: 'skipped', error: 'Page "pricing" not found', code: 'NOT_FOUND' }
  const upstreamFailed = { slug: 'blog', status: 'failed', error: 'WordPress API error (503): Service Unavailable', code: 'PROVIDER_ERROR' }
  const deployed = (slug: string) => ({ slug, status: 'deployed', schemasInjected: ['Organization'] })

  it('exits 0 when every page is deployed', async () => {
    const response = { env: 'live', results: [deployed('home'), deployed('pricing'), deployed('blog')] }
    mocks.wordpressSchemaDeploy.mockResolvedValue(response)

    const result = await invokeCli(['wordpress', 'schema', 'deploy', 'acme', '--profile', profilePath, '--format', 'json'])

    expect(result.exitCode).toBeUndefined()
    expect(JSON.parse(result.stdout)).toEqual(response)
    expect(result.stderr).toBe('')
  })

  it('exits 2 when a page failed on a WordPress 5xx beside a stripped and a missing page', async () => {
    const response = { env: 'live', results: [stripped, skipped, upstreamFailed] }
    mocks.wordpressSchemaDeploy.mockResolvedValue(response)

    const result = await invokeCli(['wordpress', 'schema', 'deploy', 'acme', '--profile', profilePath, '--format', 'json'])

    expect(result.exitCode).toBe(2)
    expect(JSON.parse(result.stdout)).toEqual(response)
    const strippedReason = 'WordPress removed the schema <script> tags; the connected user likely lacks the unfiltered_html capability'
    expect(errorOf(result.stderr)).toEqual({
      code: 'WORDPRESS_SCHEMA_DEPLOY_INCOMPLETE',
      message: `3 of 3 page deploys failed: home: FORBIDDEN: ${strippedReason}; pricing: NOT_FOUND: Page "pricing" not found; blog: PROVIDER_ERROR: WordPress API error (503): Service Unavailable`,
      details: {
        project: 'acme',
        total: 3,
        failed: [
          { slug: 'home', status: 'stripped', code: 'FORBIDDEN', exitCode: 1, error: strippedReason },
          { slug: 'pricing', status: 'skipped', code: 'NOT_FOUND', exitCode: 1, error: 'Page "pricing" not found' },
          { slug: 'blog', status: 'failed', code: 'PROVIDER_ERROR', exitCode: 2, error: 'WordPress API error (503): Service Unavailable' },
        ],
      },
    })
  })

  it('exits 1 when the pages not deployed were stripped or missing, and marks each with its code in text', async () => {
    mocks.wordpressSchemaDeploy.mockResolvedValue({ env: 'live', results: [stripped, skipped, deployed('blog')] })

    const result = await invokeCli(['wordpress', 'schema', 'deploy', 'acme', '--profile', profilePath])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain('  home: STRIPPED (FORBIDDEN) — WordPress removed <script> tags. Manual action required.')
    expect(result.stdout).toContain('  pricing: skipped (NOT_FOUND) — Page "pricing" not found')
    expect(result.stdout).toContain('  blog: deployed (Organization)')
    expect(result.stdout).toContain('Total: 1 deployed, 1 stripped, 1 skipped, 0 failed')
    expect(result.stderr).toContain('Error: 2 of 3 page deploys failed (1 FORBIDDEN, 1 NOT_FOUND).')
  })
})
