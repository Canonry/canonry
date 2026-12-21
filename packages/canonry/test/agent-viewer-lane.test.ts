/**
 * Aero for viewer accounts (`agent.allowViewers`).
 *
 * The operator's Aero is one persisted conversation per project, hydrated with
 * memory notes, whose tools run with the install root key. A viewer must get
 * none of that: their own conversation, the viewer's own authority on every
 * tool call, read tools only, and nothing that spends on a live provider read.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import Fastify, { type FastifyInstance } from 'fastify'
import { eq, like } from 'drizzle-orm'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { createTestDatabase } from '../../db/test/fixture.js'
import { agentSessions, apiKeys, projects, users, type DatabaseClient } from '@canonry/canonry-db'
import { AppError, describeError, MemorySources } from '@canonry/canonry-contracts'
import { hashUserPassword, type AuthPrincipal } from '@canonry/canonry-api-routes'
import { createServer } from '../src/server.js'
import { registerAgentRoutes } from '../src/agent/agent-routes.js'
import { AERO_MANAGED_SWEEP_MCP_TOOLS } from '../src/agent/mcp-to-agent-tool.js'
import { upsertMemoryEntry } from '../src/agent/memory-store.js'
import { SessionRegistry } from '../src/agent/session-registry.js'
import { aeroTurnStatus, MAX_VISIBLE_TOOLS } from '../src/agent/runtime.js'
import { AeroToolScopes, buildAeroStateTools } from '../src/agent/tools.js'
import {
  AERO_VIEWER_EXCLUDED_MCP_TOOLS,
  MAX_VIEWER_MESSAGES,
  VIEWER_AERO_DAILY_TURN_LIMIT,
  VIEWER_AERO_KEY_PREFIX,
  trimViewerTranscript,
  buildViewerAeroTools,
  mintViewerAeroKey,
  VIEWER_AERO_PROMPT,
  ViewerAeroSessions,
} from '../src/agent/viewer-sessions.js'
import { canonryMcpTools } from '../src/mcp/tool-registry.js'
import { ApiClient } from '../src/client.js'
import type { CanonryConfig } from '../src/config.js'

const ORIGIN = 'http://localhost:4100'
const HOST = 'localhost:4100'
const ADMIN_ONLY = 'Only an administrator account can use this.'
const OPERATOR_SECRET = 'operator-only renewal notes'

function config(overrides: Partial<CanonryConfig> = {}): CanonryConfig {
  return {
    apiUrl: ORIGIN,
    database: ':memory:',
    apiKey: 'cnry_test',
    providers: { claude: { apiKey: 'anthropic-key' } },
    ...overrides,
  } as CanonryConfig
}

function seedProject(db: DatabaseClient): { id: string; name: string } {
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'proj_acme',
    name: 'acme',
    displayName: 'acme',
    canonicalDomain: 'acme.example.com',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()
  return { id: 'proj_acme', name: 'acme' }
}

function seedViewer(db: DatabaseClient, id: string): void {
  db.insert(users).values({
    id,
    name: id,
    nameKey: id,
    passwordHash: 'unused',
    role: 'viewer',
    createdAt: new Date().toISOString(),
  }).run()
}

/** Seed the operator's own conversation and a memory note a viewer must never see. */
function seedOperatorAero(db: DatabaseClient, projectId: string): void {
  const now = new Date().toISOString()
  db.insert(agentSessions).values({
    id: 'operator-session',
    projectId,
    systemPrompt: 'operator prompt',
    modelProvider: 'claude',
    modelId: 'claude-model',
    messages: JSON.stringify([{ role: 'user', content: OPERATOR_SECRET, timestamp: 1 }]),
    createdAt: now,
    updatedAt: now,
  }).run()
  upsertMemoryEntry(db, { projectId, key: 'renewal', value: OPERATOR_SECRET, source: MemorySources.user })
}

