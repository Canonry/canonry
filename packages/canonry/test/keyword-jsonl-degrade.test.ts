import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, beforeEach, vi } from 'vitest'

const mockAppendKeywords = vi.fn()
const mockListKeywords = vi.fn()
const mockPutKeywords = vi.fn()
const mockGenerateKeywords = vi.fn()

vi.mock('../src/client.js', () => ({
  createApiClient: () => ({
    appendKeywords: mockAppendKeywords,
    listKeywords: mockListKeywords,
    putKeywords: mockPutKeywords,
    generateKeywords: mockGenerateKeywords,
  }),
}))

/** Capture console.log lines (the machine + human paths both use console.log). */
function captureLog(fn: () => Promise<void>): Promise<string> {
  const logs: string[] = []
  const origLog = console.log
  console.log = (...args: unknown[]) => logs.push(args.join(' '))
  return fn()
    .finally(() => {
      console.log = origLog
    })
    .then(() => logs.join('\n'))
}

const { addKeywords, replaceKeywords, generateKeywords, importKeywords } = await import('../src/commands/keyword.js')

describe('keyword mutations — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('addKeywords', () => {
    beforeEach(() => {
      mockListKeywords.mockResolvedValue([])
      mockAppendKeywords.mockResolvedValue(undefined)
    })

    it('format=jsonl emits parseable JSON equal to format=json', async () => {
      const jsonOut = await captureLog(() => addKeywords('demo', ['saas analytics'], 'json'))
      const jsonlOut = await captureLog(() => addKeywords('demo', ['saas analytics'], 'jsonl'))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toEqual(JSON.parse(jsonOut))
      expect(JSON.parse(jsonlOut)).toEqual({ project: 'demo', keywords: ['saas analytics'], addedCount: 1 })
    })

    it('no format → human line unchanged', async () => {
      const out = await captureLog(() => addKeywords('demo', ['saas analytics'], undefined))
      expect(out).toBe('Added 1 key phrase(s) to "demo".')
      expect(() => JSON.parse(out)).toThrow()
    })

    // The server skips a phrase it already tracks in any spelling, one listed
    // twice and a blank one, so none of those counts as added.
    it('counts only the phrases the basket did not hold', async () => {
      mockListKeywords.mockResolvedValue([{ id: 'k1', keyword: 'SaaS Analytics', createdAt: '2026-04-01T00:00:00.000Z' }])
      const keywords = ['saas analytics', 'crm tools', ' CRM tools ', '  ']
      const out = await captureLog(() => addKeywords('demo', keywords, 'json'))
      expect(JSON.parse(out)).toEqual({ project: 'demo', keywords, addedCount: 1 })
      expect(mockAppendKeywords).toHaveBeenCalledWith('demo', keywords)
    })
  })

  describe('replaceKeywords', () => {
    beforeEach(() => mockPutKeywords.mockResolvedValue(undefined))

    it('format=jsonl emits parseable JSON equal to format=json', async () => {
      const jsonOut = await captureLog(() => replaceKeywords('demo', ['a', 'b'], 'json'))
      const jsonlOut = await captureLog(() => replaceKeywords('demo', ['a', 'b'], 'jsonl'))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toEqual(JSON.parse(jsonOut))
      expect(JSON.parse(jsonlOut)).toEqual({ project: 'demo', keywords: ['a', 'b'], replacedCount: 2 })
    })

    // The replace stores each phrase once, trimmed, and drops a blank one.
    it('counts each phrase once, as the replace stores it', async () => {
      const keywords = ['crm tools', 'CRM Tools', ' saas analytics ', '   ']
      const out = await captureLog(() => replaceKeywords('demo', keywords, 'json'))
      expect(JSON.parse(out)).toEqual({ project: 'demo', keywords, replacedCount: 2 })
      expect(await captureLog(() => replaceKeywords('demo', keywords, undefined))).toBe('Set 2 key phrase(s) for "demo".')
    })

    it('no format → human line unchanged', async () => {
      const out = await captureLog(() => replaceKeywords('demo', ['a', 'b'], undefined))
      expect(out).toBe('Set 2 key phrase(s) for "demo".')
      expect(() => JSON.parse(out)).toThrow()
    })
  })

  describe('generateKeywords', () => {
    beforeEach(() => {
      mockGenerateKeywords.mockResolvedValue({ provider: 'openai', keywords: ['k1', 'k2'] })
      mockAppendKeywords.mockResolvedValue(undefined)
    })

    it('format=jsonl emits parseable JSON equal to format=json', async () => {
      const jsonOut = await captureLog(() => generateKeywords('demo', 'openai', { format: 'json' }))
      const jsonlOut = await captureLog(() => generateKeywords('demo', 'openai', { format: 'jsonl' }))
      expect(jsonlOut).toBe(jsonOut)
      expect(JSON.parse(jsonlOut)).toEqual(JSON.parse(jsonOut))
      expect(JSON.parse(jsonlOut)).toMatchObject({
        project: 'demo',
        provider: 'openai',
        keywords: ['k1', 'k2'],
        generatedCount: 2,
        saved: false,
      })
    })

    it('format=jsonl prints no human prose', async () => {
      const out = await captureLog(() => generateKeywords('demo', 'openai', { format: 'jsonl' }))
      expect(out).not.toMatch(/Generated/)
      expect(JSON.parse(out)).toMatchObject({ generatedCount: 2 })
    })

    it('no format → human prose unchanged', async () => {
      const out = await captureLog(() => generateKeywords('demo', 'openai', {}))
      expect(out).toContain('Generated 2 key phrase(s) using openai:')
      expect(out).toContain('  k1')
    })

    it('a save counts only the phrases the basket did not hold', async () => {
      mockGenerateKeywords.mockResolvedValue({ provider: 'openai', keywords: ['K1', 'k2', 'K2'] })
      mockListKeywords.mockResolvedValue([{ id: 'k1', keyword: 'k1', createdAt: '2026-04-01T00:00:00.000Z' }])
      const out = await captureLog(() => generateKeywords('demo', 'openai', { save: true, format: 'json' }))
      expect(JSON.parse(out)).toMatchObject({ keywords: ['K1', 'k2', 'K2'], generatedCount: 3, saved: true, savedCount: 1 })
      expect(mockAppendKeywords).toHaveBeenCalledWith('demo', ['K1', 'k2', 'K2'])
      expect(await captureLog(() => generateKeywords('demo', 'openai', { save: true }))).toContain('Saved 1 key phrase(s) to "demo".')
    })
  })

  describe('importKeywords', () => {
    let directory: string
    beforeEach(() => {
      directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-keyword-import-'))
      mockAppendKeywords.mockResolvedValue(undefined)
      mockListKeywords.mockResolvedValue([{ id: 'k1', keyword: 'SaaS Analytics', createdAt: '2026-04-01T00:00:00.000Z' }])
    })
    afterEach(() => fs.rmSync(directory, { recursive: true, force: true }))

    // The server skips a phrase it already tracks in any spelling and one
    // listed twice, so none of those counts as imported.
    it('counts only the phrases the basket did not hold', async () => {
      const file = path.join(directory, 'phrases.txt')
      fs.writeFileSync(file, ['saas analytics', '# comment', 'crm tools', 'CRM Tools', ''].join('\n'), 'utf-8')
      const out = await captureLog(() => importKeywords('demo', file, 'json'))
      expect(JSON.parse(out)).toEqual({ project: 'demo', filePath: file, keywords: ['saas analytics', 'crm tools', 'CRM Tools'], importedCount: 1 })
      expect(mockAppendKeywords).toHaveBeenCalledWith('demo', ['saas analytics', 'crm tools', 'CRM Tools'])
      expect(await captureLog(() => importKeywords('demo', file, undefined))).toBe('Imported 1 key phrase(s) to "demo".')
    })
  })
})
