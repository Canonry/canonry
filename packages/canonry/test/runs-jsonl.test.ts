import { describe, expect, it, beforeEach, vi } from 'vitest'

const mockListRuns = vi.fn()
const mockTriggerRun = vi.fn()

vi.mock('../src/client.js', () => ({
  createApiClient: () => ({
    listRuns: mockListRuns,
    triggerRun: mockTriggerRun,
  }),
}))

/** Capture `process.stdout.write` (the jsonl path) rather than console.log. */
function captureStdout(fn: () => Promise<void>): { run: Promise<void>; lines: () => string[] } {
  let buf = ''
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    buf += String(chunk)
    return true
  })
  const run = fn().finally(() => spy.mockRestore())
  return { run, lines: () => buf.split('\n').filter(Boolean) }
}

const { listRuns } = await import('../src/commands/run.js')

const runRows = [
  {
    id: 'run-1',
    status: 'completed',
    kind: 'answer-visibility',
    trigger: 'manual',
    startedAt: '2026-04-28T00:00:01.000Z',
    finishedAt: '2026-04-28T00:00:05.000Z',
    createdAt: '2026-04-28T00:00:00.000Z',
  },
  {
    id: 'run-2',
    status: 'completed',
    kind: 'answer-visibility',
    trigger: 'probe',
    startedAt: '2026-04-28T01:00:01.000Z',
    finishedAt: '2026-04-28T01:00:05.000Z',
    createdAt: '2026-04-28T01:00:00.000Z',
  },
]

describe('listRuns --format jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits one self-contained run per line — no envelope to unwrap', async () => {
    mockListRuns.mockResolvedValue(runRows)
    const cap = captureStdout(() => listRuns('demo', { format: 'jsonl' }))
    await cap.run
    const lines = cap.lines()
    expect(lines).toHaveLength(2)
    // Each line parses on its own.
    const records = lines.map(l => JSON.parse(l!))
    expect(records.map(r => r.id)).toEqual(['run-1', 'run-2'])
    expect(records[0]).toMatchObject({
      project: 'demo',
      id: 'run-1',
      status: 'completed',
      kind: 'answer-visibility',
      trigger: 'manual',
    })
  })

  it('tags every line with the project arg the handler received', async () => {
    mockListRuns.mockResolvedValue(runRows)
    const cap = captureStdout(() => listRuns('demo', { format: 'jsonl' }))
    await cap.run
    const records = cap.lines().map(l => JSON.parse(l!))
    expect(records.every(r => r.project === 'demo')).toBe(true)
  })

  it('includes probe runs in the jsonl stream (no probe filtering)', async () => {
    mockListRuns.mockResolvedValue(runRows)
    const cap = captureStdout(() => listRuns('demo', { format: 'jsonl' }))
    await cap.run
    const records = cap.lines().map(l => JSON.parse(l!))
    expect(records.map(r => r.trigger)).toContain('probe')
  })

  it('writes nothing for an empty collection', async () => {
    mockListRuns.mockResolvedValue([])
    const cap = captureStdout(() => listRuns('demo', { format: 'jsonl' }))
    await cap.run
    expect(cap.lines()).toHaveLength(0)
  })

  it('prints the full envelope as one JSON document for --format json', async () => {
    mockListRuns.mockResolvedValue(runRows)
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await listRuns('demo', { format: 'json' })
    } finally {
      console.log = origLog
    }
    // Off a terminal printJson writes the document compact, on one line.
    expect(logs).toEqual([JSON.stringify(runRows)])
  })
})

const { runCli } = await import('../src/cli.js')
const { invokeCli } = await import('./cli-test-utils.js')

async function captureCli(args: string[]) {
  const output: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...parts: unknown[]) => output.push(parts.join(' ')))
  try {
    const exitCode = await runCli(args)
    return { exitCode, text: output.join('\n') }
  } finally { log.mockRestore() }
}

