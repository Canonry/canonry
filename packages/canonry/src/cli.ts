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
import { buildSetupState, type SetupState } from './setup-state.js'
import { cliRuntimeContext } from './runtime-context.js'
import type { CliFormat } from './cli-error.js'
import { CliError, exitCodeFor, printCliError, usageError } from './cli-error.js'
import { acceptedFormats, accessFilterFromArgs, dispatchRegisteredCommand, findCommandSpec } from './cli-dispatch.js'
import { CLI_FORMAT_ENV, CLI_OUTPUT_FORMATS, globalFlagPassed, helpFlagPassed, isCliOutputFormat, readGlobalOption, resolveCliFormat, resolveFieldSelection, versionFlagPassed } from './cli-format.js'
import { withFieldSelection } from './cli-output.js'
import type { CliCommandSpec } from './cli-dispatch.js'
import { REGISTERED_CLI_COMMANDS } from './cli-commands.js'
import { resolveCliAccess } from './cli-access.js'
import { AppError, OperationAccesses, type FieldPath } from '@canonry/canonry-contracts'
import { checkLatestVersionForCli, formatUpdateNotice, notePrintedUpdateAvailable, readCachedUpdateAvailable } from './update-check.js'
import { buildSetupNudgeLine } from './setup-nudge.js'
import { runPendingServeHandoff } from './serve-handoff.js'
import { PACKAGE_VERSION } from './package-version.js'

const LEADING_GLOBAL_FLAGS = ['--stored-only', '--dry-run', '--trace']
const LEADING_GLOBAL_VALUE_OPTIONS = ['--format', '--fields', '--access']

/**
 * Move global options placed before the command to where the dispatcher parses
 * them: after the command and its arguments, ahead of any `--` end-of-options
 * marker. `--format json` and `--format=json` both move; a value option with
 * no usable value stays put, for the format reader to refuse.
 */
function normalizeLeadingGlobalOptions(args: readonly string[]): string[] {
  const leading: string[] = []
  let index = 0
  while (index < args.length) {
    const arg = args[index]!
    if (LEADING_GLOBAL_FLAGS.includes(arg) || LEADING_GLOBAL_VALUE_OPTIONS.some(option => arg.startsWith(`${option}=`))) {
      leading.push(arg)
      index += 1
      continue
    }
    if (LEADING_GLOBAL_VALUE_OPTIONS.includes(arg)) {
      const value = args[index + 1]
      if (value === undefined || (value.length > 1 && value.startsWith('-'))) break
      leading.push(arg, value)
      index += 2
      continue
    }
    break
  }
  if (leading.length === 0) return [...args]
  const rest = args.slice(index)
  const terminator = rest.indexOf('--')
  return terminator < 0 ? [...rest, ...leading] : [...rest.slice(0, terminator), ...leading, ...rest.slice(terminator)]
}

function storedOnlyRequested(args: readonly string[]): boolean {
  return globalFlagPassed(args, 'stored-only') || ['1', 'true'].includes((process.env.CANONRY_STORED_ONLY ?? '').toLowerCase())
}

