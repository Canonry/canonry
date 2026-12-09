import {
  GSC_AI_START_DATE, GSC_DASHBOARD_MAX_DAYS, GscReportDimensions, GscReportScopes, GscReportTypes,
  gscReportTextParamsSchema, gscReportValidationError, inclusiveDayCount, isoDateDaysBeforeInTimeZone,
  roundRatio, shiftIsoCalendarDate, validationError,
  type GscReportDto, type GscReportType, type GscSiteListResponseDto,
} from '@canonry/canonry-contracts'
import type { DemoSeedProject } from './types.js'

type Project = Pick<DemoSeedProject, 'name' | 'domain'>
type Metrics = GscReportDto['rows'][number]
type Observation = Omit<Metrics, 'key' | 'ctr'> & {
  date: string; page: string; query: string; country: string; device: string
  aiClicks: number; aiImpressions: number
}

/** Opaque platform identifiers and links stay fictional, just like the website. */
export function demoGscProperties(project: Project): GscSiteListResponseDto {
  return { sites: [
    { siteUrl: `sc-domain:${project.domain}`, permissionLevel: 'siteOwner' },
    ...['youtube', 'instagram'].map(platform => ({
      siteUrl: `sc-creator-profile:${platform}.example/${project.name}-demo`, permissionLevel: 'siteOwner',
      platformProperty: { platform, handle: `@${project.name}-demo` },
    })),
  ] }
}

const TYPE_SCALE: Record<GscReportType, number> = {
  web: 1, webMultimodal: 0.4, discover: 0.7, googleNews: 0.2, news: 0.3, image: 0.6, video: 0.5,
}
const ROOF_PAGES = ['roof-repair', 'roof-replacement', 'metal-roofing', 'emergency-roof-repair', 'shingle-roofing', 'storm-damage', 'roof-inspection', 'flat-roofing']

/** Every report dimension folds the same daily observations; totals never depend on pagination. */
function observations(project: Project, property: number, type: GscReportType, now: Date): Observation[] {
  const end = isoDateDaysBeforeInTimeZone(now.toISOString(), 3, 'America/Los_Angeles')
  const advanced = project.name === 'harbor-resorts'
  const count = advanced ? 12 : ROOF_PAGES.length
  const rows: Observation[] = []
  for (let age = 179; age >= 0; age--) {
    const date = shiftIsoCalendarDate(end, -age)
    for (let page = 0; page < count; page++) {
      const topic = advanced ? `coastal resort ${page + 1}` : ROOF_PAGES[page]!.replaceAll('-', ' ')
      const path = advanced ? `properties/coastal-resort-${page + 1}/` : `services/${ROOF_PAGES[page]}/`
      const scale = TYPE_SCALE[type] * (advanced ? 3 : 1) * (property === 0 ? 1 : property === 1 ? 0.6 : 0.35)
      const impressions = Math.round((260 + page * 17 + (179 - age) * 2 + ((age + page * 3) % 7) * 19) * scale)
      const clicks = Math.round(impressions * (0.04 + (page % 4) * 0.007))
      rows.push({
        date, page: property === 0 ? `https://${project.domain}/${path}` : `https://${property === 1 ? 'youtube' : 'instagram'}.example/${project.name}-demo/posts/${page + 1}`,
        query: advanced ? `${topic} with ocean views` : `${topic} near me`,
        country: ['usa', 'can', 'gbr'][page % 3]!, device: ['MOBILE', 'DESKTOP', 'TABLET'][(page + age) % 3]!,
        impressions, clicks,
        position: type === GscReportTypes.discover || type === GscReportTypes.googleNews || type === GscReportTypes.webMultimodal ? null : 3 + page * 0.7 + age / 90,
        aiImpressions: Math.round(impressions * (0.14 + (179 - age) / 1800 + (page % 3) * 0.03)),
        aiClicks: Math.round(clicks * (0.2 + (179 - age) / 1500 + (page % 3) * 0.04)),
      })
    }
  }
  return rows
}

