import { inclusiveDayCount, shiftIsoCalendarDate, type GscGenerativeAiPerformance } from '@canonry/canonry-contracts'
import type { DatabaseClient } from '@canonry/canonry-db'
import { computeGscPeriodComparison } from './gsc-period-comparison.js'
import { readGscAiDailyTotals } from './gsc-totals.js'

/**
 * How often Google showed the site in its generative AI features, over the days
 * of an inclusive window that a sync has read. Null when it has read none.
 *
 * `earliestDataDate` is the project's first stored Search Console day. The first
 * sync reads every AI day Google has, but only a month of the search figures these
 * are a part of, so the days before that one stay out.
 */
export function readGscGenerativeAi(
  db: DatabaseClient,
  projectId: string,
  startDate: string,
  endDate: string,
  earliestDataDate: string | null,
): GscGenerativeAiPerformance | null {
  const read = readGscAiDailyTotals(db, projectId, '', endDate)
  const from = earliestDataDate !== null && earliestDataDate > startDate ? earliestDataDate : startDate
  const daily = read.filter(day => day.date >= from)
  const [first] = daily
  if (!first) return null
  const window = { startDate: first.date, endDate: daily.at(-1)!.date }
  const clicks = daily.reduce((sum, day) => sum + day.clicks, 0)
  const impressions = daily.reduce((sum, day) => sum + day.impressions, 0)

  const span = inclusiveDayCount(window.startDate, window.endDate)!
  const priorStart = shiftIsoCalendarDate(window.startDate, -span)
  const bothPeriods = read.filter(day => day.date >= priorStart)
  const firstWithImpressions = read.find(day => day.impressions > 0)?.date
  const hadData = [earliestDataDate, firstWithImpressions].some(date => date != null && date <= priorStart)
  return {
    window,
    totals: { clicks, impressions, ctr: clickRate(clicks, impressions), days: daily.length },
    daily: daily.map(day => ({ ...day, ctr: clickRate(day.clicks, day.impressions) })),
    periodComparison: comparesAiPeriods(span * 2 - bothPeriods.length, hadData)
      ? computeGscPeriodComparison(
          bothPeriods.map(day => ({ ...day, position: null, fromPropertyTotals: true })),
          { startDate: priorStart, endDate: window.endDate, basis: 'prior-window' },
        )
      : null,
  }
}

/**
 * A change needs every day of both periods, and data by the first of them: for the
 * days before a property existed, Google answers as if it had no impression.
 */
function comparesAiPeriods(unreadDays: number, hadData: boolean): boolean {
  return unreadDays === 0 && hadData
}

function clickRate(clicks: number, impressions: number): number {
  return impressions > 0 ? clicks / impressions : 0
}
