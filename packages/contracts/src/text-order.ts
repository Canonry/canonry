/**
 * Locale-independent string ordering. `compareText` orders by UTF-16 code
 * unit, so unlike `localeCompare` the result never depends on the runtime's
 * locale or ICU data.
 */
export function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

/** The distinct values, sorted with `compareText`. */
export function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareText)
}

/** Keep the first spelling of each value in input order. */
export function dedupeStable(values: readonly string[], caseInsensitive = false): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const key = caseInsensitive ? value.toLowerCase() : value
    if (seen.has(key)) continue
    seen.add(key)
    result.push(value)
  }
  return result
}

export function equalIgnoringCase(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, i) => value.toLowerCase() === right[i]!.toLowerCase())
}
