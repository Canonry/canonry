import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { invokeCli } from './cli-test-utils.js'
import { ApiClient } from '../src/client.js'
import { gbpLocalPosts } from '../src/commands/gbp.js'

vi.mock('../src/client.js', async (original) => {
  const actual = await original<typeof import('../src/client.js')>()
  return {
    ...actual,
    createApiClient: () =>
      new actual.ApiClient('http://127.0.0.1:1', 'fixture'),
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

it('sends the approved GBP reply once and refuses a receipt for a different attempt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonry-reply-'))
  const file = join(dir, 'reply.json')
  const request = {
    accountName: 'accounts/123', locationName: 'locations/456',
    reviewName: 'accounts/123/locations/456/reviews/ChZDSUhNMG9nS0VJQ0F',
    expectedReviewerName: 'Lee Rivera',
    expectedStarRating: 4, expectedUpdateTime: '2026-12-04T08:09:13.000Z',
    expectedComment: 'Great breakfast on the terrace. We appreciated the early check-in after a long flight.',
    comment: 'Lee, glad you enjoyed breakfast on the terrace. Thanks for staying with us!',
    attemptId: '607381bf-0fec-437d-8e44-c039e5f4730f',
  }
  const receipt = {
    status: 'accepted', reviewName: request.reviewName, comment: request.comment,
    attemptId: request.attemptId, updateTime: '2026-12-05T12:00:01.123Z',
  }
  const lookup = {
    reviewName: request.reviewName, attemptId: request.attemptId,
    commentDigest: createHash('sha256').update(request.comment).digest('hex'),
  }
  const saved = { ...lookup, status: 'accepted', updateTime: receipt.updateTime }
  const calls: Request[] = []
  vi.stubEnv('CANONRY_CONFIG_DIR', dir)
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  vi.stubEnv('CANONRY_NO_AUTO_SKILLS_SYNC', '1')
  vi.stubGlobal('fetch', async (input: Request | string) => {
    if (typeof input === 'string') return Response.json({ basePath: '/engine/' })
    if (new URL(input.url).pathname.endsWith('/gbp/reviews/live')) {
      return Response.json({
        accountName: request.accountName, locationName: request.locationName,
        profileUrl: null, complete: true, checkedAt: receipt.updateTime,
        supportsReviewerMatch: input.headers.get('x-canonry-reviewer-match') === 'true',
        reviews: [{
          reviewName: request.reviewName, reviewerName: request.expectedReviewerName,
          comment: request.expectedComment, starRating: request.expectedStarRating,
          updateTime: request.expectedUpdateTime, createTime: null, replyComment: null, replyUpdateTime: null,
        }],
      })
    }
    calls.push(input)
    if (input.method === 'GET') return Response.json(calls.length === 6 ? saved : { ...saved, commentDigest: 'f'.repeat(64) })
    if (calls.length === 3) throw new TypeError('connection lost')
    if (calls.length === 4) return Response.json({
      error: { code: 'INTERNAL_ERROR', message: 'Receipt write failed' },
    }, { status: 500 })
    if (calls.length === 5) return Response.json({
      error: { code: 'PROVIDER_ERROR', message: 'Reply refused', details: { reason: 'gbp-reply-rejected' } },
    }, { status: 502 })
    return Response.json(calls.length === 1 ? receipt : {
      ...receipt, attemptId: '15457bbb-d9aa-4a7e-9e07-6a02ec28cb15',
    })
  })
  const args = ['gbp', 'reviews', 'reply', 'hotel', '--request', file, '--format', 'json']
  try {
    writeFileSync(file, JSON.stringify(request))
    const denied = await invokeCli([...args, '--stored-only'])
    expect(JSON.parse(denied.stderr).error.code).toBe('STORED_ONLY_REFUSED')
    expect(calls).toHaveLength(0)
    vi.stubEnv('CANONRY_STORED_ONLY', '0')
    const live = await invokeCli(['gbp', 'reviews', 'live', 'hotel', '--account', request.accountName,
      '--location', request.locationName, '--format', 'json'])
    expect(JSON.parse(live.stdout)).toMatchObject({
      supportsReviewerMatch: true, reviews: [{ reviewerName: 'Lee Rivera' }],
    })
    const accepted = await invokeCli(args)
    expect(accepted.stderr).toBe('')
    expect(JSON.parse(accepted.stdout)).toEqual(receipt)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      method: 'POST', url: 'http://127.0.0.1:1/engine/api/v1/projects/hotel/gbp/reviews/reply', redirect: 'error',
    })
    expect(await calls[0]!.json()).toEqual(request)
    for (const expectedCalls of [2, 3, 4]) {
      const unknown = await invokeCli(args)
      expect(unknown.exitCode).toBe(2)
      expect(unknown.stdout).toBe('')
      expect(JSON.parse(unknown.stderr).error).toMatchObject({
        code: 'UNKNOWN_OUTCOME', details: { reason: 'gbp-reply-uncertain' },
      })
      expect(calls).toHaveLength(expectedCalls)
    }
    const rejected = await invokeCli(args)
    expect(JSON.parse(rejected.stderr).error).toMatchObject({
      code: 'PROVIDER_ERROR', details: { reason: 'gbp-reply-rejected' },
    })
    expect(calls).toHaveLength(5)

    const read = ['gbp', 'reviews', 'attempt', 'hotel', '--attempt', lookup.attemptId,
      '--review', lookup.reviewName, '--digest', lookup.commentDigest, '--stored-only', '--format', 'json']
    expect(JSON.parse((await invokeCli(read)).stdout)).toEqual(saved)
    const url = new URL(calls[5]!.url)
    expect(url.pathname).toBe('/engine/api/v1/projects/hotel/gbp/reviews/attempt')
    expect(Object.fromEntries(url.searchParams)).toEqual(lookup)
    const mismatch = await invokeCli(read)
    expect(mismatch.stdout).toBe('')
    expect(JSON.parse(mismatch.stderr).error.code).toBe('UNKNOWN_OUTCOME')
    expect(calls.slice(5).map(call => call.method)).toEqual(['GET', 'GET'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('GBP attempt recovery CLI routing', () => {
  it('uses the stored attempt GET without requesting a create JSON file', async () => {
    const get = vi
      .spyOn(ApiClient.prototype, 'getGbpLocalPostAttempt')
      .mockResolvedValue({
        attemptId: '00000000-0000-4000-8000-000000000001',
        packageId: 'a'.repeat(64),
        status: 'uncertain',
        post: null,
      })
    const create = vi.spyOn(ApiClient.prototype, 'createGbpLocalPost')
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await gbpLocalPosts('one', 'attempt', {
      attempt: '00000000-0000-4000-8000-000000000001',
      package: 'a'.repeat(64),
    })
    expect(get).toHaveBeenCalledWith(
      'one',
      '00000000-0000-4000-8000-000000000001',
      'a'.repeat(64),
    )
    expect(create).not.toHaveBeenCalled()
    expect(JSON.parse(log.mock.calls[0]![0] as string).status).toBe('uncertain')
  })
  it('refuses missing bindings and unknown actions without provider access', async () => {
    await expect(gbpLocalPosts('one', 'attempt', {})).rejects.toThrow(
      '--attempt',
    )
    await expect(gbpLocalPosts('one', 'typo', {})).rejects.toThrow('Unknown')
  })
})
