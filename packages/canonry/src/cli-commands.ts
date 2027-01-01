import { SENTIMENT_CLI_COMMANDS } from './cli-commands/sentiment.js'
import { SEO_CLI_COMMANDS } from './cli-commands/seo.js'
import type { CliCommandSpec } from './cli-dispatch.js'
import { DEMO_CLI_COMMANDS } from './cli-commands/demo.js'
import { createApiClient } from './client.js'
import { BACKFILL_CLI_COMMANDS } from './cli-commands/backfill.js'
import { BACKLINKS_CLI_COMMANDS } from './cli-commands/backlinks.js'
import { BING_CLI_COMMANDS } from './cli-commands/bing.js'
import { INDEXNOW_CLI_COMMANDS } from './cli-commands/indexnow.js'
import { CDP_CLI_COMMANDS } from './cli-commands/cdp.js'
import { DASHBOARD_CLI_COMMANDS } from './cli-commands/dashboard.js'
import { DISCOVER_CLI_COMMANDS } from './cli-commands/discover.js'
import { RESEARCH_CLI_COMMANDS } from './cli-commands/research.js'
import { DOCTOR_CLI_COMMANDS } from './cli-commands/doctor.js'
import { ADS_CLI_COMMANDS } from './cli-commands/ads.js'
import { GA_CLI_COMMANDS } from './cli-commands/ga.js'
import { GBP_CLI_COMMANDS } from './cli-commands/gbp.js'
import { createGoogleMarketingCliCommands } from './cli-commands/google-marketing.js'
import { GET_CLI_COMMANDS } from './cli-commands/get.js'
import { TRAFFIC_CLI_COMMANDS } from './cli-commands/traffic.js'
import { JOURNEYS_CLI_COMMANDS } from './cli-commands/journeys.js'
import { COMPETITOR_CLI_COMMANDS } from './cli-commands/competitor.js'
import { GOOGLE_CLI_COMMANDS } from './cli-commands/google.js'
import { KEYS_CLI_COMMANDS } from './cli-commands/keys.js'
import { USERS_CLI_COMMANDS } from './cli-commands/users.js'
import { KEYWORD_CLI_COMMANDS } from './cli-commands/keyword.js'
import { QUERY_CLI_COMMANDS } from './cli-commands/query.js'
import { MCP_CLI_COMMANDS } from './cli-commands/mcp.js'
import { NOTIFY_CLI_COMMANDS } from './cli-commands/notify.js'
import { OPERATOR_CLI_COMMANDS } from './cli-commands/operator.js'
import { PROJECT_CLI_COMMANDS } from './cli-commands/project.js'
import { ORGANIC_EVIDENCE_CLI_COMMANDS } from './cli-commands/organic-evidence.js'
import { RUN_CLI_COMMANDS } from './cli-commands/run.js'
import { SCHEDULE_CLI_COMMANDS } from './cli-commands/schedule.js'
import { SETTINGS_CLI_COMMANDS } from './cli-commands/settings.js'
import { SKILLS_CLI_COMMANDS } from './cli-commands/skills.js'
import { SNAPSHOT_CLI_COMMANDS } from './cli-commands/snapshot.js'
import { INTELLIGENCE_CLI_COMMANDS } from './cli-commands/intelligence.js'
import { CONTENT_CLI_COMMANDS } from './cli-commands/content.js'
import { SYSTEM_CLI_COMMANDS } from './cli-commands/system.js'
import { TECHNICAL_AEO_CLI_COMMANDS } from './cli-commands/technical-aeo.js'
import { TRENDS_CLI_COMMANDS } from './cli-commands/trends.js'
import { SITEMAPS_CLI_COMMANDS } from './cli-commands/sitemaps.js'
import { VISIBILITY_STATS_CLI_COMMANDS } from './cli-commands/visibility-stats.js'
import { NOTES_CLI_COMMANDS } from './cli-commands/notes.js'
import { TOPICS_CLI_COMMANDS } from './cli-commands/topics.js'
import { WEBFLOW_DRAFT_CLI_COMMANDS } from './cli-commands/webflow-drafts.js'
import { WEBFLOW_READ_CLI_COMMANDS } from './cli-commands/webflow-read.js'
import { WEBFLOW_SNAPSHOT_CLI_COMMANDS } from './cli-commands/webflow-snapshot.js'
import { WEBFLOW_META_CLI_COMMAND } from './cli-commands/webflow-meta.js'
import { WEBFLOW_RELEASE_CLI_COMMANDS } from './cli-commands/webflow-release.js'
import { WEBFLOW_UPLOAD_ASSET_COMMAND } from './cli-commands/webflow-assets.js'
import { WEBFLOW_CLI_COMMANDS } from './cli-commands/webflow.js'
import { WORDPRESS_CLI_COMMANDS } from './cli-commands/wordpress.js'
import { SOCIAL_STATS_CLI_COMMANDS } from './cli-commands/social-stats.js'
import { WEB_ANALYTICS_CLI_COMMANDS } from './cli-commands/web-analytics.js'
import { AGENT_CLI_COMMANDS } from './cli-commands/agent.js'
import { MEASUREMENT_PLAN_CLI_COMMANDS } from './cli-commands/measurement-plan.js'
import { resolveCliAccess } from './cli-access.js'

