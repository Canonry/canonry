import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { agentConversations } from '../src/commands/agent-conversations.js'
import { CliError } from '../src/cli-error.js'
import { invokeCli } from './cli-test-utils.js'
const client = vi.hoisted(() => ({
  listAgentConversations: vi.fn(), createAgentConversation: vi.fn(), getAgentConversation: vi.fn(), resumeAgentConversation: vi.fn(), deleteAgentConversation: vi.fn(),
  listAgentProviders: vi.fn(), getAgentTranscript: vi.fn(), resetAgentTranscript: vi.fn(), listAgentMemory: vi.fn(), setAgentMemory: vi.fn(), forgetAgentMemory: vi.fn(), streamPost: vi.fn(),
}))
vi.mock('../src/client.js', () => ({ createApiClient: () => client }))
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); process.exitCode = 0 })

let configDir: string
const savedEnv = { ...process.env }
beforeAll(() => {
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-agent-cli-errors-'))
  fs.writeFileSync(path.join(configDir, 'config.yaml'), `apiUrl: http://127.0.0.1:9\ndatabase: ${path.join(configDir, 'data.db')}\napiKey: cnry_agent_cli_errors\nproviders: {}\n`)
  process.env.CANONRY_CONFIG_DIR = configDir
  process.env.CANONRY_TELEMETRY_DISABLED = '1'
  process.env.CANONRY_DISABLE_UPDATE_CHECK = '1'
  process.env.CANONRY_NO_AUTO_SKILLS_SYNC = '1'
})
afterAll(() => {
  process.env = savedEnv
  fs.rmSync(configDir, { recursive: true, force: true })
})
it.each(['json', 'jsonl'] as const)('CLI %s matches the API result without adding display fields', async format => {
  const result = { conversations: [], currentConversationId: null, nextOffset: 50 }
  client.listAgentConversations.mockResolvedValue(result)
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
  await agentConversations({ project: 'demo', action: 'list', offset: 0, limit: 50, format })
  expect(JSON.parse(stdout.mock.calls[0][0])).toEqual(result)
  expect(client.listAgentConversations).toHaveBeenCalledWith('demo', { offset: 0, limit: 50 })
})
it.each([['new', 'createAgentConversation'], ['show', 'getAgentConversation'], ['resume', 'resumeAgentConversation'], ['delete', 'deleteAgentConversation']] as const)('CLI %s forwards the exact selected conversation', async (action, method) => {
  const result = { id: 'conversation', status: 'deleted' }
  client[method].mockResolvedValue(result)
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
  await agentConversations({ project: 'demo', action, id: 'conversation', format: 'json' })
  expect(client[method]).toHaveBeenCalledWith('demo', 'conversation')
  expect(JSON.parse(stdout.mock.calls[0][0])).toEqual(result)
})
// Each agent command used to print its own error and set process.exitCode, so
// the CLI saw a success: runCli returned 0 and telemetry counted the command as
// succeeded. Errors now reach the CLI, which prints them once and exits with
// the error's own code.
it.each([
  [['agent', 'conversations', 'list', 'demo'], 'listAgentConversations'],
  [['agent', 'providers', 'demo'], 'listAgentProviders'],
  [['agent', 'transcript', 'demo'], 'getAgentTranscript'],
  [['agent', 'reset', 'demo'], 'resetAgentTranscript'],
  [['agent', 'memory', 'list', 'demo'], 'listAgentMemory'],
  [['agent', 'memory', 'set', 'demo', '--key', 'k', '--value', 'v'], 'setAgentMemory'],
  [['agent', 'memory', 'forget', 'demo', '--key', 'k'], 'forgetAgentMemory'],
  [['agent', 'ask', 'demo', 'hello'], 'streamPost'],
] as const)('%j lets an API failure reach the CLI, which prints it once and exits with its code', async (args, method) => {
  client[method].mockRejectedValue(new CliError({ code: 'FORBIDDEN', message: 'forbidden', exitCode: 1 }))
  const result = await invokeCli([...args, '--format', 'json'])
  expect(client[method]).toHaveBeenCalledOnce()
  expect(result.exitCode).toBe(1)
  expect(result.stdout).toBe('')
  expect(JSON.parse(result.stderr)).toEqual({ error: { code: 'FORBIDDEN', message: 'forbidden' } })
})

it('rejects with the API failure when called directly', async () => {
  const failure = new CliError({ code: 'FORBIDDEN', message: 'forbidden', exitCode: 1 })
  client.listAgentConversations.mockRejectedValue(failure)
  const stdout = vi.spyOn(console, 'log').mockImplementation(() => {})
  const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
  await expect(agentConversations({ project: 'demo', action: 'list', format: 'json' })).rejects.toBe(failure)
  expect(stdout).not.toHaveBeenCalled()
  expect(stderr).not.toHaveBeenCalled()
})
