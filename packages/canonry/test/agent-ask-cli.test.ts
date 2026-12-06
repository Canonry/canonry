import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { invokeCli } from './cli-test-utils.js'

const mocks = vi.hoisted(() => ({
  streamPost: vi.fn(),
  trackFinished: vi.fn(),
}))

vi.mock('../src/client.js', () => ({ createApiClient: () => ({ streamPost: mocks.streamPost }) }))

// Telemetry stays off on the wire (the shared test setup disables it); the CLI
// is told it is on so it reports how the command finished to this spy.
vi.mock('../src/telemetry.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/telemetry.js')>(),
  trackEvent: vi.fn(),
  trackCliCommandFinished: mocks.trackFinished,
  isTelemetryEnabled: () => true,
  isFirstRun: () => false,
  getOrCreateAnonymousId: vi.fn(),
  showFirstRunNotice: vi.fn(),
  detectAndTrackUpgrade: vi.fn(),
}))
vi.mock('../src/setup-state.js', () => ({
  buildSetupState: () => ({ provider_count: 1, has_keywords: true, project_count: 1, is_first_run: false }),
}))
vi.mock('../src/skills-autosync.js', () => ({
  autoSyncSkills: vi.fn().mockResolvedValue(null),
  formatAutoSyncNotice: vi.fn().mockReturnValue(null),
}))
vi.mock('../src/update-check.js', () => ({
  checkLatestVersionForCli: vi.fn().mockResolvedValue(null),
  readCachedUpdateAvailable: vi.fn().mockReturnValue(null),
  notePrintedUpdateAvailable: vi.fn(),
  getPrintedUpdateAvailable: vi.fn().mockReturnValue(null),
  formatUpdateNotice: vi.fn().mockReturnValue(''),
}))

function sse(events: unknown[]): Response {
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  })
}

function assistantEnd(fields: { text?: string; stopReason?: string; errorMessage?: string }) {
  return {
    type: 'message_end',
    message: {
      role: 'assistant',
      content: fields.text ? [{ type: 'text', text: fields.text }] : [],
      stopReason: fields.stopReason ?? 'stop',
      ...(fields.errorMessage ? { errorMessage: fields.errorMessage } : {}),
    },
  }
}

function turnStatus(reason: string, toolCalls = 0) {
  return { type: 'aero_turn_status', status: { reason, toolCalls, modelCalls: 1, durationMs: 10 } }
}

/**
 * A turn that streams and then fails used to set process.exitCode and return,
 * so runCli returned 0 and telemetry recorded a success. It now ends the
 * command with AGENT_TURN_FAILED: exit 2, the cause printed once, and the
 * failure in telemetry.
 */
describe('canonry agent ask after a turn that did not finish', () => {
  let configDir: string

  // The command loads the agent catalog on first use, which can take longer
  // than one test's timeout on a cold module cache.
  beforeAll(async () => {
    await import('../src/agent/session.js')
    await import('../src/agent/tools.js')
    await import('../src/commands/agent-ask.js')
  }, 60_000)

  beforeEach(() => {
    configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-agent-ask-cli-'))
    fs.writeFileSync(path.join(configDir, 'config.yaml'), `apiUrl: http://127.0.0.1:9\ndatabase: ${path.join(configDir, 'data.db')}\napiKey: cnry_agent_ask_cli\nproviders: {}\n`)
    vi.stubEnv('CANONRY_CONFIG_DIR', configDir)
    mocks.streamPost.mockReset()
    mocks.trackFinished.mockReset()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    process.exitCode = 0
    fs.rmSync(configDir, { recursive: true, force: true })
  })

  it('exits 2 with AGENT_TURN_FAILED and the model\'s error, and telemetry records the failure', async () => {
    const events = [
      { type: 'stream_open' },
      assistantEnd({ stopReason: 'error', errorMessage: '429 rate limited.' }),
      turnStatus('error', 2),
      { type: 'stream_close' },
    ]
    mocks.streamPost.mockImplementation(async () => sse(events))

    const result = await invokeCli(['agent', 'ask', 'demo', 'hello', '--format', 'json'])

    expect(result.exitCode).toBe(2)
    // The stream still reaches stdout as it arrived; the failure is the stderr envelope.
    expect(result.stdout.split('\n').map(line => JSON.parse(line))).toEqual(events)
    expect(JSON.parse(result.stderr)).toEqual({
      error: {
        code: 'AGENT_TURN_FAILED',
        message: "Aero's turn did not finish: 429 rate limited. Inspect the transcript before retrying: `canonry agent transcript demo`.",
        details: { stopReason: 'error', toolCalls: 2 },
      },
    })
    expect(mocks.trackFinished).toHaveBeenCalledOnce()
    expect(mocks.trackFinished).toHaveBeenCalledWith(expect.objectContaining({
      command: 'agent.ask',
      success: false,
      errorCode: 'AGENT_TURN_FAILED',
    }))
  })

  it('prints the server\'s error once in text output', async () => {
    mocks.streamPost.mockImplementation(async () => sse([
      assistantEnd({ text: 'Partial answer.' }),
      { type: 'error', message: 'Could not save the conversation' },
      turnStatus('error'),
      { type: 'stream_close' },
    ]))

    const result = await invokeCli(['agent', 'ask', 'demo', 'hello'])

    expect(result.exitCode).toBe(2)
    expect(result.stdout).toContain('Partial answer.')
    expect(result.stderr).toBe("Error: Aero's turn did not finish: Could not save the conversation. Inspect the transcript before retrying: `canonry agent transcript demo`.")
  })

  it('names the reason Aero stopped when no error text came with it, with the project shell-quoted', async () => {
    mocks.streamPost.mockImplementation(async () => sse([turnStatus('tool-limit', 12), { type: 'stream_close' }]))

    const result = await invokeCli(['agent', 'ask', 'acme site', 'hello', '--format', 'json'])

    expect(result.exitCode).toBe(2)
    expect(JSON.parse(result.stderr).error).toEqual({
      code: 'AGENT_TURN_FAILED',
      message: "Aero's turn did not finish: Aero stopped (tool-limit). Inspect the transcript before retrying: `canonry agent transcript 'acme site'`.",
      details: { stopReason: 'tool-limit', toolCalls: 12 },
    })
  })

  it('exits 0 and records a success for a turn that completed', async () => {
    mocks.streamPost.mockImplementation(async () => sse([
      assistantEnd({ text: 'All good.' }),
      turnStatus('completed', 1),
      { type: 'stream_close' },
    ]))

    const result = await invokeCli(['agent', 'ask', 'demo', 'hello'])

    expect(result.exitCode).toBeUndefined()
    expect(result.stdout).toContain('All good.')
    expect(result.stderr).toBe('')
    expect(mocks.trackFinished).toHaveBeenCalledWith(expect.objectContaining({ command: 'agent.ask', success: true }))
  })

  it('names the transcript command when the connection ends before the turn does', async () => {
    mocks.streamPost.mockImplementation(async () => sse([assistantEnd({ text: 'Partial answer.' })]))

    const result = await invokeCli(['agent', 'ask', 'demo', 'hello', '--format', 'json'])

    expect(result.exitCode).toBe(2)
    expect(JSON.parse(result.stderr).error).toEqual({
      code: 'API_ERROR',
      message: 'Connection ended before Aero finished. Inspect the transcript before retrying: `canonry agent transcript demo`.',
    })
  })
})