function aggregate(rows: Observation[], ai: boolean): Omit<Metrics, 'key'> | null {
  if (rows.length === 0) return null
  const clicks = rows.reduce((sum, row) => sum + (ai ? row.aiClicks : row.clicks), 0)
  const impressions = rows.reduce((sum, row) => sum + (ai ? row.aiImpressions : row.impressions), 0)
  const positioned = rows.filter(row => row.position !== null)
  const positionImpressions = positioned.reduce((sum, row) => sum + row.impressions, 0)
  return {
    clicks, impressions, ctr: roundRatio(clicks / impressions, 'fraction'),
    position: ai || !positionImpressions ? null : positioned.reduce((sum, row) => sum + row.position! * row.impressions, 0) / positionImpressions,
  }
}

/** Called only by the demo's pre-handler override, before any live Google handler. */
export function demoGscReport(project: Project, query: unknown, now: Date): GscReportDto {
  const parsed = gscReportTextParamsSchema.safeParse(query)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!
    throw validationError(`Invalid Search Console report ${issue.path.join('.') || 'parameters'}: ${issue.message}`)
  }
  const {
    startDate, endDate, siteUrl: selected, view, scope = GscReportScopes.generativeAi,
    type = GscReportTypes.web, dimension = GscReportDimensions.date, limit = 100, offset = 0,
  } = parsed.data
  const days = inclusiveDayCount(startDate, endDate)
  if (days === null || days <= 0) throw validationError('startDate must be on or before endDate.')
  if (scope === GscReportScopes.generativeAi && startDate < GSC_AI_START_DATE) {
    throw validationError(`Generative AI data starts on ${GSC_AI_START_DATE}. Choose a later start date.`)
  }
  const problem = gscReportValidationError({ scope, type, dimension })
  if (problem) throw validationError(problem)
  if (view && days > GSC_DASHBOARD_MAX_DAYS) throw validationError(`Choose at most ${GSC_DASHBOARD_MAX_DAYS} days for the Search Console dashboard.`)
  const sites = demoGscProperties(project).sites
  const property = selected === undefined ? 0 : sites.findIndex(site => site.siteUrl === selected)
  if (property < 0) throw validationError('Choose a platform from this demo project’s Google properties.')
  const siteUrl = sites[property]!.siteUrl
  const source = observations(project, property, type, now).filter(row => row.date >= startDate && row.date <= endDate)
  const ai = scope === GscReportScopes.generativeAi
  const group = (key: (row: Observation) => string | null) => {
    const groups = new Map<string | null, Observation[]>()
    for (const row of source) {
      const value = key(row)
      const entries = groups.get(value) ?? []
      entries.push(row)
      groups.set(value, entries)
    }
    return [...groups].map(([key, rows]) => ({ key, ...aggregate(rows, ai)! }))
  }
  const rows = group(row => dimension === GscReportDimensions.total ? null : row[dimension])
    .sort((left, right) => dimension === GscReportDimensions.date
      ? left.key!.localeCompare(right.key!) : right.clicks - left.clicks || (left.key ?? '').localeCompare(right.key ?? ''))
  const result: GscReportDto = {
    siteUrl, startDate, endDate, scope, type, dimension, limit, offset,
    nextOffset: rows.length > offset + limit ? offset + limit : null,
    responseAggregationType: 'byProperty', rows: rows.slice(offset, offset + limit),
  }
  if (view) {
    const totals = aggregate(source, ai)
    const overall = aggregate(source, false)
    result.dashboard = {
      totals, overall,
      daily: group(row => row.date).map(({ key, ...metrics }) => ({ date: key!, ...metrics })).sort((a, b) => a.date.localeCompare(b.date)),
      clickShare: ai && totals && overall && overall.clicks > 0 ? roundRatio(totals.clicks / overall.clicks, 'fraction') : null,
      impressionShare: ai && totals && overall && overall.impressions > 0 ? roundRatio(totals.impressions / overall.impressions, 'fraction') : null,
    }
  }
  return result
}