/** Everything Aero can reach this turn, including tools behind aero_load_toolkit. */
async function reachableToolNames(tools: AgentTool[]): Promise<string[]> {
  const names = new Set(tools.map(t => t.name))
  const list = tools.find(t => t.name === 'aero_list_toolkits')
  const load = tools.find(t => t.name === 'aero_load_toolkit')
  if (list && load) {
    const kits = (await list.execute('list', {})).details as Array<{ name: string }>
    for (const kit of kits) {
      const loaded = (await load.execute('load', { toolkit: kit.name })).details as { tools: Array<{ name: string }> }
      for (const tool of loaded.tools) names.add(tool.name)
    }
  }
  return [...names]
}

it('trims old turns whole, never splitting a tool call from its result', () => {
  const turn = [{ role: 'user' }, { role: 'assistant' }, { role: 'toolResult' }, { role: 'assistant' }]
  const long = Array.from({ length: 20 }, () => turn).flat()
  const trimmed = trimViewerTranscript(long)

  expect(trimmed.length).toBeLessThanOrEqual(MAX_VIEWER_MESSAGES)
  expect(trimmed[0]!.role).toBe('user')
  expect(trimmed).toEqual(long.slice(long.length - trimmed.length))
  expect(trimViewerTranscript(turn)).toBe(turn)
})