function storedOnlyEarlyRefusal(args: readonly string[]): CliError | null {
  if (!storedOnlyRequested(args)) return null
  if (helpFlagPassed(args) || versionFlagPassed(args)) return null
  const spec = findCommandSpec(args, REGISTERED_CLI_COMMANDS)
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
  return findCommandSpec(args, specs)?.path.join('.') ?? 'unknown'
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
  'WEBFLOW_PAGE_META_INCOMPLETE',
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
  // `backfill answer-visibility` found the database write lock taken by
  // another process through every try at a chunk.
  'DATABASE_LOCKED',
  // `backfill answer-visibility` saw a project's names change more times
  // than it starts over for.
  'PROJECT_NAMES_CHANGED',
  'BACKFILL_INCOMPLETE',
  // `snapshot` got its answers but could not save the file it was asked for.
  'SNAPSHOT_SAVE_FAILED',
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

/**
 * The format help prints in: the call's, which is text unless --format names
 * text, json or jsonl, or --fields asks for JSON (in its line form under
 * CANONRY_FORMAT=jsonl). Help and --version run no command, so no command's
 * format check sees the value; a value neither can print (yaml, csv) is
 * refused here, as a command refuses one, instead of printing text and
 * exiting 0.
 */
function helpFormatOf(formatFlag: string | undefined, callFormat: CliFormat): CliFormat {
  if (formatFlag === undefined || isCliOutputFormat(formatFlag)) return callFormat
  const message = `--format must be one of ${CLI_OUTPUT_FORMATS.join(', ')}`
  throw usageError(`Error: ${message} (got "${formatFlag}")`, { message, details: { format: formatFlag } })
}

/** `--format` passed with no value; parseArgs refuses it too, but help and --version never parse. */
function formatValueMissing(accepted: readonly string[]): CliError {
  const message = `--format needs a value: ${accepted.join(', ')}`
  return usageError(`Error: ${message}`, { message, details: { option: 'format' } })
}

/** Printed on stderr when `--fields` was passed but the command printed nothing it could trim. */
const FIELDS_NOT_APPLIED_NOTICE = `${JSON.stringify({
  notice: {
    code: 'FIELDS_NOT_APPLIED',
    message: '--fields was not applied: this command printed no JSON document or JSONL record to trim',
  },
})}\n`

export async function runCli(args = process.argv.slice(2)): Promise<number> {
  args = normalizeLeadingGlobalOptions(args)
  // JSON off a terminal, text at one; --format, then CANONRY_FORMAT, override
  // it, and --fields asks for JSON (cli-format.ts). The format is the call's,
  // not only its stdout's: the errors and notices on stderr follow it. Help,
  // --version and a command that keeps text (textByDefault) print text unless
  // --format or --fields asks otherwise, and a command whose --format names
  // the file it writes (fileFormats) prints in the default format whatever
  // that file is.
  const formatOption = readGlobalOption(args, 'format')
  const fields = readGlobalOption(args, 'fields') !== undefined
  const spec = findCommandSpec(args, REGISTERED_CLI_COMMANDS)
  // A --help, -h, --version or -v after `--` is the command's text, not a flag.
  const printsHelpOrVersion = args.length === 0 || args[0] === 'help' || helpFlagPassed(args) || versionFlagPassed(args)
  const stdoutIsTTY = Boolean(process.stdout.isTTY)
  const textByDefault = printsHelpOrVersion || spec?.textByDefault === true
  let format: CliFormat
  try {
    format = resolveCliFormat({
      flag: spec?.fileFormats && !printsHelpOrVersion ? undefined : formatOption ?? undefined,
      env: process.env[CLI_FORMAT_ENV],
      stdoutIsTTY,
      textByDefault,
      fields,
    }).format
  } catch (error) {
    printCliError(error, resolveCliFormat({ stdoutIsTTY, textByDefault, fields }).format)
    return exitCodeFor(error)
  }
  if (formatOption === null) {
    const error = formatValueMissing(printsHelpOrVersion ? CLI_OUTPUT_FORMATS : acceptedFormats(spec))
    printCliError(error, format)
    return error.exitCode
  }
  let fieldPaths: FieldPath[] | undefined
  try {
    fieldPaths = resolveFieldSelection(args, formatOption)
  } catch (error) {
    printCliError(error, format)
    return exitCodeFor(error)
  }
  // The JSON helpers in cli-output.ts trim what the command prints. A command
  // that prints JSON some other way (results export --output -) is not trimmed,
  // and the notice says so instead of letting the full output pass for a
  // selection.
  const helpFormat = (): CliFormat => helpFormatOf(formatOption, format)
  const { result: exitCode, applied } = await withFieldSelection(fieldPaths, () => runCommand(args, format, helpFormat))
  if (fieldPaths && exitCode === 0 && !applied) process.stderr.write(FIELDS_NOT_APPLIED_NOTICE)
  return exitCode
}

/** Runs one CLI call. `helpFormat` is checked only when help or --version runs, since only they lack a command to check --format. */
async function runCommand(args: string[], format: CliFormat, helpFormat: () => CliFormat): Promise<number> {
  const storedOnlyMode = storedOnlyRequested(args)
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    try {
      printCliCatalog(REGISTERED_CLI_COMMANDS, helpFormat(), undefined, accessFilterFromArgs(args))
      return 0
    } catch (error) {
      printCliError(error, format)
      return exitCodeFor(error)
    }
  }

  if (versionFlagPassed(args)) {
    try {
      // The version prints bare whatever the format; a --format value it could not print is still refused.
      helpFormat()
    } catch (error) {
      printCliError(error, format)
      return exitCodeFor(error)
    }
    console.log(PACKAGE_VERSION)
    return 0
  }

  const earlyRefusal = storedOnlyEarlyRefusal(args)
  if (earlyRefusal) {
    printCliError(earlyRefusal, format)
    return earlyRefusal.exitCode
  }

  const command = args[0]!
  const isHelpRequest = command === 'help' || helpFlagPassed(args)
  if (isHelpRequest) {
    try {
      if (!await dispatchRegisteredCommand(args, helpFormat(), REGISTERED_CLI_COMMANDS)) throw usageError(`Unknown command group: ${command}`)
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
    showFirstRunNotice(format)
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
      let setupState: SetupState | undefined
      if (shouldTrackCommand) {
        const durationMs = Date.now() - commandStartedAt
        setupState = await buildSetupState()
        trackCliCommandFinished({ command: resolvedCommand, success: true, durationMs, setupState })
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
          getSetupState: shouldTrackCommand ? () => setupState : buildSetupState,
        })
        if (nudge) process.stderr.write(nudge)
      }
      // Init's dashboard handoff, honored only after init's own lifecycle
      // event is on the wire so serve's unbounded runtime cannot pollute
      // init's duration bucket.
      await runPendingServeHandoff()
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
