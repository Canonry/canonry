/**
 * The request a person pastes into an AI agent to connect a project's Bing data.
 * `packages/canonry/test/agent-prompts.test.ts` looks every command and tool up
 * in the CLI and MCP registries: the prompt can only name what this version ships.
 */
import { shellQuote } from '@canonry/canonry-contracts'

export const BING_PROMPT_TOOLS = ['canonry_bing_sign_in', 'canonry_bing_status', 'canonry_bing_sites', 'canonry_bing_set_site', 'canonry_bing_sync'] as const

export function bingAgentCommands(projectName: string): string[] {
  const project = shellQuote(projectName)
  return [`canonry bing connect ${project} --sign-in`, `canonry bing status ${project}`, `canonry bing sites ${project}`, `canonry bing set-site ${project} <url>`, `canonry bing sync ${project} --wait`]
}

export function bingAgentPrompt({ projectName, domain, instanceUrl, commandLine }: {
  projectName: string
  domain?: string
  /** This dashboard's address, so the agent does not set up another install. */
  instanceUrl: string
  /** Whether this install offers the command line. A hosted one offers MCP tools only. */
  commandLine: boolean
}): string {
  return [
    `Connect Bing Webmaster Tools to my Canonry project "${projectName}" at ${instanceUrl}.`,
    '',
    'Do this in order:',
    '1. Start the Bing sign-in and give me the link. I sign in myself in my browser. Go on when I say it is done.',
    `2. Check which site is selected. If none is, list the sites and select the verified one for ${domain ?? 'the project’s website'}. If none or several fit, ask me.`,
    '3. Start a sync.',
    '4. Tell me whether the sync worked and which dates it covers.',
    '',
    `${commandLine ? 'Use the Canonry tools if you have them' : 'Use the Canonry tools'}: ${BING_PROMPT_TOOLS.join(', ')}`,
    ...(commandLine ? ['', 'If not, use the command line on the computer that runs Canonry:', ...bingAgentCommands(projectName).map(command => `- ${command}`)] : []),
    '',
    'If Canonry refuses a step, stop and tell me what it said. Never ask me to paste a password, key or token here.',
  ].join('\n')
}
