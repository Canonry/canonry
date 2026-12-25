/**
 * Search whole-row prefixes. The caller supplies nonnegative bounded counts
 * and returns undefined for an oversized page. Always try the entire prefix
 * first: finishing the list can save more cursor space than the last row costs.
 */
export function fitCompactPage<T>(
  requested: number,
  initialSummaryLimit: number,
  attempt: (count: number, summaries: number) => T | undefined,
): T | undefined {
  const full = attempt(requested, initialSummaryLimit)
  if (full !== undefined) return full

  // Reserve space for a row before allocating space to sibling summaries.
  const minimum = Math.min(1, requested)
  let page: T | undefined
  let summaryLimit = 0
  let low = 0
  let high = requested === minimum ? initialSummaryLimit - 1 : initialSummaryLimit
  while (low <= high) {
    const size = Math.floor((low + high) / 2)
    const candidate = attempt(minimum, size)
    if (candidate !== undefined) {
      page = candidate
      summaryLimit = size
      low = size + 1
    } else high = size - 1
  }
  if (requested > minimum && summaryLimit < initialSummaryLimit) {
    const complete = attempt(requested, summaryLimit)
    if (complete !== undefined) return complete
  }
  if (page === undefined) return undefined

  // Both endpoints have already been serialized.
  low = minimum + 1
  high = requested - 1
  while (low <= high) {
    const count = Math.floor((low + high) / 2)
    const candidate = attempt(count, summaryLimit)
    if (candidate !== undefined) {
      page = candidate
      low = count + 1
    } else high = count - 1
  }
  return page
}