describe('ViewerAeroSessions', () => {
  let db: DatabaseClient
  let project: { id: string; name: string }

  beforeEach(() => {
    db = createTestDatabase()
    project = seedProject(db)
    seedViewer(db, 'viewer-a')
    seedViewer(db, 'viewer-b')
    seedOperatorAero(db, project.id)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    db.$client.close()
  })

  function sessions(managedSweeps = false) {
    return new ViewerAeroSessions({ db, config: config(), selfApiUrl: ORIGIN, managedSweeps })
  }

  it('starts with a private prompt and bounded tools, then revokes the delegated read key', async () => {
    vi.stubEnv('AERO_SYSTEM_PROMPT_APPEND', 'operator-only instruction')
    const lane = sessions()
    const turn = await lane.acquireForTurn(project, 'viewer-a')
    const keys = db.select().from(apiKeys).where(like(apiKeys.name, `${VIEWER_AERO_KEY_PREFIX}%`)).all()

    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatchObject({ delegatedUserId: 'viewer-a', scopes: ['read'], revokedAt: null })

    const initial = turn.agent.state.tools.map(tool => tool.name)

    // Toolkits load on demand, so the first request is small.
    expect(initial).toContain('aero_load_toolkit')
    expect(initial.length).toBeLessThan(MAX_VISIBLE_TOOLS)
    // This project has no plan, so the Simple shape pins the visibility report.
    expect(initial).toContain('canonry_visibility_report')
    expect(turn.agent.state.systemPrompt).toContain('a Simple project')
    expect(aeroTurnStatus(turn.agent)).toMatchObject({ limits: { maxToolCalls: 30, timeoutMs: 180_000 } })

    expect(turn.agent.state.systemPrompt).toContain(VIEWER_AERO_PROMPT.trim())
    expect(turn.agent.state.systemPrompt).not.toContain(OPERATOR_SECRET)
    // Only the leading system message that carries the prompt; no conversation turns.
    expect(turn.agent.state.messages.filter(message => message.role !== 'system')).toEqual([])
    expect(lane.transcript(project.name, 'viewer-a')).toEqual([])
    expect(turn.agent.state.systemPrompt).not.toContain('operator-only instruction')

    const reachable = await reachableToolNames(turn.agent.state.tools)
    const operatorOnly = canonryMcpTools.filter(t => t.tier === 'agent' || t.requiresOperator).map(t => t.name)
    expect(operatorOnly.length).toBeGreaterThan(0)
    for (const name of operatorOnly) expect(reachable).not.toContain(name)

    turn.release()
    expect(db.select().from(apiKeys).where(eq(apiKeys.id, keys[0]!.id)).all()).toEqual([])
  })

  it('offers read tools only, without live paid reads or sweep controls', async () => {
    const lane = sessions(true)
    const turn = await lane.acquireForTurn(project, 'viewer-a')
    const names = await reachableToolNames(turn.agent.state.tools)
    turn.release()

    const writes = canonryMcpTools.filter(t => t.access === 'write').map(t => t.name)
    for (const name of writes) expect(names).not.toContain(name)
    for (const name of AERO_VIEWER_EXCLUDED_MCP_TOOLS) expect(names).not.toContain(name)
    for (const name of AERO_MANAGED_SWEEP_MCP_TOOLS) expect(names).not.toContain(name)
    expect(names).toContain('canonry_project_overview')
    expect(names).toContain('canonry_sentiment')
    expect(names).toContain('canonry_sentiment_evidence')
    expect(names).toContain('canonry_sentiment_compare')
  })

  it('keeps one conversation per viewer, and a reset touches only its own', async () => {
    const lane = sessions()
    const a = await lane.acquireForTurn(project, 'viewer-a')
    a.release()
    const b = await lane.acquireForTurn(project, 'viewer-b')
    b.release()
    expect(a.agent).not.toBe(b.agent)

    a.agent.state.messages = [{ role: 'user', content: 'hello', timestamp: 1 }]
    lane.reset(project.name, 'viewer-b')

    expect(lane.transcript(project.name, 'viewer-a')).toHaveLength(1)
    expect(lane.transcript(project.name, 'viewer-b')).toEqual([])
  })

  it('does not leave the lane busy when the key cannot be minted', async () => {
    const lane = sessions()
    // No users row: the delegated key's foreign key fails the insert.
    await expect(lane.acquireForTurn(project, 'no-such-viewer')).rejects.toThrow()
    expect(lane.isBusy(project.name, 'no-such-viewer')).toBe(false)
  })

  it('refuses a second turn for the same viewer while one is running', async () => {
    const lane = sessions()
    const first = await lane.acquireForTurn(project, 'viewer-a')

    await expect(lane.acquireForTurn(project, 'viewer-a')).rejects.toMatchObject({ code: 'AGENT_BUSY' })
    const other = await lane.acquireForTurn(project, 'viewer-b')
    other.release()
    first.release()
  })

  it('caps turns per viewer per UTC day, and the cap is per viewer', async () => {
    let clock = Date.parse('2026-09-23T10:00:00Z')
    const lane = new ViewerAeroSessions({ db, config: config(), selfApiUrl: ORIGIN, now: () => clock })
    for (let i = 0; i < VIEWER_AERO_DAILY_TURN_LIMIT; i++) (await lane.acquireForTurn(project, 'viewer-a')).release()

    await expect(lane.acquireForTurn(project, 'viewer-a')).rejects.toMatchObject({ code: 'QUOTA_EXCEEDED', statusCode: 429 })
    ;(await lane.acquireForTurn(project, 'viewer-b')).release()
    clock = Date.parse('2026-09-24T00:00:01Z')
    ;(await lane.acquireForTurn(project, 'viewer-a')).release()
  })

  it('removes keys a crash left behind when it starts, and only those', () => {
    db.insert(apiKeys).values({
      id: 'operator-named-alike',
      name: `${VIEWER_AERO_KEY_PREFIX}looks-similar`,
      keyHash: 'hash2',
      keyPrefix: 'cnry_oper',
      scopes: ['*'],
      createdAt: new Date().toISOString(),
    }).run()
    db.insert(apiKeys).values({
      id: 'orphan',
      name: `${VIEWER_AERO_KEY_PREFIX}viewer-a`,
      keyHash: 'hash',
      keyPrefix: 'cnry_orph',
      scopes: ['read'],
      delegatedUserId: 'viewer-a',
      createdAt: new Date().toISOString(),
    }).run()

    sessions()

    expect(db.select().from(apiKeys).where(eq(apiKeys.id, 'orphan')).all()).toEqual([])
    expect(db.select().from(apiKeys).where(eq(apiKeys.id, 'operator-named-alike')).all()).toHaveLength(1)
  })
})

