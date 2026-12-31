/** A prompt a person copies into their own AI agent. */
export interface AgentWorkflow {
  id: string
  title: string
  detail: string
  /** The request, in the words of the person asking it. */
  ask: string
  tools: readonly string[]
}

/** Repeat it where the agent can; a chat without schedules still does the job once. */
const REPEAT = 'If you can schedule your own tasks, offer to repeat this; otherwise do it once now.'

/**
 * Prompts for the tour after setup: first the site fixes the audit scan already found,
 * then workflows modeled on how we run Canonry for our own clients: a morning review,
 * a weekly plan, and a look back 7 and 28 days after a page changes.
 * `packages/canonry/test/agent-prompts.test.ts` looks every tool up in the
 * MCP registry and refuses one that writes: these prompts only read stored results.
 */
export const AGENT_WORKFLOWS: readonly AgentWorkflow[] = [
  {
    id: 'site-fixes',
    title: 'Get your top site fixes',
    detail: 'What to change first, page by page.',
    ask: 'What are the three most useful fixes from the latest Agent Readiness audit scan? For each, name the pages and write the exact change.',
    tools: ['canonry_agent_readiness_score', 'canonry_agent_readiness_issues'],
  },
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

export function agentWorkflowPrompt(workflow: Pick<AgentWorkflow, 'ask' | 'tools'>, { projectName, domain, instanceUrl, commandLine }: {
  projectName: string
  domain: string
  instanceUrl: string
  /** Whether this install offers the command line. A hosted one offers MCP tools only. */
  commandLine: boolean
}): string {
  return [
    `Use my Canonry project "${projectName}" (${domain}) at ${instanceUrl} to answer this:`,
    '',
    workflow.ask,
    '',
    `Start with these Canonry tools: ${workflow.tools.join(', ')}.${commandLine ? ' If you do not have them, run `canonry help --format json` and use the matching commands.' : ''}`,
    'Only read saved results. Do not start checks, scans or syncs, and change nothing.',
    'Say which dates the numbers cover, and tell me if data is missing or still syncing.',
  ].join('\n')
}
