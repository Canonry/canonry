import { captureCommandDatabases } from './helpers/command-databases.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// init sends its own cli.init event, so it shows the first-run telemetry
// notice itself, before that event, in the format init runs in.

const order = vi.hoisted(() => [] as string[])
const trackEvent = vi.hoisted(() => vi.fn((event: string) => { order.push(`event:${event}`) }))
vi.mock('../src/telemetry.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/telemetry.js')>(),
  trackEvent,
}))

const { initCommand } = await import('../src/commands/init.js')

let closeDatabases: () => void
let dir: string
let stderr: string[]

beforeEach(() => {
  closeDatabases = captureCommandDatabases()
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-init-notice-'))
  vi.stubEnv('CANONRY_CONFIG_DIR', dir)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  stderr = []
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8')
    stderr.push(text)
    order.push(`stderr:${text}`)
    return true
  })
  order.length = 0
  trackEvent.mockClear()
})

afterEach(() => {
  closeDatabases()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

function telemetryOn(): void {
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', undefined)
  vi.stubEnv('DO_NOT_TRACK', undefined)
  vi.stubEnv('CI', undefined)
}

const JSON_NOTICE = '{"notice":{"code":"TELEMETRY_ENABLED","message":"Canonry collects anonymous telemetry to prioritize features.",'
  + '"disableCommand":"canonry telemetry disable","url":"https://canonry.ai/telemetry"}}\n'

describe('init\'s first-run telemetry notice', () => {
  it.each(['json', 'jsonl'] as const)('is one JSON line on stderr in a %s init with telemetry on, before cli.init is sent', async (format) => {
    telemetryOn()
    await initCommand({ geminiKey: 'gemini-flag-key', skipSkills: true, skipMcp: true, format })

    expect(stderr.filter(chunk => chunk.includes('telemetry'))).toEqual([JSON_NOTICE])
    expect(order.indexOf(`stderr:${JSON_NOTICE}`)).toBeGreaterThanOrEqual(0)
    expect(order.indexOf(`stderr:${JSON_NOTICE}`)).toBeLessThan(order.indexOf('event:cli.init'))
  })

  it('stays off a JSON init with telemetry off: its code would say telemetry is on', async () => {
    await initCommand({ geminiKey: 'gemini-flag-key', skipSkills: true, skipMcp: true, format: 'json' })

    expect(stderr.filter(chunk => chunk.includes('telemetry'))).toEqual([])
    expect(trackEvent).not.toHaveBeenCalled()
  })

  it('keeps the human lines in a text init', async () => {
    telemetryOn()
    await initCommand({ geminiKey: 'gemini-flag-key', skipSkills: true, skipMcp: true, format: 'text' })

    expect(stderr.filter(chunk => chunk.includes('telemetry'))).toEqual([
      '\nCanonry collects anonymous telemetry to prioritize features.\n'
      + 'Disable any time: canonry telemetry disable\n'
      + 'Learn more: https://canonry.ai/telemetry\n\n',
    ])
  })
})
