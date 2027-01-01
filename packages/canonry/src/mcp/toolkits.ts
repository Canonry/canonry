import { TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH, WEBFLOW_MAX_IMAGE_BASE64, WORDPRESS_MEDIA_MAX_BASE64_LENGTH } from '@canonry/canonry-contracts'

export const CANONRY_MCP_TIERS = [
  'seo',
  'webflow',
  'wordpress',
  'core',
  'monitoring',
  'setup',
  'gsc',
  'bing',
  'ga',
  'web-analytics',
  'social-stats',
  'gbp',
  // `ads` is deliberately OpenAI / ChatGPT Ads. Google Ads has its own
  // toolkit so an agent never mistakes the two provider surfaces.
  'ads',
  'google-ads',
  'gtm',
  'conversion-tracking',
  'traffic',
  'agent',
  'discovery',
] as const
export type CanonryMcpTier = typeof CANONRY_MCP_TIERS[number]

/** Largest enabled upload plus the JSON-RPC envelope and metadata. */
export function mcpUploadBodyLimit(tiers: readonly CanonryMcpTier[]): number | undefined {
  const bytes = Math.max(
    tiers.includes('webflow') ? WEBFLOW_MAX_IMAGE_BASE64 : 0,
    tiers.includes('wordpress') ? WORDPRESS_MEDIA_MAX_BASE64_LENGTH : 0,
    // A JSON control character in access-log text occupies six bytes.
    tiers.includes('traffic') ? TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH * 6 : 0,
  )
  return bytes > 0 ? bytes + 64 * 1024 : undefined
}

export const CANONRY_MCP_TOOLKIT_NAMES = [
  'seo',
  'webflow',
  'wordpress',
  'monitoring',
  'setup',
  'gsc',
  'bing',
  'ga',
  'web-analytics',
  'social-stats',
  'gbp',
  'ads',
  'google-ads',
  'gtm',
  'conversion-tracking',
  'traffic',
  'agent',
  'discovery',
] as const
export type CanonryMcpToolkitName = typeof CANONRY_MCP_TOOLKIT_NAMES[number]

export interface CanonryMcpToolkit {
  name: CanonryMcpToolkitName
  title: string
  description: string
  whenToLoad: string
}

