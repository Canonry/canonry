import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Init hands off to `serve` when the operator answers yes at a terminal. Serve
// must run in the format init ran in: init keeps text by default, so under
// CANONRY_FORMAT=json it prompts in text, and a JSON serve would drop the
// one-time dashboard link the operator just asked for.

const { serveCommand } = vi.hoisted(() => ({ serveCommand: vi.fn(async (_format: string) => {}) }))

vi.mock('../src/commands/serve.js', () => ({ serveCommand }))
// The real init prompts on stdin; this one only queues the hand-off in the
// format the dispatcher gave it, as the real one does after a yes.
vi.mock('../src/commands/init.js', async () => {
  const { queueServeHandoff } = await import('../src/serve-handoff.js')
  return {
    initCommand: vi.fn(async (opts?: { format?: 'text' | 'json' | 'jsonl' }) => {
      queueServeHandoff(opts?.format ?? 'text')
      return undefined
    }),
  }
})

const { invokeCli } = await import('./cli-test-utils.js')
const { queueServeHandoff, runPendingServeHandoff } = await import('../src/serve-handoff.js')

const stdoutTTY = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY')

describe('init to serve hand-off', () => {
  beforeEach(() => {
    serveCommand.mockClear()
    delete process.env.CANONRY_FORMAT
  })
  afterEach(() => {
    delete process.env.CANONRY_FORMAT
    if (stdoutTTY) Object.defineProperty(process.stdout, 'isTTY', stdoutTTY)
    else delete (process.stdout as { isTTY?: boolean }).isTTY
  })

  it('starts serve in the format init ran in, not the one CANONRY_FORMAT names', async () => {
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true, writable: true })
    process.env.CANONRY_FORMAT = 'json'

    const result = await invokeCli(['init'])

    expect(result.exitCode).toBeUndefined()
    expect(serveCommand).toHaveBeenCalledTimes(1)
    expect(serveCommand).toHaveBeenCalledWith('text')
  })

  it('runs a queued hand-off once, and does nothing when none was queued', async () => {
    await runPendingServeHandoff()
    expect(serveCommand).not.toHaveBeenCalled()

    queueServeHandoff('text')
    await runPendingServeHandoff()
    await runPendingServeHandoff()
    expect(serveCommand).toHaveBeenCalledTimes(1)
    expect(serveCommand).toHaveBeenCalledWith('text')
  })
})
