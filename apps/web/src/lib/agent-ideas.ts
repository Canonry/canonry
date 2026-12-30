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

export function agentIdeaPrompt(idea: AgentIdea, { projectName, domain, instanceUrl, commandLine }: {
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
