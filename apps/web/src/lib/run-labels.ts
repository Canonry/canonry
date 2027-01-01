import { RunKinds, type RunKind } from '@canonry/canonry-contracts'

export function formatTrackedRunKind(kind: RunKind): string {
  switch (kind) {
    case RunKinds['answer-visibility']: return 'AI Visibility check'
    case RunKinds['gsc-sync']: return 'GSC sync'
    case RunKinds['inspect-sitemap']: return 'Sitemap inspection'
    case RunKinds['ga-sync']: return 'GA sync'
    case RunKinds['traffic-sync']: return 'Traffic sync'
    case RunKinds['bing-inspect']: return 'Bing URL inspection'
    case RunKinds['bing-inspect-sitemap']: return 'Bing sitemap inspection'
    case RunKinds['bing-sync']: return 'Bing data sync'
    case RunKinds['site-audit']: return 'Agent Readiness audit scan'
    case RunKinds['backlink-extract']: return 'Backlink extract'
    case RunKinds['aeo-discover-seed']: return 'Discovery (seed phase)'
    case RunKinds['aeo-discover-probe']: return 'Discovery (probe phase)'
    case RunKinds['gbp-sync']: return 'Business Profile sync'
    case RunKinds['ads-sync']: return 'ChatGPT ads sync'
    case RunKinds['google-ads-sync']: return 'Google Ads sync'
    case RunKinds['gtm-sync']: return 'Tag Manager sync'
    case RunKinds['seo-sync']: return 'SEO data refresh'
    case RunKinds['social-monitor']: return 'Social monitoring'
    case RunKinds['web-analytics-sync']: return 'Web analytics sync'
    case RunKinds['social-stats-sync']: return 'Social stats sync'
  }
}
