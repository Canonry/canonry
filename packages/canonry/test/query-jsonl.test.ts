import { mockApiClient } from './helpers/mock-api-client.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'

const mockListQueries = vi.fn()
const mockAppendQueries = vi.fn()
const mockDeleteQueries = vi.fn()
const mockGenerateQueries = vi.fn()
const mockPutQueries = vi.fn()

mockApiClient(() => ({
  listQueries: mockListQueries,
  appendQueries: mockAppendQueries,
  deleteQueries: mockDeleteQueries,
  generateQueries: mockGenerateQueries,
  putQueries: mockPutQueries,
}))

const { listQueries, addQueries, removeQueries, generateQueries, importQueries, replaceQueries } = await import('../src/commands/query.js')

const sampleQueries = [
  { id: 'q1', query: 'best running shoes', createdAt: '2026-04-01T00:00:00.000Z', queryClass: 'non-brand' },
  { id: 'q2', query: 'demo shoes review', createdAt: '2026-04-02T00:00:00.000Z', queryClass: 'branded' },
  { id: 'q3', query: 'marathon training plan', createdAt: '2026-04-03T00:00:00.000Z', queryClass: null },
]

describe('listQueries jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('format=jsonl emits one self-contained query per line — no envelope to unwrap', async () => {
    mockListQueries.mockResolvedValue(sampleQueries)
    const lines = await captureJsonl(() => listQueries('demo', 'jsonl'))
    expect(lines).toHaveLength(3)
    // Each line parses on its own.
    const records = lines.map(l => JSON.parse(l))
    expect(records.every(r => r.project === 'demo')).toBe(true)
    expect(records.map(r => r.id)).toEqual(['q1', 'q2', 'q3'])
    expect(records[0]).toEqual({
      project: 'demo',
      id: 'q1',
      query: 'best running shoes',
      createdAt: '2026-04-01T00:00:00.000Z',
      queryClass: 'non-brand',
    })
    // A missing class stays null on the wire; the dash is human output only.
    expect(records.map(r => r.queryClass)).toEqual(['non-brand', 'branded', null])
  })

  it('format=jsonl writes nothing for an empty query set', async () => {
    mockListQueries.mockResolvedValue([])
    const lines = await captureJsonl(() => listQueries('demo', 'jsonl'))
    expect(lines).toHaveLength(0)
  })

  it('format=json is unchanged — prints the full array envelope exactly as before', async () => {
    mockListQueries.mockResolvedValue(sampleQueries)
    const output = await captureLog(() => listQueries('demo', 'json'))
    expect(JSON.parse(output)).toEqual(sampleQueries)
  })
})

describe('listQueries human output', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  async function humanLines(): Promise<string[]> {
    const output = await captureLog(() => listQueries('demo'))
    return output.split('\n')
  }

  it('shows the server class of every query in a CLASS column, with a dash where there is none', async () => {
    mockListQueries.mockResolvedValue(sampleQueries)
    expect(await humanLines()).toEqual([
      'Queries for "demo" (3):',
      '',
      '  CLASS      QUERY',
      '  non-brand  best running shoes',
      '  branded    demo shoes review',
      '  -          marathon training plan',
      '',
      '  - = no class: the project has no usable brand name, or its measurement plan holds no single class for that query (`canonry query workspace <project>` shows the class per Property).',
    ])
  })

  it('omits the dash note when every query has a class', async () => {
    mockListQueries.mockResolvedValue(sampleQueries.slice(0, 2))
    expect(await humanLines()).toEqual([
      'Queries for "demo" (2):',
      '',
      '  CLASS      QUERY',
      '  non-brand  best running shoes',
      '  branded    demo shoes review',
    ])
  })

  it('says the class was not reported, not that none exists, for a server older than the field', async () => {
    // Rows as a server without queryClass sends them. No class is known, so
    // none is shown, and the dash is not explained as "no single class".
    mockListQueries.mockResolvedValue([
      { id: 'q1', query: 'best running shoes', createdAt: '2026-04-01T00:00:00.000Z' },
      { id: 'q2', query: 'demo shoes review', createdAt: '2026-04-02T00:00:00.000Z' },
    ])
    expect(await humanLines()).toEqual([
      'Queries for "demo" (2):',
      '',
      '  CLASS      QUERY',
      '  -          best running shoes',
      '  -          demo shoes review',
      '',
      '  - = class not reported: this server version does not send a query class. Upgrade the server to see it.',
    ])
  })
})

