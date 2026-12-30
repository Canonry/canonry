import { parseArgs } from 'node:util'
import { expect, test } from 'vitest'
import { AGENT_IDEAS, agentIdeaPrompt } from '../../../apps/web/src/lib/agent-ideas.js'
import { googleAgentPrompt, googleAgentSteps } from '../../../apps/web/src/lib/google-agent-prompt.js'
import { BING_PROMPT_TOOLS, bingAgentCommands, bingAgentPrompt } from '../../../apps/web/src/lib/bing-agent-prompt.js'
import { REGISTERED_CLI_COMMANDS } from '../src/cli-commands.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'

/** Refuses a line the CLI would refuse: an unknown command or flag. */
function parseCommand(line: string) {
  const args = line.split(' ').slice(1)
  const spec = REGISTERED_CLI_COMMANDS
    .filter(candidate => candidate.path.every((part, index) => args[index] === part))
    .sort((a, b) => b.path.length - a.path.length)[0]
  if (!spec) throw new Error(`No such command: ${line}`)
  const { positionals } = parseArgs({ args: args.slice(spec.path.length), strict: true, allowPositionals: true, options: { ...spec.options } })
  // A bare group such as "canonry google" takes any word, so an unknown subcommand would pass as one.
  const group = REGISTERED_CLI_COMMANDS.filter(item => item.path[0] === spec.path[0])
  if (spec.path.length === 1 && positionals.length > 0 && group.length > 1) throw new Error(`No such subcommand: ${line}`)
}

test('the Google prompt names only commands and tools this version ships, and no commands on a hosted install', () => {
  for (const wrong of ['canonry google attach acme', 'canonry ga connect acme --property 1']) expect(() => parseCommand(wrong), wrong).toThrow()
  const tools = new Set<string>(canonryMcpTools.map(tool => tool.name))
  const options = { projectName: 'acme', domain: 'acme.example', sources: ['gsc', 'ga4'] as const, instanceUrl: 'http://localhost:4100' }
  const local = googleAgentPrompt({ ...options, commandLine: true })
  const hosted = googleAgentPrompt({ ...options, commandLine: false })
  for (const source of options.sources) {
    const steps = googleAgentSteps(source, 'acme')
    for (const command of steps.commands) {
      expect(() => parseCommand(command), command).not.toThrow()
      expect(local).toContain(command)
    }
    for (const tool of steps.tools) {
      expect(tools.has(tool), tool).toBe(true)
      expect(hosted).toContain(tool)
    }
  }
  expect(hosted).not.toMatch(/canonry (google|ga) |command line/)
  expect(googleAgentSteps('ga4', 'my shop; rm').commands[0]).toBe('canonry google connect \'my shop; rm\' --type ga4')
})

test('the Bing prompt names only commands and tools this version ships, and no commands on a hosted install', () => {
  const tools = new Set<string>(canonryMcpTools.map(tool => tool.name))
  const options = { projectName: 'acme', domain: 'acme.example', instanceUrl: 'http://localhost:4100' }
  const local = bingAgentPrompt({ ...options, commandLine: true })
  const hosted = bingAgentPrompt({ ...options, commandLine: false })
  for (const command of bingAgentCommands('acme')) {
    expect(() => parseCommand(command), command).not.toThrow()
    expect(local).toContain(command)
  }
  for (const tool of BING_PROMPT_TOOLS) {
    expect(tools.has(tool), tool).toBe(true)
    expect(hosted).toContain(tool)
  }
  expect(hosted).not.toMatch(/canonry bing |command line/)
})

test('every agent idea names tools that ship and only read', () => {
  const access = new Map<string, string>(canonryMcpTools.map(tool => [tool.name, tool.access]))
  expect(access.get('canonry_gsc_sync')).toBe('write')
  for (const idea of AGENT_IDEAS) {
    const prompt = agentIdeaPrompt(idea, { projectName: 'acme', domain: 'acme.example', instanceUrl: 'https://team.example', commandLine: false })
    for (const tool of idea.tools) {
      expect(access.get(tool), `${idea.id}: ${tool}`).toBe('read')
      expect(prompt).toContain(tool)
    }
    expect(prompt).not.toContain('canonry help')
  }
})
