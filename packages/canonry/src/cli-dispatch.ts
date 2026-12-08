import { readWindowOptions, windowOptions, type WindowAliases } from './cli-command-helpers.js'
import { parseArgs } from 'node:util'
import type { ParseArgsOptionsConfig } from 'node:util'
import { OperationAccesses, type OperationAccess } from '@canonry/canonry-contracts'
import { CliError, EXIT_USER_ERROR, type CliFormat, usageError } from './cli-error.js'
import { resolveCliAccessForInvocation } from './cli-access.js'
import { CLI_OUTPUT_FORMATS, helpFlagPassed, isCliOutputFormat, readGlobalOption } from './cli-format.js'
import { withOutputFormat } from './cli-output.js'

type CliValue = string | boolean | string[] | boolean[] | undefined

export type CliValues = Record<string, CliValue>

export type CliCommandInput = {
  positionals: string[]
  values: CliValues
  format: CliFormat
  /**
   * True when the user passed `--dry-run`. Only set to `true` for commands
   * that opt in via `CliCommandSpec.supportsDryRun`; for commands that don't,
   * passing `--dry-run` raises a usage error before `run` is invoked, so a
   * command author who reads `input.dryRun` can trust it.
   */
  dryRun: boolean
}

export type CliAccessContext = Pick<CliCommandInput, 'positionals' | 'values' | 'dryRun'>

export type CliCommandSpec = {
  path: readonly string[]
  usage: string
  /** Optional prose shown after usage for contextual `--help` requests. */
  help?: string
  options?: ParseArgsOptionsConfig
  allowPositionals?: boolean
  /** Node parse errors can quote an argument that accidentally contains a credential. */
  redactParseErrors?: boolean
  /**
   * Whether `--dry-run` is meaningful for this command. The dispatcher rejects
   * `--dry-run` on commands that don't opt in, so agents can rely on the
   * preview semantics actually being implemented (rather than silently
   * ignored, which would risk writes when the agent thought it was previewing).
   */
  supportsDryRun?: boolean
  /** Canonical rolling windows and legacy option names accepted by this command. */
  windows?: readonly string[]
  windowAliases?: WindowAliases
  /** Execution boundary shown in help and the generated catalog. */
  access?: OperationAccess
  /** Resolve access for flags that change a command from a write to a stored preview. */
  accessFor?: (input: CliAccessContext) => OperationAccess
  /**
   * True when this call writes a local file (an export to `--output`).
   * `--fields` is checked when JSON prints, which is after the file is
   * written, so such a call refuses `--fields` before it runs: a typo must
   * never cost a file. `test/cli-fields-file-writes.test.ts` keeps every
   * stored command that writes files declaring it.
   */
  writesLocalFile?: (input: CliAccessContext) => boolean
  /**
   * Path of the canonical command this spec is a deprecated name for. A
   * deprecated alias runs the canonical implementation with the same flags,
   * output and exit codes; help names the canonical command instead.
   */
  deprecatedAliasOf?: readonly string[]
  /**
   * Keep text output unless `--format` is passed. For a command whose text
   * output is a document or a running process (a YAML config, a paste-ready
   * snippet, a server banner with its one-time setup link, `init` reading
   * piped answers), the agent default (JSON off a terminal, `CANONRY_FORMAT`)
   * would change what it produces, not only how it is printed.
   */
  textByDefault?: boolean
  /**
   * The values `--format` takes when it names the file the command writes
   * rather than its output (`results export`: json, csv). Such a command's
   * output, its receipt and errors included, follows the default format, so
   * `--format json` and `--format csv` print the same receipt.
   */
  fileFormats?: readonly string[]
  run: (input: CliCommandInput) => Promise<void> | void
}

function commandId(spec: CliCommandSpec): string {
  return spec.path.join('.')
}

export function commandUsage(spec: CliCommandSpec): string {
  let usage = spec.usage
  if (spec.windows) {
    const selection = `[--window ${spec.windows.join('|')}]`
    if (usage.includes('[--window ')) usage = usage.replace(/\[--window [^\]]+\]/, selection)
    else if (spec.windowAliases?.window === 'period') usage = usage.replace(/\[--period [^\]]+\]/, selection)
    else usage += ` ${selection}`
  }
  for (const key of ['start', 'end'] as const) {
    const alias = spec.windowAliases?.[key]
    if (alias) usage = usage.replace(`--${alias} `, `--${key} `)
  }
  return usage
}

