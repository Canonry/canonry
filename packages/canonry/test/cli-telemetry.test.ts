import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript/ast'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { notFound, validationError } from '@canonry/canonry-contracts'
import { useSourceParser } from '../../../test-setup/typescript.js'
import { CliError } from '../src/cli-error.js'

const parseSourceFile = useSourceParser()

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  trackEvent: vi.fn(),
  trackFinished: vi.fn(),
  buildSetupState: vi.fn(),
  isTelemetryEnabled: vi.fn(),
  isFirstRun: vi.fn(),
  getOrCreateAnonymousId: vi.fn(),
  showFirstRunNotice: vi.fn(),
}))

vi.mock('../src/cli-dispatch.js', async () => ({
  ...(await vi.importActual<typeof import('../src/cli-dispatch.js')>('../src/cli-dispatch.js')),
  dispatchRegisteredCommand: mocks.dispatch,
}))

vi.mock('../src/setup-state.js', () => ({
  buildSetupState: mocks.buildSetupState,
}))

vi.mock('../src/telemetry.js', () => ({
  trackEvent: mocks.trackEvent,
  trackCliCommandFinished: mocks.trackFinished,
  isTelemetryEnabled: mocks.isTelemetryEnabled,
  isFirstRun: mocks.isFirstRun,
  getOrCreateAnonymousId: mocks.getOrCreateAnonymousId,
  showFirstRunNotice: mocks.showFirstRunNotice,
  detectAndTrackUpgrade: vi.fn(),
}))

// The real autosync runs in the background and reads the clock, which would
// take a mocked Date.now value meant for the command's duration whenever this
// machine's installed skills are due a re-check.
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

const { runCli } = await import('../src/cli.js')

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')

/**
 * The commands that act on many items and exit with the most severe failed
 * item's code, by the functions that run them: `run --all`, `overview --all`,
 * `bing refresh`, `bing request-indexing`, `google request-indexing`, `google
 * submit-sitemap` (and the batching it hands to gsc-sitemap-submission.ts),
 * and `wordpress schema deploy`.
 */
const BATCH_COMMAND_FUNCTIONS: ReadonlyArray<readonly [file: string, functions: readonly string[]]> = [
  ['commands/run.ts', ['triggerRunAll']],
  ['commands/overview.ts', ['showAllOverviews']],
  ['commands/bing.ts', ['bingRefresh', 'bingRequestIndexing']],
  ['commands/google.ts', ['googleRequestIndexing', 'googleSubmitSitemaps']],
  ['gsc-sitemap-submission.ts', ['resolveDiscoveredGscSitemapUrls', 'requireGscSitemapUrls', 'sitemapSubmissionIncomplete', 'submitGscSitemapBatches']],
  ['commands/wordpress.ts', ['wordpressSchemaDeploy']],
]

/**
 * The literal code of every error built from an options object in the named
 * functions of one module and in every function of that module they call:
 * `new CliError({ code: '...' })`, and a factory such as
 * `batchIncompleteError({ code: '...' })` that hands its code to one.
 */
function cliErrorCodesThrownBy(file: string, entryPoints: readonly string[]): string[] {
  const source = parseSourceFile(path.join(srcRoot, file))
  const functions = new Map<string, ts.FunctionDeclaration>()
  source.forEachChild((node) => {
    if (ts.isFunctionDeclaration(node) && node.name) functions.set(node.name.text, node)
  })
  const codes = new Set<string>()
  const visited = new Set<string>()
  const visit = (node: ts.Node): void => {
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) && node.expression.text.endsWith('Error')) {
      const options = node.arguments?.[0]
      if (options && ts.isObjectLiteralExpression(options)) {
        for (const property of options.properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === 'code'
            && ts.isStringLiteralLikeNode(property.initializer)) {
            codes.add(property.initializer.text)
          }
        }
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) visitFunction(node.expression.text)
    node.forEachChild(visit)
  }
  const visitFunction = (name: string): void => {
    const declaration = functions.get(name)
    if (!declaration || visited.has(name)) return
    visited.add(name)
    visit(declaration)
  }
  for (const name of entryPoints) {
    expect(functions.has(name), `${file} declares ${name}`).toBe(true)
    visitFunction(name)
  }
  return [...codes]
}

