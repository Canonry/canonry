/**
 * What an AI agent can do with a project's data, by the source it needs.
 * `packages/canonry/test/agent-prompts.test.ts` looks every tool up in the
 * MCP registry and refuses one that writes: these prompts only read stored results.
 */
export type AgentIdeaSource = 'gsc' | 'ga4' | 'bing' | 'scan' | 'check'

export interface AgentIdea {
  id: string
  source: AgentIdeaSource
  title: string
  /** The request, in the words of the person asking it. */
  ask: string
  tools: readonly string[]
}

export const AGENT_IDEAS: readonly AgentIdea[] = [
  {
    id: 'near-wins',
    source: 'gsc',
    title: 'Find searches you nearly rank for',
    ask: 'Which searches show my site just below the first page of Google, and which page should I improve for each? List the ten with the most impressions.',
    tools: ['canonry_gsc_performance', 'canonry_gsc_query_totals'],
  },
  {
    id: 'not-indexed',
    source: 'gsc',
    title: 'See which pages Google leaves out',
    ask: 'Which of my pages are not in Google’s index, why, and which of them should I fix first?',
    tools: ['canonry_gsc_coverage', 'canonry_gsc_inspections'],
  },
  {
    id: 'ai-visits',
    source: 'ga4',
    title: 'See which AI assistants send visitors',
    ask: 'Which AI assistants sent visitors to my site, how many each, and which pages did they land on? Say how that changed over time.',
    tools: ['canonry_ga_traffic', 'canonry_ga_ai_referral_daily'],
  },
  {
    id: 'bing-searches',
    source: 'bing',
    title: 'See what brings people from Bing',
    ask: 'Which Bing searches show and bring visitors to my site, what changed lately, and which page should I improve first?',
    tools: ['canonry_bing_traffic', 'canonry_bing_queries', 'canonry_bing_pages'],
  },
  {
    id: 'bing-crawl',
    source: 'bing',
    title: 'Find what stops Bing reading your site',
    ask: 'Is Bing having trouble reading my site? Check crawl errors, blocked pages and sitemaps, and tell me what to fix first.',
    tools: ['canonry_bing_crawl_stats', 'canonry_bing_site', 'canonry_bing_sitemaps'],
  },
  {
    id: 'site-fixes',
    source: 'scan',
    title: 'Get your top site fixes',
    ask: 'What are the three most useful fixes from the latest Agent Readiness audit scan? For each, name the pages and write the exact change.',
    tools: ['canonry_agent_readiness_score', 'canonry_agent_readiness_issues'],
  },
  {
    id: 'named-instead',
    source: 'check',
    title: 'See who AI names instead of you',
    ask: 'When AI answers leave my business out, who do they name instead, for which queries, and which websites do those answers rely on?',
    tools: ['canonry_competitor_landscape', 'canonry_analytics_sources'],
  },
  {
    id: 'next-content',
    source: 'check',
    title: 'Plan what to write next',
    ask: 'Which three pages should I write or improve next so that AI answers name my business? Give the evidence for each.',
    tools: ['canonry_content_targets', 'canonry_content_gaps'],
  },
]

/** Repeat it where the agent can; a chat without schedules still does the job once. */
const REPEAT = 'If you can schedule your own tasks, offer to repeat this; otherwise do it once now.'

/**
 * Workflows for the tour after setup, modeled on how we run Canonry for our own clients:
 * a morning review, a weekly plan, and a look back 7 and 28 days after a page changes.
 * `AGENT_IDEAS` holds the one-off questions for one data source.
 */
export const AGENT_WORKFLOWS: readonly (Omit<AgentIdea, 'source'> & { detail: string })[] = [
  {
    id: 'every-morning',
    title: 'Every morning',
    detail: 'What changed, and what needs you.',
    ask: `Do my morning review. Compare the newest AI answers, searches, visitors and site findings with the ones before. Tell me only what changed enough to matter, what probably caused it, and the one thing to do today. If nothing matters, say so in one line. ${REPEAT}`,
    tools: ['canonry_project_overview', 'canonry_insights_list', 'canonry_health_latest', 'canonry_gsc_performance'],
  },
  {
    id: 'every-week',
    title: 'Every week',
    detail: 'The three jobs for the week, with evidence.',
    ask: `Plan my week. Look at the last 7 and 28 days, pick the three jobs that would help most, and give the evidence for each. Include pages to write or improve and site problems to fix. Leave out anything already on last week’s plan that is still in progress; ask me if you are not sure. ${REPEAT}`,
    tools: ['canonry_project_overview', 'canonry_content_targets', 'canonry_agent_readiness_issues', 'canonry_gsc_performance'],
  },
  {
    id: 'after-publishing',
    title: 'After you publish a page',
    detail: 'Did it work after 7 and 28 days?',
    ask: 'I published or changed a page. Ask me which one and when. Then compare the 7 and 28 days before and after it: Google and Bing searches, and visitors from AI assistants. Say whether it helped, changed nothing or made things worse. If it is too early, tell me the date to ask again.',
    tools: ['canonry_gsc_performance', 'canonry_bing_pages', 'canonry_ga_traffic'],
  },
  {
    id: 'webhook-alerts',
    title: 'When something happens',
    detail: 'Webhooks for lost mentions, finished checks and outages.',
    ask: 'Help me set up two Canonry webhooks. The first tells me when a check finishes or an AI answer stops naming me (run.completed, mention.lost). The second is only for my website or data stopping (health.urgent, health.urgent-resolved). Check which webhooks and schedules I already have, then walk me through adding what is missing in the project’s settings. I will paste the webhook addresses there myself, not in this chat.',
    tools: ['canonry_notification_events', 'canonry_notifications_list', 'canonry_schedules_list'],
  },
]

export function agentIdeaPrompt(idea: Pick<AgentIdea, 'ask' | 'tools'>, { projectName, domain, instanceUrl, commandLine }: {
  projectName: string
  domain: string
  instanceUrl: string
  /** Whether this install offers the command line. A hosted one offers MCP tools only. */
  commandLine: boolean
}): string {
  return [
    `Use my Canonry project "${projectName}" (${domain}) at ${instanceUrl} to answer this:`,
    '',
    idea.ask,
    '',
    `Start with these Canonry tools: ${idea.tools.join(', ')}.${commandLine ? ' If you do not have them, run `canonry help --format json` and use the matching commands.' : ''}`,
    'Only read saved results. Do not start checks, scans or syncs, and change nothing.',
    'Say which dates the numbers cover, and tell me if data is missing or still syncing.',
  ].join('\n')
}