function printCommandHelp(spec: CliCommandSpec): void {
  console.log(`\nUsage:  ${commandUsage(spec)}\n`)
  const access = spec.access ?? OperationAccesses.stored
  console.log(`Access: ${access} (${access === OperationAccesses.live ? 'calls a provider now' : access === OperationAccesses.write ? 'changes server state' : 'uses stored data'})\n`)
  if (spec.deprecatedAliasOf) {
    console.log(`Deprecated: use canonry ${spec.deprecatedAliasOf.join(' ')}. This name still works, with the same flags, output and exit codes.\n`)
  }
  if (spec.help) console.log(`${spec.help}\n`)
  const aliases = Object.entries(spec.windowAliases ?? {}).map(([canonical, alias]) => `--${alias} for --${canonical}`)
  if (aliases.length) console.log(`Aliases: ${aliases.join('; ')}. Do not combine an alias with its canonical flag.\n`)
}

function matchesPath(args: readonly string[], path: readonly string[]): boolean {
  if (args.length < path.length) return false
  return path.every((segment, index) => args[index] === segment)
}

/** The registered command argv names: the longest path that matches its first words. */
export function findCommandSpec(args: readonly string[], specs: readonly CliCommandSpec[]): CliCommandSpec | undefined {
  return [...specs]
    .sort((a, b) => b.path.length - a.path.length)
    .find(candidate => matchesPath(args, candidate.path))
}

export const CLI_GLOBAL_OPTIONS: ParseArgsOptionsConfig = {
  format: { type: 'string' },
  fields: { type: 'string' },
  'dry-run': { type: 'boolean' },
  trace: { type: 'boolean' },
  access: { type: 'string' },
  'stored-only': { type: 'boolean' },
}

export function commandOptions(spec: CliCommandSpec): ParseArgsOptionsConfig {
  return { ...CLI_GLOBAL_OPTIONS, ...spec.options, ...windowOptions({ window: Boolean(spec.windows), dates: Boolean(spec.options?.start || spec.windowAliases?.start), aliases: spec.windowAliases }) }
}

export function accessFilterFromArgs(args: readonly string[]): string | undefined {
  const value = readGlobalOption(args, 'access')
  if (value === null || value === '') throw usageError('--access requires stored, live, or write', { details: { option: 'access' } })
  return value
}

function validateAccessFilter(value: string | undefined): asserts value is OperationAccess | undefined {
  if (value !== undefined && value !== OperationAccesses.stored && value !== OperationAccesses.live && value !== OperationAccesses.write) {
    throw usageError(`Unknown access filter: ${value}`, { details: { access: value } })
  }
}

/**
 * An explicit `--format` wins, unless it names the file the command writes.
 * `--fields` asks for JSON, so it beats a command's text default; otherwise
 * the call's format, or text for a command that keeps it.
 */
function commandFormat(spec: CliCommandSpec, values: CliValues, fallbackFormat: CliFormat): CliFormat {
  if (!spec.fileFormats && isCliOutputFormat(values.format)) return values.format
  if (values.fields !== undefined) return fallbackFormat === 'text' ? 'json' : fallbackFormat
  return spec.textByDefault ? 'text' : fallbackFormat
}

/** The values a command's `--format` takes: its file formats, or text, json and jsonl. */
export function acceptedFormats(spec: CliCommandSpec | undefined): readonly string[] {
  return spec?.fileFormats ?? CLI_OUTPUT_FORMATS
}

function assertKnownFormat(spec: CliCommandSpec, value: CliValue): void {
  if (value === undefined) return
  const accepted = acceptedFormats(spec)
  if (typeof value === 'string' && accepted.includes(value)) return
  const message = `--format must be one of ${accepted.join(', ')}`
  throw usageError(`Error: ${message} (got "${String(value)}")\nUsage: ${commandUsage(spec)}`, {
    message,
    details: { command: commandId(spec), usage: commandUsage(spec), format: value },
  })
}