describe('agent routes with viewers allowed', () => {
  let db: DatabaseClient
  let app: FastifyInstance
  let principal: AuthPrincipal | undefined
  let lane: ViewerAeroSessions

  const viewer: AuthPrincipal = {
    kind: 'user', id: 'viewer-a', name: 'viewer-a', scopes: ['read'], projectId: null, role: 'viewer', viaCookie: true,
  }

  beforeEach(async () => {
    db = createTestDatabase()
    const project = seedProject(db)
    seedViewer(db, 'viewer-a')
    seedOperatorAero(db, project.id)

    app = Fastify()
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
      return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: describeError(error) } })
    })
    app.addHook('onRequest', async (request) => {
      request.principal = principal
    })
    registerAgentRoutes(app, {
      db,
      sessionRegistry: new SessionRegistry({ db, client: {} as unknown as ApiClient, config: config() }),
      viewerSessions: (lane = new ViewerAeroSessions({ db, config: config(), selfApiUrl: ORIGIN, now: () => Date.UTC(2026, 8, 23) })),
    })
    await app.ready()
  })

  afterEach(async () => {
    principal = undefined
    await app.close()
    db.$client.close()
  })

  /** An answer with every field that names the model, its cost or the provider account. */
  const providerAnswer = {
    role: 'assistant', content: [{ type: 'text', text: 'Mentioned in 3 of 4 answers.' }], api: 'openai-completions', provider: 'deepinfra',
    model: 'secret-model-id', responseId: 'resp_1', usage: { cost: { total: 0.01 } }, errorMessage: 'org org-123 rate limited', stopReason: 'stop', timestamp: 3,
    // Fields pi-ai 0.83+ adds: the model that actually served, provider diagnostics, thinking level, raw stop reason.
    responseModel: 'secret-served-model', diagnostics: [{ note: 'secret-diagnostic' }], providerThinkingLevel: 'secret-level', rawStopReason: 'secret-raw-stop',
    // pi-agent-core 1.0 stamps the thinking level the loop requested on every answer.
    thinkingLevel: 'secret-requested-reasoning',
  }
  const PROVENANCE = ['secret-model-id', 'deepinfra', 'openai-completions', 'resp_1', 'cost', 'org-123', 'secret-served-model', 'secret-diagnostic', 'secret-level', 'secret-raw-stop', 'secret-requested-reasoning']

  it('keeps a private transcript through two turns in the same millisecond and a viewer reset', async () => {
    principal = viewer
    const url = '/projects/acme/agent/transcript'
    const read = async () => {
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode).toBe(200)
      expect(res.body).not.toContain(OPERATOR_SECRET)
      return res
    }
    expect((await read()).json()).toMatchObject({ messages: [], conversationId: null, modelProvider: null, modelId: null, updatedAt: null })

    const turn = await lane.acquireForTurn({ id: 'proj_acme', name: 'acme' }, 'viewer-a')
    turn.agent.state.messages = [
      { role: 'user', content: 'how are we doing?', timestamp: 1 },
      { role: 'toolResult', toolCallId: 't1', toolName: 'canonry_project_overview', content: [{ type: 'text', text: 'ok' }], details: { big: 'payload' }, isError: false, timestamp: 2 },
      providerAnswer,
    ] as never
    turn.release()
    const res = await read()
    expect(res.body).toContain('Mentioned in 3 of 4 answers.')
    for (const hidden of [...PROVENANCE, 'payload']) expect(res.body).not.toContain(hidden)

    expect(res.json().updatedAt).toBe('2026-09-23T00:00:00.000Z')
    ;(await lane.acquireForTurn({ id: 'proj_acme', name: 'acme' }, 'viewer-a')).release()
    expect((await read()).json().updatedAt).toBe('2026-09-23T00:00:00.001Z')

    const reset = await app.inject({ method: 'DELETE', url })
    expect(reset.statusCode).toBe(200)
    expect(lane.transcript('acme', 'viewer-a')).toEqual([])
    expect(db.select().from(agentSessions).get()!.messages).toContain(OPERATOR_SECRET)
  })

  it('streams a viewer the answer without the model, its cost or the provider account', async () => {
    principal = viewer
    const acquire = lane.acquireForTurn.bind(lane)
    vi.spyOn(lane, 'acquireForTurn').mockImplementationOnce(async (...args) => {
      const turn = await acquire(...args)
      const listeners: Array<(event: never) => void> = []
      turn.agent.subscribe = ((listener: (event: never) => void) => { listeners.push(listener); return () => {} }) as never
      turn.agent.prompt = async () => {
        for (const listener of listeners) listener({ type: 'message_end', message: providerAnswer } as never)
      }
      return turn
    })
    const res = await app.inject({ method: 'POST', url: '/projects/acme/agent/prompt', payload: { prompt: 'how are we doing?' } })

    expect(res.headers['content-type']).toBe('text/event-stream')
    expect(res.body).toContain('Mentioned in 3 of 4 answers.')
    for (const hidden of PROVENANCE) expect(res.body).not.toContain(hidden)
  })

  it('refuses an overlong viewer question before any turn starts', async () => {
    principal = viewer
    const res = await app.inject({ method: 'POST', url: '/projects/acme/agent/prompt', payload: { prompt: 'x'.repeat(4_001) } })

    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: 'Keep questions under 4000 characters.' } })
  })

  it('validates a viewer prompt instead of refusing it', async () => {
    principal = viewer
    const res = await app.inject({ method: 'POST', url: '/projects/acme/agent/prompt', payload: { prompt: '' } })

    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  })

  it.each([
    ['GET', '/projects/acme/agent/providers'],
    ['GET', '/projects/acme/agent/memory'],
    ['GET', '/projects/acme/agent/conversations'],
    ['PUT', '/projects/acme/agent/memory'],
  ] as const)('still refuses a viewer on %s %s', async (method, url) => {
    principal = viewer
    const res = await app.inject({ method, url, ...(method === 'PUT' ? { payload: {} } : {}) })

    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ error: { code: 'FORBIDDEN', message: ADMIN_ONLY } })
  })

  it('still refuses a read-only API key, which is not a viewer', async () => {
    principal = { kind: 'api-key', id: 'reader', name: 'reader', scopes: ['read'], projectId: null, viaCookie: false }
    for (const [method, url] of [['GET', '/projects/acme/agent/transcript'], ['POST', '/projects/acme/agent/prompt']] as const) {
      const res = await app.inject({ method, url, ...(method === 'POST' ? { payload: { prompt: '' } } : {}) })
      expect(res.statusCode, `${method} ${url}`).toBe(403)
      expect(res.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
    }
  })
})

