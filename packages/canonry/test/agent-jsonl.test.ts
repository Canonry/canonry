import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'
import type { AgentMemoryListResponse, AgentProvidersResponse } from '@canonry/canonry-contracts'

const mockListAgentMemory = vi.fn()
const mockSetAgentMemory = vi.fn()
const mockForgetAgentMemory = vi.fn()
const mockListAgentProviders = vi.fn()
const mockGetAgentTranscript = vi.fn()

mockApiClient(() => ({
  listAgentMemory: mockListAgentMemory,
  setAgentMemory: mockSetAgentMemory,
  forgetAgentMemory: mockForgetAgentMemory,
  listAgentProviders: mockListAgentProviders,
  getAgentTranscript: mockGetAgentTranscript,
}))

const { agentMemoryList, agentMemorySet, agentMemoryForget } = await import(
  '../src/commands/agent-memory.js'
)
const { agentProviders } = await import('../src/commands/agent-providers.js')
const { agentTranscript } = await import('../src/commands/agent-transcript.js')

const memoryResponse: AgentMemoryListResponse = {
  entries: [
    {
      id: 'm1',
      key: 'last-regression',
      value: 'OpenAI dropped citation for query X',
      source: 'aero',
      createdAt: '2026-04-28T00:00:00.000Z',
      updatedAt: '2026-04-28T00:00:00.000Z',
    },
    {
      id: 'm2',
      key: 'icp',
      value: 'B2B SaaS marketers',
      source: 'user',
      createdAt: '2026-04-29T00:00:00.000Z',
      updatedAt: '2026-04-29T00:00:00.000Z',
    },
  ],
}

const providersResponse: AgentProvidersResponse = {
  defaultProvider: 'claude',
  providers: [
    {
      id: 'claude',
      label: 'Anthropic (Claude)',
      defaultModel: 'claude-opus-4-8',
      configured: true,
      keySource: 'config',
      backgroundPause: {
        reason: 'PROVIDER_BILLING',
        retryAt: '2026-10-10T12:00:00.000Z',
        recovery: 'Restore billing access, then send Aero a prompt to retry now.',
      },
    },
    {
      id: 'openai',
      label: 'OpenAI',
      defaultModel: 'gpt-5',
      configured: false,
      keySource: null,
    },
  ],
}

describe('agent memory list — jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits one self-contained note per line, tagged with project', async () => {
    mockListAgentMemory.mockResolvedValue(memoryResponse)
    const lines = await captureJsonl(() => agentMemoryList({ project: 'demo', format: 'jsonl' }))
    expect(lines).toHaveLength(2)
    const records = lines.map((l) => JSON.parse(l))
    // Every line parses on its own and carries the injected project context.
    expect(records.every((r) => r.project === 'demo')).toBe(true)
    expect(records[0]).toMatchObject({
      project: 'demo',
      key: 'last-regression',
      value: 'OpenAI dropped citation for query X',
      source: 'aero',
    })
    expect(records[1]).toMatchObject({ project: 'demo', key: 'icp', source: 'user' })
  })

  it('empty collection writes nothing', async () => {
    mockListAgentMemory.mockResolvedValue({ entries: [] })
    const lines = await captureJsonl(() => agentMemoryList({ project: 'demo', format: 'jsonl' }))
    expect(lines).toHaveLength(0)
  })

  it('format=json is unchanged — prints the full envelope exactly', async () => {
    mockListAgentMemory.mockResolvedValue(memoryResponse)
    const out = await captureLog(() => agentMemoryList({ project: 'demo', format: 'json' }))
    expect(JSON.parse(out)).toEqual(memoryResponse)
  })
})