export function printGroupHelp(group: string, specs: readonly CliCommandSpec[], accessFilter?: OperationAccess): void {
  const parentSpec = specs.find(s => s.path.length === 1 && s.path[0] === group)
  const groupSpecs = specs
    .filter(s => s.path[0] === group && s.path.length > 1 && (!accessFilter || (s.access ?? OperationAccesses.stored) === accessFilter))
    .sort((a, b) => a.path.join(' ').localeCompare(b.path.join(' ')))

  if (groupSpecs.length === 0) {
    if (parentSpec && (!accessFilter || (parentSpec.access ?? OperationAccesses.stored) === accessFilter)) printCommandHelp(parentSpec)
    else if (accessFilter) console.log(`No commands in group "${group}" match access "${accessFilter}".`)
    return
  }

  console.log(`\nUsage:  canonry ${group} <command> [options]\n`)

  // A group made only of deprecated names points at its canonical group once,
  // and each command line below names its own replacement.
  const replacementRoots = new Set(groupSpecs.map(spec => spec.deprecatedAliasOf?.[0]))
  const [replacementRoot] = replacementRoots
  if (replacementRoots.size === 1 && replacementRoot !== undefined) {
    console.log(`Deprecated: use canonry ${replacementRoot}. These names still work, with the same flags, output and exit codes.\n`)
  }

  if (parentSpec && (!accessFilter || (parentSpec.access ?? OperationAccesses.stored) === accessFilter)) {
    const access = parentSpec.access ?? OperationAccesses.stored
    console.log(`  [${access}] ${commandUsage(parentSpec)}\n`)
  }

  console.log('Subcommands:')

  for (const spec of groupSpecs) {
    console.log(`  [${spec.access ?? OperationAccesses.stored}] ${commandUsage(spec)}`)
    if (spec.deprecatedAliasOf) console.log(`      use: canonry ${spec.deprecatedAliasOf.join(' ')}`)
  }

  console.log()
}

/** argv without its help flags. A --help or -h after `--` is the command's text and stays. */
function withoutHelpFlags(args: readonly string[]): string[] {
  const terminator = args.indexOf('--')
  const options = terminator < 0 ? args : args.slice(0, terminator)
  const rest = terminator < 0 ? [] : args.slice(terminator)
  return [...options.filter(arg => arg !== '--help' && arg !== '-h'), ...rest]
}

