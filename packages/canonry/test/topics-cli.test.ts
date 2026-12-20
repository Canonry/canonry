import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects, queries, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import type { QueryTopicListDto, VisibilityStatsDto } from '@canonry/canonry-contracts'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import { invokeCli } from './cli-test-utils.js'

// `canonry topics` and `canonry visibility-stats --by topic` against a real
// server: the JSON is the API's, usage errors exit 1, and nothing prompts.

const QUERIES = ['teeth whitening cost', 'emergency dentist', 'Harbor Dental reviews', 'dental implants price']

describe('topics CLI', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let origTelemetryDisabled: string | undefined
  let client: ApiClient
  let db: DatabaseClient
  let close: () => Promise<void>

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `canonry-topics-cli-${crypto.randomUUID()}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    origConfigDir = process.env.CANONRY_CONFIG_DIR
    origTelemetryDisabled = process.env.CANONRY_TELEMETRY_DISABLED
    process.env.CANONRY_CONFIG_DIR = tmpDir
    process.env.CANONRY_TELEMETRY_DISABLED = '1'

    const dbPath = path.join(tmpDir, 'data.db')
    const configPath = path.join(tmpDir, 'config.yaml')
    db = createTestDatabase(dbPath)
    const apiKeyPlain = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name: 'test',
      keyHash: crypto.createHash('sha256').update(apiKeyPlain).digest('hex'),
      keyPrefix: apiKeyPlain.slice(0, 8),
      createdAt: new Date().toISOString(),
    }).run()
    const config = { apiUrl: 'http://localhost:0', database: dbPath, apiKey: apiKeyPlain, providers: {} }
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

    const app = await createServer({ config: config as Parameters<typeof createServer>[0]['config'], db, logger: false })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const addr = app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    config.apiUrl = `http://127.0.0.1:${port}`
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')
    close = () => app.close()
    client = new ApiClient(config.apiUrl, apiKeyPlain)
    await client.putProject('harbor', { displayName: 'Harbor Dental', canonicalDomain: 'harbor-dental.example', country: 'US', language: 'en' })
    await client.appendQueries('harbor', QUERIES)
  })

  afterEach(async () => {
    await close()
    if (origConfigDir === undefined) delete process.env.CANONRY_CONFIG_DIR
    else process.env.CANONRY_CONFIG_DIR = origConfigDir
    if (origTelemetryDisabled === undefined) delete process.env.CANONRY_TELEMETRY_DISABLED
    else process.env.CANONRY_TELEMETRY_DISABLED = origTelemetryDisabled
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function seedRun(answers: Array<{ query: string; provider: string; cited: boolean; mentioned: boolean | null }>): void {
    const projectId = db.select({ id: projects.id }).from(projects).where(eq(projects.name, 'harbor')).get()!.id
    const ids = new Map(db.select({ id: queries.id, query: queries.query }).from(queries).where(eq(queries.projectId, projectId)).all().map(row => [row.query, row.id]))
    const runId = crypto.randomUUID()
    const at = '2026-06-01T10:00:00.000Z'
    db.insert(runs).values({ id: runId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: at, finishedAt: at }).run()
    for (const answer of answers) {
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(), runId, queryId: ids.get(answer.query)!, queryText: answer.query, provider: answer.provider,
        citationState: answer.cited ? 'cited' : 'not-cited', answerMentioned: answer.mentioned, createdAt: at,
      }).run()
    }
  }

  it('creates, assigns, renames, describes, unassigns and deletes topics, each with the API\'s JSON', async () => {
    const created = await invokeCli(['topics', 'create', 'harbor', 'Cosmetic', '--description', 'Smiles', '--format', 'json'])
    expect(created.exitCode).toBeUndefined()
    expect(JSON.parse(created.stdout)).toMatchObject({ name: 'Cosmetic', description: 'Smiles', queries: [] })

    const text = await invokeCli(['topics', 'create', 'harbor', 'Urgent'])
    expect(text.exitCode).toBeUndefined()
    expect(text.stdout).toContain('Created topic "Urgent"')

    const assigned = await invokeCli(['topics', 'assign', 'harbor', 'cosmetic', 'TEETH WHITENING COST', 'dental implants price', '--format', 'json'])
    expect(assigned.exitCode).toBeUndefined()
    expect(JSON.parse(assigned.stdout)).toMatchObject({ topic: { name: 'Cosmetic' }, changed: [{ query: 'teeth whitening cost', from: null }, { query: 'dental implants price', from: null }], unchanged: [] })

    const moved = await invokeCli(['topics', 'assign', 'harbor', 'Urgent', 'dental implants price', 'emergency dentist'])
    expect(moved.stdout).toContain('2 queries moved to Urgent; 0 already there.')
    expect(moved.stdout).toContain('dental implants price  (was Cosmetic)')

    expect((await invokeCli(['topics', 'rename', 'harbor', 'Cosmetic', 'Cosmetic dentistry'])).exitCode).toBeUndefined()
    expect((await invokeCli(['topics', 'update', 'harbor', 'Cosmetic dentistry', '--description', '', '--sort-order', '3'])).exitCode).toBeUndefined()

    const listJson = await invokeCli(['topics', 'list', 'harbor', '--format', 'json'])
    const list = JSON.parse(listJson.stdout) as QueryTopicListDto
    expect(list).toEqual(await client.listQueryTopics('harbor'))
    expect(list.topics.map(topic => [topic.name, topic.description, topic.queries])).toEqual([
      ['Urgent', null, ['dental implants price', 'emergency dentist']],
      ['Cosmetic dentistry', null, ['teeth whitening cost']],
    ])
    expect(list.unassigned).toEqual(['Harbor Dental reviews'])

    const listText = await invokeCli(['topics', 'list', 'harbor'])
    expect(listText.stdout).toContain('Urgent  (2 queries)')
    expect(listText.stdout).toContain('Unassigned  (1 query)')

    const writes: string[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      writes.push(String(chunk))
      return true
    })
    try {
      expect((await invokeCli(['topics', 'list', 'harbor', '--format', 'jsonl'])).exitCode).toBeUndefined()
    } finally {
      spy.mockRestore()
    }
    const records = writes.join('').trim().split('\n').map(line => JSON.parse(line) as { project: string; name: string; queries: string[] })
    expect(records.map(record => [record.project, record.name, record.queries.length])).toEqual([
      ['harbor', 'Urgent', 2], ['harbor', 'Cosmetic dentistry', 1], ['harbor', 'Unassigned', 1],
    ])

    const unassigned = await invokeCli(['topics', 'unassign', 'harbor', 'emergency dentist', '--format', 'json'])
    expect(JSON.parse(unassigned.stdout)).toMatchObject({ topic: null, changed: [{ query: 'emergency dentist', from: { name: 'Urgent' } }] })

    const deleted = await invokeCli(['topics', 'delete', 'harbor', 'urgent'])
    expect(deleted.exitCode).toBeUndefined()
    expect(deleted.stdout).toContain('Deleted topic "Urgent" from "harbor". 1 query returned to Unassigned; no answers were touched.')
    expect((await client.listQueryTopics('harbor')).topics.map(topic => topic.name)).toEqual(['Cosmetic dentistry'])
  })

  it('exits 1 on usage errors and on refused writes, with a JSON error in machine formats', async () => {
    expect((await invokeCli(['topics', 'assign', 'harbor', 'Cosmetic'])).exitCode).toBe(1)
    expect((await invokeCli(['topics', 'unassign', 'harbor'])).exitCode).toBe(1)
    expect((await invokeCli(['topics', 'update', 'harbor', 'Cosmetic'])).exitCode).toBe(1)
    expect((await invokeCli(['topics', 'rename', 'harbor', 'Cosmetic'])).exitCode).toBe(1)
    expect((await invokeCli(['topics', 'bogus', 'harbor'])).exitCode).toBe(1)

    await invokeCli(['topics', 'create', 'harbor', 'Cosmetic'])
    const duplicate = await invokeCli(['topics', 'create', 'harbor', 'cosmetic', '--format', 'json'])
    expect(duplicate.exitCode).toBe(1)
    expect(JSON.parse(duplicate.stderr)).toMatchObject({ error: { code: 'ALREADY_EXISTS' } })
    const untracked = await invokeCli(['topics', 'assign', 'harbor', 'Cosmetic', 'root canal', '--format', 'json'])
    expect(untracked.exitCode).toBe(1)
    expect(JSON.parse(untracked.stderr)).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { untrackedQueries: ['root canal'] } } })
  })

  it('visibility-stats --by topic prints one class with its rows, and its JSON is the API response', async () => {
    await client.createQueryTopic('harbor', { name: 'Cosmetic' })
    await client.setQueryTopicAssignments('harbor', 'Cosmetic', ['teeth whitening cost', 'Harbor Dental reviews'])
    seedRun([
      { query: 'teeth whitening cost', provider: 'openai', cited: true, mentioned: true },
      { query: 'teeth whitening cost', provider: 'gemini', cited: false, mentioned: null },
      { query: 'Harbor Dental reviews', provider: 'openai', cited: true, mentioned: true },
      { query: 'emergency dentist', provider: 'openai', cited: false, mentioned: false },
    ])

    const json = await invokeCli(['visibility-stats', 'harbor', '--by', 'topic', '--format', 'json'])
    expect(json.exitCode).toBeUndefined()
    const body = JSON.parse(json.stdout) as VisibilityStatsDto
    expect(body).toEqual(await client.getVisibilityStats('harbor', { groupBy: 'topic' }))
    expect(body.byTopic!.queryClass).toBe('non-brand')
    expect(body.byTopic!.rows.map(row => [row.name, row.queryCount, row.otherClassQueryCount, row.total, row.checked, row.mentioned, row.cited])).toEqual([
      ['Cosmetic', 1, 1, 2, 1, 1, 1],
      ['Unassigned', 2, 0, 1, 1, 0, 0],
    ])

    const text = await invokeCli(['visibility-stats', 'harbor', '--by', 'topic'])
    expect(text.exitCode).toBeUndefined()
    expect(text.stdout).toContain('By topic (non-brand queries · current membership')
    expect(text.stdout).toContain('1 branded query left out on purpose; re-run with --query-class branded for those')
    expect(text.stdout).toMatch(/Cosmetic\s+1\s+2\s+1\/2\s+50\.0%\s+1\/1\s+100%/)
    // A not-checked answer is in neither side of the mention rate: no checked answer, no rate.
    expect(text.stdout).toMatch(/ {2}gemini\s+1\s+0\/1\s+0%\s+0\/0\s+—/)

    const branded = JSON.parse((await invokeCli(['visibility-stats', 'harbor', '--by', 'topic', '--query-class', 'branded', '--format', 'json'])).stdout) as VisibilityStatsDto
    expect(branded.byTopic!.queryClass).toBe('branded')
    expect(branded.byTopic!.rows[0]).toMatchObject({ name: 'Cosmetic', queryCount: 1, otherClassQueryCount: 1, total: 1, mentioned: 1 })

    const filtered = JSON.parse((await invokeCli(['visibility-stats', 'harbor', '--topic', 'cosmetic', '--format', 'json'])).stdout) as VisibilityStatsDto
    expect(filtered.topic).toMatchObject({ name: 'Cosmetic', membership: 'current' })
    expect(filtered.queries.map(query => query.query).sort()).toEqual(['Harbor Dental reviews', 'teeth whitening cost'])

    expect((await invokeCli(['visibility-stats', 'harbor', '--by', 'topic', '--by-provider'])).exitCode).toBe(1)
    expect((await invokeCli(['visibility-stats', 'harbor', '--by', 'week'])).exitCode).toBe(1)
    // The older flag still means --by provider.
    const byProvider = JSON.parse((await invokeCli(['visibility-stats', 'harbor', '--by-provider', '--format', 'json'])).stdout) as VisibilityStatsDto
    expect(byProvider.groupBy).toBe('provider')
  })

  it('apply --dry-run lists topic changes without writing them', async () => {
    const file = path.join(tmpDir, 'harbor.yaml')
    fs.writeFileSync(file, [
      'apiVersion: canonry/v1',
      'kind: Project',
      'metadata:',
      '  name: harbor',
      'spec:',
      '  displayName: Harbor Dental',
      '  canonicalDomain: harbor-dental.example',
      '  country: US',
      '  language: en',
      '  topics:',
      '    - name: Urgent',
      '      queries: [emergency dentist]',
      '',
    ].join('\n'))
    const result = await invokeCli(['apply', file, '--dry-run'])
    expect(result.exitCode).toBeUndefined()
    expect(result.stdout).toContain('  + topic: Urgent')
    expect(result.stdout).toContain('  ~ query topic: emergency dentist: Unassigned -> Urgent')
    expect(result.stdout).toContain('  topics: +1 -0, 1 query moved')
    expect((await client.listQueryTopics('harbor')).topics).toEqual([])
  })
})
