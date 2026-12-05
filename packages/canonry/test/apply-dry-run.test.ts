import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const mockApply = vi.fn()
const mockPreviewApply = vi.fn()

vi.mock('../src/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client.js')>()
  return { ...actual, createApiClient: () => ({ apply: mockApply, previewApply: mockPreviewApply }) }
})

const { applyConfigs } = await import('../src/commands/apply.js')
const { CliError } = await import('../src/cli-error.js')

const YAML = `apiVersion: canonry/v1
kind: Project
metadata:
  name: demo
spec:
  displayName: Demo
  canonicalDomain: example.com
  country: US
  language: en
`

const PREVIEW = {
  project: { id: 'project-1', name: 'demo' }, action: 'update', changed: true,
  configRevision: { before: 1, after: 2 }, fields: { displayName: { before: 'Old', after: 'Demo' } },
  queries: { managed: false, added: [], removed: [], unchangedCount: 0, snapshotsDetached: 0 },
  competitors: { managed: true, added: [], removed: [], aliasChanges: [], droppedAliases: [] },
  schedule: { managed: true, action: 'none', before: null, after: null },
  notifications: { managed: false, added: [], removed: [], kept: [], secretsRotated: 0 }, effects: [],
}

function captureLog(fn: () => Promise<void>): Promise<string> {
  const logs: string[] = []
  const original = console.log
  console.log = (...args: unknown[]) => logs.push(args.join(' '))
  return fn().finally(() => { console.log = original }).then(() => logs.join('\n'))
}

