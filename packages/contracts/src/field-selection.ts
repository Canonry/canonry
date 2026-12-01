/**
 * FIELD SELECTION FOR MACHINE OUTPUT (the CLI's `--fields`).
 *
 * An agent that needs three fields of a long list should not pay for the
 * rest. A field path is dotted (`rows.query`); each segment names an object
 * key. Arrays are transparent, so one path applies to every element: `id,status`
 * trims a list of runs and `rows.query` trims the rows inside an envelope. A
 * path that ends on a value keeps the whole value, however deep it is.
 */

/** One dotted field path, split into its segments: `rows.query` is `['rows', 'query']`. */
export type FieldPath = readonly string[]

/**
 * Fields that say whether a list is complete or how to get the next page,
 * as the DTOs name them. A trimmed page keeps them, so it can never read as
 * the whole list.
 */
export const LIST_COMPLETENESS_KEYS: readonly string[] = [
  'total',
  'totalMatching',
  'totalRows',
  'totalEstimate',
  'returned',
  'truncated',
  'rowsCapped',
  'nextCursor',
  'nextOffset',
  'nextPageToken',
]

export class FieldSelectionError extends Error {
  constructor(
    /** The field path that failed, as written. */
    readonly field: string,
    /** The keys that exist where the field was looked for, sorted; empty for a malformed path. */
    readonly available: readonly string[],
    message: string,
  ) {
    super(message)
    this.name = 'FieldSelectionError'
  }
}

/** Parse `id,rows.query` into paths. Blank entries are skipped; `a..b` or `.a` is refused. */
export function parseFieldSelection(spec: string): FieldPath[] {
  const paths: FieldPath[] = []
  for (const entry of spec.split(',')) {
    const field = entry.trim()
    if (!field) continue
    const segments = field.split('.').map(segment => segment.trim())
    if (segments.some(segment => segment === '')) {
      throw new FieldSelectionError(field, [], `"${field}" is not a field path. Join field names with dots, like rows.query`)
    }
    paths.push(segments)
  }
  if (paths.length === 0) throw new FieldSelectionError(spec, [], 'No field named. List fields separated by commas, like id,status or rows.query')
  return paths
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasKey(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key)
}

/** The objects one path segment is looked up on: arrays open into their elements. */
function objectsIn(values: readonly unknown[]): Array<Record<string, unknown>> {
  const objects: Array<Record<string, unknown>> = []
  for (const value of values) {
    if (Array.isArray(value)) objects.push(...objectsIn(value))
    else if (isRecord(value)) objects.push(value)
  }
  return objects
}

/** The first string, number or boolean among values, opening arrays; such a value has no fields. */
function firstScalarIn(values: readonly unknown[]): string | number | boolean | undefined {
  for (const value of values) {
    if (Array.isArray(value)) {
      const inner = firstScalarIn(value)
      if (inner !== undefined) return inner
    } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return value
    }
  }
  return undefined
}

/**
 * Throw `FieldSelectionError` for a path that names a key no object at its
 * level has; the error lists the keys that do exist there. A key counts when
 * any element of a list has it, since list rows do not all carry the same
 * optional fields. A level that holds only an empty list or null cannot be
 * checked with no schema, so the path passes; a level that holds only
 * strings, numbers or booleans has no fields, so a path into it is refused.
 * Paths that start with an `exempt` key are not checked.
 */
export function assertFieldPaths(value: unknown, paths: readonly FieldPath[], options: { exempt?: readonly string[] } = {}): void {
  for (const path of paths) {
    if (options.exempt?.includes(path[0]!)) continue
    let level: unknown[] = [value]
    for (let depth = 0; depth < path.length; depth++) {
      const objects = objectsIn(level)
      if (objects.length === 0) {
        const scalar = firstScalarIn(level)
        if (scalar === undefined) break
        const field = path.slice(0, depth + 1).join('.')
        const holder = depth === 0 ? 'this output' : path.slice(0, depth).join('.')
        throw new FieldSelectionError(field, [], `Unknown field "${field}": ${holder} is a ${typeof scalar}, which has no fields`)
      }
      const key = path[depth]!
      const holders = objects.filter(object => hasKey(object, key))
      if (holders.length === 0) {
        const available = [...new Set(objects.flatMap(object => Object.keys(object)))].sort()
        const field = path.slice(0, depth + 1).join('.')
        const where = depth === 0 ? 'Fields' : `Fields under ${path.slice(0, depth).join('.')}`
        throw new FieldSelectionError(field, available, `Unknown field "${field}". ${where}: ${available.join(', ') || 'none'}`)
      }
      level = holders.map(object => object[key])
    }
  }
}

/**
 * Check paths against a JSONL page: a header line and the rows after it. A
 * path counts when the header or any row has it, so a header-only field
 * (`inventorySummary`) and a row field (`url`) both pass. With no rows, a path
 * the header lacks may be a row field nobody can see, so it passes too.
 */
export function assertPageFieldPaths(header: Record<string, unknown>, rows: readonly unknown[], paths: readonly FieldPath[]): void {
  if (rows.length > 0) {
    assertFieldPaths([header, ...rows], paths)
    return
  }
  assertFieldPaths(header, paths.filter(path => hasKey(header, path[0]!)))
}

/** Selected paths as a tree; `true` marks a path's last segment, which keeps the whole value. */
type FieldTree = Map<string, FieldTree | true>

function buildTree(paths: readonly FieldPath[]): FieldTree {
  const root: FieldTree = new Map()
  for (const path of paths) {
    let node = root
    for (let depth = 0; depth < path.length; depth++) {
      const key = path[depth]!
      const existing = node.get(key)
      if (existing === true) break
      if (depth === path.length - 1) {
        node.set(key, true)
        break
      }
      const child: FieldTree = existing ?? new Map()
      node.set(key, child)
      node = child
    }
  }
  return root
}

function pickTree(value: unknown, tree: FieldTree): unknown {
  if (Array.isArray(value)) return value.map(element => pickTree(element, tree))
  if (!isRecord(value)) return value
  const entries: Array<[string, unknown]> = []
  for (const [key, child] of tree) {
    if (hasKey(value, key)) entries.push([key, child === true ? value[key] : pickTree(value[key], child)])
  }
  // fromEntries defines own properties, so a key such as `__proto__` stays data.
  return Object.fromEntries(entries)
}

/**
 * Keep only `paths` of `value`. A top-level object also keeps whichever
 * `keep` keys it has, selected or not. Unknown paths are skipped here; call
 * `assertFieldPaths` first to refuse them.
 */
export function pickFields(value: unknown, paths: readonly FieldPath[], options: { keep?: readonly string[] } = {}): unknown {
  const picked = pickTree(value, buildTree(paths))
  if (!isRecord(value) || !isRecord(picked) || !options.keep?.length) return picked
  const kept = options.keep
    .filter(key => hasKey(value, key) && !hasKey(picked, key))
    .map((key): [string, unknown] => [key, value[key]])
  return kept.length ? Object.fromEntries([...Object.entries(picked), ...kept]) : picked
}
