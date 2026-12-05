import type { CliFormat } from './cli-error.js'

/**
 * Emit a list of records as newline-delimited JSON (JSONL / NDJSON) on stdout —
 * one compact JSON object per line, no enclosing array, no pretty-printing.
 *
 * This is canonry's agent-friendly machine format. Instead of
 *
 *   canonry doctor ... --format json 2>/dev/null \
 *     | jq -r '(.checks // .results // [])[] | "\(.status)\t\(.id)\t\(.summary)"'
 *
 * an agent runs `canonry doctor ... --format jsonl` and reads complete,
 * self-contained records one per line. There is no envelope-key to guess
 * (`.checks` vs `.results` vs `.items`), nothing to flatten, and each line
 * stands alone for `grep`, `head`, or a per-line `jq`.
 *
 * Empty input prints nothing — the exit code still conveys success/failure, so
 * "no records" and "failure" stay distinguishable.
 */
export function emitJsonl(records: Iterable<unknown>): void {
  let out = ''
  for (const record of records) {
    out += `${JSON.stringify(record)}\n`
  }
  if (out) process.stdout.write(out)
}

/**
 * The format the running command resolved to, set by the dispatcher. JSONL
 * is one value per line, so under `--format jsonl` a command with no list to
 * stream prints its document on one line, at a terminal too.
 */
let activeOutputFormat: CliFormat | undefined

/** Run a command's body with its resolved format in effect for `printJson`. */
export async function withOutputFormat<T>(format: CliFormat, body: () => T | Promise<T>): Promise<T> {
  const previous = activeOutputFormat
  activeOutputFormat = format
  try {
    return await body()
  } finally {
    activeOutputFormat = previous
  }
}

/**
 * Print one JSON document on stdout: indented at a terminal, compact (one
 * line) everywhere else and under `--format jsonl`. Off a terminal the reader
 * is an agent or a script, which pays for every byte of indentation and
 * parses either form.
 */
export function printJson(value: unknown): void {
  const indent = process.stdout.isTTY && activeOutputFormat !== 'jsonl' ? 2 : undefined
  console.log(JSON.stringify(value, null, indent))
}

/**
 * Print one JSON document on one line, at a terminal too: the `jsonl` form of
 * a command that returns one object rather than a list of records.
 */
export function printJsonLine(value: unknown): void {
  console.log(JSON.stringify(value))
}
