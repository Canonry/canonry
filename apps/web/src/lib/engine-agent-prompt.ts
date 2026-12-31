/**
 * The request a person pastes into an AI agent to connect an AI engine.
 * MCP tools take no provider keys, so this needs the command line, and the
 * person runs the one command that holds the key.
 * `packages/canonry/test/agent-prompts.test.ts` looks every command up in the
 * CLI registry: the prompt can only name what this version ships.
 */
import { shellQuote } from '@canonry/canonry-contracts'

export function engineAgentCommands(projectName: string): { save: string; list: string; choose: string; setup: string } {
  const project = shellQuote(projectName)
  return {
    save: 'canonry settings provider <account> --api-key <key>',
    list: 'canonry settings --format json',
    choose: `canonry project update ${project} --provider <engine>`,
    setup: `canonry project setup ${project} --format json`,
  }
}

export function engineAgentPrompt({ projectName, instanceUrl, engines }: {
  projectName: string
  /** This dashboard's address, so the agent does not set up another install. */
  instanceUrl: string
  /** The accounts this install can connect, by the id the command takes. */
  engines: readonly string[]
}): string {
  const commands = engineAgentCommands(projectName)
  return [
    `Help me connect an AI engine to my Canonry project "${projectName}" at ${instanceUrl}, so it can run AI Visibility checks.`,
    '',
    'Do this in order:',
    `1. Ask which of these I have an account with: ${engines.join(', ')}. One is enough. If I have none, help me pick one and show me where to create an API key.`,
    `2. Give me this command with the account filled in. I add the key and run it myself, on the computer that runs Canonry: ${commands.save}${engines.includes('dataforseo') ? '. For dataforseo, the key is my API login and API password joined by a colon, as login:password, in quotes.' : ''}`,
    `3. Check that it was saved, and see what it offers: ${commands.list}`,
    `4. If it reaches several engines or models, ask me which ones to check. Then save the project's whole list, with one --provider for each, including the ones it already uses: ${commands.choose}`,
    `5. Tell me what setup still needs: ${commands.setup}`,
    '',
    'Do not start a check or test the connection without asking me. Both can use my paid account.',
    'If Canonry refuses a step, stop and tell me what it said. Never ask me to paste a password, key or token here.',
  ].join('\n')
}