describe.each([
  ['viewers allowed', true, false],
  ['viewers allowed, viewer research on', true, true],
  ['viewers not allowed', false, false],
])('a signed-in viewer on a real server (%s)', (_label, allowViewers, researchViewers) => {
  let tmpDir: string
  let db: DatabaseClient
  let app: Awaited<ReturnType<typeof createServer>>

  beforeAll(async () => {
    vi.stubEnv('CANONRY_AGENT_DISABLED', undefined)
    vi.stubEnv('CANONRY_AGENT_ALLOW_VIEWERS', undefined)
    vi.stubEnv('CANONRY_RESEARCH_ALLOW_VIEWERS', undefined)
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-viewer-aero-server-'))
    const dbPath = path.join(tmpDir, 'test.db')
    db = createTestDatabase(dbPath)
    const apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    // A stand-in dashboard page, so the injected client config can be read.
    const assetsDir = path.join(tmpDir, 'assets')
    fs.mkdirSync(assetsDir, { recursive: true })
    fs.writeFileSync(path.join(assetsDir, 'index.html'), '<!doctype html><html><head></head><body><div id="root"></div></body></html>')
    app = await createServer({
      config: { ...config({ agent: { allowViewers }, research: { allowViewers: researchViewers } }), database: dbPath, apiKey } as CanonryConfig,
      db,
      logger: false,
      assetsDir,
    })
    const seeded = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/acme',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { displayName: 'acme', canonicalDomain: 'acme.example.com', country: 'US', language: 'en' },
    })
    expect(seeded.statusCode).toBe(201)
    db.insert(users).values({
      id: crypto.randomUUID(),
      name: 'analyst',
      nameKey: 'analyst',
      passwordHash: await hashUserPassword('a-long-enough-viewer-password'),
      role: 'viewer',
      createdAt: new Date().toISOString(),
    }).run()
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await app.close()
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  async function signIn(): Promise<string> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: ORIGIN, host: HOST },
      payload: { name: 'analyst', password: 'a-long-enough-viewer-password' },
    })
    expect(res.statusCode).toBe(200)
    return res.cookies.map(({ name, value }) => `${name}=${value}`).join('; ')
  }

  it('advertises and admits only opted-in viewers on the dashboard origin', async () => {
    const cookie = await signIn()
    const headers = { cookie, origin: ORIGIN, host: HOST }
    const transcript = await app.inject({ method: 'GET', url: '/api/v1/projects/acme/agent/transcript', headers })
    const prompt = await app.inject({ method: 'POST', url: '/api/v1/projects/acme/agent/prompt', headers, payload: { prompt: '' } })
    const memory = await app.inject({ method: 'GET', url: '/api/v1/projects/acme/agent/memory', headers })

    expect(transcript.statusCode).toBe(allowViewers ? 200 : 403)
    expect(prompt.statusCode).toBe(allowViewers ? 400 : 403)
    if (!allowViewers) expect(transcript.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
    expect(prompt.json()).toMatchObject({ error: { code: allowViewers ? 'VALIDATION_ERROR' : 'FORBIDDEN' } })
    expect(memory.statusCode).toBe(403)
    expect(memory.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })

    const foreign = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/acme/agent/prompt',
      headers: { ...headers, origin: 'https://attacker.example' },
      payload: { prompt: '' },
    })
    expect(foreign.statusCode).toBe(403)
    expect(foreign.json()).toMatchObject({ error: { code: 'FORBIDDEN', message: 'Cross-origin request refused' } })

    const res = await app.inject({ method: 'GET', url: '/' })
    const injected = res.body.match(/window\.__CANONRY_CONFIG__=(.*?)<\/script>/)?.[1] ?? ''

    if (allowViewers) expect(injected).toContain('"agent":{"allowViewers":true}')
    else expect(injected).not.toContain('allowViewers":true}')

    // Even a direct call with this viewer's key cannot open the operator's history.
    const address = await app.listen({ port: 0, host: '127.0.0.1' })
    const viewerId = db.select().from(users).all().find(u => u.role === 'viewer')!.id
    const operatorProject = db.select().from(projects).all()[0]!
    upsertMemoryEntry(db, { projectId: operatorProject.id, key: 'renewal', value: OPERATOR_SECRET, source: MemorySources.user })
    // The same key the lane mints for a turn. The lane leaves these tools out
    // of the catalog; here they run anyway, to prove the key itself is refused.
    const key = mintViewerAeroKey(db, viewerId)
    const client = new ApiClient(address, key.raw, { skipProbe: true, surface: 'aero' })
    const everyReadTool = buildAeroStateTools({ client, projectName: operatorProject.name }, { scope: AeroToolScopes.readOnly })

    for (const name of ['canonry_memory_list', 'canonry_agent_conversations_list']) {
      const tool = everyReadTool.find(t => t.name === name)
      expect(tool, name).toBeDefined()
      const outcome = await tool!.execute('call', {}).then(r => JSON.stringify(r.details), (err: unknown) => String(err))
      expect(outcome, name).not.toContain(OPERATOR_SECRET)
      expect(outcome, name).toMatch(/administrator/i)
    }
    const tools = buildViewerAeroTools(client, operatorProject.name)
    const overview = await tools.find(t => t.name === 'canonry_project_overview')!.execute('call', {})
    expect(JSON.stringify(overview.details)).toContain('acme')
  })
})
