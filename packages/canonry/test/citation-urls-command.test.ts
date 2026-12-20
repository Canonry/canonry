import { describe, expect, it, vi } from 'vitest'
import crypto from 'node:crypto'
import { queries, querySnapshots, runs } from '@canonry/canonry-db'
import { startServer } from './helpers/cli-server.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

describe('canonry citations urls', () => {

  startServer(async ({ client, db }) => {
    const project = await client.putProject('test-proj', { displayName: 'Acme Tank', canonicalDomain: 'acme.example', country: 'US', language: 'en' })

    const queryId = crypto.randomUUID()
    db.insert(queries).values({ id: queryId, projectId: project.id, query: 'are acme tanks see through', createdAt: '2026-10-01T00:00:00.000Z' }).run()
    const seedRun = (createdAt: string, citedUrls: string[]) => {
      const runId = crypto.randomUUID()
      db.insert(runs).values({ id: runId, projectId: project.id, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt, finishedAt: createdAt }).run()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(), runId, queryId, provider: 'gemini', citationState: 'not-cited', retrievalStatus: 'retrieved',
        citedDomains: [], citedUrls, captureStatus: 'complete', answerMentioned: true, answerText: 'Acme Tank is opaque.', createdAt,
      }).run()
    }
    seedRun('2026-10-01T00:00:00.000Z', ['https://www.reddit.com/r/womensfashion/comments/old1/a/'])
    seedRun('2026-11-01T00:00:00.000Z', [
      'https://www.reddit.com/r/womensfashion/comments/old1/a/',
      'https://www.reddit.com/r/deinfluencing/comments/new1/b/?utm_source=openai',
      'https://news.example/review',
    ])
  }, { publicUrl: 'https://canonry.test', persistConfig: true })

  it('lists cited threads and keeps only new ones with --new-in-latest', async () => {
    const all = await invokeCli(['citations', 'urls', 'test-proj', '--category', 'forum', '--format', 'json'])
    expect(all.exitCode).toBeUndefined()
    const body = parseJsonOutput(all.stdout) as { urls: Array<{ url: string; answers: number; newInLatest: boolean }> }
    expect(body.urls.map((url) => [url.url, url.answers, url.newInLatest])).toEqual([
      ['https://reddit.com/r/womensfashion/comments/old1', 2, false],
      ['https://reddit.com/r/deinfluencing/comments/new1', 1, true],
    ])

    // jsonl writes through process.stdout.write, not console.log.
    let written = ''
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      written += String(chunk)
      return true
    })
    try {
      await invokeCli(['citations', 'urls', 'test-proj', '--category', 'forum', '--new-in-latest', '--format', 'jsonl'])
    } finally {
      spy.mockRestore()
    }
    const lines = written.split('\n').filter((line) => line.startsWith('{"project"')).map((line) => JSON.parse(line) as { project: string; url: string })
    expect(lines).toEqual([expect.objectContaining({ project: 'test-proj', url: 'https://reddit.com/r/deinfluencing/comments/new1' })])

    const text = await invokeCli(['citations', 'urls', 'test-proj', '--domain', 'reddit.com', '--limit', '1'])
    expect(text.stdout).toMatch(/https:\/\/reddit\.com\/r\/womensfashion\/comments\/old1/)
    expect(text.stdout).toMatch(/Showing 1 of 2 pages\. Next page: --cursor \S+/)
  })

  it('reads one query with --query', async () => {
    const json = await invokeCli(['citations', 'urls', 'test-proj', '--query', 'Are Acme Tanks See Through', '--format', 'json'])
    expect(parseJsonOutput(json.stdout)).toMatchObject({ filters: { query: 'are acme tanks see through' }, answerTotal: 2, total: 3 })
    const text = await invokeCli(['citations', 'urls', 'test-proj', '--query', 'are acme tanks see through'])
    expect(text.stdout).toContain('Cited pages for "test-proj" (query "are acme tanks see through")')
    // A one-query read is often a single answer or a single sweep, so each count agrees with its noun.
    expect(text.stdout).toContain('2 sweeps in window all')
    expect(text.stdout).toContain('2 answers with captured pages')
    expect(text.stdout).toMatch(/\n {4}1 answer \(1 mention the brand\)/)
  })

  it('refuses an unknown category', async () => {
    const result = await invokeCli(['citations', 'urls', 'test-proj', '--category', 'forums'])
    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toMatch(/category/)
  })
})
