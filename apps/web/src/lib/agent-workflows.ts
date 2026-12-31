/** A prompt a person copies into their own AI agent. */
export interface AgentWorkflow {
  id: string
  title: string
  detail: string
  /** The request, in the words of the person asking it. */
  ask: string
  /** What must be connected or finished first, and what to do when it is not. */
  needs: string
  /** The reads to make, in order, each naming its MCP tool. */
  steps: readonly string[]
  /** What to hand back, and what the data cannot show. */
  result: string
}

/**
 * Prompts for the tour after setup, each named by the question it answers.
 * `packages/canonry/test/agent-prompts.test.ts` looks every tool they name up in the
 * MCP registry and refuses one that writes: these prompts only read stored results.
 */
export const AGENT_WORKFLOWS: readonly AgentWorkflow[] = [
  {
    id: 'competitor-citations',
    title: 'See where your competitors get cited',
    detail: 'The queries, AI engines and pages where they win.',
    ask: 'Where do AI answers cite my competitors, and where do they cite them instead of me?',
    needs: 'A finished AI Visibility check and at least one tracked competitor. If none is tracked, show me what canonry_competitors_suggest finds and ask which ones I want to add.',
    steps: [
      'canonry_competitors_list: get the competitors I track.',
      'canonry_citation_urls with window "90d" and domain set to each competitor in turn: note which of their pages are cited, by which engines, for which queries, and in how many answers out of answerTotal.',
      'canonry_content_gaps: find the queries where a competitor is cited and I am not.',
      'For the five biggest gaps, canonry_citation_urls with window "90d" and query set to that exact query: note the other sites those answers cite, such as reviews, directories and articles.',
      'canonry_citation_social with window "90d" and owner "competitor": find their cited videos and posts. It cannot report on the competitors listed in competitorsWithoutSourceOwner, so name those instead of saying they have none.',
    ],
    result: 'A table with one row for each gap: the query, the engines, the competitor, its cited page, and how many answers cite it. If you can open web pages, compare that page with my closest one and say what mine lacks. Then the three pages I should write or improve first, and up to five outside sites where I should try to be listed.',
  },
  {
    id: 'content-results',
    title: 'See which articles and content move the needle',
    detail: 'Pages gaining searches, AI visitors and citations.',
    ask: 'Which of my pages are gaining searches, visitors from AI assistants and AI citations, and which are losing them?',
    needs: 'Search Console for searches, Google Analytics for visitors, and a finished AI Visibility check for citations. Use the ones I have, and tell me which one is missing and what it would add.',
    steps: [
      'canonry_gsc_top_pages with limit 500, twice, using startDate and endDate: the newest 28 days it has data for (coveredThrough is the last day), and the 28 days before those. Compare clicks and impressions for each page.',
      'canonry_ga_ai_referral_history for the same two periods: add up sessions for each landingPage. Use one sourceDimension only, because the same visit can appear under several, and keep paid visits apart.',
      'canonry_citation_urls with category "own", for window "30d" and then "90d": note which of my pages AI answers cite, for which queries, and when each was first cited.',
      'Match the three lists by page address. Then ask me which of these pages I published or changed, and when.',
      'For each page I name, compare the 7 and the 28 days before and after that date with canonry_gsc_top_pages, and use canonry_gsc_performance with page set to it to see which searches changed.',
    ],
    result: 'A table of the ten pages that changed most, with before and after numbers for searches, AI visitors and citations, grouped into gaining, flat and losing. Then what the gaining pages have in common, and the three pages to update next. This data shows what changed, not why: write "rose after", never "because of", and point out small numbers. If 28 days have not passed since a change, give me the date to ask again.',
  },
  {
    id: 'social-references',
    title: 'See which social channels are being referenced',
    detail: 'The Reddit, YouTube and other posts AI answers cite.',
    ask: 'Which social channels, communities and posts do AI answers cite for my queries?',
    needs: 'A finished AI Visibility check. Google Analytics is optional and adds visitors from social channels.',
    steps: [
      'canonry_citation_social with window "90d": byPlatform gives the answers citing each platform, groups the communities and accounts, and posts the links. Compare counts with answerTotal and do not add them up, because one answer can cite several.',
      'The same call with newInLatest true: find what the latest check cited for the first time.',
      'Read owner on each post: mine, a competitor’s or someone else’s. Tell me how many are unknown (ownerUnknown) or not looked up yet (lookupPending).',
      'If Google Analytics is connected, canonry_ga_social_referral_history with window "90d": see which platforms also send me visitors. Being cited and sending visitors are separate things, so show both.',
    ],
    result: 'The platforms ranked by how many answers cite them, the top communities and accounts, and the five most cited posts, each with its link and the queries it helped answer. Then the two channels I should take part in first, and one useful post or reply idea for each that follows that community’s rules. Do not post anything.',
  },
  {
    id: 'site-fixes',
    title: 'Get your top site fixes',
    detail: 'What to change first, page by page.',
    ask: 'Which three fixes would help AI agents and search engines read my site the most?',
    needs: 'A finished Agent Readiness audit scan.',
    steps: [
      'canonry_agent_readiness_score: note the scan date, the score, how many pages were audited, and which factors have the most pages below pass.',
      'canonry_agent_readiness_issues: pick the three findings that can be acted on and matter most, by severity first and then by pages affected.',
      'canonry_agent_readiness_issue_pages with the runId and issueId of each: get the affected pages and what was found on them.',
    ],
    result: 'For each fix: what is wrong, the pages it affects, the exact text or code to change on one of them, and how to check that it worked. If the scan covered only part of the site, say so.',
  },
  {
    id: 'webhook-alerts',
    title: 'Get an alert when something changes',
    detail: 'Webhooks for lost mentions, finished checks and outages.',
    ask: 'Help me set up two Canonry webhooks: one for my AI visibility and one for outages.',
    needs: 'An address that accepts webhooks, such as an automation tool or my own server. Ask me which tool I use. I will paste the address into the project’s settings myself, not into this chat.',
    steps: [
      'canonry_notifications_list: see which webhooks I already have, and do not suggest one twice.',
      'canonry_notification_events: confirm the names of the events below.',
      'canonry_schedules_list: see whether my checks run on a schedule. Without one, a check only finishes when somebody starts it.',
    ],
    result: 'The steps to add what is missing in the project’s settings. The first webhook is for a finished check, or an AI answer that stops naming me (run.completed, mention.lost). The second is only for my website or data stopping, and for it coming back (health.urgent, health.urgent-resolved). Then say what my tool should do with each.',
  },
]

export function agentWorkflowPrompt(workflow: AgentWorkflow, { projectName, domain, instanceUrl, commandLine }: {
  projectName: string
  domain: string
  instanceUrl: string
  /** Whether this install offers the command line. A hosted one offers MCP tools only. */
  commandLine: boolean
}): string {
  return [
    `Use my Canonry project "${projectName}" (${domain}) at ${instanceUrl}.`,
    '',
    workflow.ask,
    '',
    `What this needs: ${workflow.needs}`,
    '',
    'Steps:',
    ...workflow.steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    `What I want back: ${workflow.result}`,
    '',
    'Only read saved results. Do not start checks, scans or syncs, and change nothing.',
    'Say which dates the numbers cover. If data is missing or still syncing, tell me what to connect or run first, and do not guess.',
    ...(commandLine ? ['If you do not have the canonry_ tools, run `canonry help --format json` and use the matching commands.'] : []),
  ].join('\n')
}