export async function dispatchRegisteredCommand(
  args: readonly string[],
  fallbackFormat: CliFormat,
  specs: readonly CliCommandSpec[],
): Promise<boolean> {
  // Handle `canonry <command> --help` — show contextual help. A --help or -h
  // after `--` is the command's text, not a help request.
  if (args.length >= 1 && helpFlagPassed(args)) {
    // Strip --help/-h from args for path matching
    const argsWithoutHelp = withoutHelpFlags(args)
    const accessValue = accessFilterFromArgs(argsWithoutHelp)
    validateAccessFilter(accessValue)

    if (fallbackFormat !== 'text') {
      const { printCliCatalog } = await import('./cli-catalog.js')
      const group = argsWithoutHelp.find(arg => !arg.startsWith('--'))
      printCliCatalog(specs, fallbackFormat, group, accessValue)
      return true
    }

    // Try longest-path match first so `canonry run show --help` shows the
    // specific subcommand usage, not the group help.
    const exactMatch = findCommandSpec(argsWithoutHelp, specs)

    if (exactMatch && exactMatch.path.length > 1) {
      // Specific subcommand — show its usage
      if (accessValue !== undefined && (exactMatch.access ?? OperationAccesses.stored) !== accessValue) {
        console.log(`No command "${exactMatch.path.join(' ')}" matches access "${accessValue}".`)
      } else {
        printCommandHelp(exactMatch)
      }
      return true
    }

    // Fall back to group help for `canonry <group> --help`
    const group = argsWithoutHelp[0]
    if (group) {
      const groupSpecs = specs.filter(s => s.path[0] === group && s.path.length > 1)
      if (groupSpecs.length > 0) {
        printGroupHelp(group, specs, accessValue)
        return true
      }
      // Single command — show its usage string
      const single = specs.find(s => s.path.length === 1 && s.path[0] === group)
      if (single) {
        printGroupHelp(group, specs, accessValue)
        return true
      }
    }
  }

  const spec = findCommandSpec(args, specs)

  if (!spec) {
    const root = args[0]
    if (root && specs.some(candidate => candidate.path[0] === root)) {
      if (args.length === 1) {
        printGroupHelp(root, specs)
        return true
      }
      throw usageError(`Error: unknown ${root} subcommand: ${args[1]}`, {
        message: `unknown ${root} subcommand`,
        details: { command: root, subcommand: args[1] },
      })
    }
    return false
  }

  const remainingArgs = args.slice(spec.path.length)
  let values: CliValues
  let positionals: string[]

  try {
    const parsed = parseArgs({
      args: remainingArgs,
      options: commandOptions(spec),
      allowPositionals: spec.allowPositionals ?? true,
    })
    values = parsed.values as CliValues
    positionals = [...parsed.positionals]
  } catch (err) {
    const message = !spec.redactParseErrors && err instanceof Error ? err.message : 'invalid command usage'
    throw usageError(`Error: ${message}\nUsage: ${spec.usage}`, {
      message,
      details: {
        command: commandId(spec),
        usage: spec.usage,
      },
    })
  }

  assertKnownFormat(spec, values.format)

  if (values.access !== undefined && spec.path[0] !== 'help') {
    throw usageError('--access is supported only with help or --help', {
      message: '--access is supported only with help or --help',
      details: { command: commandId(spec), usage: commandUsage(spec) },
    })
  }

  // Flip CANONRY_TRACE on for the rest of this process when --trace was
  // passed. The ApiClient reads the env var to gate its stderr trace
  // output — env var avoids threading a "trace" plumb through every
  // existing command handler.
  if (values.trace === true) {
    process.env.CANONRY_TRACE = '1'
  }

  const dryRunRequested = values['dry-run'] === true
  const access = resolveCliAccessForInvocation(spec, { positionals, values, dryRun: dryRunRequested })
  const storedOnly = values['stored-only'] === true || ['1', 'true'].includes((process.env.CANONRY_STORED_ONLY ?? '').toLowerCase())
  if (storedOnly) {
    process.env.CANONRY_STORED_ONLY = '1'
    if (access !== OperationAccesses.stored) {
      throw new CliError({
        code: 'STORED_ONLY_REFUSED',
        message: `Command "${spec.path.join(' ')}" is ${access}; --stored-only allows saved-data reads only`,
        details: { command: commandId(spec), access },
        exitCode: EXIT_USER_ERROR,
      })
    }
  }

  // --fields can only be checked against the response, so on a write or a
  // provider call a typo would surface after the work was done, and a field
  // error must never cost the result (a key shown once, a paid read).
  if (values.fields !== undefined && access !== OperationAccesses.stored) {
    const what = access === OperationAccesses.write ? 'changes state' : 'calls a provider'
    const message = `--fields works only on commands that read stored data; "${spec.path.join(' ')}" ${what}, so it prints its whole result. Drop --fields.`
    throw usageError(`Error: ${message}`, {
      message,
      details: { option: 'fields', command: commandId(spec), access },
    })
  }
  // A local file is a side effect too: the receipt printed after it is the
  // only JSON there is to trim, and a typo found then would follow a write.
  if (values.fields !== undefined && spec.writesLocalFile?.({ positionals, values, dryRun: dryRunRequested })) {
    const message = `--fields works only on output a command prints; "${spec.path.join(' ')}" writes a file first, so a field typo would be found after the file was written. Drop --fields.`
    throw usageError(`Error: ${message}`, {
      message,
      details: { option: 'fields', command: commandId(spec), writesLocalFile: true },
    })
  }

  if (dryRunRequested && !spec.supportsDryRun) {
    throw usageError(
      `Command "${spec.path.join(' ')}" does not support --dry-run. Either drop the flag, or run a different command that supports preview mode (e.g. ` +
      `\`canonry doctor\` for health checks, \`canonry status <project>\` for read-only state).`,
      {
        message: `Command "${spec.path.join(' ')}" does not support --dry-run`,
        details: { command: commandId(spec), usage: spec.usage },
      },
    )
  }

  const format = commandFormat(spec, values, fallbackFormat)
  if (spec.windows || spec.windowAliases) {
    const selection = readWindowOptions({ positionals, values, format, dryRun: dryRunRequested }, { allowed: spec.windows, aliases: spec.windowAliases, command: commandId(spec), usage: commandUsage(spec) })
    values.window = selection.window
    values.start = selection.startDate
    values.end = selection.endDate
  }

  await withOutputFormat(format, () => spec.run({
    positionals,
    values,
    format,
    dryRun: dryRunRequested,
  }))

  return true
}
