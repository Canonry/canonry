import { vi, describe, it, expect, afterEach } from 'vitest'
import { validationError } from '@canonry/canonry-contracts'
import { systemError, CliError, printCliError } from '../src/cli-error.js'
import { runCli } from '../src/cli.js'
import * as dispatch from '../src/cli-dispatch.js'

describe('printCliError() machine formats', () => {
  function capture(fn: () => void): string {
    let buf = ''
    const orig = console.error
    console.error = (...args: unknown[]) => { buf += args.join(' ') }
    try { fn() } finally { console.error = orig }
    return buf
  }

  it('jsonl keeps display text out of a single system error record', () => {
    const err = systemError('provider unavailable\nretry later', {
      displayMessage: 'Try again.',
      details: { provider: 'openai' },
    })
    expect(err).toBeInstanceOf(CliError)
    expect(err.displayMessage).toBe('Try again.')
    const out = capture(() => printCliError(err, 'jsonl'))
    expect(out).not.toContain('\n')
    expect(JSON.parse(out)).toEqual({
      error: { code: 'CLI_SYSTEM_ERROR', message: 'provider unavailable\nretry later', details: { provider: 'openai' } },
    })
  })

  it('json preserves a contracts refusal on one line', () => {
    const err = validationError('Invalid query', { field: 'queryText' })
    const out = capture(() => printCliError(err, 'json'))
    expect(out).not.toContain('\n')
    expect(JSON.parse(out)).toEqual(err.toJSON())
  })
})

describe('runCli() exit code propagation', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns 2 when a systemError is thrown by a command', async () => {
    vi.spyOn(dispatch, 'dispatchRegisteredCommand').mockRejectedValueOnce(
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
    vi.spyOn(dispatch, 'dispatchRegisteredCommand').mockRejectedValueOnce(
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
