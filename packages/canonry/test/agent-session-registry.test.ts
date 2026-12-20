import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  projects,
  agentSessions,
  agentMemory,
  agentToolEvents,
  llmUsageEvents,
  parseJsonColumn,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { Type, fauxAssistantMessage, fauxToolCall, type Message, type FauxResponseFactory } from '@earendil-works/pi-ai'
import { eq } from 'drizzle-orm'
import type { AgentMessage, AgentTool } from '@earendil-works/pi-agent-core'
import { MemorySources } from '@canonry/canonry-contracts'
import { SessionRegistry } from '../src/agent/session-registry.js'
import { upsertMemoryEntry } from '../src/agent/memory-store.js'
import { loadAeroSystemPrompt } from '../src/agent/session.js'
import { CanonryMcpToolNames, canonryMcpTools } from '../src/mcp/tool-registry.js'
import { AERO_EXCLUDED_MCP_TOOLS, AERO_MANAGED_SWEEP_MCP_TOOLS } from '../src/agent/mcp-to-agent-tool.js'
import {
  AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME,
  AERO_ADS_OPERATOR_MCP_TOOL_NAMES,
  AeroToolProfiles,
  AeroToolScopes,
} from '../src/agent/tools.js'
import type { ApiClient } from '../src/client.js'
import type { CanonryConfig } from '../src/config.js'
import { registerAeroFaux, type AeroFaux } from './helpers/aero-faux.js'

// Initial schemas contain authorized core tools, two skill readers, two
// toolkit controls, and the current-view evidence reader. Non-core tools load
// during the turn; telemetry reports the catalog actually sent to the model.
const SKILL_DOC_TOOL_COUNT = 5
const AERO_READ_TOOL_COUNT =
  canonryMcpTools.filter((t) => t.tier === 'core' && t.access === 'read' && !AERO_EXCLUDED_MCP_TOOLS.has(t.name) && !t.requiresConnectionProfile).length +
  SKILL_DOC_TOOL_COUNT
const AERO_ALL_TOOL_COUNT =
  canonryMcpTools.filter((t) => t.tier === 'core' && !AERO_EXCLUDED_MCP_TOOLS.has(t.name) && !t.requiresConnectionProfile).length + SKILL_DOC_TOOL_COUNT
// Once a turn is acquired, the project shape pins the tools it names. These
// test projects have no plan, so the Simple shape pins the visibility report.
const SIMPLE_SHAPE_PINNED_COUNT = 1
const AERO_READ_TURN_TOOL_COUNT = AERO_READ_TOOL_COUNT + SIMPLE_SHAPE_PINNED_COUNT
const AERO_ADS_OPERATOR_READ_TOOL_COUNT =
  canonryMcpTools.filter(
    (t) =>
      t.access === 'read' &&
      AERO_ADS_OPERATOR_MCP_TOOL_NAMES.has(t.name) &&
      !AERO_EXCLUDED_MCP_TOOLS.has(t.name),
  ).length +
  1 +
  2
const AERO_ADS_OPERATOR_ALL_TOOL_COUNT =
  canonryMcpTools.filter(
    (t) => AERO_ADS_OPERATOR_MCP_TOOL_NAMES.has(t.name) && !AERO_EXCLUDED_MCP_TOOLS.has(t.name),
  ).length +
  1 +
  2

function stubClient(): ApiClient {
  return {} as unknown as ApiClient
}

function stubConfig(): CanonryConfig {
  return {
    apiUrl: 'http://localhost:4100',
    database: ':memory:',
    apiKey: 'cnry_test',
    providers: { claude: { apiKey: 'anthropic-key' } },
  } as CanonryConfig
}

