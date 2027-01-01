import {
  GscReportScopes, GscReportTypes, inclusiveDayCount, roundRatio, shiftIsoCalendarDate, type GscGenerativeAiPerformance,
} from '@canonry/canonry-contracts'
import type { DatabaseClient } from '@canonry/canonry-db'
import { computeGscPeriodComparison } from './gsc-period-comparison.js'
import { readGscReportCoverage, readGscReportPeriod } from './gsc-totals.js'

/**
 * How often Google showed the site in its generative AI features in web search
 * (AI Overviews and AI Mode), over the days of an inclusive window that a sync
 * has read. Null when it has read none.
 *
 * `earliestDataDate` is the project's first stored Search Console day. A sync
 * reads every AI day Google has. The search figures these are a part of can start
 * later, as after a sync of only some days, so the days before that one stay out.
 */
export function readGscGenerativeAi(
  db: DatabaseClient,
  projectId: string,
  startDate: string,
  endDate: string,
  earliestDataDate: string | null,
): GscGenerativeAiPerformance | null {
  const report = { scope: GscReportScopes.generativeAi, type: GscReportTypes.web }
  const read = readGscReportCoverage(db, projectId, report)
  if (!read) return null
  const window = {
    startDate: [startDate, earliestDataDate ?? '', read.coveredFrom].sort().at(-1)!,
    endDate: [endDate, read.coveredThrough].sort()[0]!,
  }
  if (window.startDate > window.endDate) return null

  // A change needs every day of both periods. A day nobody read is not a zero.
  const priorStart = shiftIsoCalendarDate(window.startDate, -inclusiveDayCount(window.startDate, window.endDate)!)
  const comparable = read.coveredFrom <= priorStart
  const days = readGscReportPeriod(db, projectId, report, comparable ? priorStart : window.startDate, window.endDate)
  const daily = days.filter(day => day.date >= window.startDate)
  const clicks = daily.reduce((sum, day) => sum + day.clicks, 0)
  const impressions = daily.reduce((sum, day) => sum + day.impressions, 0)
  return {
    window,
    totals: { clicks, impressions, ctr: clickRate(clicks, impressions), days: daily.length },
    daily: daily.map(({ date, clicks, impressions }) => ({ date, clicks, impressions, ctr: clickRate(clicks, impressions) })),
    periodComparison: comparable
      ? computeGscPeriodComparison(
          days.map(day => ({ ...day, position: null, fromPropertyTotals: true })),
          { startDate: priorStart, endDate: window.endDate, basis: 'prior-window' },
        )
      : null,
  }
}

/** The part of all traffic that came from AI features. Null when the two cannot be compared. */
export function gscAiShare(ai: number, overall: number, countedAlike: boolean): number | null {
  return isPartOfTraffic(ai, overall, countedAlike) ? roundRatio(ai / overall, 'fraction') : null
}

/** A share needs some traffic, counted the same way as the part. A part larger than it was counted another way too. */
function isPartOfTraffic(ai: number, overall: number, countedAlike: boolean): boolean {
  return countedAlike && overall > 0 && ai <= overall
}

export function clickRate(clicks: number, impressions: number): number {
  return impressions > 0 ? clicks / impressions : 0
}
