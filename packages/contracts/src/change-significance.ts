/**
 * Shared change-significance predicates from `design/numbers.md`.
 *
 * Keep coloring and real-move ranking on the same thresholds across the API,
 * CLI, MCP, and dashboard instead of repeating threshold checks in each surface.
 */

export interface CountRatePoint {
  numerator: number
  denominator: number
}

const MIN_ANSWER_DELTA = 2
const RATE_DENOMINATOR_SCALE = 20n // 1/20 = 0.05 = 5 percentage points
const MIN_RATE_DELTA = 0.05
const MIN_DAILY_BASELINE = 100
const DAILY_DENOMINATOR_SCALE = 10n // 1/10 = 0.10 = 10%

function isValidCountPoint(point: CountRatePoint): boolean {
  return Number.isFinite(point.numerator)
    && Number.isFinite(point.denominator)
    && point.numerator >= 0
    && point.denominator > 0
}

/**
 * True when an AI Visibility change between two checks counted on matched
 * answers is worth coloring: strictly more than 2 answers moved AND the rate
 * moved by at least 5 percentage points, with the same AI models.
 */
export function isRealChange(
  previous: CountRatePoint,
  current: CountRatePoint,
  sameModels: boolean,
): boolean {
  if (!sameModels) return false
  if (!isValidCountPoint(previous) || !isValidCountPoint(current)) return false
  if (Math.abs(current.numerator - previous.numerator) <= MIN_ANSWER_DELTA) return false

  if (
    Number.isSafeInteger(previous.numerator)
    && Number.isSafeInteger(previous.denominator)
    && Number.isSafeInteger(current.numerator)
    && Number.isSafeInteger(current.denominator)
  ) {
    // Exact rational check avoids IEEE-754 misses such as 4/20 - 3/20 < 0.05.
    const diff = BigInt(current.numerator) * BigInt(previous.denominator)
      - BigInt(previous.numerator) * BigInt(current.denominator)
    const absDiff = diff < 0n ? -diff : diff
    return absDiff * RATE_DENOMINATOR_SCALE >= BigInt(current.denominator) * BigInt(previous.denominator)
  }

  const prevRate = previous.numerator / previous.denominator
  const currRate = current.numerator / current.denominator
  return Math.abs(currRate - prevRate) >= MIN_RATE_DELTA
}

/**
 * True when a change between two day-counted totals (visits, clicks, crawls)
 * is worth coloring: at least 100 in the earlier period AND at least a 10% move.
 */
export function isRealDailyChange(previous: number, current: number): boolean {
  if (!Number.isFinite(previous) || !Number.isFinite(current)) return false
  if (previous < MIN_DAILY_BASELINE || current < 0) return false

  if (Number.isSafeInteger(previous) && Number.isSafeInteger(current)) {
    const diff = BigInt(current) - BigInt(previous)
    const absDiff = diff < 0n ? -diff : diff
    return absDiff * DAILY_DENOMINATOR_SCALE >= BigInt(previous)
  }

  return Math.abs(current - previous) * 10 >= previous
}