describe('agent providers — jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits one provider per line, tagged with project + defaultProvider', async () => {
    mockListAgentProviders.mockResolvedValue(providersResponse)
    const lines = await captureJsonl(() => agentProviders({ project: 'demo', format: 'jsonl' }))
    expect(lines).toHaveLength(2)
    const records = lines.map((l) => JSON.parse(l))
    // Each line keeps which provider is the default even when lifted out.
    expect(records.every((r) => r.project === 'demo')).toBe(true)
    expect(records.every((r) => r.defaultProvider === 'claude')).toBe(true)
    expect(records[0]).toMatchObject({
      project: 'demo',
      defaultProvider: 'claude',
      id: 'claude',
      configured: true,
      keySource: 'config',
      backgroundPause: {
        reason: 'PROVIDER_BILLING',
        retryAt: '2026-10-10T12:00:00.000Z',
        recovery: 'Restore billing access, then send Aero a prompt to retry now.',
      },
    })
    expect(records[1]).toMatchObject({ project: 'demo', id: 'openai', configured: false })
  })

  it('empty collection writes nothing', async () => {
    mockListAgentProviders.mockResolvedValue({ defaultProvider: null, providers: [] })
    const lines = await captureJsonl(() => agentProviders({ project: 'demo', format: 'jsonl' }))
    expect(lines).toHaveLength(0)
  })

  it('format=json is unchanged — prints the full envelope exactly', async () => {
    mockListAgentProviders.mockResolvedValue(providersResponse)
    const out = await captureLog(() => agentProviders({ project: 'demo', format: 'json' }))
    expect(JSON.parse(out)).toEqual(providersResponse)
  })

  it('prints the server account pause and recovery action without disabling manual prompts', async () => {
    mockListAgentProviders.mockResolvedValue({
      ...providersResponse,
      providers: [{
        ...providersResponse.providers[0],
        backgroundPause: {
          reason: 'PROVIDER_BILLING',
          retryAt: '2026-10-10T12:00:00.000Z',
          recovery: 'Restore billing access, then send Aero a prompt to retry now.',
        },
      }],
    })
    const out = await captureLog(() => agentProviders({ project: 'demo', format: 'text' }))
    expect(out).toContain('Automatic work paused: PROVIDER_BILLING; retry after 2026-10-10T12:00:00.000Z')
    expect(out).toContain('Restore billing access, then send Aero a prompt to retry now.')
  })
})

describe('agent mutations / transcript — jsonl routes to machine output', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('agent memory set --format jsonl emits the single JSON object, not human text', async () => {
    const setResult = {
      status: 'ok' as const,
      entry: {
        id: 'm1',
        key: 'icp',
        value: 'B2B SaaS marketers',
        source: 'user' as const,
        createdAt: '2026-04-29T00:00:00.000Z',
        updatedAt: '2026-04-29T00:00:00.000Z',
      },
    }
    mockSetAgentMemory.mockResolvedValue(setResult)
    const out = await captureLog(() =>
      agentMemorySet({ project: 'demo', key: 'icp', value: 'B2B SaaS marketers', format: 'jsonl' }),
    )
    // Machine output: parseable JSON, not the "Stored note ..." human string.
    expect(out).not.toContain('Stored note')
    expect(JSON.parse(out)).toEqual(setResult)
  })

  it('agent memory forget --format jsonl emits the single JSON object', async () => {
    const forgetResult = { status: 'forgotten' as const, key: 'icp' }
    mockForgetAgentMemory.mockResolvedValue(forgetResult)
    const out = await captureLog(() =>
      agentMemoryForget({ project: 'demo', key: 'icp', format: 'jsonl' }),
    )
    expect(out).not.toContain('Forgot note')
    expect(JSON.parse(out)).toEqual(forgetResult)
  })

  it('agent transcript --format jsonl emits the transcript JSON, not human text', async () => {
    const transcript = {
      modelProvider: 'claude',
      modelId: 'claude-opus-4-8',
      updatedAt: '2026-04-29T00:00:00.000Z',
      messages: [{ role: 'user', content: 'hi' }],
    }
    mockGetAgentTranscript.mockResolvedValue(transcript)
    const out = await captureLog(() => agentTranscript({ project: 'demo', format: 'jsonl' }))
    expect(out).not.toContain('Aero session for')
    expect(JSON.parse(out)).toEqual(transcript)
  })
})
