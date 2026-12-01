import {
  assertFieldPaths,
  FieldSelectionError,
  LIST_COMPLETENESS_KEYS,
  pickFields,
  type FieldPath,
} from '@canonry/canonry-contracts'
import { usageError, type CliFormat } from './cli-error.js'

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
  for (const record of selectLines([...records])) {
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
  console.log(JSON.stringify(selectDocument(value), null, indent))
}

/**
 * Print one JSON document on one line, at a terminal too: the `jsonl` form of
 * a command that returns one object rather than a list of records.
 */
export function printJsonLine(value: unknown): void {
  console.log(JSON.stringify(selectDocument(value)))
}

/**
 * `--fields`: the field paths a CLI call asked for. printJson, printJsonLine
 * and emitJsonl apply it to everything they print, so a command gets field
 * selection by printing through them. Errors and stderr notices are never
 * trimmed.
 */
interface ActiveFieldSelection {
  paths: readonly FieldPath[]
  /** Set once anything is printed through the helpers, so the caller can say when nothing was. */
  applied: boolean
}

let activeFieldSelection: ActiveFieldSelection | undefined

/** Run `body` with `paths` applied to its JSON output; reports whether any JSON went through the helpers. */
export async function withFieldSelection<T>(
  paths: readonly FieldPath[] | undefined,
  body: () => Promise<T>,
): Promise<{ result: T; applied: boolean }> {
  if (!paths) return { result: await body(), applied: false }
  const previous = activeFieldSelection
  const active: ActiveFieldSelection = { paths, applied: false }
  activeFieldSelection = active
  try {
    return { result: await body(), applied: active.applied }
  } finally {
    activeFieldSelection = previous
  }
}

/** A JSONL header line keeps what it is and the fields that say whether more rows exist. */
const JSONL_HEADER_KEEP: readonly string[] = ['kind', ...LIST_COMPLETENESS_KEYS]

/** A JSONL stream may open with a header line whose `kind` ends in `-header`; the records after it are rows. */
function isJsonlHeader(record: unknown): boolean {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return false
  const kind = (record as { kind?: unknown }).kind
  return typeof kind === 'string' && kind.endsWith('-header')
}

function refuseUnknownFields(check: () => void): void {
  try {
    check()
  } catch (error) {
    if (!(error instanceof FieldSelectionError)) throw error
    throw usageError(`Error: ${error.message}`, {
      message: error.message,
      details: { option: 'fields', field: error.field, available: error.available },
    })
  }
}

/** One document: an unknown field is refused before anything prints; a top-level envelope keeps its completeness fields. */
function selectDocument(value: unknown): unknown {
  const active = activeFieldSelection
  if (!active) return value
  active.applied = true
  refuseUnknownFields(() => assertFieldPaths(value, active.paths))
  return pickFields(value, active.paths, { keep: LIST_COMPLETENESS_KEYS })
}

/**
 * JSONL records: each line is trimmed on its own, and fields are checked
 * against the rows. A header line is trimmed without a check, since the
 * fields an agent asks for are usually row fields, and keeps its `kind` and
 * paging fields. A call that prints only a header cannot check anything. A
 * row keeps only what was asked: its own `kind`, where it has one, is data
 * (a run's kind), not a line type.
 */
function selectLines(records: readonly unknown[]): readonly unknown[] {
  const active = activeFieldSelection
  if (!active) return records
  active.applied = true
  refuseUnknownFields(() => assertFieldPaths(records.filter(record => !isJsonlHeader(record)), active.paths, { exempt: JSONL_HEADER_KEEP }))
  return records.map(record => (isJsonlHeader(record) ? pickFields(record, active.paths, { keep: JSONL_HEADER_KEEP }) : pickFields(record, active.paths)))
}
