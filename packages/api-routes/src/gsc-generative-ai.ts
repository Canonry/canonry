import {
  GscReportScopes, GscReportTypes, inclusiveDayCount, roundRatio, shiftIsoCalendarDate, type GscGenerativeAiPerformance,
} from '@canonry/canonry-contracts'
import type { DatabaseClient } from '@canonry/canonry-db'
import { computeGscPeriodComparison } from './gsc-period-comparison.js'
import { readGscReportDays } from './gsc-totals.js'

/**
 * How often Google showed the site in its generative AI features in web search
 * (AI Overviews and AI Mode), over the days of an inclusive window that a sync
 * has read. Null when it has read none.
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
  const read = readGscReportDays(db, projectId, { scope: GscReportScopes.generativeAi, type: GscReportTypes.web }, '', endDate)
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
    daily: daily.map(({ date, clicks, impressions }) => ({ date, clicks, impressions, ctr: clickRate(clicks, impressions) })),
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
