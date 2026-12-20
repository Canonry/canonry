import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'
import type { CompetitorDto } from '@canonry/canonry-contracts'

const mockListCompetitors = vi.fn()
const mockAppendCompetitors = vi.fn()
const mockDeleteCompetitors = vi.fn()

mockApiClient(() => ({
  listCompetitors: mockListCompetitors,
  appendCompetitors: mockAppendCompetitors,
  deleteCompetitors: mockDeleteCompetitors,
}))

const { listCompetitors, addCompetitors, removeCompetitors } = await import('../src/commands/competitor.js')

// The stored shape: `aliases` is always present, often empty.
const comps: CompetitorDto[] = [
  { id: 'c1', domain: 'rival-one.com', aliases: ['Rival One', 'R1 Supply'], createdAt: '2026-04-01T00:00:00.000Z' },
  { id: 'c2', domain: 'rival-two.com', aliases: [], createdAt: '2026-04-02T00:00:00.000Z' },
  { id: 'c3', domain: 'rival-three.com', aliases: [], createdAt: '2026-04-03T00:00:00.000Z' },
]

describe('listCompetitors jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('format=jsonl emits one self-contained competitor per line — no envelope to unwrap', async () => {
    mockListCompetitors.mockResolvedValue(comps)
    const lines = await captureJsonl(() => listCompetitors('demo', 'jsonl'))
    expect(lines).toHaveLength(comps.length)
    // Each line parses on its own.
    const records = lines.map(l => JSON.parse(l))
    expect(records.map(r => r.domain)).toEqual([
      'rival-one.com',
      'rival-two.com',
      'rival-three.com',
    ])
    expect(records.every(r => r.project === 'demo')).toBe(true)
    expect(records[0]).toEqual({
      project: 'demo',
      id: 'c1',
      domain: 'rival-one.com',
      aliases: ['Rival One', 'R1 Supply'],
      createdAt: '2026-04-01T00:00:00.000Z',
    })
    expect(records.map(r => r.aliases)).toEqual([['Rival One', 'R1 Supply'], [], []])
  })

  it('format=jsonl on an empty collection writes nothing', async () => {
    mockListCompetitors.mockResolvedValue([])
    const lines = await captureJsonl(() => listCompetitors('demo', 'jsonl'))
    expect(lines).toHaveLength(0)
  })

  it('format=json is unchanged — prints the full envelope exactly as before', async () => {
    mockListCompetitors.mockResolvedValue(comps)
    const output = await captureLog(() => listCompetitors('demo', 'json'))
    const printed = JSON.parse(output) as CompetitorDto[]
    expect(printed).toEqual(comps)
    expect(printed.map(c => c.aliases)).toEqual([['Rival One', 'R1 Supply'], [], []])
  })
})

function comp(domain: string): CompetitorDto {
  return { id: `id-${domain}`, domain, aliases: [], createdAt: '2026-04-01T00:00:00.000Z' }
}

describe('competitor mutations — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('addCompetitors', () => {
    beforeEach(() => {
      mockListCompetitors.mockResolvedValue([comp('existing.com')])
      mockAppendCompetitors.mockResolvedValue([comp('existing.com'), comp('rival.com')])
    })

    it('emits the same document for JSON and JSONL', async () => {
      const jsonOut = await captureLog(() => addCompetitors('demo', ['rival.com'], 'json'))
      const jsonlOut = await captureLog(() => addCompetitors('demo', ['rival.com'], 'jsonl'))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toMatchObject({ project: 'demo', addedDomains: ['rival.com'], addedCount: 1 })
    })

    it('no format → human line unchanged', async () => {
      const out = await captureLog(() => addCompetitors('demo', ['rival.com'], undefined))
      expect(out).toBe('Added 1 competitor(s) to "demo".')
    })
  })

  describe('removeCompetitors', () => {
    beforeEach(() => {
      mockListCompetitors.mockResolvedValue([comp('rival.com'), comp('keep.com')])
      mockDeleteCompetitors.mockResolvedValue([comp('keep.com')])
    })

    it('emits the same document for JSON and JSONL', async () => {
      const jsonOut = await captureLog(() => removeCompetitors('demo', ['rival.com'], 'json'))
      const jsonlOut = await captureLog(() => removeCompetitors('demo', ['rival.com'], 'jsonl'))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toMatchObject({ project: 'demo', removedDomains: ['rival.com'], removedCount: 1 })
    })

    it('no format → human line unchanged', async () => {
      const out = await captureLog(() => removeCompetitors('demo', ['rival.com'], undefined))
      expect(out).toBe('Removed 1 competitor(s) from "demo".')
    })
  })
})
