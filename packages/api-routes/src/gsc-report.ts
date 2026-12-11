import {
  GSC_DASHBOARD_MAX_DAYS, GscReportDimensions, GscReportScopes, roundRatio,
  type GscReportDto, type GscReportParams,
} from '@canonry/canonry-contracts'
import {
  fetchGscReport, type FetchGscReportOptions, type GscReportResponse,
} from '@canonry/canonry-integration-google'

type GoogleRow = NonNullable<GscReportResponse['rows']>[number]

function metrics({ clicks, impressions, ctr, position }: GoogleRow) {
  return { clicks, impressions, ctr, position: position ?? null }
}

/** Resolve every part against one grant and property. No data is shared across requests. */
export async function readGscReport(
  accessToken: string, siteUrl: string, options: FetchGscReportOptions, view: GscReportParams['view'],
): Promise<GscReportDto> {
  const { scope, dimension, limit, offset } = options
  // One extra row distinguishes a full final page from a page with a successor.
  const page = () => fetchGscReport(accessToken, siteUrl, { ...options, limit: limit + 1 })
  function result(response: GscReportResponse, skip = 0): GscReportDto {
    const rows = response.rows?.slice(skip) ?? []
    return {
      siteUrl, ...options, nextOffset: rows.length > limit ? offset + limit : null,
      responseAggregationType: response.responseAggregationType ?? null,
      rows: rows.slice(0, limit).map(row => ({ key: row.keys?.[0] ?? null, ...metrics(row) })),
    }
  }
  if (!view) return result(await page())

  const ai = scope === GscReportScopes.generativeAi
  const total = (selected: typeof scope) => fetchGscReport(accessToken, siteUrl, {
    ...options, scope: selected, dimension: GscReportDimensions.total, offset: 0, limit: 1,
  })
  const totalsRead = total(scope)
  const datesRead = fetchGscReport(accessToken, siteUrl, {
    ...options, dimension: GscReportDimensions.date, offset: 0, limit: GSC_DASHBOARD_MAX_DAYS,
  })
  // Date and total results already contain the entire breakdown. Page those locally.
  const full = dimension === GscReportDimensions.date ? datesRead
    : dimension === GscReportDimensions.total ? totalsRead : undefined
  const [breakdown, dates, selected, comparison] = await Promise.all([
    full ?? page(), datesRead, totalsRead,
    // This secondary query supplies denominators only. A failure must not erase valid AI results.
    ai ? total(GscReportScopes.overall).catch(() => null) : totalsRead,
  ])
  const totals = selected.rows?.[0] ? metrics(selected.rows[0]) : null
  const overall = comparison?.rows?.[0] ? metrics(comparison.rows[0]) : null
  function share(key: 'clicks' | 'impressions') {
    if (!ai || !totals || !overall || !selected.responseAggregationType
      || selected.responseAggregationType !== comparison?.responseAggregationType
      || overall[key] <= 0 || totals[key] > overall[key]) return null
    return roundRatio(totals[key] / overall[key], 'fraction')
  }

  const daily = (dates.rows ?? []).map(row => ({ date: row.keys![0]!, ...metrics(row) }))
    .sort((a, b) => a.date.localeCompare(b.date))

  return {
    ...result(breakdown, full ? offset : 0),
    dashboard: { totals, daily, overall, clickShare: share('clicks'), impressionShare: share('impressions') },
  }
}