export const CANONRY_MCP_TOOLKITS: readonly CanonryMcpToolkit[] = [
  {
    name: 'seo',
    title: 'SEO data',
    description: 'Keyword metrics, ranked keywords, organic competitors, keyword gaps, market rankings, domain intelligence, saved profiles and explicit refreshes from the host\'s SEO source, named by its connection label.',
    whenToLoad: 'Load to inspect saved organic-search estimates, manage exact SEO profiles or explicitly refresh evidence. Search Console observations and AI citation and mention coverage remain separate.',
  },
  {
    name: 'wordpress',
    title: 'WordPress pages and SEO',
    description: 'Read connected WordPress pages, compare live and staging content, and manage approved page, metadata and schema changes.',
    whenToLoad: 'Load for WordPress audits, structured data, publishing or staging. Configure site credentials privately first.',
  },
  {
    name: 'webflow',
    title: 'Webflow site and CMS',
    description: 'Read site inventory and SEO evidence, collect and compare local snapshots, and manage approved CMS drafts and item releases.',
    whenToLoad: 'Load for Webflow inventory, staged and live CMS comparison, public SEO and JSON-LD checks, offline snapshot changes, or approved edits and publication.',
  },
  {
    name: 'monitoring',
    title: 'Measurement, runs, insights, health',
    description: 'Inspect portfolio and Property measurement, query results, branded and non-brand sentiment and evidence, source owners and YouTube channel lookups, saved content briefs and analysis, project analytics, run history, team notes, intelligence insights, health timelines, and bounded Agent Readiness reads (score, overview, issues, page audit evidence, focused subgraphs, paths, and scan changes).',
    whenToLoad: 'Load when finding weak Properties, reviewing answers, sentiment and competitors, checking or recording who owns a channel or community, looking up missing YouTube channels, marking or restoring addressed content targets, reading or writing team notes, checking data quality, tying an Agent Readiness page score to concrete findings, investigating site architecture, comparing scans, or diagnosing regressions.',
  },
  {
    name: 'setup',
    title: 'Project setup and measurement',
    description: 'Read locations and stored backlinks. Manage project configuration, Advanced Measurement drafts, query assets, competitors, schedules, and notification webhooks.',
    whenToLoad: 'Load when onboarding a project, editing its measurement plan, or managing tracked queries, competitors, schedules, or which events a webhook receives.',
  },
  {
    name: 'gsc',
    title: 'Google Search Console',
    description: 'Read stored GSC data and performance in Google\'s AI features, inspect indexing and sitemaps, run a sync, or request live platform reports.',
    whenToLoad: 'Load to connect Search Console, select a property, inspect indexing, coverage and sitemaps, or refresh search data with a Search Console sync.',
  },
  {
    name: 'bing',
    title: 'Bing Webmaster Tools and IndexNow',
    description: 'Connect with the Bing Webmaster Tools key saved in Canonry Settings or with a sign-in to Bing, select a site, and review its index coverage and search data. Also IndexNow: save the site\'s IndexNow key, then tell Bing and the other IndexNow engines about new and changed pages, with a dry-run preview and a record of each submission.',
    whenToLoad: 'Load to connect a Bing site, review its indexed, not indexed and unknown URLs, or submit new and changed pages through IndexNow.',
  },
  {
    name: 'ga',
    title: 'Google Analytics 4',
    description: 'Read GA traffic (with social and creator platforms ranked by conversions per 1,000 sessions), AI/social referral history, attribution trend, session history, and GA4\'s Search Console landing-page report (Google organic clicks, impressions, CTR, position and active users per landing page), and run a GA4 sync when stored data is stale.',
    whenToLoad: 'Load to connect Google Analytics 4, select a property, read traffic, referral and attribution data, or refresh it with a GA4 sync.',
  },
  {
    name: 'web-analytics',
    title: 'Web analytics providers (Amplitude)',
    description: 'Read AI-referral counts a site\'s own analytics tool recorded (Amplitude first): by engine, day, source and landing page, with the AI share of all counted traffic, and run a sync when stored data is stale. For sites that do not run GA4. Connecting carries secrets and stays on the CLI and API.',
    whenToLoad: 'Load when a project uses Amplitude (or another connected web analytics provider) instead of GA4, to read or refresh its AI-referral visits and landing pages.',
  },
  {
    name: 'social-stats',
    title: 'Social post stats (Facebook Pages)',
    description: 'Read how a project\'s own social posts did: views, viewers, clicks, reactions, comments and shares per post and day, and run a sync when stored numbers are stale. Facebook Pages first. Connecting carries secrets and stays on the CLI and API.',
    whenToLoad: 'Load to see which of a project\'s own social posts worked, compare posts over time, or refresh their numbers.',
  },
  {
    name: 'gbp',
    title: 'Google Business Profile',
    description: 'Local AEO signals: discover GBP locations under a connected account and toggle which ones sync, then read daily performance metrics, search keywords, booking links, hotel and owner-set attributes, the public Places listing, and reviews with their alert state.',
    whenToLoad: 'Load when the project tracks local search visibility or has connected Google Business Profile.',
  },
  {
    name: 'ads',
    title: 'OpenAI ads (ChatGPT ads)',
    description: 'Live OpenAI ad-account review state, targetable geo IDs, conversion pixels/event settings, synced campaign structure, paid-performance rollups, and guarded lifecycle operations.',
    whenToLoad: 'Load when planning, creating, reviewing, or measuring ChatGPT ads, including geo and conversion-readiness checks before launch.',
  },
  {
    name: 'google-ads',
    title: 'Google Ads conversion evidence',
    description: 'Read a connected Google Ads account, its conversion actions, effective campaign goals, and bounded stored snapshots. v1 only reads provider state; it never edits campaigns, conversion actions, or bidding goals.',
    whenToLoad: 'Load when selecting a Google Ads customer, reviewing conversion-action and effective-goal evidence, or starting a bounded read-only sync.',
  },
  {
    name: 'gtm',
    title: 'Google Tag Manager conversion evidence',
    description: 'Read GTM accounts, containers, workspaces, and sanitized live/draft tag graphs used to verify a conversion contract. v1 never edits a workspace or publishes a container version.',
    whenToLoad: 'Load when selecting a GTM container, reviewing a live or draft conversion-tag graph, or starting a bounded read-only sync.',
  },
  {
    name: 'conversion-tracking',
    title: 'Cross-provider conversion integrity',
    description: 'Read declared conversion contracts and assess them against stored Google Ads and GTM evidence without calling or mutating either provider.',
    whenToLoad: 'Load when listing or inspecting declared conversion contracts, or when checking whether stored Google Ads and GTM evidence is consistent with one contract.',
  },
  {
    name: 'traffic',
    title: 'Server-side traffic ingestion',
    description: 'Read complete 7/14/30/90/180-day traffic analytics and crawler / AI-referral hourly rollups straight from server logs (no GA dependency), assess AI-referral bursts from stored evidence (raw counts, candidate bursts, a separate adjusted estimate, coverage limits), connect Cloud Run / WordPress / Vercel sources, import nginx or Apache access-log lines, trigger syncs, and backfill Cloud Run / Vercel windows.',
    whenToLoad: 'Load when you need server-log evidence of crawler hits, user-triggered agent request journeys or AI-referral sessions (e.g. confirming GPTBot or ChatGPT-User on a page), when reviewing candidate AI-referral bursts before quoting server-side AI referral totals, when wiring up / syncing a traffic source, or when importing a web server access log for a site on another host.',
  },
  {
    name: 'agent',
    title: 'Aero agent lifecycle and memory',
    description: 'Manage the built-in Aero agent: durable project-scoped memory (list/set/forget), clear the rolling transcript, and detach the external-agent webhook.',
    whenToLoad: 'Load when reading or writing project-scoped Aero notes, clearing a stuck conversation, or removing an external agent webhook.',
  },
  {
    name: 'discovery',
    title: 'Query discovery and research',
    description: 'Find queries expands an ICP into a promotable tracked-query basket; research queries runs saved free-form experiments against one API model. Research never adds queries to tracking. Prospect snapshots generate a company report without creating a project.',
    whenToLoad: 'Load for prospect snapshots, ICP-led candidates for a tracked basket, or research into free-form queries, model answers, sources, and location effects without changing tracking.',
  },
] as const

export function isCanonryMcpToolkitName(value: string): value is CanonryMcpToolkitName {
  return (CANONRY_MCP_TOOLKIT_NAMES as readonly string[]).includes(value)
}
