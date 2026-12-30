import { Link } from '@tanstack/react-router'
import { ChevronRight } from 'lucide-react'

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
    <details className="group mt-6 border-t border-default pt-4">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-secondary transition-transform group-open:rotate-90 motion-reduce:transition-none" aria-hidden="true" />
        <h2 className="text-label-14 text-heading">What your AI agent can do now</h2>
        <span className="ml-auto shrink-0 text-copy-13 text-secondary">{ideas.length === 1 ? '1 prompt' : `${ideas.length} prompts`}</span>
      </summary>
      <p className="mt-2 text-copy-14 text-secondary">
        Copy a prompt into Claude, ChatGPT, Codex or another agent.{' '}
        <Link to="/agent-setup" className="text-link hover:underline">Connect your agent</Link>
      </p>
      <ul className="mt-2 divide-y divide-default">
        {ideas.map(idea => (
          <li key={idea.id} className="py-3">
            <CopyPrompt title={idea.title} prompt={agentIdeaPrompt(idea, scope)} compact />
          </li>
        ))}
      </ul>
    </details>
  )
}
