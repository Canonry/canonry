import { SeoCapabilities, type SeoCapability } from '@canonry/canonry-contracts'

/** The view of the Rankings page that shows each report. Every page that names a report uses these. */
const VIEW_OF: Record<SeoCapability, string> = {
  [SeoCapabilities['ranked-keywords']]: 'Your rankings',
  [SeoCapabilities['domain-intelligence']]: 'Your rankings',
  [SeoCapabilities['market-rankings']]: 'Tracked queries',
  [SeoCapabilities['keyword-metrics']]: 'Search demand',
  [SeoCapabilities['keyword-gaps']]: 'Gaps',
  [SeoCapabilities['competitor-discovery']]: 'Search competitors',
}

/** The names of these reports, once each, in the order they come. */
export function seoReportNames(capabilities: readonly SeoCapability[]): string[] {
  return [...new Set(capabilities.map(capability => VIEW_OF[capability]))]
}
