import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { invokeCliRead, prepareCliReadFixture } from './cli-read-fixture.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

const postsPath = '/prefix/api/v1/projects/press/wordpress/posts'
const draft = {
  env: 'staging', id: 17, title: 'Field notes', slug: 'field-notes', status: 'draft',
  revision: 'e'.repeat(64), modifiedAt: '2026-12-07T15:02:00Z', link: 'https://stage.example.test/?p=17',
  reference: 'note-1', content: '<p>Notes</p>', excerpt: 'Notes', categories: [2, 7],
  tags: [1, 4], author: 3, featuredMedia: 8,
}

describe('wordpress blog post CLI transport', () => {
  beforeEach(prepareCliReadFixture)

  it('sends the file contents and all repeated term IDs to staging and preserves the adoption receipt', async () => {
    const file = path.join(process.env.CANONRY_CONFIG_DIR!, 'post.html')
    fs.writeFileSync(file, draft.content)
    const requests: Request[] = []
    const receipt = { ...draft, adopted: true }
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init))
      return Response.json(receipt)
    })
    const result = await invokeCli(['wordpress', 'create-post', 'press', '--staging', '--reference', 'note-1',
      '--title', 'Field notes', '--slug', 'field-notes', '--category', '2', '--tag', '1', '--tag', '4',
      '--category', '7', '--author', '3', '--featured-media', '8', '--excerpt', 'Notes', '--content-file', file, '--format', 'json'])
    expect(result.stderr).toBe('')
    expect(parseJsonOutput(result.stdout)).toEqual(receipt)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.method).toBe('POST')
    expect(new URL(requests[0]!.url).pathname).toBe(postsPath)
    expect(await requests[0]!.json()).toEqual({
      env: 'staging', reference: 'note-1', title: 'Field notes', slug: 'field-notes', content: '<p>Notes</p>',
      categories: [2, 7], tags: [1, 4], author: 3, featuredMedia: 8, excerpt: 'Notes',
    })
  })

  it('forwards the review revision and explicit media removal without replacing omitted fields', async () => {
    const requests: Request[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Request(input, init))
      return Response.json({ ...draft, featuredMedia: 0 })
    })
    const result = await invokeCli(['wordpress', 'update-post', 'press', '17', '--staging',
      '--expected-revision', draft.revision, '--featured-media', '0', '--format', 'jsonl'])
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual({ ...draft, featuredMedia: 0 })
    expect(requests).toHaveLength(1)
    expect(requests[0]!.method).toBe('PATCH')
    expect(new URL(requests[0]!.url).pathname).toBe(postsPath + '/17')
    expect(await requests[0]!.json()).toEqual({ env: 'staging', expectedRevision: draft.revision, featuredMedia: 0 })
  })

  it('keeps reference, cursor and environment together on the next page', async () => {
    const page = { env: 'staging', posts: [], nextCursor: null }
    const result = await invokeCliRead(['wordpress', 'posts', 'press', '--reference', 'a & b', '--cursor', '2',
      '--status', 'draft', '--staging', '--format', 'json'], page, {
      pathname: postsPath, query: { env: 'staging', status: 'draft', reference: 'a & b', cursor: '2' },
    })
    expect(parseJsonOutput(result.stdout)).toEqual(page)
  })

  it.each([
    ['create-post', 'press', '--title', 'T', '--slug', 't', '--reference', 'x', '--no-reference'],
    ['update-post', 'press', '17', '--title', 'T'],
    ['post', 'press', '17junk'],
  ])('rejects unsafe arguments before HTTP for %s', async (...args) => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const result = await invokeCli(['wordpress', ...args, '--format', 'json'])
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(parseJsonOutput(result.stderr)).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect(fetch).not.toHaveBeenCalled()
  })
})