describe('run list discovery and filtering', () => {
  beforeEach(() => vi.clearAllMocks())

  it('dispatches run list and runs to the same saved-run read including both time bounds', async () => {
    mockListRuns.mockResolvedValue(runRows)
    const args = ['sample', '--kind', 'traffic-sync', '--status', 'failed', '--since', '2026-10-01T00:00:00Z', '--until', '2026-10-31T23:59:59Z', '--limit', '20', '--format', 'json']
    const alias = await captureCli(['run', 'list', ...args])
    const existing = await captureCli(['runs', ...args])
    expect(alias.exitCode).toBe(0)
    expect(existing.exitCode).toBe(0)
    expect(JSON.parse(alias.text)).toEqual(runRows)
    expect(alias.text).toBe(existing.text)
    expect(mockListRuns).toHaveBeenNthCalledWith(1, 'sample', 20, 'traffic-sync', 'failed', undefined, undefined, '2026-10-01T00:00:00Z', '2026-10-31T23:59:59Z')
    expect(mockListRuns).toHaveBeenNthCalledWith(2, 'sample', 20, 'traffic-sync', 'failed', undefined, undefined, '2026-10-01T00:00:00Z', '2026-10-31T23:59:59Z')
  })

  it('keeps a project literally named list runnable without a second positional', async () => {
    mockTriggerRun.mockResolvedValue({ id: 'queued-1', status: 'queued', kind: 'answer-visibility' })
    const result = await captureCli(['run', 'list', '--format', 'json'])
    expect(result.exitCode).toBe(0)
    expect(mockTriggerRun).toHaveBeenCalledWith('list', {})
    expect(mockListRuns).not.toHaveBeenCalled()
  })

  it('never starts a sweep on an incomplete list read or a field selection', async () => {
    mockTriggerRun.mockResolvedValue({ id: 'queued-1', status: 'queued', kind: 'answer-visibility' })
    for (const flags of [['--limit', '5', '--fields', 'typo'], ['--status', 'failed'], ['--fields', 'id']]) {
      const result = await invokeCli(['run', 'list', ...flags, '--format', 'json'])
      expect(result.exitCode).toBe(1)
      expect(JSON.parse(result.stderr).error.code).toBe('CLI_USAGE_ERROR')
      expect(result.stdout).toBe('')
    }
    expect(mockTriggerRun).not.toHaveBeenCalled()
    expect(mockListRuns).not.toHaveBeenCalled()
  })

  it('refuses the legacy sweep under stored-only but reads saved runs of a project named list', async () => {
    vi.stubEnv('CANONRY_STORED_ONLY', '1')
    try {
      const refused = await invokeCli(['run', 'list', '--format', 'json'])
      expect(refused.exitCode).toBe(1)
      expect(JSON.parse(refused.stderr).error).toMatchObject({
        code: 'STORED_ONLY_REFUSED', details: { command: 'run.list', access: 'write' },
      })
      expect(mockTriggerRun).not.toHaveBeenCalled()
      mockListRuns.mockResolvedValue(runRows)
      const read = await invokeCli(['run', 'list', 'list', '--fields', 'id', '--format', 'json'])
      expect(read.exitCode, read.stderr).toBeUndefined()
      expect(JSON.parse(read.stdout)).toEqual([{ id: 'run-1' }, { id: 'run-2' }])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('shows the stored list in root and run help', async () => {
    expect((await captureCli(['--help'])).text).toContain('  runs ')
    expect((await captureCli(['runs', '--help'])).text).toContain('canonry runs <project>')
    expect((await captureCli(['run', '--help'])).text).toContain('canonry run list <project>')
  })

  it('prints stored failed and partial errors beside their rows', async () => {
    mockListRuns.mockResolvedValue([
      { ...runRows[0], status: 'failed', error: { message: 'Connection refused' } },
      { ...runRows[1], status: 'partial', error: { message: 'One page unavailable' } },
    ])
    const result = await captureCli(['runs', 'sample'])
    expect(result.exitCode).toBe(0)
    expect(result.text).toContain('error: Connection refused')
    expect(result.text).toContain('error: One page unavailable')
  })
})
