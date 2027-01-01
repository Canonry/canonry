import { and, eq, sql } from 'drizzle-orm'
import {
  GscReportDimensions, GscReportScopes, GscReportTypes, gscReportValidationError,
  type GscAiReportType, type GscReportBreakdown,
} from '@canonry/canonry-contracts'
import {
  gscAiPageMonths, gscAiPageReads, gscReportBreakdowns, gscSurfaceCoverage, gscSurfaceDailyTotals, type DatabaseClient,
} from '@canonry/canonry-db'

/** One day of the site's web search, as its daily totals have it. */
export interface DemoSearchDay {
  date: string
  clicks: number
  impressions: number
  position: number
}

/** Each search type next to web search, and the part of it in Google's AI features on the first day. */
const TYPES: ReadonlyArray<{ type: GscAiReportType; size: number; aiClicks: number; aiImpressions: number }> = [
  { type: GscReportTypes.web, size: 1, aiClicks: 0.12, aiImpressions: 0.14 },
  { type: GscReportTypes.webMultimodal, size: 0.3, aiClicks: 0.2, aiImpressions: 0.26 },
  { type: GscReportTypes.discover, size: 0.45, aiClicks: 0.07, aiImpressions: 0.09 },
]

/** `total` in whole parts by weight. The parts add up to it. */
function split(total: number, weights: readonly number[]): number[] {
  let weightLeft = weights.reduce((sum, weight) => sum + weight, 0)
  let left = total
  return weights.map((weight) => {
    const part = Math.round(left * weight / weightLeft)
    weightLeft -= weight
    left -= part
    return part
  })
}

/**
 * The report on Google's AI features, as a sync saves it. All web traffic repeats the
 * daily totals, so every page of the demo shows the same figures, and the pages,
 * countries and devices add up to them, like the pages of a month to its days. The AI
 * part grows a little every day. `pages` starts with the home page. AI features show it
 * less often than the rest.
 */
export function seedGscReport(
  db: DatabaseClient, { projectId, pages, days, syncedAt }: { projectId: string; pages: string[]; days: DemoSearchDay[]; syncedAt: string },
): void {
  const dates = days.map(day => day.date)
  const read = { from: dates[0]!, through: dates.at(-1)! }
  for (const { type, size, aiClicks, aiImpressions } of TYPES) {
    for (const scope of [GscReportScopes.generativeAi, GscReportScopes.overall]) {
      const ai = scope === GscReportScopes.generativeAi
      const splits: Record<GscReportBreakdown, Array<[value: string, weight: number]>> = {
        [GscReportDimensions.page]: pages.map((page, i) => [page, i === 0 ? (ai ? 3 : 14) : pages.length + 2 - i]),
        [GscReportDimensions.country]: [['usa', 82], ['can', 11], ['gbr', 7]],
        [GscReportDimensions.device]: [['MOBILE', 58], ['DESKTOP', 36], ['TABLET', 6]],
      }
      for (const [i, day] of days.entries()) {
        const key = { projectId, scope, type, date: day.date }
        const clicks = Math.round(day.clicks * size * (ai ? aiClicks : 1))
        const impressions = Math.round(day.impressions * size * (ai ? aiImpressions + i * 0.005 : 1))
        const ranked = !ai && type === GscReportTypes.web
        db.insert(gscSurfaceDailyTotals).values({ ...key, clicks, impressions, position: ranked ? day.position : null, aggregation: 'byProperty' }).run()
        for (const [dimension, values] of Object.entries(splits) as Array<[GscReportBreakdown, typeof splits[GscReportBreakdown]]>) {
          if (gscReportValidationError({ scope, type, dimension })) continue
          const weights = values.map(([, weight]) => weight)
          const [clickParts, impressionParts] = [split(clicks, weights), split(impressions, weights)]
          db.insert(gscReportBreakdowns).values(values.map(([value], row) => ({
            ...key, dimension, value, clicks: clickParts[row]!, impressions: impressionParts[row]!, position: ranked ? day.position : null,
          }))).run()
        }
      }
      db.insert(gscSurfaceCoverage).values({
        projectId, scope, type, coveredFrom: read.from, coveredThrough: read.through, detailedFrom: read.from, detailedThrough: read.through, syncedAt,
      }).run()
    }
  }
  const saved = gscReportBreakdowns
  const month = sql<string>`SUBSTR(${saved.date}, 1, 7)`
  db.insert(gscAiPageMonths).values(db.select({
    projectId: saved.projectId, type: saved.type, month, page: saved.value,
    clicks: sql<number>`SUM(${saved.clicks})`, impressions: sql<number>`SUM(${saved.impressions})`,
  }).from(saved).where(and(eq(saved.projectId, projectId), eq(saved.scope, GscReportScopes.generativeAi), eq(saved.dimension, GscReportDimensions.page)))
    .groupBy(saved.type, month, saved.value).all()).run()
  for (const name of new Set(dates.map(date => date.slice(0, 7)))) {
    const within = dates.filter(date => date.startsWith(name))
    db.insert(gscAiPageReads).values(TYPES.map(({ type }) => ({
      projectId, type, month: name, coveredFrom: within[0]!, coveredThrough: within.at(-1)!, syncedAt,
    }))).run()
  }
}
