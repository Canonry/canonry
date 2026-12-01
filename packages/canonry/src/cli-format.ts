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
 * agent unasked.
 */

/** Values `--format` and `CANONRY_FORMAT` accept for command output. */
export const CLI_OUTPUT_FORMATS: readonly CliFormat[] = ['text', 'json', 'jsonl']

/** Forces the output format when `--format` is not given. */
export const CLI_FORMAT_ENV = 'CANONRY_FORMAT'

export function isCliOutputFormat(value: unknown): value is CliFormat {
  return value === 'text' || value === 'json' || value === 'jsonl'
}

export type CliFormatSource = 'flag' | 'env' | 'destination'

export interface ResolvedCliFormat {
  format: CliFormat
  /** What decided it: an explicit `--format`, `CANONRY_FORMAT`, or whether stdout is a terminal. */
  source: CliFormatSource
}

/**
 * The output format for one CLI call. A `--format` value outside text, json
 * and jsonl is left to the command (`results export --format csv` names a file
 * type), and the default applies to everything else it prints. An unknown
 * `CANONRY_FORMAT` is a usage error: a forced format that silently fell back
 * would hand an agent text it cannot parse.
 */
export function resolveCliFormat(input: { flag?: string; env?: string; stdoutIsTTY: boolean }): ResolvedCliFormat {
  if (isCliOutputFormat(input.flag)) return { format: input.flag, source: 'flag' }
  const env = input.env?.trim()
  if (env) {
    if (!isCliOutputFormat(env)) {
      throw usageError(`Error: ${CLI_FORMAT_ENV} must be text, json or jsonl (got "${env}")`, {
        message: `${CLI_FORMAT_ENV} must be text, json or jsonl`,
        details: { variable: CLI_FORMAT_ENV, value: env },
      })
    }
    return { format: env, source: 'env' }
  }
  return destinationFormat(input.stdoutIsTTY)
}

/** JSON off a terminal, text at one: the default before any flag or variable. */
export function destinationFormat(stdoutIsTTY: boolean): ResolvedCliFormat {
  return { format: stdoutIsTTY ? 'text' : 'json', source: 'destination' }
}

/** The raw `--format` value in an argument list (`--format x` or `--format=x`), if any. */
export function formatFlagValue(args: readonly string[]): string | undefined {
  const index = args.indexOf('--format')
  if (index !== -1) return args[index + 1]
  return args.find(arg => arg.startsWith('--format='))?.slice('--format='.length)
}