function insertProject(db: DatabaseClient, name: string): string {
  const id = `proj_${name}_${crypto.randomUUID()}`
  const now = new Date().toISOString()
  db.insert(projects).values({
    id,
    name,
    displayName: name,
    canonicalDomain: `${name}.example.com`,
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()
  return id
}

function numberedTranscript(start: number, count: number): AgentMessage[] {
  return Array.from({ length: count }, (_, offset) => {
    const i = start + offset
    return i % 2 === 0
      ? { role: 'user', content: `u${i}`, timestamp: i }
      : fauxAssistantMessage(`a${i}`, { timestamp: i })
  })
}

describe('SessionRegistry', () => {
  let tmpDir: string
  let db: DatabaseClient
  let faux: AeroFaux

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-session-registry-'))
    db = createTestDatabase(path.join(tmpDir, 'test.db'))
    faux = registerAeroFaux({
      api: 'faux-api',
      provider: 'faux',
      models: [{ id: 'faux-model' }],
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    faux.unregister()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('creates a new DB row + live Agent on first getOrCreate', () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })

    expect(registry.isLive('demo')).toBe(false)

    const agent = registry.getOrCreate('demo')
    expect(agent).toBeDefined()
    expect(registry.isLive('demo')).toBe(true)

    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row).toBeDefined()
    expect(row!.modelProvider).toBe('claude')
    expect(parseJsonColumn<unknown[]>(row!.messages, [])).toEqual([])
    expect(parseJsonColumn<unknown[]>(row!.followUpQueue, [])).toEqual([])
  })

  it('returns the same live Agent on subsequent calls', () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const a = registry.getOrCreate('demo')
    const b = registry.getOrCreate('demo')
    expect(a).toBe(b)
  })

  it('rejects with a clear error when the project does not exist', () => {
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    expect(() => registry.getOrCreate('missing')).toThrow(/Project "missing" not found/)
  })

  it('persists state.messages back to the DB on save', async () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')

    agent.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Hello from Aero.')])
    await agent.prompt('Status update please')
    await agent.waitForIdle()

    // The leading system message is rebuilt on hydrate, never persisted.
    const inMemoryCount = agent.state.messages.filter((m) => m.role !== 'system').length
    expect(inMemoryCount).toBeGreaterThan(0)

    registry.save('demo')

    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    const persisted = parseJsonColumn<AgentMessage[]>(row!.messages, [])
    expect(persisted).toHaveLength(inMemoryCount)
  })

  it('persists the tool-result text but not its programmatic details', async () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')

    // A tool result as the adapter builds it: truncated model-facing text
    // beside a large programmatic payload nothing reads back.
    const bulky = { rows: Array.from({ length: 200 }, (_, i) => ({ i, blob: 'x'.repeat(200) })) }
    agent.state.messages.push({
      role: 'toolResult',
      toolCallId: 'call_1',
      toolName: 'canonry_runs_latest',
      content: [{ type: 'text', text: '{"ok":true}' }],
      details: bulky,
      isError: false,
      timestamp: 1,
    } as unknown as AgentMessage)

    registry.save('demo')

    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    const persisted = parseJsonColumn<AgentMessage[]>(row!.messages, [])
    const stored = persisted.find((m) => (m as unknown as { role: string }).role === 'toolResult') as
      unknown as Record<string, unknown>

    expect(stored).toBeTruthy()
    expect(stored.content).toEqual([{ type: 'text', text: '{"ok":true}' }])
    expect('details' in stored).toBe(false)
    // The live message keeps details for the streaming UI.
    const inMemory = agent.state.messages.at(-1) as unknown as Record<string, unknown>
    expect(inMemory.details).toEqual(bulky)
    // The stored row is bounded by the text, not the payload.
    expect(row!.messages.length).toBeLessThan(JSON.stringify(bulky).length)
  })

  it('records per-turn LLM usage tied to the durable Aero session', async () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row).toBeDefined()

    agent.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Usage recorded.')])

    await agent.prompt('Status update please')
    await agent.waitForIdle()

    const usageRows = db.select().from(llmUsageEvents).where(eq(llmUsageEvents.projectId, projectId)).all()
    expect(usageRows).toHaveLength(1)
    expect(usageRows[0]).toMatchObject({
      projectId,
      agentSessionId: row!.id,
      feature: 'aero.turn',
      provider: 'faux',
      model: 'faux-model',
      promptFamily: 'aero',
      promptVersion: 'aero-system-v1',
    })
    expect(usageRows[0].inputTokens).toBeGreaterThan(0)
    expect(usageRows[0].outputTokens).toBeGreaterThan(0)
    expect(usageRows[0].cacheWriteTokens).toBeGreaterThan(0)
    expect(usageRows[0].metadata).toMatchObject({
      projectName: 'demo',
      toolCount: AERO_ALL_TOOL_COUNT,
    })
  })

  // Tools reach Aero progressively: core tools are visible, the rest arrive
  // through aero_load_toolkit. Walk every loadable toolkit so the assertion
  // covers what Aero can reach, not only what it sees first.
  async function reachableToolNames(agent: { state: { tools: AgentTool[] } }): Promise<string[]> {
    const names = new Set(agent.state.tools.map((t) => t.name))
    const list = agent.state.tools.find((t) => t.name === 'aero_list_toolkits')
    const load = agent.state.tools.find((t) => t.name === 'aero_load_toolkit')
    if (!list || !load) return [...names]
    const kits = (await list.execute('list', {})).details as Array<{ name: string }>
    for (const kit of kits) {
      const loaded = (await load.execute('load', { toolkit: kit.name })).details as { tools: Array<{ name: string }> }
      for (const tool of loaded.tools) names.add(tool.name)
    }
    return [...names]
  }

  it('withholds sweep and schedule writes on a managed install, including after scope alignment', async () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig(), managedSweeps: true })

    const fresh = await reachableToolNames(registry.getOrCreate('demo', { toolScope: AeroToolScopes.all }))
    for (const name of AERO_MANAGED_SWEEP_MCP_TOOLS) expect(fresh).not.toContain(name)
    expect(fresh).toContain(CanonryMcpToolNames.canonry_schedule_get)

    const narrowed = await reachableToolNames(await registry.acquireForTurn('demo', { toolScope: AeroToolScopes.readOnly }))
    for (const name of AERO_MANAGED_SWEEP_MCP_TOOLS) expect(narrowed).not.toContain(name)

    const widened = await reachableToolNames(await registry.acquireForTurn('demo', { toolScope: AeroToolScopes.all }))
    for (const name of AERO_MANAGED_SWEEP_MCP_TOOLS) expect(widened).not.toContain(name)
    expect(widened).toContain(CanonryMcpToolNames.canonry_schedule_get)
    // Cancel stays so Aero can stop the audits and syncs it can still start.
    expect(widened).toContain(CanonryMcpToolNames.canonry_run_cancel)
  })

  it('keeps sweep and schedule writes on an unmanaged install', async () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const names = await reachableToolNames(await registry.acquireForTurn('demo', { toolScope: AeroToolScopes.all }))
    for (const name of AERO_MANAGED_SWEEP_MCP_TOOLS) expect(names).toContain(name)
  })

  it('records LLM usage with the current hot-session tool count after scope alignment', async () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = await registry.acquireForTurn('demo', { toolScope: AeroToolScopes.readOnly })

    agent.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Read-only usage recorded.')])

    await agent.prompt('Status update please')
    await agent.waitForIdle()

    const usageRows = db.select().from(llmUsageEvents).where(eq(llmUsageEvents.projectId, projectId)).all()
    expect(usageRows).toHaveLength(1)
    expect(usageRows[0].metadata).toMatchObject({
      projectName: 'demo',
      toolCount: AERO_READ_TURN_TOOL_COUNT,
    })
  })

  it('records per-tool telemetry tied to the durable Aero session', async () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row).toBeDefined()

    const tool: AgentTool = {
      name: 'canonry_test_status',
      label: 'Test status',
      description: 'Returns a compact test status payload.',
      parameters: Type.Object({ section: Type.String() }),
      execute: async (_toolCallId, params) => {
        const section = (params as { section: string }).section
        return {
          content: [{ type: 'text', text: `section=${section}; status=ok` }],
          details: { ok: true, section, rows: [{ id: 'r1', value: 42 }] },
        }
      },
    }

    agent.state.model = faux.getModel()
    agent.state.tools = [tool]
    faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall('canonry_test_status', { section: 'ads' }, { id: 'tool-call-1' }),
        { stopReason: 'toolUse', responseId: 'resp-tool-1' },
      ),
      fauxAssistantMessage('Tool complete.'),
    ])

    await agent.prompt('Check the ads status.')
    await agent.waitForIdle()

    const toolRows = db.select().from(agentToolEvents).where(eq(agentToolEvents.projectId, projectId)).all()
    expect(toolRows).toHaveLength(1)
    expect(toolRows[0]).toMatchObject({
      projectId,
      agentSessionId: row!.id,
      toolCallId: 'tool-call-1',
      toolName: 'canonry_test_status',
      assistantResponseId: 'resp-tool-1',
      provider: 'faux',
      model: 'faux-model',
      status: 'success',
    })
    expect(toolRows[0].durationMs).toBeGreaterThanOrEqual(0)
    expect(toolRows[0].argsBytes).toBeGreaterThan(0)
    expect(toolRows[0].resultTextChars).toBeGreaterThan(0)
    expect(toolRows[0].resultBytes).toBeGreaterThan(0)
    expect(toolRows[0].metadata).toMatchObject({
      projectName: 'demo',
      toolCount: 1,
    })
  })

  it('hydrates an evicted session with current skills while preserving its transcript and queue', () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    registry.getOrCreate('demo')

    // Persist a fake seed transcript + a queued follow-up directly into the DB
    const now = new Date().toISOString()
    const seededMessages: AgentMessage[] = [
      { role: 'user', content: 'earlier question', timestamp: Date.now() },
    ] as unknown as AgentMessage[]
    const queued: AgentMessage[] = [
      { role: 'user', content: 'fired while agent was idle', timestamp: Date.now() },
    ] as unknown as AgentMessage[]
    db.update(agentSessions)
      .set({
        systemPrompt: 'obsolete skill prompt',
        messages: JSON.stringify(seededMessages),
        followUpQueue: JSON.stringify(queued),
        updatedAt: now,
      })
      .where(eq(agentSessions.projectId, projectId))
      .run()

    registry.evict('demo')
    expect(registry.isLive('demo')).toBe(false)

    const rehydrated = registry.getOrCreate('demo')
    expect(registry.isLive('demo')).toBe(true)
    expect(rehydrated.state.messages.filter((m) => m.role !== 'system')).toHaveLength(seededMessages.length)
    expect(rehydrated.state.systemPrompt).toBe(loadAeroSystemPrompt())

    // Persisted queue is pulled into the registry's pending buffer, not pi's follow-up queue
    expect(registry.peekPending('demo')).toHaveLength(1)

    // DB queue cleared once pulled into pending
    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row!.systemPrompt).toBe(loadAeroSystemPrompt())
    expect(parseJsonColumn<AgentMessage[]>(row!.followUpQueue, [])).toEqual([])
  })

  it('queueFollowUp on a live session lands in pending (consumed on next prompt)', () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    registry.getOrCreate('demo')

    registry.queueFollowUp('demo', {
      role: 'user',
      content: 'run.completed hook fired',
      timestamp: Date.now(),
    } as unknown as AgentMessage)

    expect(registry.peekPending('demo')).toHaveLength(1)

    // consumePending drains the buffer
    const drained = registry.consumePending('demo')
    expect(drained).toHaveLength(1)
    expect(registry.peekPending('demo')).toHaveLength(0)
  })

  it('queueFollowUp on an idle (evicted) session writes to the DB queue', () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    registry.getOrCreate('demo') // create the row
    registry.evict('demo')

    registry.queueFollowUp('demo', {
      role: 'user',
      content: 'queued while idle',
      timestamp: Date.now(),
    } as unknown as AgentMessage)

    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    const queue = parseJsonColumn<AgentMessage[]>(row!.followUpQueue, [])
    expect(queue).toHaveLength(1)
    expect((queue[0] as { content: string }).content).toBe('queued while idle')
  })

  it('queueFollowUp creates a session row on the fly when none exists', () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })

    registry.queueFollowUp('demo', {
      role: 'user',
      content: 'arrived before anyone opened the session',
      timestamp: Date.now(),
    } as unknown as AgentMessage)

    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row).toBeDefined()
    const queue = parseJsonColumn<AgentMessage[]>(row!.followUpQueue, [])
    expect(queue).toHaveLength(1)
  })

  it('drainNow prompts the live agent with pending messages and clears them', async () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    agent.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Acknowledged.')])

    registry.queueFollowUp('demo', {
      role: 'user',
      content: 'run just completed — please review',
      timestamp: Date.now(),
    } as unknown as AgentMessage)

    expect(registry.peekPending('demo')).toHaveLength(1)

    await registry.drainNow('demo')

    expect(registry.peekPending('demo')).toHaveLength(0)
    // Transcript now includes the user event + an assistant reply
    expect(agent.state.messages.length).toBeGreaterThanOrEqual(2)
    expect(agent.state.messages[agent.state.messages.length - 1].role).toBe('assistant')
  })

  it('drainNow is a no-op when there are no pending messages', async () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    const before = agent.state.messages.length

    await registry.drainNow('demo')

    expect(agent.state.messages.length).toBe(before)
  })

  it('drainNow hydrates a cold session and processes DB-queued follow-ups', async () => {
    // Regression: drainNow used to check only the in-memory pending map
    // and bail early on cold / post-restart sessions. queueFollowUp on a
    // cold session persists to the DB follow-up queue, so proactive
    // wake-up after run.completed never fired until a manual prompt
    // hydrated the session — the follow-up just sat in the DB.
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })

    // Pre-warm the session, swap in the faux model so the subsequent drain
    // has a usable backend, then evict WITHOUT clearing pending so the
    // queue flows through the DB (cold-session code path).
    const warm = registry.getOrCreate('demo')
    warm.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Acknowledged.')])
    registry.evict('demo')

    // Cold-session enqueue — lands in DB queue (not in-memory pending).
    registry.queueFollowUp('demo', {
      role: 'user',
      content: '[system] run.completed while cold',
      timestamp: Date.now(),
    } as unknown as AgentMessage)

    expect(registry.isLive('demo')).toBe(false)
    expect(registry.peekPending('demo')).toHaveLength(0)
    const beforeRow = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(parseJsonColumn<AgentMessage[]>(beforeRow!.followUpQueue, [])).toHaveLength(1)

    await registry.drainNow('demo')

    // Fix: drain no longer returns early on cold sessions.
    expect(registry.isLive('demo')).toBe(true)
    expect(registry.peekPending('demo')).toHaveLength(0)
    const afterRow = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(parseJsonColumn<AgentMessage[]>(afterRow!.followUpQueue, [])).toEqual([])

    // Re-hydrated agent rebuilds with the default model, so replace it
    // with faux before asserting a prompt landed. (The drain itself ran
    // against a fresh agent whose default model was fine for construction;
    // we're verifying the queue-clearing side effect here.)
    const rehydrated = registry.getOrCreate('demo')
    expect(
      rehydrated.state.messages.some(
        (m) => (m as { content: string }).content === '[system] run.completed while cold',
      ),
    ).toBe(true)
  })

  it('reset clears live agent, in-memory pending, and scope cache', () => {
    // Regression: DELETE /agent/transcript wiped the DB row but called
    // evict(), which only drops the live Agent. The in-memory pending map
    // and scope cache survived, so a system follow-up queued on a hot
    // session would leak into the next prompt after the reset.
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    registry.getOrCreate('demo', { toolScope: AeroToolScopes.readOnly })

    registry.queueFollowUp('demo', {
      role: 'user',
      content: 'queued before reset',
      timestamp: Date.now(),
    } as unknown as AgentMessage)
    expect(registry.peekPending('demo')).toHaveLength(1)
    expect(registry.isLive('demo')).toBe(true)
    expect(
      (registry as unknown as { scopes: Map<string, string> }).scopes.get('demo'),
    ).toBe(AeroToolScopes.readOnly)

    registry.reset('demo')

    expect(registry.isLive('demo')).toBe(false)
    expect(registry.peekPending('demo')).toHaveLength(0)
    expect(
      (registry as unknown as { scopes: Map<string, string> }).scopes.get('demo'),
    ).toBeUndefined()
  })

  it('does not duplicate a message queued while idle when drainNow hydrates the session', async () => {
    // Regression: the first end-to-end dogfood showed the [system] message
    // appearing twice in the transcript because queueFollowUp wrote to both
    // the in-memory pending Map AND the DB follow_up_queue, then getOrCreate
    // migrated the DB queue INTO pending, producing a second copy.
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    // Pre-warm a session then evict so we're in the "idle with row" state
    registry.getOrCreate('demo')
    registry.evict('demo')

    registry.queueFollowUp('demo', {
      role: 'user',
      content: 'only once please',
      timestamp: Date.now(),
    } as unknown as AgentMessage)

    // drainNow internally hydrates via getOrCreate
    const agent = registry.getOrCreate('demo')
    agent.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Acknowledged.')])

    await registry.drainNow('demo')

    // Count how many times the original content appears in the agent transcript
    const count = agent.state.messages.filter(
      (m) =>
        (m as { role: string }).role === 'user' &&
        typeof (m as { content: unknown }).content === 'string' &&
        (m as { content: string }).content === 'only once please',
    ).length
    expect(count).toBe(1)
  })

  it('drainNow preserves a read-only session scope and does not escalate to write tools', async () => {
    // Regression: drainNow used to call acquireForTurn with no preferences,
    // so alignScope defaulted wantScope to 'all' and silently upgraded a
    // read-only dashboard session to the full 13-tool write surface during
    // a system-triggered proactive drain.
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo', { toolScope: AeroToolScopes.readOnly })
    agent.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Acknowledged.')])

    expect(agent.state.tools.length).toBe(AERO_READ_TOOL_COUNT)

    registry.queueFollowUp('demo', {
      role: 'user',
      content: '[system] run.completed',
      timestamp: Date.now(),
    } as unknown as AgentMessage)

    await registry.drainNow('demo')

    expect(agent.state.tools.length).toBe(AERO_READ_TURN_TOOL_COUNT)
  })

  it('drainNow preserves an ads-operator profile and does not widen back to the default profile', async () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo', {
      toolScope: AeroToolScopes.readOnly,
      toolProfile: AeroToolProfiles.adsOperator,
    })
    agent.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Acknowledged.')])

    expect(agent.state.tools.map((t) => t.name)).toContain(AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME)
    expect(agent.state.tools.length).toBe(AERO_ADS_OPERATOR_READ_TOOL_COUNT)

    registry.queueFollowUp('demo', {
      role: 'user',
      content: '[system] run.completed',
      timestamp: Date.now(),
    } as unknown as AgentMessage)

    await registry.drainNow('demo')

    const names = agent.state.tools.map((t) => t.name)
    expect(names).toContain(AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_summary)
    expect(names).toContain(CanonryMcpToolNames.canonry_ads_delivery_diagnostics)
    expect(names).not.toContain(CanonryMcpToolNames.canonry_ads_sync)
    expect(agent.state.tools.length).toBe(AERO_ADS_OPERATOR_READ_TOOL_COUNT)
  })

  it('drainNow defaults to read-only when no session scope is set yet', async () => {
    // Fail-closed: if somehow a drain fires before any user turn has
    // established a scope, we should default to the read-only surface
    // rather than the full write surface.
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    // Create the row without a live agent, then seed a queued follow-up.
    registry.getOrCreate('demo')
    registry.evict('demo')

    const now = new Date().toISOString()
    db.update(agentSessions)
      .set({
        followUpQueue: JSON.stringify([
          { role: 'user', content: '[system] run.completed', timestamp: Date.now() },
        ]),
        updatedAt: now,
      })
      .where(eq(agentSessions.projectId, projectId))
      .run()

    const agent = registry.getOrCreate('demo') // hydrates; defaults scope to 'all' in cache
    agent.state.model = faux.getModel()
    faux.setResponses([fauxAssistantMessage('Acknowledged.')])

    // Clear the scope cache so drainNow falls through the `?? 'read-only'` branch
    ;(registry as unknown as { scopes: Map<string, string> }).scopes.delete('demo')

    await registry.drainNow('demo')

    expect(agent.state.tools.length).toBe(AERO_READ_TURN_TOOL_COUNT)
  })

  it.each([
    ['short Unicode', 'é€😀', 'é€😀', 9],
    ['exact Unicode cap', 'é'.repeat(1024), 'é'.repeat(1024), 2048],
    ['ASCII cap', 'x'.repeat(5000), 'x'.repeat(2034) + '…[truncated]', 2048],
    ['complete two-byte boundary', 'é'.repeat(1100), 'é'.repeat(1017) + '…[truncated]', 2048],
    ['partial three-byte boundary', 'x'.repeat(2032) + '€'.repeat(100), 'x'.repeat(2032) + '…[truncated]', 2046],
    ['partial four-byte boundary', 'x'.repeat(2033) + '😀'.repeat(100), 'x'.repeat(2033) + '…[truncated]', 2047],
  ] as const)('acquireForTurn persists %s summary, retains the exact tail and rehydrates memory', async (_description, summary, expectedSummary, expectedBytes) => {
    const projectId = insertProject(db, 'demo')
    const otherProjectId = insertProject(db, 'other')
    upsertMemoryEntry(db, {
      projectId: otherProjectId, key: 'private-note', value: 'Neighbor project note', source: MemorySources.user,
    })
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    agent.state.model = faux.getModel()
    const leadingSystem = agent.state.messages.filter(message => message.role === 'system')
    agent.state.messages = [...leadingSystem, ...numberedTranscript(0, 420)]
    registry.save('demo')
    const sessionId = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()!.id

    const summaryCalls: Message[][] = []
    const respond: FauxResponseFactory = context => {
      summaryCalls.push(context.messages)
      return fauxAssistantMessage(summary)
    }
    faux.setResponses([respond])

    const acquired = await registry.acquireForTurn('demo')

    expect(acquired).toBe(agent)
    expect(faux.state.callCount).toBe(1)
    expect(summaryCalls).toHaveLength(1)
    expect(summaryCalls[0].filter(message => message.role === 'system')).toHaveLength(1)
    expect(summaryCalls[0].filter(message => message.role !== 'system')).toEqual(numberedTranscript(0, 210))

    const notes = db.select().from(agentMemory).where(eq(agentMemory.projectId, projectId)).all()
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ projectId, source: MemorySources.compaction, value: expectedSummary })
    expect(notes[0].key.startsWith(`compaction:${sessionId}:`)).toBe(true)
    expect(Buffer.byteLength(notes[0].value, 'utf8')).toBe(expectedBytes)

    expect(agent.state.messages).toHaveLength(211)
    expect(agent.state.messages.filter(message => message.role === 'system')).toHaveLength(1)
    expect(agent.state.messages.filter(message => message.role !== 'system')).toEqual(numberedTranscript(210, 210))
    expect(agent.state.systemPrompt).toContain('<memory>')
    expect(agent.state.systemPrompt).toContain(`- [compaction] ${notes[0].key}: ${expectedSummary}`)
    expect(agent.state.systemPrompt).not.toContain('Neighbor project note')
    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()!
    expect(parseJsonColumn<AgentMessage[]>(row.messages, [])).toEqual(numberedTranscript(210, 210))

    registry.evict('demo')
    const rehydrated = registry.getOrCreate('demo')
    expect(rehydrated.state.systemPrompt).toContain(`- [compaction] ${notes[0].key}: ${expectedSummary}`)
    expect(rehydrated.state.messages.filter(message => message.role !== 'system')).toEqual(numberedTranscript(210, 210))
    const neighbors = db.select().from(agentMemory).where(eq(agentMemory.projectId, otherProjectId)).all()
    expect(neighbors).toHaveLength(1)
    expect(neighbors[0]).toMatchObject({ key: 'private-note', value: 'Neighbor project note', source: MemorySources.user })
  })

  it('acquireForTurn keeps the full live and durable transcript when the summary provider fails', async () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    agent.state.model = faux.getModel()
    agent.state.messages = [...agent.state.messages.filter(message => message.role === 'system'), ...numberedTranscript(0, 420)]
    registry.save('demo')
    const fail: FauxResponseFactory = () => {
      throw new Error('summary provider unavailable')
    }
    faux.setResponses([fail])

    expect(await registry.acquireForTurn('demo')).toBe(agent)

    expect(faux.state.callCount).toBe(1)
    expect(agent.state.messages.filter(message => message.role !== 'system')).toEqual(numberedTranscript(0, 420))
    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()!
    expect(parseJsonColumn<AgentMessage[]>(row.messages, [])).toEqual(numberedTranscript(0, 420))
    expect(db.select().from(agentMemory).where(eq(agentMemory.projectId, projectId)).all()).toEqual([])
    expect(agent.state.systemPrompt).not.toContain('[compaction]')
  })

  it('rehydrateLiveMemory rebuilds the live agent system prompt with the latest notes', async () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    const promptBefore = agent.state.systemPrompt
    expect(promptBefore).not.toContain('<memory>')

    const { upsertMemoryEntry } = await import('../src/agent/memory-store.js')
    upsertMemoryEntry(db, {
      projectId,
      key: 'default-provider',
      value: 'Claude',
      source: MemorySources.user,
    })

    registry.rehydrateLiveMemory('demo')

    expect(agent.state.systemPrompt).not.toBe(promptBefore)
    expect(agent.state.systemPrompt).toContain('<memory>')
    expect(agent.state.systemPrompt).toContain('default-provider')
  })

  it('rehydrateLiveMemory is a no-op when no live agent exists', () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    // Should not throw — no live agent yet.
    expect(() => registry.rehydrateLiveMemory('demo')).not.toThrow()
    expect(registry.isLive('demo')).toBe(false)
  })

  it('adopting a new skill prompt on hydration does not report the conversation as updated', () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    registry.getOrCreate('demo')
    const lastActivity = '2026-01-01T00:00:00.000Z'
    db.update(agentSessions)
      .set({ systemPrompt: 'obsolete skill prompt', updatedAt: lastActivity })
      .where(eq(agentSessions.projectId, projectId))
      .run()

    registry.evict('demo')
    registry.getOrCreate('demo')

    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row!.systemPrompt).toBe(loadAeroSystemPrompt())
    expect(row!.updatedAt).toBe(lastActivity)
  })

  it('acquireForTurn throws AGENT_BUSY without mutating tools or refreshing the prompt when streaming', async () => {
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    // Drive it into the streaming state so the busy guard fires.
    ;(agent.state as unknown as { isStreaming: boolean }).isStreaming = true

    const toolsBefore = agent.state.tools
    const toolsBeforeLen = toolsBefore.length
    const promptBefore = agent.state.systemPrompt
    vi.stubEnv('AERO_SYSTEM_PROMPT_APPEND', 'New instructions for the next idle turn')

    let caught: unknown
    try {
      await registry.acquireForTurn('demo', { toolScope: AeroToolScopes.readOnly })
    } catch (err) {
      caught = err
    }

    expect((caught as { code?: string })?.code).toBe('AGENT_BUSY')
    // Critical: tools must NOT have been swapped despite the scope mismatch.
    expect(agent.state.tools).toBe(toolsBefore)
    expect(agent.state.tools.length).toBe(toolsBeforeLen)
    expect(agent.state.systemPrompt).toBe(promptBefore)
    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row!.systemPrompt).toBe(promptBefore)
  })

  it('refreshes an idle prompt and configured appends without clearing the transcript or durable notes', async () => {
    vi.stubEnv('AERO_SYSTEM_PROMPT_APPEND', 'Previous deployment instructions')
    const projectId = insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    agent.state.messages = [{ role: 'user', content: 'Compare the two markets', timestamp: Date.now() }]
    registry.save('demo')
    const messagesBefore = agent.state.messages
    const savedAt = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()!.updatedAt
    const { upsertMemoryEntry } = await import('../src/agent/memory-store.js')
    upsertMemoryEntry(db, {
      projectId, key: 'reporting-tone', value: 'Concise', source: MemorySources.user,
    })

    vi.stubEnv('AERO_SYSTEM_PROMPT_APPEND', 'Current deployment instructions')
    const acquired = await registry.acquireForTurn('demo')

    expect(acquired).toBe(agent)
    // The refresh rewrites only the leading system message; every transcript
    // message after it is the same object as before.
    const transcriptAfter = agent.state.messages.filter((m) => m.role !== 'system')
    expect(transcriptAfter).toHaveLength(messagesBefore.length)
    transcriptAfter.forEach((m, i) => expect(m).toBe(messagesBefore[i]))
    expect(agent.state.systemPrompt).toContain('Current deployment instructions')
    expect(agent.state.systemPrompt).not.toContain('Previous deployment instructions')
    expect(agent.state.systemPrompt).toContain('reporting-tone: Concise')
    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row!.systemPrompt).toBe(loadAeroSystemPrompt())
    expect(row!.systemPrompt).not.toContain('<memory>')
    expect(parseJsonColumn<AgentMessage[]>(row!.messages, [])).toEqual(messagesBefore)
    // The refresh is not conversation activity.
    expect(row!.updatedAt).toBe(savedAt)
  })

  it('acquireForTurn aligns tool scope on cached agents when idle', async () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    expect(agent.state.tools.length).toBe(AERO_ALL_TOOL_COUNT)

    await registry.acquireForTurn('demo', { toolScope: AeroToolScopes.readOnly })

    expect(agent.state.tools.length).toBe(AERO_READ_TURN_TOOL_COUNT)
  })

  it('acquireForTurn aligns tool profile on cached agents when idle', async () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo')
    expect(agent.state.tools.length).toBe(AERO_ALL_TOOL_COUNT)

    await registry.acquireForTurn('demo', {
      toolScope: AeroToolScopes.readOnly,
      toolProfile: AeroToolProfiles.adsOperator,
    })

    const readOnlyNames = agent.state.tools.map((t) => t.name)
    expect(readOnlyNames).toContain(AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME)
    expect(readOnlyNames).toContain(CanonryMcpToolNames.canonry_ads_summary)
    expect(readOnlyNames).toContain(CanonryMcpToolNames.canonry_ads_delivery_diagnostics)
    expect(readOnlyNames).not.toContain(CanonryMcpToolNames.canonry_ads_sync)
    expect(agent.state.tools.length).toBe(AERO_ADS_OPERATOR_READ_TOOL_COUNT)

    await registry.acquireForTurn('demo', {
      toolScope: AeroToolScopes.all,
      toolProfile: AeroToolProfiles.adsOperator,
    })

    const fullNames = agent.state.tools.map((t) => t.name)
    expect(fullNames).toContain(AERO_ADS_OPERATOR_CONTEXT_TOOL_NAME)
    expect(fullNames).toContain(CanonryMcpToolNames.canonry_ads_sync)
    expect(fullNames).toContain(CanonryMcpToolNames.canonry_ads_campaign_activate_tree)
    expect(fullNames).toContain(CanonryMcpToolNames.canonry_ads_operation_resume_activation)
    expect(fullNames).not.toContain(CanonryMcpToolNames.canonry_schedule_set)
    expect(agent.state.tools.length).toBe(AERO_ADS_OPERATOR_ALL_TOOL_COUNT)
  })

  it('acquireForTurn swaps model on cached agents when preferences change', async () => {
    insertProject(db, 'demo')
    const registry = new SessionRegistry({ db, client: stubClient(), config: stubConfig() })
    const agent = registry.getOrCreate('demo', { provider: 'claude' })
    const originalModelId = (agent.state.model as { id: string }).id

    await registry.acquireForTurn('demo', { provider: 'zai', modelId: 'glm-5.2' })

    const newModelId = (agent.state.model as { id: string }).id
    expect(newModelId).not.toBe(originalModelId)
    expect(newModelId).toContain('glm')

    // Persisted back to the DB row
    const projectId = db.select({ id: projects.id }).from(projects).where(eq(projects.name, 'demo')).get()!.id
    const row = db.select().from(agentSessions).where(eq(agentSessions.projectId, projectId)).get()
    expect(row?.modelProvider).toBe('zai')
    expect(row?.modelId).toBe('glm-5.2')
  })
})
