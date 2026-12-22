import { mockApiClient } from './helpers/mock-api-client.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { CliError } from '../src/cli-error.js'
import { invokeCli } from './cli-test-utils.js'

const mocks = vi.hoisted(() => ({ cdpScreenshot: vi.fn(), getCdpStatus: vi.fn(), getGlobalHistory: vi.fn() }))

mockApiClient(() => ({ cdpScreenshot: mocks.cdpScreenshot, getCdpStatus: mocks.getCdpStatus, getGlobalHistory: mocks.getGlobalHistory }))

let dir: string

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-cdp-screenshot-cli-'))
  fs.writeFileSync(path.join(dir, 'config.yaml'), `apiUrl: http://127.0.0.1:9\ndatabase: ${path.join(dir, 'data.db')}\napiKey: cnry_cdp_screenshot\nproviders: {}\n`)
  vi.stubEnv('CANONRY_CONFIG_DIR', dir)
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  vi.stubEnv('CANONRY_NO_AUTO_SKILLS_SYNC', '1')
})

afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  mocks.cdpScreenshot.mockReset()
  mocks.getCdpStatus.mockReset()
  mocks.getGlobalHistory.mockReset()
})

const serverDown = () => new CliError({
  code: 'CONNECTION_ERROR',
  message: 'Could not connect to the Canonry server at http://127.0.0.1:9',
  exitCode: 2,
})

function errorOf(stderr: string): { code: string; message: string; details?: Record<string, unknown> } {
  return (JSON.parse(stderr) as { error: { code: string; message: string; details?: Record<string, unknown> } }).error
}

async function screenshotFailure(cause: unknown) {
  mocks.cdpScreenshot.mockRejectedValue(cause)
  const result = await invokeCli(['cdp', 'screenshot', 'best widgets', '--format', 'json'])
  return { exitCode: result.exitCode, error: errorOf(result.stderr) }
}

it('rejects unsupported, empty and repeated browser targets before contacting an older server', async () => {
  const capture = (...args: string[]) => invokeCli(['cdp', 'screenshot', 'best widgets', ...args, '--format', 'json'])
  for (const flags of [['--targets', 'gemini'], ['--targets='], ['--targets', 'gemini,chatgpt'], ['--targets', 'gemini', '--targets', 'chatgpt']]) {
    const denied = await capture(...flags)
    expect(denied.exitCode).toBe(1)
    expect(errorOf(denied.stderr).code).toBe('VALIDATION_ERROR')
  }
  expect(mocks.cdpScreenshot).not.toHaveBeenCalled()
  const response = { results: [{ target: 'chatgpt', answerText: 'Example', citations: [], screenshotPath: 'query.png' }] }
  mocks.cdpScreenshot.mockResolvedValueOnce(response)
  const allowed = await capture('--targets', 'chatgpt')
  expect(JSON.parse(allowed.stdout)).toEqual(response)
  expect(mocks.cdpScreenshot).toHaveBeenCalledExactlyOnceWith('best widgets', ['chatgpt'])
})

/**
 * `cdp screenshot` wraps every failure in CDP_SCREENSHOT_FAILED. The wrapper
 * used to drop the cause's exit code, so a server that was down, or a browser
 * that failed mid-query, exited 1 and told an agent not to retry; and a
 * refusal lost its reason. The code stays; the exit code and details are the
 * cause's.
 */
describe('canonry cdp screenshot when the screenshot fails', () => {
  it('exits 2 when the server cannot be reached', async () => {
    const { exitCode, error } = await screenshotFailure(serverDown())
    expect(exitCode).toBe(2)
    expect(error).toEqual({
      code: 'CDP_SCREENSHOT_FAILED',
      message: 'CDP screenshot failed: Could not connect to the Canonry server at http://127.0.0.1:9',
      details: { causeCode: 'CONNECTION_ERROR', query: 'best widgets' },
    })
  })

  it('exits 2 when the server fails the screenshot', async () => {
    const { exitCode, error } = await screenshotFailure(new CliError({
      code: 'INTERNAL_ERROR',
      message: 'Target closed',
      exitCode: 2,
      details: { httpStatus: 500, requestId: 'req-1' },
    }))
    expect(exitCode).toBe(2)
    expect(error.details).toEqual({ httpStatus: 500, requestId: 'req-1', causeCode: 'INTERNAL_ERROR', query: 'best widgets' })
  })

  it('exits 1 with the refusal\'s reason and setup step when Chrome is not connected', async () => {
    const message = 'ChatGPT in Chrome is not connected. Connect Chrome in Settings. From the CLI: `canonry cdp connect`, then restart the server.'
    const { exitCode, error } = await screenshotFailure(new CliError({
      code: 'INTEGRATION_NOT_CONNECTED',
      message,
      exitCode: 1,
      details: { reason: 'integration-not-connected', httpStatus: 400 },
    }))
    expect(exitCode).toBe(1)
    expect(error).toEqual({
      code: 'CDP_SCREENSHOT_FAILED',
      message: `CDP screenshot failed: ${message}`,
      details: { reason: 'integration-not-connected', httpStatus: 400, causeCode: 'INTEGRATION_NOT_CONNECTED', query: 'best widgets' },
    })
  })

  it('exits 2 for a failure the client did not classify', async () => {
    const { exitCode, error } = await screenshotFailure(new TypeError('Cannot read properties of undefined (reading \'results\')'))
    expect(exitCode).toBe(2)
    expect(error.details).toEqual({ query: 'best widgets' })
  })
})

/** The same wrap in the two other commands the error-class scan found it in. */
describe('other commands that wrap a failure in their own code', () => {
  it('cdp status exits 2 when the server cannot be reached', async () => {
    mocks.getCdpStatus.mockRejectedValue(serverDown())
    const result = await invokeCli(['cdp', 'status', '--format', 'json'])
    expect(result.exitCode).toBe(2)
    expect(errorOf(result.stderr).code).toBe('CDP_STATUS_FAILED')
  })

  it('cdp status still exits 1 for a refusal', async () => {
    mocks.getCdpStatus.mockRejectedValue(new CliError({ code: 'AUTH_INVALID', message: 'The API key is not valid', exitCode: 1, details: { httpStatus: 401 } }))
    const result = await invokeCli(['cdp', 'status', '--format', 'json'])
    expect(result.exitCode).toBe(1)
    expect(errorOf(result.stderr).code).toBe('CDP_STATUS_FAILED')
  })

  it('history keeps the client\'s own error, and exits 2 for a failure in Canonry itself', async () => {
    mocks.getGlobalHistory.mockRejectedValue(serverDown())
    const down = await invokeCli(['history', '--all', '--format', 'json'])
    expect(down.exitCode).toBe(2)
    expect(errorOf(down.stderr).code).toBe('CONNECTION_ERROR')

    // An entry without the fields the table prints fails while rendering.
    mocks.getGlobalHistory.mockResolvedValue([{ action: 'project.update' }])
    const broken = await invokeCli(['history', '--all'])
    expect(broken.exitCode).toBe(2)
    expect(broken.stderr).toMatch(/^Failed to fetch history: /)
  })
})
