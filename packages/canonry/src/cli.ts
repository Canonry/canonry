#!/usr/bin/env node --import tsx
import { printCliCatalog } from './cli-catalog.js'
import { pathToFileURL } from 'node:url'
import {
  trackEvent,
  trackCliCommandFinished,
  isTelemetryEnabled,
  isFirstRun,
  getOrCreateAnonymousId,
  showFirstRunNotice,
  detectAndTrackUpgrade,
} from './telemetry.js'
import { autoSyncSkills, formatAutoSyncNotice } from './skills-autosync.js'
import { buildSetupState } from './setup-state.js'
import { cliRuntimeContext } from './runtime-context.js'
import type { CliFormat } from './cli-error.js'
import { CliError, exitCodeFor, printCliError, usageError } from './cli-error.js'
import { accessFilterFromArgs, dispatchRegisteredCommand } from './cli-dispatch.js'
import type { CliCommandSpec } from './cli-dispatch.js'
import { REGISTERED_CLI_COMMANDS } from './cli-commands.js'
import { resolveCliAccess } from './cli-access.js'
import { AppError, OperationAccesses } from '@canonry/canonry-contracts'
import { checkLatestVersionForCli, formatUpdateNotice, notePrintedUpdateAvailable, readCachedUpdateAvailable } from './update-check.js'
import { buildSetupNudgeLine } from './setup-nudge.js'
import { runPendingServeHandoff } from './serve-handoff.js'



import { createRequire } from 'node:module'
const _require = createRequire(import.meta.url)
const { version: VERSION } = _require('../package.json') as { version: string }

/** Extract --format flag from args. Returns 'json', 'jsonl', or 'text' (default). */
function extractFormat(cmdArgs: string[]): CliFormat {
  const idx = cmdArgs.indexOf('--format')
  const value = idx !== -1 ? cmdArgs[idx + 1] : cmdArgs.find(arg => arg.startsWith('--format='))?.slice('--format='.length)
  if (value === 'json') return 'json'
  if (value === 'jsonl') return 'jsonl'
  return 'text'
}

/** Move global flags placed before the command to the position the dispatcher parses. */
function normalizeLeadingGlobalOptions(args: readonly string[]): string[] {
  const leading: string[] = []
  let index = 0
  while (index < args.length) {
    const arg = args[index]
    if (arg === '--stored-only' || arg === '--dry-run' || arg === '--trace') {
      leading.push(arg)
      index += 1
      continue
    }
    if (arg === '--format' || arg === '--access') {
      const value = args[index + 1]
      if (value === undefined) break
      leading.push(arg, value)
      index += 2
      continue
    }
    break
  }
  return leading.length === 0 ? [...args] : [...args.slice(index), ...leading]
}

function storedOnlyRequested(args: readonly string[]): boolean {
  return args.includes('--stored-only') || ['1', 'true'].includes((process.env.CANONRY_STORED_ONLY ?? '').toLowerCase())
}

function storedOnlyEarlyRefusal(args: readonly string[]): CliError | null {
  if (!storedOnlyRequested(args)) return null
  if (args.includes('--help') || args.includes('-h') || args.includes('--version') || args.includes('-v')) return null
  const spec = [...REGISTERED_CLI_COMMANDS]
    .sort((a, b) => b.path.length - a.path.length)
    .find(candidate => candidate.path.every((segment, index) => args[index] === segment))
  if (!spec) return null
  const access = resolveCliAccess(spec)
  if (spec.accessFor) return null
  if (access === OperationAccesses.stored) return null
  return new CliError({
    code: 'STORED_ONLY_REFUSED',
    message: `Command "${spec.path.join(' ')}" is ${access}; --stored-only allows saved-data reads only`,
    details: { command: spec.path.join('.'), access },
    exitCode: 1,
  })
}

/**
 * Resolve argv to the longest registered command path. Unknown input is
 * deliberately collapsed to one stable value so typos, project names, and
 * other positional text can never leak into telemetry or explode cardinality.
 */
function resolveCommandIdentifier(
  args: readonly string[],
  specs: readonly CliCommandSpec[],
): string {
  const spec = [...specs]
    .sort((a, b) => b.path.length - a.path.length)
    .find(candidate =>
      candidate.path.every((segment, index) => args[index] === segment),
    )
  return spec?.path.join('.') ?? 'unknown'
}

