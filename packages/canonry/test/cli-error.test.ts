import { vi, describe, it, expect, afterEach } from 'vitest'
import { validationError, providerError } from '@canonry/canonry-contracts'
import { systemError, CliError, EXIT_SYSTEM_ERROR, EXIT_USER_ERROR, errorCodeFor, exitCodeFor, mostSevereExitCode, printCliError } from '../src/cli-error.js'
import { runCli } from '../src/cli.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'

vi.mock('../src/cli-dispatch.js', async () => ({
  ...(await vi.importActual<typeof import('../src/cli-dispatch.js')>('../src/cli-dispatch.js')),
  dispatchRegisteredCommand: vi.fn(),
}))

describe('systemError()', () => {
  it('creates a CliError with code CLI_SYSTEM_ERROR and exitCode 2', () => {
    const err = systemError('provider call failed')
    expect(err).toBeInstanceOf(CliError)
    expect(err.code).toBe('CLI_SYSTEM_ERROR')
    expect(err.exitCode).toBe(EXIT_SYSTEM_ERROR)
    expect(err.exitCode).toBe(2)
    expect(err.message).toBe('provider call failed')
  })

  it('accepts optional displayMessage and details', () => {
    const err = systemError('network timeout', {
      displayMessage: 'Connection timed out. Please try again.',
      details: { url: 'https://api.example.com' },
    })
    expect(err.displayMessage).toBe('Connection timed out. Please try again.')
    expect(err.details).toEqual({ url: 'https://api.example.com' })
  })
})

describe('errorCodeFor()', () => {
  it('reports the code a CliError or contracts AppError carries, and CLI_ERROR for anything else', () => {
    expect(errorCodeFor(new CliError({ code: 'NO_QUERIES', message: 'x' }))).toBe('NO_QUERIES')
    expect(errorCodeFor(validationError('bad input'))).toBe('VALIDATION_ERROR')
    expect(errorCodeFor(new Error('socket hang up'))).toBe('CLI_ERROR')
    expect(errorCodeFor('a thrown string')).toBe('CLI_ERROR')
  })
})

describe('mostSevereExitCode()', () => {
  it('is 2 when any item failed for a reason a retry may fix, wherever it sits', () => {
    expect(mostSevereExitCode([EXIT_SYSTEM_ERROR])).toBe(2)
    expect(mostSevereExitCode([EXIT_USER_ERROR, EXIT_USER_ERROR, EXIT_SYSTEM_ERROR])).toBe(2)
    expect(mostSevereExitCode([EXIT_SYSTEM_ERROR, EXIT_USER_ERROR])).toBe(2)
  })

  it('is 1 when every failure was a refusal', () => {
    expect(mostSevereExitCode([EXIT_USER_ERROR])).toBe(1)
    expect(mostSevereExitCode([EXIT_USER_ERROR, EXIT_USER_ERROR])).toBe(1)
  })

  it('ranks the exit codes exitCodeFor gives: a 5xx AppError outranks a 4xx one', () => {
    expect(mostSevereExitCode([exitCodeFor(validationError('bad input')), exitCodeFor(providerError('openai is down'))])).toBe(2)
  })
})

describe('printCliError() machine formats', () => {
  function capture(fn: () => void): string {
    let buf = ''
    const orig = console.error
    console.error = (...args: unknown[]) => { buf += args.join(' ') }
    try { fn() } finally { console.error = orig }
    return buf
  }

  it('jsonl emits a single-line error envelope (no embedded newlines)', () => {
    const err = new CliError({ code: 'DOCTOR_CHECKS_FAILED', message: '1 check failed', details: { failed: ['google.auth.scopes'] } })
    const out = capture(() => printCliError(err, 'jsonl'))
    expect(out).not.toContain('\n')
    expect(JSON.parse(out)).toEqual({
      error: { code: 'DOCTOR_CHECKS_FAILED', message: '1 check failed', details: { failed: ['google.auth.scopes'] } },
    })
  })

  it('json writes the envelope on one line too: stderr is one record per line, like the notices beside it', () => {
    const err = new CliError({ code: 'DOCTOR_CHECKS_FAILED', message: '1 check failed', details: { failed: ['google.auth.scopes'] } })
    const out = capture(() => printCliError(err, 'json'))
    expect(out).toBe('{"error":{"code":"DOCTOR_CHECKS_FAILED","message":"1 check failed","details":{"failed":["google.auth.scopes"]}}}')
  })
})

describe('runCli() exit code propagation', () => {
  afterEach(() => {
    vi.resetAllMocks()
  })

  it('returns 2 when a systemError is thrown by a command', async () => {
    vi.mocked(dispatchRegisteredCommand).mockRejectedValueOnce(
      systemError('provider unavailable'),
    )
    const origError = console.error
    console.error = () => {}
    try {
      expect(await runCli(['run', 'my-project'])).toBe(2)
    } finally {
      console.error = origError
    }
  })

  it('returns 2 when an unexpected non-CliError exception is thrown', async () => {
    vi.mocked(dispatchRegisteredCommand).mockRejectedValueOnce(
      new Error('unexpected crash'),
    )
    const origError = console.error
    console.error = () => {}
    try {
      expect(await runCli(['run', 'my-project'])).toBe(2)
    } finally {
      console.error = origError
    }
  })
})