describe('apply --dry-run', () => {
  let tmpFile: string

  beforeEach(() => {
    vi.clearAllMocks()
    mockPreviewApply.mockResolvedValue(PREVIEW)
    tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-apply-dry-run-')), 'project.yaml')
    fs.writeFileSync(tmpFile, YAML, 'utf8')
  })

  afterEach(() => fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true }))

  it('uses preview only and emits equal json and jsonl documents', async () => {
    const json = await captureLog(() => applyConfigs([tmpFile], 'json', { dryRun: true }))
    const jsonl = await captureLog(() => applyConfigs([tmpFile], 'jsonl', { dryRun: true }))
    expect(jsonl).toBe(json)
    expect(JSON.parse(json)).toMatchObject({ dryRun: true, changedCount: 1, errorCount: 0 })
    expect(mockPreviewApply).toHaveBeenCalledTimes(2)
    expect(mockApply).not.toHaveBeenCalled()
  })

  it('retains successful previews and numbered errors across multiple documents and files', async () => {
    fs.writeFileSync(tmpFile, `${YAML}---\n${YAML.replace('name: demo', 'name: refused')}---\n${YAML.replace('name: demo', 'name: last')}`)
    mockPreviewApply.mockResolvedValueOnce(PREVIEW)
      .mockRejectedValueOnce(new CliError({ code: 'VALIDATION_ERROR', message: 'Queries belong to an active plan' }))
      .mockResolvedValueOnce({ ...PREVIEW, project: { id: 'last', name: 'last' }, changed: false })
    const logs: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation(value => { logs.push(String(value)) })
    try {
      await expect(applyConfigs([tmpFile, `${tmpFile}.missing`], 'json', { dryRun: true })).rejects.toMatchObject({
        code: 'APPLY_FAILED', exitCode: 1,
        details: { dryRun: true, changedCount: 1, errorCount: 2, files: [
          { previews: [expect.objectContaining({ project: { id: 'project-1', name: 'demo' } }), expect.objectContaining({ project: { id: 'last', name: 'last' } })], errors: ['Document 2: Queries belong to an active plan'] },
          { previews: [], errors: [expect.stringContaining('File not found')] },
        ] },
      })
      expect(JSON.parse(logs.join(''))).toMatchObject({ dryRun: true, changedCount: 1, errorCount: 2 })
      expect(mockPreviewApply).toHaveBeenCalledTimes(3)
      expect(mockApply).not.toHaveBeenCalled()
    } finally { spy.mockRestore() }
  })

  it('maps a missing preview route without falling back to apply', async () => {
    mockPreviewApply.mockRejectedValue(new CliError({ code: 'HTTP_ERROR', message: 'Not found', details: { httpStatus: 404 } }))
    await expect(applyConfigs([tmpFile], 'json', { dryRun: true })).rejects.toMatchObject({ code: 'APPLY_PREVIEW_UNSUPPORTED' })
    expect(mockApply).not.toHaveBeenCalled()
  })

  it('includes safe API validation field paths in document errors', async () => {
    mockPreviewApply.mockRejectedValue(new CliError({
      code: 'VALIDATION_ERROR',
      message: 'Invalid project config',
      details: {
        issues: [{ path: 'spec.measurement.leadEventNames.0', message: 'GA4 event names must start with a letter.' }],
      },
    }))

    await expect(applyConfigs([tmpFile], 'json', { dryRun: true })).rejects.toMatchObject({
      details: { files: [{ errors: ['Document 1: Invalid project config (spec.measurement.leadEventNames.0: GA4 event names must start with a letter.)'] }] },
    })
    expect(mockApply).not.toHaveBeenCalled()
  })

  it('prints a safe URL-change marker in human preview output', async () => {
    mockPreviewApply.mockResolvedValue({
      ...PREVIEW,
      notifications: {
        managed: true,
        added: [],
        removed: [],
        kept: [{ id: 'notification-1', urlHost: 'hooks.example', urlChanged: true, eventsBefore: ['run.completed'], eventsAfter: ['run.completed'] }],
        secretsRotated: 0,
      },
    })

    const output = await captureLog(() => applyConfigs([tmpFile], 'text', { dryRun: true }))
    expect(output).toContain('notification hooks.example (URL changed)')
    expect(output).not.toContain('http')
  })

  it('prints the stored spellings apply merges and the queries it respells, and reads an older server without them', async () => {
    mockPreviewApply.mockResolvedValue({
      ...PREVIEW,
      queries: {
        managed: true, added: [], removed: [], unchangedCount: 1, snapshotsDetached: 0,
        merged: [{ query: 'root canal', into: 'Root canal' }],
        respelled: [{ from: 'Crowns', to: 'crowns' }],
      },
    })
    const output = await captureLog(() => applyConfigs([tmpFile], 'text', { dryRun: true }))
    expect(output).toContain('  = query: "root canal" merges into "Root canal", with its answers')
    expect(output).toContain('  ~ query: "Crowns" is stored as "crowns"')
    expect(output).toContain('  queries: +0 -0 merged 1 respelled 1')

    mockPreviewApply.mockResolvedValue({ ...PREVIEW, queries: { managed: true, added: ['new'], removed: [], unchangedCount: 0, snapshotsDetached: 0 } })
    expect(await captureLog(() => applyConfigs([tmpFile], 'text', { dryRun: true }))).toContain('  queries: +1 -0\n')
  })

  it('does not print a failed dry-run twice or suggest applying an invalid document', async () => {
    mockPreviewApply.mockRejectedValue(new CliError({
      code: 'VALIDATION_ERROR',
      message: 'Invalid project config',
      details: { issues: [{ path: 'spec.measurement.leadEventNames.0', message: 'Invalid event name' }] },
    }))
    const logs: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')) })
    try {
      await expect(applyConfigs([tmpFile], 'text', { dryRun: true })).rejects.toMatchObject({
        code: 'APPLY_FAILED',
        displayMessage: 'Document 1: Invalid project config (spec.measurement.leadEventNames.0: Invalid event name)',
      })
      expect(logs.filter(line => line.includes('Invalid project config'))).toHaveLength(0)
      expect(logs.join('\n')).not.toContain('Re-run without --dry-run')
    } finally {
      log.mockRestore()
    }
  })
})
