import { CheckNotificationPolicies, CheckScopes } from '@canonry/canonry-contracts'
import { reportSweepsCheck } from './checks/report-sweeps.js'
import { reportModelsCheck } from './checks/report-models.js'
import { reportDailyDataCheck } from './checks/report-daily-data.js'
import { REFERRAL_ASSESSMENT_CHECKS } from './checks/referral-assessment.js'
import { AGENT_CHECKS } from './checks/agent.js'
import { BACKLINKS_CHECKS } from './checks/backlinks.js'
import { QUERY_IDENTITY_CHECKS } from './checks/query-identity.js'
import { BING_AUTH_CHECKS } from './checks/bing-auth.js'
import { CONTENT_CHECKS } from './checks/content.js'
import { ADS_CHECKS } from './checks/ads.js'
import { GA_AUTH_CHECKS } from './checks/ga-auth.js'
import { DATA_FRESHNESS_CHECKS } from './checks/data-freshness.js'
import { SEO_REFRESH_CHECKS } from './checks/seo-refresh.js'
import { SCHEDULE_CHECKS } from './checks/schedules.js'
import { SITE_REACHABILITY_CHECKS } from './checks/site-reachability.js'
import { INDEXNOW_CHECKS } from './checks/indexnow.js'
import { API_HOST_CHECKS } from './checks/api-hosts.js'
import { GBP_AUTH_CHECKS } from './checks/gbp-auth.js'
import { PLACES_CHECKS } from './checks/places.js'
import { GBP_REVIEWS_CHECKS } from './checks/gbp-reviews.js'
import { GOOGLE_AUTH_CHECKS } from './checks/google-auth.js'
import { PROVIDERS_CHECKS } from './checks/providers.js'
import { PROVIDER_ACCOUNT_CHECKS } from './checks/provider-accounts.js'
import { RUNTIME_STATE_CHECKS } from './checks/runtime-state.js'
import { TRAFFIC_SOURCE_CHECKS } from './checks/traffic-source.js'
import { SYNC_SCHEDULE_CHECKS } from './checks/sync-schedules.js'
import { WORDPRESS_PUBLISH_CHECKS } from './checks/wordpress-publish.js'
import { WEBFLOW_PUBLISH_CHECKS } from './checks/webflow-publish.js'
import { GOOGLE_MARKETING_DOCTOR_CHECKS } from './checks/google-marketing.js'
import { INTEGRATION_SYNC_CHECKS } from './checks/integration-sync.js'
import { VERSION_CHECKS } from './checks/version.js'
import type { CheckDefinition } from './types.js'

export const ALL_CHECKS: readonly CheckDefinition[] = [
  // Runtime-state checks run first so file-system gone errors surface
  // before any auth/integration checks try to touch the (orphaned) DB.
  ...RUNTIME_STATE_CHECKS,
  ...VERSION_CHECKS,
  ...GOOGLE_AUTH_CHECKS,
  ...GBP_AUTH_CHECKS,
  ...PLACES_CHECKS,
  ...GBP_REVIEWS_CHECKS,
  ...BING_AUTH_CHECKS,
  ...WORDPRESS_PUBLISH_CHECKS,
  ...WEBFLOW_PUBLISH_CHECKS,
  ...GA_AUTH_CHECKS,
  ...DATA_FRESHNESS_CHECKS,
  ...SEO_REFRESH_CHECKS,
  ...SCHEDULE_CHECKS,
  reportSweepsCheck,
  reportModelsCheck,
  reportDailyDataCheck,
  ...REFERRAL_ASSESSMENT_CHECKS,
  ...ADS_CHECKS,
  ...GOOGLE_MARKETING_DOCTOR_CHECKS,
  ...INTEGRATION_SYNC_CHECKS,
  ...PROVIDERS_CHECKS,
  ...PROVIDER_ACCOUNT_CHECKS,
  ...TRAFFIC_SOURCE_CHECKS,
  ...SYNC_SCHEDULE_CHECKS,
  ...BACKLINKS_CHECKS,
  ...QUERY_IDENTITY_CHECKS,
  ...CONTENT_CHECKS,
  ...AGENT_CHECKS,
  ...API_HOST_CHECKS,
  // Opt-in: it reads the site's key file, so it runs only when named.
  ...INDEXNOW_CHECKS,
  // Network probe last, so a slow or unreachable site never delays the local checks.
  ...SITE_REACHABILITY_CHECKS,
]

/**
 * The project checks the scheduled health pass runs: the ones whose results
 * can page. Silent report advisories stay out, since the notifier would only
 * discard them after paying for them, and so do opt-in checks, exactly as a
 * default doctor run leaves them out.
 */
export function scheduledHealthCheckIds(): string[] {
  return ALL_CHECKS
    .filter(check => check.scope === CheckScopes.project && !check.optIn && check.notificationPolicy !== CheckNotificationPolicies.silent)
    .map(check => check.id)
}