const REGISTERED_COMMANDS: readonly CliCommandSpec[] = [
  ...DEMO_CLI_COMMANDS,
  ...SENTIMENT_CLI_COMMANDS,
  ...SEO_CLI_COMMANDS,
  ...BACKFILL_CLI_COMMANDS,
  ...BACKLINKS_CLI_COMMANDS,
  ...SYSTEM_CLI_COMMANDS,
  ...PROJECT_CLI_COMMANDS,
  ...ORGANIC_EVIDENCE_CLI_COMMANDS,
  ...QUERY_CLI_COMMANDS,
  ...KEYWORD_CLI_COMMANDS,
  ...KEYS_CLI_COMMANDS,
  ...USERS_CLI_COMMANDS,
  ...COMPETITOR_CLI_COMMANDS,
  ...TOPICS_CLI_COMMANDS,
  ...NOTES_CLI_COMMANDS,
  ...SETTINGS_CLI_COMMANDS,
  ...DASHBOARD_CLI_COMMANDS,
  ...SKILLS_CLI_COMMANDS,
  ...SNAPSHOT_CLI_COMMANDS,
  ...RUN_CLI_COMMANDS,
  ...OPERATOR_CLI_COMMANDS,
  ...SCHEDULE_CLI_COMMANDS,
  ...NOTIFY_CLI_COMMANDS,
  ...GOOGLE_CLI_COMMANDS,
  ...BING_CLI_COMMANDS,
  ...INDEXNOW_CLI_COMMANDS,
  ...WEBFLOW_CLI_COMMANDS,
  WEBFLOW_META_CLI_COMMAND,
  WEBFLOW_UPLOAD_ASSET_COMMAND,
  ...WEBFLOW_READ_CLI_COMMANDS,
  ...WEBFLOW_RELEASE_CLI_COMMANDS,
  ...WEBFLOW_DRAFT_CLI_COMMANDS,
  ...WEBFLOW_SNAPSHOT_CLI_COMMANDS,
  ...WORDPRESS_CLI_COMMANDS,
  ...CDP_CLI_COMMANDS,
  ...ADS_CLI_COMMANDS,
  ...GA_CLI_COMMANDS,
  ...WEB_ANALYTICS_CLI_COMMANDS,
  ...SOCIAL_STATS_CLI_COMMANDS,
  ...GBP_CLI_COMMANDS,
  ...createGoogleMarketingCliCommands(createApiClient),
  ...TRAFFIC_CLI_COMMANDS,
  ...JOURNEYS_CLI_COMMANDS,
  ...INTELLIGENCE_CLI_COMMANDS,
  ...VISIBILITY_STATS_CLI_COMMANDS,
  ...CONTENT_CLI_COMMANDS,
  ...AGENT_CLI_COMMANDS,
  ...DISCOVER_CLI_COMMANDS,
  ...RESEARCH_CLI_COMMANDS,
  ...TECHNICAL_AEO_CLI_COMMANDS,
  ...TRENDS_CLI_COMMANDS,
  ...SITEMAPS_CLI_COMMANDS,
  ...DOCTOR_CLI_COMMANDS,
  ...GET_CLI_COMMANDS,
  ...MCP_CLI_COMMANDS,
  ...MEASUREMENT_PLAN_CLI_COMMANDS,
]

export const REGISTERED_CLI_COMMANDS: readonly CliCommandSpec[] = REGISTERED_COMMANDS.map(spec => ({
  ...spec,
  access: resolveCliAccess(spec),
}))
