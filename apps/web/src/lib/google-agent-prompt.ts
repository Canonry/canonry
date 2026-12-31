/**
 * The request a person pastes into an AI agent to connect a project's Google data.
 * `packages/canonry/test/agent-prompts.test.ts` looks every command and tool
 * up in the CLI and MCP registries: the prompt can only name what this version ships.
 */
import { shellQuote } from '@canonry/canonry-contracts'

import type { GoogleSource } from '../hooks/use-google-sources.js'

const SOURCE_NAMES = { gsc: 'Search Console', ga4: 'Google Analytics' } as const satisfies Record<GoogleSource, string>

const SOURCE_TOOLS = {
  gsc: ['canonry_google_sign_ins', 'canonry_google_reuse_sign_in', 'canonry_gsc_connect', 'canonry_gsc_properties', 'canonry_gsc_set_property', 'canonry_gsc_sync'],
  ga4: ['canonry_google_sign_ins', 'canonry_google_reuse_sign_in', 'canonry_ga_oauth_start', 'canonry_ga_properties', 'canonry_ga_connect', 'canonry_ga_sync'],
} as const satisfies Record<GoogleSource, readonly string[]>

export function googleAgentSteps(source: GoogleSource, projectName: string): { tools: readonly string[]; commands: string[] } {
  const project = shellQuote(projectName)
  return {
    tools: SOURCE_TOOLS[source],
    commands: source === 'gsc'
      ? [`canonry google sign-ins ${project}`, `canonry google connect ${project}`, `canonry google properties ${project}`, `canonry google set-property ${project} <property>`, `canonry google sync ${project} --wait`]
      : [`canonry google sign-ins ${project} --type ga4`, `canonry google connect ${project} --type ga4`, `canonry ga properties ${project}`, `canonry ga connect ${project} --property-id <id>`, `canonry ga sync ${project}`],
  }
}

export function googleAgentPrompt({ projectName, domain, sources, instanceUrl, commandLine }: {
  projectName: string
  domain?: string
  sources: readonly GoogleSource[]
  /** This dashboard's address, so the agent does not set up another install. */
  instanceUrl: string
  /** Whether this install offers the command line. A hosted one offers MCP tools only. */
  commandLine: boolean
}): string {
  const names = sources.map(source => SOURCE_NAMES[source]).join(' and ')
  const steps = sources.map(source => ({ name: SOURCE_NAMES[source], ...googleAgentSteps(source, projectName) }))
  return [
    `Connect ${names} to my Canonry project "${projectName}" at ${instanceUrl}.`,
    '',
    sources.length > 1 ? 'Do this for each one, in order:' : 'Do this in order:',
    '1. Check whether another website here already has a Google account I can use. If so, ask me which one, and use it instead of step 2.',
    '2. Start the Google sign-in and give me the link. I sign in myself in my browser. Go on when I say it is done.',
    `3. List the properties and pick the one for ${domain ?? 'the project’s website'}. If none or several fit, ask me.`,
    '4. Connect that property and start a sync.',
    '5. Tell me whether the sync worked and which dates it covers.',
    '',
    commandLine ? 'Use the Canonry tools if you have them:' : 'Use the Canonry tools:',
    ...steps.map(step => `- ${step.name}: ${step.tools.join(', ')}`),
    ...(commandLine ? ['', 'If not, use the command line on the computer that runs Canonry:', ...steps.flatMap(step => step.commands.map(command => `- ${command}`))] : []),
    '',
    'If Canonry refuses a step, stop and tell me what it said. Never ask me to paste a password, key or token here.',
  ].join('\n')
}