const TELEMETRY_ERROR_CODES = new Set([
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'VALIDATION_ERROR',
  'AUTH_REQUIRED',
  'AUTH_INVALID',
  'FORBIDDEN',
  'QUOTA_EXCEEDED',
  'PROVIDER_ERROR',
  'NO_PROVIDER',
  'NO_QUERIES',
  'PROVIDERS_FAILING',
  'RUN_IN_PROGRESS',
  'OPERATION_IN_PROGRESS',
  'UNSUPPORTED_KIND',
  'RUN_NOT_CANCELLABLE',
  'NOT_IMPLEMENTED',
  'INTERNAL_ERROR',
  'DELIVERY_FAILED',
  'AGENT_BUSY',
  'MISSING_DEPENDENCY',
  'RUNTIME_STATE_MISSING',
  'RUN_FILL_REFUSED',
  'RUN_FILL_IN_PROGRESS',
  'RUN_FILL_INCOMPLETE',
  'RUN_FAILED',
  // A batch command that failed for some of its items, with the most severe
  // of their exit codes: `run --all` could not start a run for a project,
  // `bing refresh` could not re-inspect a URL, an indexing request or sitemap
  // submission failed, or a page's schema was not deployed.
  'RUNS_NOT_STARTED',
  'BING_REFRESH_INCOMPLETE',
  'GOOGLE_REQUEST_INDEXING_INCOMPLETE',
  'BING_REQUEST_INDEXING_INCOMPLETE',
  'GOOGLE_SUBMIT_SITEMAP_INCOMPLETE',
  'WORDPRESS_SCHEMA_DEPLOY_INCOMPLETE',
  // The other ways such commands end short: `overview --all` could not read
  // every project, sitemap submission stopped between batches, `google
  // request-indexing --wait` ran out of time before Google confirmed, and
  // `wordpress schema deploy` could not use its profile file. Each is named so
  // it is not filed as CLI_ERROR (test/cli-telemetry.test.ts keeps every code
  // these commands throw on this list).
  'OVERVIEW_INCOMPLETE',
  'GOOGLE_SITEMAP_SUBMISSION_PARTIAL',
  'GOOGLE_INDEXING_CONFIRMATION_TIMEOUT',
  'INVALID_PROFILE',
  'API_ERROR',
  'CLI_ERROR',
  'CLI_USAGE_ERROR',
  'CLI_SYSTEM_ERROR',
  'CONNECTION_ERROR',
  // A doctor run that found failing checks did its job; `start` failures say
  // why the server did not come up. Both used to arrive as CLI_ERROR.
  'DOCTOR_CHECKS_FAILED',
  'DAEMON_ALREADY_RUNNING',
  'DAEMON_START_FAILED',
  'DAEMON_START_TIMEOUT',
  'UNEXPECTED_RESPONSE_FORMAT',
  'STORED_ONLY_REFUSED',
  'CONFIG_REQUIRED',
  // `agent ask` streamed a turn that did not finish.
  'AGENT_TURN_FAILED',
  // A file or stdin the caller named could not be read (`cli-input.ts`).
  'FILE_READ_ERROR',
])

/**
 * The code a failed command reports. A `CliError` and a contracts `AppError`
 * both carry one; `exitCodeFor` already reads both, so a `validationError`
 * a command threw reports `VALIDATION_ERROR` here too, not `CLI_ERROR`.
 */
function telemetryErrorCode(err: unknown): string {
  if (!(err instanceof CliError || err instanceof AppError)) return 'CLI_ERROR'
  if (TELEMETRY_ERROR_CODES.has(err.code)) return err.code
  return err instanceof CliError && typeof err.details?.httpStatus === 'number' ? 'API_ERROR' : 'CLI_ERROR'
}

