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
 * the whole list. A DTO key that reads like one (a total, a cut flag, a
 * cursor) must be listed here or named as something else in
 * `test/field-selection.test.ts`, which reads every key in this package.
 */
export const LIST_COMPLETENESS_KEYS: readonly string[] = [
  // How far a page reaches and where the next one starts.
  'total',
  'totalMatching',
  'totalRows',
  'totalEstimate',
  'totalPages',
  'returned',
  'offset',
  'nextCursor',
  'nextOffset',
  'nextPageToken',
  'nextAttemptCursor',
  'attemptCount',
  // Whether a list was cut, or how much of it was left out.
  'truncated',
  'rowsCapped',
  'breakdownCapped',
  'sampled',
  'detailsOmitted',
  'omittedNodes',
  'omittedEdges',
  'omittedFindings',
  'truncatedDomainCount',
  'truncatedCitedSlots',
  'candidatesTruncated',
  'examplesTruncated',
  'excerptsTruncated',
  'inboundTruncated',
  'outboundTruncated',
  'marketsTruncated',
  'providersTruncated',
  'questionsTruncated',
  'recommendationsTruncated',
  'recommendedInsteadTruncated',
  'resultsTruncated',
  'sourcesTruncated',
  // The full size of one named list, beside the part returned.
  'candidatesTotal',
  'citedDomainsTotal',
  'domainTotal',
  'eventTotal',
  'excludedTotal',
  'groupTotal',
  'landingPagesTotal',
  'matchingMonthDayTotal',
  'namedInsteadInAnswerTextTotal',
  'namedInsteadTotal',
  'observedNamesTotal',
  'providerTotal',
  'questionTotal',
  'recommendedInsteadTotal',
  'totalAccessible',
  'totalAgents',
  'totalCandidates',
  'totalDates',
  'totalEdges',
  'totalEvents',
  'totalGroups',
  'totalHits',
  'totalJourneys',
  'totalMarkets',
  'totalNodes',
  'totalProperties',
  'totalVisitors',
  'totalVisits',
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

/**
 * Whether `key` is a field of the printed JSON: an own property whose value is
 * not undefined. JSON.stringify drops an undefined value, so a key spread in
 * as `{ window: opts.window }` with no window never prints and cannot be
 * selected.
 */
function hasField(value: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key) && value[key] !== undefined
}

/** The fields of an object as they print, in key order. */
function fieldsOf(value: Record<string, unknown>): string[] {
  return Object.keys(value).filter(key => value[key] !== undefined)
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
 * A key whose value is undefined does not print, so it is not a field.
 */
export function assertFieldPaths(value: unknown, paths: readonly FieldPath[]): void {
  for (const path of paths) {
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
      const holders = objects.filter(object => hasField(object, key))
      if (holders.length === 0) {
        const available = [...new Set(objects.flatMap(fieldsOf))].sort()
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
  assertFieldPaths(header, paths.filter(path => hasField(header, path[0]!)))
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

/** The keys that point at the next page; an object of scalars holding one describes a page. */
const NEXT_PAGE_KEYS: readonly string[] = ['nextCursor', 'nextOffset', 'nextPageToken', 'nextAttemptCursor']

/**
 * A page record beside the list it pages, such as `eventRows: { total,
 * returned, truncated, nextCursor }` next to `events`: scalar values only,
 * one of them a next-page key.
 */
function isPageRecord(value: unknown): boolean {
  return isRecord(value)
    && NEXT_PAGE_KEYS.some(key => hasField(value, key))
    && Object.values(value).every(entry => entry === null || typeof entry !== 'object')
}

/**
 * Pick `tree` out of `value`. With `keep`, page context survives at every
 * level: the top-level object keeps its `keep` keys, and any object that
 * holds a selected list (`evidence: { items, nextCursor }`) keeps its
 * completeness keys. Both also keep page records beside the list. A trimmed
 * page then never reads as the whole list, however deep the list sits.
 */
function pickTree(value: unknown, tree: FieldTree, keep: readonly string[] | undefined, top: boolean): unknown {
  if (Array.isArray(value)) return value.map(element => pickTree(element, tree, keep, false))
  if (!isRecord(value)) return value
  const entries: Array<[string, unknown]> = []
  let holdsSelectedList = false
  for (const [key, child] of tree) {
    if (!hasField(value, key)) continue
    if (Array.isArray(value[key])) holdsSelectedList = true
    entries.push([key, child === true ? value[key] : pickTree(value[key], child, keep, false)])
  }
  if (keep && (top || holdsSelectedList)) {
    const picked = new Set(entries.map(([key]) => key))
    const pageKeys = top ? keep : LIST_COMPLETENESS_KEYS
    for (const key of pageKeys) {
      if (hasField(value, key) && !picked.has(key)) {
        entries.push([key, value[key]])
        picked.add(key)
      }
    }
    for (const [key, entry] of Object.entries(value)) {
      if (!picked.has(key) && isPageRecord(entry)) entries.push([key, entry])
    }
  }
  // fromEntries defines own properties, so a key such as `__proto__` stays data.
  return Object.fromEntries(entries)
}

/**
 * Keep only `paths` of `value`. With `keep`, page context is kept too: the
 * top-level object keeps whichever `keep` keys it has, and every list on a
 * selected path keeps the completeness keys and page records beside it,
 * selected or not. Unknown paths are skipped here; call `assertFieldPaths`
 * first to refuse them.
 */
export function pickFields(value: unknown, paths: readonly FieldPath[], options: { keep?: readonly string[] } = {}): unknown {
  return pickTree(value, buildTree(paths), options.keep, true)
}
