import { Link } from '@tanstack/react-router'

import { getPublicBase, shouldShowDashboardLocalAgentSetup } from '../../api.js'
import { AGENT_IDEAS, agentIdeaPrompt, type AgentIdeaSource } from '../../lib/agent-ideas.js'
import { CopyPrompt } from '../shared/CopyPrompt.js'

/** Prompts a person can copy for the data this project already has. Nothing shows before there is some. */
export function AgentIdeas({ projectName, domain, sources }: { projectName: string; domain: string; sources: readonly AgentIdeaSource[] }) {
  const ideas = AGENT_IDEAS.filter(idea => sources.includes(idea.source))
  if (ideas.length === 0) return null
  const scope = {
    projectName,
    domain,
    instanceUrl: `${window.location.origin}${getPublicBase()}`.replace(/\/$/, ''),
    commandLine: shouldShowDashboardLocalAgentSetup(),
  }
  return (
    <section aria-labelledby="agent-ideas-heading" className="mt-6 border-t border-default pt-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="agent-ideas-heading" className="text-heading-14 text-heading">What your AI agent can do now</h2>
        <Link to="/agent-setup" className="text-label-14 text-link underline-offset-4 hover:underline">Connect your agent</Link>
      </div>
      <p className="mt-1 text-copy-14 text-secondary">Copy a prompt into Claude, ChatGPT, Codex or another connected agent.</p>
      <ul className="mt-3 divide-y divide-default">
        {ideas.map(idea => (
          <li key={idea.id} className="py-3">
            <CopyPrompt title={idea.title} prompt={agentIdeaPrompt(idea, scope)} compact />
          </li>
        ))}
      </ul>
    </section>
  )
}
