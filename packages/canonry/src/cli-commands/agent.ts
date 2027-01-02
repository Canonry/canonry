import type { ConversationAction } from '../commands/agent-conversations.js'
import { AGENT_PROVIDER_IDS, agentConversationListQuerySchema, agentMemoryListQuerySchema, agentViewContextSchema, agentTurnLimitsSchema, describeError, isRetiredAgentProviderId, type AgentViewContext } from '@canonry/canonry-contracts'
import type { AgentAskProfile, AgentAskScope } from '../commands/agent-ask.js'
import type { CliCommandSpec } from '../cli-dispatch.js'
import { getString, parseIntegerOption, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const AGENT_ASK_SCOPES: readonly AgentAskScope[] = ['all', 'read-only']

/** The flags each conversation action reads: `list` pages, `new` takes an optional id, the rest need one. */
const CONVERSATION_ACTION_FLAGS: Record<ConversationAction, string> = {
  list: '[--q <query>] [--offset <n>] [--limit <n>]',
  new: '[--id <conversation-id>]',
  show: '--id <conversation-id>',
  resume: '--id <conversation-id>',
  delete: '--id <conversation-id>',
}

export const AGENT_CLI_COMMANDS: readonly CliCommandSpec[] = [
  ...(['list', 'new', 'show', 'resume', 'delete'] as const).map((action: ConversationAction): CliCommandSpec => ({
    path: ['agent', 'conversations', action],
    usage: `canonry agent conversations ${action} <project> ${CONVERSATION_ACTION_FLAGS[action]} [--format json]`,
    options: { id: stringOption(), q: stringOption(), offset: stringOption(), limit: stringOption() },
    run: async input => {
      const { agentConversations } = await import('../commands/agent-conversations.js')
      const usage = `canonry agent conversations ${action} <project> ${CONVERSATION_ACTION_FLAGS[action]}`
      const project = requireProject(input, `agent.conversations.${action}`, usage)
      const id = action === 'new' || action === 'list' ? getString(input.values, 'id')
        : requireStringOption(input, 'id', { command: `agent.conversations.${action}`, usage, message: '--id is required' })
      const query = agentConversationListQuerySchema.safeParse({
        offset: getString(input.values, 'offset'),
        limit: getString(input.values, 'limit'),
        q: getString(input.values, 'q'),
      })
      if (!query.success) throw usageError('Invalid history query', { message: query.error.message })
      await agentConversations({ project, action, id, ...query.data, format: input.format })
    },
  })),
  {
    path: ['agent', 'ask'],
    usage: `canonry agent ask <project> "<prompt>" [--provider ${AGENT_PROVIDER_IDS.join('|')}] [--model <id>] [--scope all|read-only] [--profile default|ads-operator] [--context <json>] [--conversation <id>] [--max-tool-calls <n>] [--timeout-ms <ms>] [--format json]`,
    options: {
      provider: stringOption(),
      model: stringOption(),
      scope: stringOption(),
      profile: stringOption(),
      context: stringOption(),
      conversation: stringOption(),
      'max-tool-calls': stringOption(),
      'timeout-ms': stringOption(),
    },
    run: async (input) => {
      const { coerceAgentProvider } = await import('../agent/session.js')
      const { AERO_TOOL_PROFILES, isAeroToolProfile } = await import('../agent/tools.js')
      const { agentAsk } = await import('../commands/agent-ask.js')
      const usage = `canonry agent ask <project> "<prompt>" [--provider ${AGENT_PROVIDER_IDS.join('|')}] [--model <id>] [--scope all|read-only] [--profile default|ads-operator] [--context <json>] [--conversation <id>] [--max-tool-calls <n>] [--timeout-ms <ms>] [--format json]`
      const project = requireProject(input, 'agent.ask', usage)
      const prompt = input.positionals.slice(1).join(' ').trim()
      if (!prompt) {
        throw usageError(`Error: prompt is required\nUsage: ${usage}`, {
          message: 'prompt is required',
          details: {
            command: 'agent.ask',
            usage,
          },
        })
      }
      const providerInput = getString(input.values, 'provider')
      if (providerInput && !coerceAgentProvider(providerInput)) {
        const message = isRetiredAgentProviderId(providerInput)
          ? `--provider ${providerInput} was removed; use one of: ${AGENT_PROVIDER_IDS.join(', ')}`
          : `--provider must be one of: ${AGENT_PROVIDER_IDS.join(', ')}`
        throw usageError(`Error: ${message}\nUsage: ${usage}`, {
          message,
          details: {
            command: 'agent.ask',
            usage,
            provider: providerInput,
            validProviders: AGENT_PROVIDER_IDS,
          },
        })
      }
      const scopeInput = getString(input.values, 'scope')
      if (scopeInput && !AGENT_ASK_SCOPES.includes(scopeInput as AgentAskScope)) {
        throw usageError(`Error: --scope must be one of: ${AGENT_ASK_SCOPES.join(', ')}\nUsage: ${usage}`, {
          message: `--scope must be one of: ${AGENT_ASK_SCOPES.join(', ')}`,
          details: {
            command: 'agent.ask',
            usage,
            scope: scopeInput,
            validScopes: AGENT_ASK_SCOPES,
          },
        })
      }
      const profileInput = getString(input.values, 'profile')
      if (profileInput && !isAeroToolProfile(profileInput)) {
        throw usageError(`Error: --profile must be one of: ${AERO_TOOL_PROFILES.join(', ')}\nUsage: ${usage}`, {
          message: `--profile must be one of: ${AERO_TOOL_PROFILES.join(', ')}`,
          details: {
            command: 'agent.ask',
            usage,
            profile: profileInput,
            validProfiles: AERO_TOOL_PROFILES,
          },
        })
      }
      let context: AgentViewContext | undefined
      try {
        const rawContext = getString(input.values, 'context')
        if (rawContext) context = agentViewContextSchema.parse(JSON.parse(rawContext))
      } catch (error) {
        throw usageError(`Invalid --context: ${describeError(error)}`, { message: 'Invalid Aero view context' })
      }
      const parsedLimits = agentTurnLimitsSchema.safeParse({
        maxToolCalls: parseIntegerOption(input, 'max-tool-calls', { command: 'agent.ask', usage, message: '--max-tool-calls must be an integer' }),
        timeoutMs: parseIntegerOption(input, 'timeout-ms', { command: 'agent.ask', usage, message: '--timeout-ms must be an integer' }),
      })
      if (!parsedLimits.success) throw usageError('Invalid Aero turn limits', { message: parsedLimits.error.message })
      await agentAsk({
        context,
        conversationId: getString(input.values, 'conversation'),
        limits: parsedLimits.data,
        project,
        prompt,
        provider: coerceAgentProvider(providerInput),
        modelId: getString(input.values, 'model'),
        scope: scopeInput as AgentAskScope | undefined,
        profile: profileInput as AgentAskProfile | undefined,
        format: input.format,
      })
    },
  },
  {
    path: ['agent', 'providers'],
    usage: 'canonry agent providers <project> [--format json]',
    options: {},
    run: async (input) => {
      const { agentProviders } = await import('../commands/agent-providers.js')
      const project = requireProject(input, 'agent.providers', 'canonry agent providers <project> [--format json]')
      await agentProviders({ project, format: input.format })
    },
  },
  {
    path: ['agent', 'attach'],
    usage: 'canonry agent attach <project> --url <webhook-url> [--format json]',
    options: {
      url: stringOption(),
    },
    run: async (input) => {
      const { agentAttach } = await import('../commands/agent.js')
      const usage = 'canonry agent attach <project> --url <webhook-url> [--format json]'
      const project = requireProject(input, 'agent.attach', usage)
      const url = requireStringOption(input, 'url', {
        command: 'agent.attach',
        usage,
        message: '--url is required',
        details: {
          flag: 'url',
        },
      })
      await agentAttach({ project, url, format: input.format })
    },
  },
  {
    path: ['agent', 'detach'],
    usage: 'canonry agent detach <project> [--format json]',
    options: {},
    run: async (input) => {
      const { agentDetach } = await import('../commands/agent.js')
      const project = requireProject(input, 'agent.detach', 'canonry agent detach <project> [--format json]')
      await agentDetach({ project, format: input.format })
    },
  },
  {
    path: ['agent', 'transcript'],
    usage: 'canonry agent transcript <project> [--format json]',
    options: {},
    run: async (input) => {
      const { agentTranscript } = await import('../commands/agent-transcript.js')
      const project = requireProject(input, 'agent.transcript', 'canonry agent transcript <project> [--format json]')
      await agentTranscript({ project, format: input.format })
    },
  },
  {
    path: ['agent', 'reset'],
    usage: 'canonry agent reset <project> [--format json]',
    options: {},
    run: async (input) => {
      const { agentTranscriptReset } = await import('../commands/agent-transcript.js')
      const project = requireProject(input, 'agent.reset', 'canonry agent reset <project> [--format json]')
      await agentTranscriptReset({ project, format: input.format })
    },
  },
  {
    path: ['agent', 'clear'],
    usage: 'canonry agent clear <project> [--format json]',
    options: {},
    run: async (input) => {
      const { agentTranscriptReset } = await import('../commands/agent-transcript.js')
      const project = requireProject(input, 'agent.clear', 'canonry agent clear <project> [--format json]')
      await agentTranscriptReset({ project, format: input.format })
    },
  },
  {
    path: ['agent', 'memory', 'list'],
    usage: 'canonry agent memory list <project> [--q <query>] [--limit <n>] [--format json]',
    options: {
      q: stringOption(),
      limit: stringOption(),
    },
    run: async (input) => {
      const { agentMemoryList } = await import('../commands/agent-memory.js')
      const usage = 'canonry agent memory list <project> [--q <query>] [--limit <n>] [--format json]'
      const project = requireProject(input, 'agent.memory.list', usage)
      const parsed = agentMemoryListQuerySchema.safeParse({
        q: getString(input.values, 'q'),
        limit: getString(input.values, 'limit'),
      })
      if (!parsed.success) throw usageError('Invalid memory query', { message: parsed.error.message })
      await agentMemoryList({ project, ...parsed.data, format: input.format })
    },
  },
  {
    path: ['agent', 'memory', 'set'],
    usage: 'canonry agent memory set <project> --key <k> --value <v> [--format json]',
    options: {
      key: stringOption(),
      value: stringOption(),
    },
    run: async (input) => {
      const { agentMemorySet } = await import('../commands/agent-memory.js')
      const usage = 'canonry agent memory set <project> --key <k> --value <v> [--format json]'
      const project = requireProject(input, 'agent.memory.set', usage)
      const key = requireStringOption(input, 'key', {
        command: 'agent.memory.set',
        usage,
        message: '--key is required',
        details: {
          flag: 'key',
        },
      })
      const value = requireStringOption(input, 'value', {
        command: 'agent.memory.set',
        usage,
        message: '--value is required',
        details: {
          flag: 'value',
        },
      })
      await agentMemorySet({ project, key, value, format: input.format })
    },
  },
  {
    path: ['agent', 'memory', 'forget'],
    usage: 'canonry agent memory forget <project> --key <k> [--format json]',
    options: {
      key: stringOption(),
    },
    run: async (input) => {
      const { agentMemoryForget } = await import('../commands/agent-memory.js')
      const usage = 'canonry agent memory forget <project> --key <k> [--format json]'
      const project = requireProject(input, 'agent.memory.forget', usage)
      const key = requireStringOption(input, 'key', {
        command: 'agent.memory.forget',
        usage,
        message: '--key is required',
        details: {
          flag: 'key',
        },
      })
      await agentMemoryForget({ project, key, format: input.format })
    },
  },
]
