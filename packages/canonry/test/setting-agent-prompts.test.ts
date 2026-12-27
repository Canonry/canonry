import { parseArgs } from 'node:util'
import { expect, test } from 'vitest'
import { SchedulableRunKinds } from '@canonry/canonry-contracts'
import { ROWS_WITHOUT_AGENT_HELP, settingAgentHelp, settingAgentRowIds, settingAgentTask } from '../../../apps/web/src/lib/setting-agent-prompts.js'
import { REGISTERED_CLI_COMMANDS } from '../src/cli-commands.js'
import { ADVANCED_MEASUREMENT_OPERATIONS } from '../src/commands/measurement-plan.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'

const PROJECT = 'acme'
const rows: { id: string; project?: string }[] = [
  ...settingAgentRowIds().map(id => ({ id })),
  ...['e-openai', 'e-local', 'e-openrouter', 'e-cdp:chatgpt', 'k-key_1'].map(id => ({ id })),
  ...settingAgentRowIds(PROJECT).map(id => ({ id, project: PROJECT })),
  ...['g-openai', 'g-openrouter:google/gemini-2.5-flash', 'c-logs-source_1', 'c-wa-amplitude', 'c-amp', 'w-hook_1', ...Object.values(SchedulableRunKinds).map(kind => `t-${kind}`)].map(id => ({ id, project: PROJECT })),
]

/** The registered command a line runs, or why the CLI would refuse it. */
function parseCommand(line: string): string {
  const args = line.split(' ').slice(1)
  const spec = REGISTERED_CLI_COMMANDS
    .filter(candidate => candidate.path.every((part, index) => args[index] === part))
    .sort((a, b) => b.path.length - a.path.length)[0]
  if (!spec) throw new Error(`No such command: ${line}`)
  const rest = args.slice(spec.path.length)
  const { positionals } = parseArgs({
    args: rest, strict: true, allowPositionals: true,
    options: { ...spec.options, format: { type: 'string' }, ...(spec.supportsDryRun ? { 'dry-run': { type: 'boolean' } } : {}) },
  })
  const known = new Set(REGISTERED_CLI_COMMANDS.filter(item => item.path[0] === spec.path[0]).map(item => item.path[spec.path.length]))
  if (spec.path.length === 1 && positionals[0] !== undefined && known.has(undefined) && known.size > 1) throw new Error(`No such subcommand: ${line}`)
  if (spec.path.join(' ') === 'measurement-plan advanced' && !ADVANCED_MEASUREMENT_OPERATIONS.some(operation => operation === positionals[1])) throw new Error(`No such operation: ${line}`)
  return spec.path.join(' ')
}

test('every settings prompt names only commands the CLI parses and tools a normal connection has', () => {
  // The check itself must refuse a wrong subcommand, flag and operation.
  for (const wrong of ['cnry google-ads connect acme', 'cnry project update acme --nickname x', 'cnry measurement-plan advanced acme nope', 'cnry settings nope']) expect(() => parseCommand(wrong), wrong).toThrow()

  const tools = new Map(canonryMcpTools.map(tool => [tool.name as string, tool]))
  for (const { id, project } of rows) {
    const task = settingAgentTask(id, project)
    expect(task, id).toBeDefined()
    expect(task!.commands.length, id).toBeGreaterThan(0)
    for (const command of task!.commands) {
      if (command.startsWith('npm ') || command === 'cnry --version') continue
      expect(() => parseCommand(command), `${id}: ${command}`).not.toThrow()
    }
    for (const name of task!.tools) {
      expect(tools.has(name), `${id}: ${name}`).toBe(true)
      expect(tools.get(name)!.requiresOperator ?? false, `${id}: ${name} is operator only`).toBe(false)
    }
  }
})

test('a prompt fits its install, keeps secrets out of the chat and never offers what an agent can’t do', () => {
  const local = { instanceUrl: 'http://localhost:4100', commandLine: true }
  const hosted = { instanceUrl: 'https://canonry.example.com/team', commandLine: false }
  for (const { id, project } of rows) {
    const task = settingAgentTask(id, project)!
    const here = settingAgentHelp(id, { ...local, projectName: project })
    if (!here?.available) throw new Error(`${id} has no prompt`)
    expect(here.prompt).toContain('wait for my approval')
    for (const command of task.commands) expect(here.prompt, id).toContain(command)
    if (task.commands.some(command => /<(?:key|secret)>|(?:token|password|credentials)-file|--webhook/.test(command))) expect(here.prompt, id).toContain('Never ask me to paste')

    const remote = settingAgentHelp(id, { ...hosted, projectName: project })!
    expect(remote.available, id).toBe(task.tools.length > 0)
    if (remote.available) {
      expect(remote.prompt, id).not.toMatch(/cnry|terminal/)
      expect(remote.prompt, id).toContain(`${hosted.instanceUrl}/settings?report=agents`)
    }
  }
  expect(settingAgentHelp('v-notes', { ...local, projectName: PROJECT })).toMatchObject({ available: false })
  for (const id of ROWS_WITHOUT_AGENT_HELP) expect(settingAgentHelp(id, local)).toBeNull()
  expect(settingAgentTask('p-name', 'my shop; rm')!.commands[0]).toBe('cnry project show \'my shop; rm\' --format json')
  expect(settingAgentHelp('c-ga', { ...local, projectName: 'my shop' })).toMatchObject({ prompt: expect.stringContaining('/projects/my%20shop/settings?report=connections&open=c-ga') as string })
})
