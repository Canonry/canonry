import { usageError, type CliFormat } from './cli-error.js'

/**
 * HOW THE CLI CHOOSES ITS OUTPUT FORMAT.
 *
 * Agents are the CLI's main users, so the default follows where stdout goes:
 * JSON when it is not a terminal (an agent's shell tool, a pipe, a script) and
 * text at a terminal, the switch `gh` makes. An explicit `--format` wins, then
 * `CANONRY_FORMAT`, which forces either for an environment whose agent runs
 * behind a terminal. Help is the exception: it stays text unless `--format`
 * asks otherwise, since the full JSON catalog is far too large to send to an
 * agent unasked. So is a command that keeps text by default (`textByDefault`):
 * its errors and notices follow the text it prints.
 */

/** Values `--format` and `CANONRY_FORMAT` accept for command output. */
export const CLI_OUTPUT_FORMATS: readonly CliFormat[] = ['text', 'json', 'jsonl']

/** Forces the output format when `--format` is not given. */
export const CLI_FORMAT_ENV = 'CANONRY_FORMAT'

export function isCliOutputFormat(value: unknown): value is CliFormat {
  return value === 'text' || value === 'json' || value === 'jsonl'
}

export type CliFormatSource = 'flag' | 'env' | 'command' | 'destination'

export interface ResolvedCliFormat {
  format: CliFormat
  /** What decided it: an explicit `--format`, `CANONRY_FORMAT`, a command that keeps text, or whether stdout is a terminal. */
  source: CliFormatSource
}

/**
 * The output format for one CLI call: the format of its stdout, and of the
 * errors and notices it writes to stderr. `flag` is the call's `--format`
 * value; a value outside text, json and jsonl is the command's to refuse, and
 * the default applies. A command whose `--format` names something else (the
 * file `results export` writes) passes no flag. `textByDefault` is the
 * command's own default, which `CANONRY_FORMAT` does not override. An unknown
 * `CANONRY_FORMAT` is a usage error: a forced format that silently fell back
 * would hand an agent text it cannot parse.
 */
export function resolveCliFormat(input: { flag?: string; env?: string; stdoutIsTTY: boolean; textByDefault?: boolean }): ResolvedCliFormat {
  if (isCliOutputFormat(input.flag)) return { format: input.flag, source: 'flag' }
  const env = input.env?.trim()
  let forced: CliFormat | undefined
  if (env) {
    if (!isCliOutputFormat(env)) {
      throw usageError(`Error: ${CLI_FORMAT_ENV} must be text, json or jsonl (got "${env}")`, {
        message: `${CLI_FORMAT_ENV} must be text, json or jsonl`,
        details: { variable: CLI_FORMAT_ENV, value: env },
      })
    }
    forced = env
  }
  if (input.textByDefault) return { format: 'text', source: 'command' }
  if (forced) return { format: forced, source: 'env' }
  return destinationFormat(input.stdoutIsTTY)
}

/** JSON off a terminal, text at one: the default before any flag or variable. */
export function destinationFormat(stdoutIsTTY: boolean): ResolvedCliFormat {
  return { format: stdoutIsTTY ? 'text' : 'json', source: 'destination' }
}

/**
 * A global option's value read the way the command's parseArgs will read it,
 * for code that needs it before the command parses (the output format, help's
 * access filter): `--name value` or `--name=value`, the last one wins, and
 * nothing after the `--` end-of-options marker counts. Undefined when the
 * option is not passed; null when it is passed without a value anywhere
 * (`--name` last, or followed by another option), which parseArgs refuses.
 */
export function readGlobalOption(args: readonly string[], name: string): string | null | undefined {
  const flag = `--${name}`
  let value: string | null | undefined
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    if (arg === '--') break
    if (arg.startsWith(`${flag}=`)) {
      if (value !== null) value = arg.slice(flag.length + 1)
    } else if (arg === flag) {
      const next = args[index + 1]
      // parseArgs takes a lone `-` as a value but refuses one that looks like an option.
      if (next === undefined || (next.length > 1 && next.startsWith('-'))) {
        value = null
      } else {
        if (value !== null) value = next
        index++
      }
    }
  }
  return value
}

/**
 * Whether a boolean global flag is passed, by `--name` or its one-letter
 * `-short` form, read the way parseArgs will: nothing after `--` counts.
 */
export function globalFlagPassed(args: readonly string[], name: string, short?: string): boolean {
  const flag = `--${name}`
  const shortFlag = short === undefined ? undefined : `-${short}`
  for (const arg of args) {
    if (arg === '--') return false
    if (arg === flag || arg === shortFlag) return true
  }
  return false
}

/** `--help` or `-h` before `--`. After it, either is the command's text: `search demo -- --help` searches for `--help`. */
export function helpFlagPassed(args: readonly string[]): boolean {
  return globalFlagPassed(args, 'help', 'h')
}

/** `--version` or `-v` before `--`. After it, either is the command's text: `search demo -- -v` searches for `-v`. */
export function versionFlagPassed(args: readonly string[]): boolean {
  return globalFlagPassed(args, 'version', 'v')
}
