/**
 * What a project offers, for the tour after setup. Labels and order match the project's menu
 * (`projectSectionTabs`). `agentTool` reads the same data for an agent, which is what lets
 * the tour say an agent can do all of this; `agent-prompts.test.ts` looks each one up.
 */
export const PROJECT_FEATURES = [
  { id: 'overview', label: 'AI Visibility', detail: 'When AI answers name you, and who they name instead.', to: '/projects/$projectName', agentTool: 'canonry_visibility_report' },
  { id: 'seo-data', label: 'SEO', detail: 'Rankings, keywords and competitors.', to: '/projects/$projectName/seo-data', agentTool: 'canonry_seo_overview' },
  { id: 'search-console', label: 'Search engines', detail: 'Google and Bing searches, clicks and indexed pages.', to: '/projects/$projectName/search-console', agentTool: 'canonry_gsc_performance' },
  { id: 'agent-readiness', label: 'Agent Readiness', detail: 'What keeps AI agents from reading your site.', to: '/projects/$projectName/agent-readiness', agentTool: 'canonry_agent_readiness_score' },
  { id: 'activity', label: 'Activity', detail: 'Visitors that AI assistants send you.', to: '/projects/$projectName/activity', agentTool: 'canonry_ga_traffic' },
  { id: 'traffic', label: 'Server traffic', detail: 'AI crawlers on your site, from its logs.', to: '/projects/$projectName/traffic', agentTool: 'canonry_traffic_analytics' },
  { id: 'conversions', label: 'Conversions', detail: 'Goals in Google Ads and Tag Manager.', to: '/projects/$projectName/conversions', agentTool: 'canonry_conversion_tracking_integrity' },
  { id: 'local', label: 'Local presence', detail: 'Your Google Business Profile.', to: '/projects/$projectName/local', agentTool: 'canonry_gbp_summary' },
  { id: 'backlinks', label: 'Backlinks', detail: 'Websites that link to you.', to: '/projects/$projectName/backlinks', agentTool: 'canonry_backlinks_summary' },
] as const