export async function runCli(args = process.argv.slice(2)): Promise<number> {
  args = normalizeLeadingGlobalOptions(args)
  const storedOnlyMode = storedOnlyRequested(args)
  const format = extractFormat(args)
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    try {
      printCliCatalog(REGISTERED_CLI_COMMANDS, format, undefined, accessFilterFromArgs(args))
      return 0
    } catch (error) {
      printCliError(error, format)
      return exitCodeFor(error)
    }
  }

  if (args.includes('--version') || args.includes('-v')) {
    console.log(VERSION)
    return 0
  }

  const earlyRefusal = storedOnlyEarlyRefusal(args)
  if (earlyRefusal) {
    printCliError(earlyRefusal, format)
    return earlyRefusal.exitCode
  }

  const command = args[0]!
  const isHelpRequest = command === 'help' || args.includes('--help') || args.includes('-h')
  if (isHelpRequest) {
    try {
      if (!await dispatchRegisteredCommand(args, format, REGISTERED_CLI_COMMANDS)) throw usageError(`Unknown command group: ${command}`)
      return 0
    } catch (error) {
      printCliError(error, format)
      return exitCodeFor(error)
    }
  }

  // Demo startup must not read a personal config, send telemetry, refresh
  // installed skills, or start an update check on the hosting machine.
  if (command === 'demo') {
    try {
      await dispatchRegisteredCommand(args, format, REGISTERED_CLI_COMMANDS)
      return 0
    } catch (error) {
      printCliError(error, format)
      return exitCodeFor(error)
    }
  }

  // Skip telemetry entirely for help requests — the user is just reading usage

  // First-run telemetry notice (shown once, to stderr).
  // Skip for the `telemetry` command itself — the user may be about to disable it,
  // and we should not create an anonymousId before they get the chance to opt out.
  if (!storedOnlyMode && !isHelpRequest && command !== 'telemetry' && command !== 'init' && isTelemetryEnabled() && isFirstRun()) {
    showFirstRunNotice()
    getOrCreateAnonymousId()
  }

  const resolvedCommand = resolveCommandIdentifier(args, REGISTERED_CLI_COMMANDS)
  const shouldTrackCommand =
    !storedOnlyMode &&
    !isHelpRequest &&
    command !== 'telemetry' &&
    isTelemetryEnabled()
  // `init` creates and persists the install identity itself. Emitting before
  // dispatch would use the config-less machine fallback, then split the same
  // attempt across a new persisted anonymousId. Its post-command lifecycle
  // event is still emitted below.
  const shouldTrackCommandStart = shouldTrackCommand && command !== 'init'

  // Track CLI command usage (fire-and-forget).
  // Skip for `telemetry` commands and help requests.
  // Refresh installed skills when the engine moved under them, or on the
  // re-verify timer. Deliberately OUTSIDE the telemetry gate below: this is a
  // correctness behaviour, and tying it to an analytics opt-in would give the
  // users who opt out a quietly worse product. Never throws, never overwrites a
  // local edit, and prints only when it left one alone.
  if (!storedOnlyMode) {
    void autoSyncSkills().then((result) => {
      const notice = formatAutoSyncNotice(result)
      if (notice && process.stderr.isTTY) console.error(notice)
    })
  }

  if (shouldTrackCommandStart) {
    // Emit `cli.upgraded` once per version bump, before `cli.command`, so
    // upgrade events are correlated with the first command on the new build.
    detectAndTrackUpgrade()
    const setupState = await buildSetupState()
    trackEvent('cli.command', {
      command: resolvedCommand,
      ...(setupState ? { setup_state: setupState } : {}),
      ...cliRuntimeContext(),
    })
  }

  // Update notice for people AND agents. It is printed synchronously from the
  // on-disk cache before the command runs, so it is always the first stderr
  // line and can never interleave with command output; stdout is untouched.
  // The registry refresh runs in the background and only updates the cache,
  // so a new release is announced from the next invocation on. Opt-outs and
  // the 24h TTL live in `update-check.ts`. The shape follows the caller:
  // banner on a terminal, one plain line when captured, one JSON line for
  // `--format json|jsonl`.
  if (!storedOnlyMode && !isHelpRequest && command !== 'telemetry') {
    const update = readCachedUpdateAvailable()
    notePrintedUpdateAvailable(update)
    if (update) {
      process.stderr.write(formatUpdateNotice(update, { format, interactive: Boolean(process.stderr.isTTY) }))
    }
    void checkLatestVersionForCli()
  }

  const commandStartedAt = Date.now()

  try {
    if (await dispatchRegisteredCommand(args, format, REGISTERED_CLI_COMMANDS)) {
      if (shouldTrackCommand) {
        trackCliCommandFinished({
          command: resolvedCommand,
          success: true,
          durationMs: Date.now() - commandStartedAt,
          setupState: await buildSetupState(),
        })
      }
      // The stalled-setup line. Independent of telemetry consent (it is user
      // guidance, not measurement), but LAZY about reading state: control
      // commands and non-interactive runs outside the Agent Readiness handoff must
      // not touch config or the database, and the nudge's own gates guarantee that.
      if (!storedOnlyMode) {
        const nudge = await buildSetupNudgeLine({
          command: resolvedCommand,
          format,
          stderrIsTTY: Boolean(process.stderr.isTTY),
          getSetupState: buildSetupState,
        })
        if (nudge) process.stderr.write(nudge)
      }
      // Init's dashboard handoff, honored only after init's own lifecycle
      // event is on the wire so serve's unbounded runtime cannot pollute
      // init's duration bucket.
      await runPendingServeHandoff(format as CliFormat)
      return 0
    }
    throw usageError(`Error: unknown command: ${command}\nRun "cnry --help" for usage.`, {
      message: `unknown command: ${command}`,
      details: {
        command,
        usage: 'cnry --help',
      },
    })
  } catch (err: unknown) {
    // A failed init has not established the persisted identity or shown the
    // disclosure yet, so it must remain completely silent.
    if (shouldTrackCommand && command !== 'init') {
      trackCliCommandFinished({
        command: resolvedCommand,
        success: false,
        durationMs: Date.now() - commandStartedAt,
        setupState: await buildSetupState(),
        errorCode: telemetryErrorCode(err),
      })
    }
    printCliError(err, format)
    return exitCodeFor(err)
  }
}

export async function main(args = process.argv.slice(2)) {
  const exitCode = await runCli(args)
  if (exitCode !== 0) {
    process.exitCode = exitCode
  }
}

const entrypoint = process.argv[1] ? pathToFileURL(process.argv[1]).href : undefined

if (entrypoint === import.meta.url) {
  void main()
}
