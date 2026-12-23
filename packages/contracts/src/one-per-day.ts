import { formatIsoDateInTimeZone } from './formatting.js'

const HOUR_MS = 3_600_000
const easternDay = (at: string) => formatIsoDateInTimeZone(at, 'America/New_York')

/**
 * Whether one point stands for both checks: they are on the same Eastern day, or less than 20
 * hours apart. Short of 24, because a daily check can start early, or have started late the day
 * before. At midnight a check that starts a moment early shares its day with the one before it.
 */
function sameDay(earlier: string, later: string): boolean {
  const gap = Date.parse(later) - Date.parse(earlier)
  return gap < 20 * HOUR_MS || (gap < 23 * HOUR_MS && easternDay(earlier) === easternDay(later))
}

/**
 * Checks from oldest to newest as one a day, each with the earlier ones it stands for. Goes back
 * from the newest and measures from the last one kept, never from the next one: otherwise two
 * checks a day join into one that spans the whole history.
 */
export function onePerDay<T extends { createdAt: string }>(checks: readonly T[]): { last: T; others: T[] }[] {
  const days: { last: T; others: T[] }[] = []
  for (const check of [...checks].reverse()) {
    const kept = days[0]
    if (kept && sameDay(check.createdAt, kept.last.createdAt)) kept.others.unshift(check)
    else days.unshift({ last: check, others: [] })
  }
  return days
}
