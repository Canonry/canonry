import { visibilityReportRequestSchema, type AgentViewContext } from '@canonry/canonry-contracts'
import { parseVisibilitySelection, visibilityReportFirstPageQuery, type VisibilitySelectionState } from './measurement-view-url.js'
import { effectiveQueryWorkspace, queryWorkspaceFromSearch } from './project-scope.js'

export function trackedQueriesAeroView({ measurementScope, measurementScopeKey, queryClass }: VisibilitySelectionState): AgentViewContext {
  const parsed = visibilityReportRequestSchema.safeParse(visibilityReportFirstPageQuery({ measurementScope, measurementScopeKey, queryClass }))
  return parsed.success ? { view: 'queries', selection: parsed.data }
    : { view: 'queries', unavailableReason: 'The current query filters are invalid. Correct them before asking Aero about this view.' }
}

export function aeroViewFromLocation(path: string, search: Record<string, unknown>, canResearch = true): AgentViewContext {
  const property = /\/properties\/([^/]+)/.exec(path)
  const selection = parseVisibilitySelection(search)
  if (property) return { view: 'property', selection: visibilityReportRequestSchema.parse({ scope: 'property', scopeKey: decodeURIComponent(property[1]), queryClass: selection.queryClass, limit: 10 }) }
  // `site-health` is Aero's wire token for the Agent Readiness view; `/technical-aeo` is its retired route.
  if (path.endsWith('/agent-readiness') || path.endsWith('/technical-aeo')) return { view: 'site-health' }
  if (path.endsWith('/seo-data')) {
    const text = (key: string) => { const value = search[key]; return typeof value === 'string' && value ? value : undefined }
    const [seoProfileId, seoRunId, seoRegionKey, seoMarketKey] = [text('seoProfileId'), text('seoRunId'), text('seoRegion'), text('seoMarket')]
    return { view: 'seo', ...(seoProfileId ? { seoProfileId } : {}), ...(seoRunId ? { seoRunId } : {}), ...(seoRegionKey ? { seoRegionKey } : {}), ...(seoMarketKey ? { seoMarketKey } : {}) }
  }
  const workspace = /^\/projects\/[^/]+\/(queries|discovery)\/?$/.exec(path)
  if (workspace) {
    const requested = queryWorkspaceFromSearch(search.queryWorkspace, workspace[1] === 'discovery')
    return effectiveQueryWorkspace(requested, canResearch) === 'tracked' ? trackedQueriesAeroView(selection) : { view: 'project' }
  }
  if (/^\/projects\/[^/]+\/?$/.test(path)) {
    const parsed = visibilityReportRequestSchema.safeParse(visibilityReportFirstPageQuery(selection))
    return { view: 'visibility', ...(parsed.success
      ? { selection: parsed.data }
      : { unavailableReason: 'The current measurement filters are invalid. Correct them before asking Aero about this view.' }) }
  }
  return { view: 'project' }
}