describe('query mutations — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('addQueries', () => {
    // The basket before the add holds one query.
    beforeEach(() => {
      mockListQueries.mockResolvedValue([
        { id: 'q0', query: 'already tracked', createdAt: '2026-04-01T00:00:00.000Z', queryClass: 'non-brand' },
      ])
    })
    // The API answers an append with the project's whole query list, classed.
    beforeEach(() => {
      mockAppendQueries.mockResolvedValue([
        { id: 'q0', query: 'already tracked', createdAt: '2026-04-01T00:00:00.000Z', queryClass: 'non-brand' },
        { id: 'q1', query: 'best crm', createdAt: '2026-04-02T00:00:00.000Z', queryClass: 'non-brand' },
        { id: 'q2', query: 'demo crm pricing', createdAt: '2026-04-02T00:00:00.000Z', queryClass: 'branded' },
        { id: 'q3', query: 'unclassed', createdAt: '2026-04-02T00:00:00.000Z', queryClass: null },
      ])
    })

    it('emits the same document for JSON and JSONL', async () => {
      const jsonOut = await captureLog(() => addQueries('demo', ['best crm'], 'json'))
      const jsonlOut = await captureLog(() => addQueries('demo', ['best crm'], 'jsonl'))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toEqual({
        project: 'demo',
        queries: ['best crm'],
        addedCount: 1,
        queryClasses: [{ query: 'best crm', queryClass: 'non-brand' }],
      })
    })

    it('format=json reports the server class of each requested query, in request order', async () => {
      const out = await captureLog(() => addQueries('demo', ['demo crm pricing', 'best crm', 'unclassed'], 'json'))
      expect(JSON.parse(out)).toEqual({
        project: 'demo',
        queries: ['demo crm pricing', 'best crm', 'unclassed'],
        addedCount: 3,
        queryClasses: [
          { query: 'demo crm pricing', queryClass: 'branded' },
          { query: 'best crm', queryClass: 'non-brand' },
          { query: 'unclassed', queryClass: null },
        ],
      })
    })

    it('no format → the count line, then one class line per query', async () => {
      const out = await captureLog(() => addQueries('demo', ['demo crm pricing', 'best crm'], undefined))
      expect(out).toBe([
        'Added 2 queries to "demo".',
        '  branded    demo crm pricing',
        '  non-brand  best crm',
      ].join('\n'))
      expect(() => JSON.parse(out)).toThrow()
    })

    it('does not count a query the basket already held in the same spelling', async () => {
      const json = await captureLog(() => addQueries('demo', ['already tracked', 'best crm'], 'json'))
      expect(JSON.parse(json)).toMatchObject({ addedCount: 1 })
      const out = await captureLog(() => addQueries('demo', ['already tracked', 'best crm'], undefined))
      expect(out).toBe([
        'Added 1 query to "demo".',
        '  non-brand  already tracked  (already tracked)',
        '  non-brand  best crm',
      ].join('\n'))
    })

    it('no format → a dash and its meaning where the server reported no class', async () => {
      const out = await captureLog(() => addQueries('demo', ['unclassed'], undefined))
      expect(out).toBe([
        'Added 1 query to "demo".',
        '  -          unclassed',
        '  - = no class: the project has no usable brand name, or its measurement plan holds no single class for that query (`canonry query workspace <project>` shows the class per Property).',
      ].join('\n'))
    })

    describe('against a server older than queryClass', () => {
      // An append answered with rows that carry no class at all.
      beforeEach(() => {
        mockAppendQueries.mockResolvedValue([
          { id: 'q1', query: 'best crm', createdAt: '2026-04-02T00:00:00.000Z' },
        ])
      })

      it('format=json leaves queryClass off the entry, since null would say no single class exists', async () => {
        const out = await captureLog(() => addQueries('demo', ['best crm'], 'json'))
        expect(JSON.parse(out)).toEqual({
          project: 'demo',
          queries: ['best crm'],
          addedCount: 1,
          queryClasses: [{ query: 'best crm' }],
        })
      })

      it('no format → a dash explained as not reported', async () => {
        const out = await captureLog(() => addQueries('demo', ['best crm'], undefined))
        expect(out).toBe([
          'Added 1 query to "demo".',
          '  -          best crm',
          '  - = class not reported: this server version does not send a query class. Upgrade the server to see it.',
        ].join('\n'))
      })
    })
  })

  describe('removeQueries', () => {
    beforeEach(() => {
      mockListQueries.mockResolvedValue([{ query: 'best crm' }, { query: 'keep me' }])
      mockDeleteQueries.mockResolvedValue(undefined)
    })

    it('emits the same document for JSON and JSONL', async () => {
      const jsonOut = await captureLog(() => removeQueries('demo', ['best crm'], 'json'))
      const jsonlOut = await captureLog(() => removeQueries('demo', ['best crm'], 'jsonl'))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toMatchObject({ project: 'demo', removedQueries: ['best crm'], removedCount: 1 })
    })

    it('no format → the human line, then each stored spelling removed', async () => {
      const out = await captureLog(() => removeQueries('demo', ['best crm'], undefined))
      expect(out).toBe('Removed 1 query from "demo".\n  best crm')
    })
  })

  describe('generateQueries', () => {
    beforeEach(() => {
      mockGenerateQueries.mockResolvedValue({ provider: 'openai', queries: ['q1', 'q2'] })
      mockAppendQueries.mockResolvedValue(undefined)
    })

    it('emits the same document for JSON and JSONL', async () => {
      const jsonOut = await captureLog(() => generateQueries('demo', 'openai', { format: 'json' }))
      const jsonlOut = await captureLog(() => generateQueries('demo', 'openai', { format: 'jsonl' }))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toMatchObject({
        project: 'demo',
        provider: 'openai',
        queries: ['q1', 'q2'],
        generatedCount: 2,
        saved: false,
      })
      expect(jsonlOut).not.toMatch(/Generated/)
    })

    it('no format → human prose unchanged', async () => {
      const out = await captureLog(() => generateQueries('demo', 'openai', {}))
      expect(out).toContain('Generated 2 queries using openai:')
      expect(out).toContain('  q1')
    })

    it('a save counts only the queries the basket did not hold', async () => {
      mockGenerateQueries.mockResolvedValue({ provider: 'openai', queries: ['Q1', 'q2', 'Q2'] })
      mockListQueries.mockResolvedValue([{ id: 'q0', query: 'q1', createdAt: '2026-04-01T00:00:00.000Z' }])
      const out = await captureLog(() => generateQueries('demo', 'openai', { save: true, format: 'json' }))
      expect(JSON.parse(out)).toMatchObject({ queries: ['Q1', 'q2', 'Q2'], generatedCount: 3, saved: true, savedCount: 1 })
      expect(mockAppendQueries).toHaveBeenCalledWith('demo', ['Q1', 'q2', 'Q2'])
      expect(await captureLog(() => generateQueries('demo', 'openai', { save: true }))).toContain('Saved 1 query to "demo".')
    })
  })

  describe('importQueries', () => {
    let directory: string
    beforeEach(() => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-query-import-'))
      mockAppendQueries.mockResolvedValue([])
      mockListQueries.mockResolvedValue([{ id: 'q0', query: 'Already Tracked', createdAt: '2026-04-01T00:00:00.000Z' }])
    })
    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }))

    // The server skips a query it already tracks in any spelling and one
    // listed twice, so none of those counts as imported.
    it('counts only the queries the basket did not hold', async () => {
      const file = path.join(directory, 'queries.txt')
      fs.writeFileSync(file, ['already tracked', '# comment', 'new query', 'New Query', ''].join('\n'), 'utf-8')
      const out = await captureLog(() => importQueries('demo', file, 'json'))
      expect(JSON.parse(out)).toEqual({ project: 'demo', filePath: file, queries: ['already tracked', 'new query', 'New Query'], importedCount: 1 })
      expect(mockAppendQueries).toHaveBeenCalledWith('demo', ['already tracked', 'new query', 'New Query'])
      expect(await captureLog(() => importQueries('demo', file, undefined))).toBe('Imported 1 query to "demo".')
    })
  })

  describe('replaceQueries', () => {
    beforeEach(() => {
      mockPutQueries.mockResolvedValue([])
    })

    // The replace stores each query once, trimmed, and drops a blank one.
    it('counts each query once, as the replace stores it', async () => {
      const queries = ['root canal', 'Root Canal', ' implants ', '   ']
      const out = await captureLog(() => replaceQueries('demo', queries, { format: 'json' }))
      expect(JSON.parse(out)).toEqual({ project: 'demo', queries, replacedCount: 2 })
      expect(await captureLog(() => replaceQueries('demo', queries, {}))).toBe('Set 2 queries for "demo".')
    })
  })
})