const beforeState = {
  provider_count: 0,
  has_keywords: false,
  project_count: 0,
  is_first_run: true,
}

const afterState = {
  provider_count: 1,
  has_keywords: true,
  project_count: 1,
  is_first_run: false,
}

describe('CLI command lifecycle telemetry', () => {
  let originalIsTTY: boolean | undefined

  beforeEach(() => {
    originalIsTTY = process.stderr.isTTY
    mocks.dispatch.mockReset()
    mocks.trackEvent.mockReset()
    mocks.trackFinished.mockReset()
    mocks.buildSetupState.mockReset()
    mocks.isTelemetryEnabled.mockReset()
    mocks.isTelemetryEnabled.mockReturnValue(true)
    mocks.isFirstRun.mockReset().mockReturnValue(false)
    mocks.getOrCreateAnonymousId.mockReset()
    mocks.showFirstRunNotice.mockReset()
    process.stderr.isTTY = false
  })

  afterEach(() => {
    process.stderr.isTTY = originalIsTTY as boolean
    vi.restoreAllMocks()
  })

  it('uses the registered command path and captures post-command setup state', async () => {
    mocks.isFirstRun.mockReturnValue(true)
    mocks.dispatch.mockResolvedValueOnce(true)
    mocks.buildSetupState
      .mockReturnValueOnce(beforeState)
      .mockReturnValueOnce(afterState)
    vi.spyOn(Date, 'now')
      .mockReturnValueOnce(1_000)
      .mockReturnValueOnce(1_250)

    await expect(runCli(['wordpress', 'schema', 'deploy'])).resolves.toBe(0)

    // The shared test setup pins CANONRY_FORMAT=text.
    expect(mocks.showFirstRunNotice).toHaveBeenCalledExactlyOnceWith('text')
    expect(mocks.getOrCreateAnonymousId).toHaveBeenCalledOnce()
    expect(mocks.showFirstRunNotice.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.getOrCreateAnonymousId.mock.invocationCallOrder[0]!)

    expect(mocks.trackEvent).toHaveBeenCalledWith('cli.command', {
      command: 'wordpress.schema.deploy',
      setup_state: beforeState,
      agent: expect.any(String),
      interactive: expect.any(Boolean),
    })
    expect(mocks.trackFinished).toHaveBeenCalledWith({
      command: 'wordpress.schema.deploy',
      success: true,
      durationMs: 250,
      setupState: afterState,
    })
  })

  it('reports a stable error code without raw error text', async () => {
    const error = new CliError({
      code: 'NO_PROVIDER',
      message: 'secret upstream response body',
      exitCode: 2,
    })
    mocks.dispatch.mockRejectedValueOnce(error)
    mocks.buildSetupState
      .mockReturnValueOnce(beforeState)
      .mockReturnValueOnce(beforeState)
    vi.spyOn(Date, 'now')
      .mockReturnValueOnce(2_000)
      .mockReturnValueOnce(4_000)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(runCli(['run', 'private-project-name'])).resolves.toBe(2)

    expect(mocks.trackFinished).toHaveBeenCalledWith({
      command: 'run',
      success: false,
      durationMs: 2_000,
      setupState: beforeState,
      errorCode: 'NO_PROVIDER',
    })
    expect(JSON.stringify(mocks.trackFinished.mock.calls)).not.toContain(
      'secret upstream response body',
    )
    expect(consoleError).toHaveBeenCalled()
  })

  it('names doctor findings, start failures and unsaved snapshots instead of filing them as CLI_ERROR', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [command, code] of [['doctor', 'DOCTOR_CHECKS_FAILED'], ['start', 'DAEMON_START_TIMEOUT'], ['start', 'DAEMON_START_FAILED'], ['start', 'DAEMON_ALREADY_RUNNING'], ['snapshot', 'SNAPSHOT_SAVE_FAILED']] as const) {
      mocks.trackFinished.mockReset()
      mocks.dispatch.mockRejectedValueOnce(new CliError({ code, message: 'x', exitCode: 1 }))
      mocks.buildSetupState.mockReturnValue(beforeState)
      await runCli([command])
      expect(mocks.trackFinished).toHaveBeenCalledWith(expect.objectContaining({ command, success: false, errorCode: code }))
    }
  })

  it('names a backfill that stopped for another process instead of filing it as CLI_ERROR', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const code of ['DATABASE_LOCKED', 'PROJECT_NAMES_CHANGED', 'BACKFILL_INCOMPLETE'] as const) {
      mocks.trackFinished.mockReset()
      mocks.dispatch.mockRejectedValueOnce(new CliError({ code, message: 'x', exitCode: 2 }))
      mocks.buildSetupState.mockReturnValue(beforeState)
      await expect(runCli(['backfill'])).resolves.toBe(2)
      expect(mocks.trackFinished).toHaveBeenCalledWith(expect.objectContaining({ command: 'backfill', success: false, errorCode: code }))
    }
  })

  it('names a batch command that failed for some of its items instead of filing it as CLI_ERROR', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [command, code, exitCode] of [
      ['run', 'RUNS_NOT_STARTED', 1],
      ['run', 'RUNS_NOT_STARTED', 2],
      ['bing', 'BING_REFRESH_INCOMPLETE', 2],
      ['google', 'GOOGLE_REQUEST_INDEXING_INCOMPLETE', 2],
      ['bing', 'BING_REQUEST_INDEXING_INCOMPLETE', 1],
      ['google', 'GOOGLE_SUBMIT_SITEMAP_INCOMPLETE', 2],
      ['wordpress', 'WORDPRESS_SCHEMA_DEPLOY_INCOMPLETE', 1],
    ] as const) {
      mocks.trackFinished.mockReset()
      mocks.dispatch.mockRejectedValueOnce(new CliError({ code, message: 'x', exitCode }))
      mocks.buildSetupState.mockReturnValue(beforeState)
      await expect(runCli([command])).resolves.toBe(exitCode)
      expect(mocks.trackFinished).toHaveBeenCalledWith(expect.objectContaining({ command, success: false, errorCode: code }))
    }
  })

  it('names every code a batch command can fail with, so none is filed as CLI_ERROR or API_ERROR', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const codes = [...new Set(BATCH_COMMAND_FUNCTIONS.flatMap(([file, functions]) => cliErrorCodesThrownBy(file, functions)))].sort()
    // The scan reaches what it should: the codes these commands are known to throw.
    expect(codes).toEqual(expect.arrayContaining([
      'BING_REFRESH_INCOMPLETE',
      'BING_REQUEST_INDEXING_INCOMPLETE',
      'GOOGLE_INDEXING_CONFIRMATION_TIMEOUT',
      'GOOGLE_REQUEST_INDEXING_INCOMPLETE',
      'GOOGLE_SITEMAP_SUBMISSION_PARTIAL',
      'GOOGLE_SUBMIT_SITEMAP_INCOMPLETE',
      'INVALID_PROFILE',
      'OVERVIEW_INCOMPLETE',
      'RUNS_NOT_STARTED',
      'WORDPRESS_SCHEMA_DEPLOY_INCOMPLETE',
    ]))

    const reportedAs = new Map<string, unknown>()
    for (const code of codes) {
      mocks.trackFinished.mockReset()
      mocks.dispatch.mockRejectedValueOnce(new CliError({ code, message: 'x', exitCode: 1 }))
      mocks.buildSetupState.mockReturnValue(beforeState)
      await runCli(['google'])
      reportedAs.set(code, mocks.trackFinished.mock.calls[0]?.[0]?.errorCode)
    }
    expect([...reportedAs].filter(([code, reported]) => reported !== code)).toEqual([])
  })

  it('reports the code of a contracts AppError a command threw, and its exit code', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const [error, code] of [[validationError('bad input'), 'VALIDATION_ERROR'], [notFound('Project', 'demo'), 'NOT_FOUND']] as const) {
      mocks.trackFinished.mockReset()
      mocks.dispatch.mockRejectedValueOnce(error)
      mocks.buildSetupState.mockReturnValue(beforeState)
      await expect(runCli(['run', 'demo'])).resolves.toBe(1)
      expect(mocks.trackFinished).toHaveBeenCalledWith(expect.objectContaining({ command: 'run', success: false, errorCode: code }))
    }
  })

  it('collapses untrusted API error codes before telemetry', async () => {
    const error = new CliError({
      code: 'customer-supplied-response-code',
      message: 'secret upstream response body',
      details: { httpStatus: 500 },
      exitCode: 2,
    })
    mocks.dispatch.mockRejectedValueOnce(error)
    mocks.buildSetupState
      .mockReturnValueOnce(beforeState)
      .mockReturnValueOnce(beforeState)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(runCli(['run', 'private-project-name'])).resolves.toBe(2)

    expect(mocks.trackFinished).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'run',
        success: false,
        errorCode: 'API_ERROR',
      }),
    )
    expect(JSON.stringify(mocks.trackFinished.mock.calls)).not.toContain(
      'customer-supplied-response-code',
    )
    expect(consoleError).toHaveBeenCalled()
  })

  it('collapses unregistered commands instead of sending raw argv', async () => {
    mocks.dispatch.mockResolvedValueOnce(false)
    mocks.buildSetupState
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce(undefined)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(runCli(['customer-secret', '--format', 'json'])).resolves.toBe(1)

    expect(mocks.trackEvent).toHaveBeenCalledWith('cli.command', {
      command: 'unknown',
      agent: expect.any(String),
      interactive: expect.any(Boolean),
    })
    expect(mocks.trackFinished).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'unknown',
        success: false,
        errorCode: 'CLI_USAGE_ERROR',
      }),
    )
    expect(JSON.stringify(mocks.trackEvent.mock.calls)).not.toContain(
      'customer-secret',
    )
    expect(JSON.stringify(mocks.trackFinished.mock.calls)).not.toContain(
      'customer-secret',
    )
    expect(consoleError).toHaveBeenCalled()
  })

  it.each(['status', 'enable', 'disable'])('does not emit lifecycle events for telemetry %s controls', async subcommand => {
    mocks.isFirstRun.mockReturnValue(true)
    mocks.dispatch.mockResolvedValueOnce(true)

    await expect(runCli(['telemetry', subcommand])).resolves.toBe(0)

    expect(mocks.trackEvent).not.toHaveBeenCalled()
    expect(mocks.trackFinished).not.toHaveBeenCalled()
    expect(mocks.buildSetupState).not.toHaveBeenCalled()
    expect(mocks.showFirstRunNotice).not.toHaveBeenCalled()
    expect(mocks.getOrCreateAnonymousId).not.toHaveBeenCalled()
  })

  it('does no telemetry work when collection is disabled', async () => {
    mocks.isFirstRun.mockReturnValue(true)
    mocks.isTelemetryEnabled.mockReturnValue(false)
    mocks.dispatch.mockResolvedValueOnce(true)

    await expect(runCli(['status', 'demo'])).resolves.toBe(0)

    expect(mocks.trackEvent).not.toHaveBeenCalled()
    expect(mocks.trackFinished).not.toHaveBeenCalled()
    expect(mocks.buildSetupState).not.toHaveBeenCalled()
    expect(mocks.showFirstRunNotice).not.toHaveBeenCalled()
    expect(mocks.getOrCreateAnonymousId).not.toHaveBeenCalled()
  })

  it.each([
    [['status', 'demo', '--format', 'json'], 'json'],
    [['status', 'demo', '--format', 'jsonl'], 'jsonl'],
    [['status', 'demo', '--format', 'text'], 'text'],
    // No flag and no CANONRY_FORMAT off a terminal: the call is JSON, and so is its notice.
    [['status', 'demo'], 'json'],
  ] as const)('prints the first-run notice in the call\'s format: %j', async (args, format) => {
    mocks.isFirstRun.mockReturnValue(true)
    mocks.dispatch.mockResolvedValueOnce(true)
    vi.stubEnv('CANONRY_FORMAT', undefined)
    const stdoutTTY = process.stdout.isTTY
    process.stdout.isTTY = false
    try {
      await expect(runCli([...args])).resolves.toBe(0)
    } finally {
      process.stdout.isTTY = stdoutTTY
      vi.unstubAllEnvs()
    }

    expect(mocks.showFirstRunNotice).toHaveBeenCalledExactlyOnceWith(format)
  })

  it('hands a provider-less Agent Readiness result to AI Visibility on stderr, even for JSON and with telemetry off', async () => {
    mocks.isTelemetryEnabled.mockReturnValue(false)
    mocks.dispatch.mockResolvedValueOnce(true)
    // A local install: its own database has the project, and no provider.
    mocks.buildSetupState.mockReturnValue({ ...beforeState, project_count: 1 })
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const stdout = vi.spyOn(process.stdout, 'write')

    await expect(runCli(['agent-readiness', 'score', 'demo', '--format', 'json'])).resolves.toBe(0)

    const notices = stderr.mock.calls.map(([chunk]) => String(chunk)).filter(chunk => chunk.includes('"notice"'))
    expect(notices).toHaveLength(1)
    expect(JSON.parse(notices[0]!)).toMatchObject({ notice: { code: 'NO_PROVIDER' } })
    expect(stdout).not.toHaveBeenCalled()
    expect(mocks.trackFinished).not.toHaveBeenCalled()
  })

  it('uses the same post-command state for telemetry and the Agent Readiness notice, fresh on each invocation', async () => {
    const unconfigured = { ...beforeState, project_count: 1 }
    mocks.dispatch.mockResolvedValue(true)
    mocks.buildSetupState.mockResolvedValueOnce(afterState).mockResolvedValueOnce(unconfigured).mockResolvedValue(afterState)
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    const args = ['agent-readiness', 'score', 'demo', '--format', 'json']

    await expect(runCli(args)).resolves.toBe(0)
    expect(mocks.trackFinished).toHaveBeenLastCalledWith(expect.objectContaining({ setupState: unconfigured }))
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('"code":"NO_PROVIDER"'))

    stderr.mockClear()
    await expect(runCli(args)).resolves.toBe(0)
    expect(mocks.trackFinished).toHaveBeenLastCalledWith(expect.objectContaining({ setupState: afterState }))
    expect(stderr).not.toHaveBeenCalled()
  })

  it('reads no setup state for a non-handoff command in a machine format with telemetry off', async () => {
    mocks.isTelemetryEnabled.mockReturnValue(false)
    mocks.dispatch.mockResolvedValueOnce(true)

    await expect(runCli(['agent-readiness', 'progress', 'demo', '--run-id', 'r1', '--format', 'json'])).resolves.toBe(0)

    expect(mocks.buildSetupState).not.toHaveBeenCalled()
  })

  it('waits until init has persisted its install identity before lifecycle telemetry', async () => {
    mocks.isFirstRun.mockReturnValue(true)
    mocks.dispatch.mockResolvedValueOnce(true)
    mocks.buildSetupState.mockReturnValueOnce(afterState)

    await expect(runCli(['init', '--yes'])).resolves.toBe(0)

    expect(mocks.trackEvent).not.toHaveBeenCalled()
    expect(mocks.showFirstRunNotice).not.toHaveBeenCalled()
    expect(mocks.getOrCreateAnonymousId).not.toHaveBeenCalled()
    expect(mocks.trackFinished).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'init',
        success: true,
        setupState: afterState,
      }),
    )
  })

  it('does not emit a terminal event when init fails before disclosure', async () => {
    mocks.dispatch.mockRejectedValueOnce(
      new CliError({
        code: 'INIT_PROVIDER_REQUIRED',
        message: 'provider required',
        exitCode: 1,
      }),
    )
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(runCli(['init', '--yes'])).resolves.toBe(1)

    expect(mocks.trackEvent).not.toHaveBeenCalled()
    expect(mocks.trackFinished).not.toHaveBeenCalled()
    expect(mocks.buildSetupState).not.toHaveBeenCalled()
    expect(consoleError).toHaveBeenCalled()
  })
})
