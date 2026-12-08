import { OutcomeTriggers, USAGE_TELEMETRY_HEADERS, UserRoles, agentBusy, isChatGptAeroError } from '@canonry/canonry-contracts'
import { eq } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import {
  agentSessions,
  parseJsonColumn,
  projects,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  AGENT_MEMORY_VALUE_MAX_BYTES,
  MemorySources,
  agentMemoryDeleteRequestSchema,
  agentMemoryListQuerySchema,
  agentPromptRequestSchema,
  type AgentPromptRequest,
  agentMemoryUpsertRequestSchema,
  notFound,
  validationError,
  type AgentMemoryListResponse,
  describeError,
  OutcomePhases,
  type OutcomePhase,
} from '@canonry/canonry-contracts'
import type { Agent, AgentEvent, AgentMessage } from '@earendil-works/pi-agent-core'
import { narrowKeyRefused, registerAgentConversationRoutes, requireInstanceAdministrator, type OutcomeAttribution } from '@canonry/canonry-api-routes'
import type { SessionRegistry } from './session-registry.js'
import { VIEWER_AERO_MAX_PROMPT_CHARS, type ViewerAeroSessions } from './viewer-sessions.js'
import { aeroTurnStatus, isRunFailureMessage, isSystemMessage } from './runtime.js'
import { trackAeroTurn } from './turn-telemetry.js'
import {
  AeroToolProfiles,
  AeroToolScopes,
  isAeroToolProfile,
} from './tools.js'
import {
  COMPACTION_KEY_PREFIX,
  deleteMemoryEntry,
  listMemoryEntries,
  searchMemoryEntries,
  upsertMemoryEntry,
} from './memory-store.js'

type AgentPromptBody = AgentPromptRequest

export interface AgentRoutesOptions {
  db: DatabaseClient
  sessionRegistry: SessionRegistry
  /**
   * Present only when the install lets viewer accounts use Aero
   * (`agent.allowViewers`). A signed-in viewer is then served from this
   * separate lane; everyone else still meets the administrator gate.
   */
  viewerSessions?: ViewerAeroSessions
}

/**
 * The signed-in viewer this request belongs to, when viewers may use Aero.
 * Only a person signed in with the viewer role qualifies: API keys, including
 * narrow ones, never do, so they still meet `requireInstanceAdministrator`.
 */
function viewerAeroCaller(request: FastifyRequest, opts: AgentRoutesOptions): string | null {
  if (!opts.viewerSessions) return null
  const principal = request.principal
  return principal?.kind === 'user' && principal.role === UserRoles.viewer ? principal.id : null
}

/**
 * Assistant-message fields a viewer never receives: which model answered, how
 * hard it was asked to reason, and what it cost. pi-agent-core 1.0 stamps
 * `thinkingLevel` on every answer, so it sits beside `providerThinkingLevel`.
 */
const VIEWER_HIDDEN_ASSISTANT_KEYS = ['api', 'provider', 'model', 'responseId', 'usage', 'responseModel', 'diagnostics', 'providerThinkingLevel', 'thinkingLevel', 'rawStopReason'] as const
const VIEWER_ERROR_MESSAGE = 'Aero could not finish this answer. Try again, or ask an administrator if it keeps happening.'

/**
 * JSON replacer for anything sent to a viewer. Which model answers is
 * administrator knowledge, and a raw provider error can name the account, so
 * every assistant message loses its provenance and cost and a provider error
 * becomes a plain one. The operator's lane is untouched.
 */
function viewerRedact(_key: string, value: unknown): unknown {
  if (!value || typeof value !== 'object' || (value as { role?: unknown }).role !== 'assistant') return value
  const copy: Record<string, unknown> = { ...(value as Record<string, unknown>) }
  for (const key of VIEWER_HIDDEN_ASSISTANT_KEYS) delete copy[key]
  if (typeof copy.errorMessage === 'string' && copy.errorMessage) copy.errorMessage = viewerErrorText(copy.errorMessage)
  return copy
}

/**
 * What a viewer is told when a turn fails. The ChatGPT plan messages are
 * written for them (connect again, usage limit, plan not eligible) and carry
 * no provider text, so they pass; anything else becomes the plain message.
 */
function viewerErrorText(message: string): string {
  return isChatGptAeroError(message) ? message : VIEWER_ERROR_MESSAGE
}

function redactForViewer<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, viewerRedact)) as T
}

/** Viewer transcript: their own conversation, with no model provenance. */
function viewerTranscript(opts: AgentRoutesOptions, projectName: string, userId: string) {
  const sessions = opts.viewerSessions!
  return {
    conversationId: null,
    messages: redactForViewer(sessions.transcript(projectName, userId)),
    isStreaming: sessions.isBusy(projectName, userId),
    modelProvider: null,
    modelId: null,
    updatedAt: sessions.updatedAt(projectName, userId),
  }
}

function headerText(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** The caller-supplied labels an Aero turn's outcome is attributed with, read like `api.request`'s. */
function turnAttribution(request: FastifyRequest): OutcomeAttribution {
  return {
    userAgent: headerText(request.headers['user-agent']),
    surfaceLabel: headerText(request.headers[USAGE_TELEMETRY_HEADERS.surface]),
    agentLabel: headerText(request.headers[USAGE_TELEMETRY_HEADERS.agent]),
  }
}

function resolveProject(db: DatabaseClient, name: string): { id: string; name: string } {
  const row = db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.name, name)).get()
  if (!row) throw notFound('project', name)
  return row
}

function promptMessage(prompt: string, context: AgentPromptBody['context']): AgentMessage {
  return {
    role: 'user',
    content: prompt,
    timestamp: Date.now(),
    ...(context ? { aeroContext: context } : {}),
  } as AgentMessage
}

type SsePayload =
  | AgentEvent
  | { type: 'stream_open' }
  | { type: 'stream_close' }
  | { type: 'error'; message: string }
  | { type: 'aero_turn_status'; status: ReturnType<typeof aeroTurnStatus> }

/**
 * Run one prompt on an acquired agent and stream it back as SSE. Shared by the
 * operator's conversation and a viewer's, so both send the same envelope.
 */
async function streamAgentTurn(
  reply: FastifyReply,
  agent: Agent,
  turn: {
    /** Local diagnostic context only; never included in anonymous telemetry. */
    projectId: string
    batch: AgentMessage | AgentMessage[]
    save: () => void
    detach: () => void
    /** Set for a viewer: redact every frame and replace raw error text. */
    viewer?: boolean
    /** Who asked, for the turn's outcome telemetry. */
    attribution: OutcomeAttribution
  },
): Promise<void> {
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  })

  const write = (payload: SsePayload): void => {
    if (reply.raw.writableEnded) return
    try {
      const frame = turn.viewer && payload.type === 'error' ? { type: 'error', message: viewerErrorText(payload.message) } : payload
      reply.raw.write(`data: ${JSON.stringify(frame, turn.viewer ? viewerRedact : undefined)}\n\n`)
    } catch {
      /* socket may be gone — ignore */
    }
  }

  write({ type: 'stream_open' })
  const unsubscribe = agent.subscribe((event) => {
    // System messages hold the prompt and every tool schema (pi-agent-core
    // 0.86+), and a run failure's placeholder message was never streamed
    // before 0.81: send neither, so the dashboard and CLI see what they did.
    if ('message' in event && (isSystemMessage(event.message) || isRunFailureMessage(event.message))) return
    if (event.type === 'agent_end') {
      write({ ...event, messages: event.messages.filter(message => !isSystemMessage(message)) })
      return
    }
    if (event.type === 'tool_execution_start') {
      const labelled = { ...event, label: agent.state.tools.find(tool => tool.name === event.toolName)?.label }
      write(labelled)
    } else write(event)
  })

  let failed = false
  let failure: unknown
  let failurePhase: OutcomePhase | undefined
  try {
    await agent.prompt(turn.batch)
    await agent.waitForIdle()
  } catch (err) {
    failed = true
    failure = err
    failurePhase = OutcomePhases.unknown
    write({ type: 'error', message: describeError(err) })
  } finally {
    try { turn.save() } catch (err) {
      if (!failed) failurePhase = OutcomePhases.persistence
      failed = true
      failure ??= err
      write({ type: 'error', message: describeError(err) })
    }
    const status = aeroTurnStatus(agent)
    const reported = status && failed ? { ...status, reason: 'error' as const } : status
    write({ type: 'aero_turn_status', status: reported })
    unsubscribe()
    turn.detach()
    write({ type: 'stream_close' })
    if (!reply.raw.writableEnded) {
      reply.raw.end()
    }
    trackAeroTurn(agent, { trigger: OutcomeTriggers.manual, attribution: turn.attribution, status: reported, error: failure, phase: failurePhase, projectId: turn.projectId })
  }
}

/**
 * A viewer's turn: their own conversation, the viewer's own authority, and
 * none of the operator's options. `scope`, `provider`, `modelId`, `profile`
 * and `limits` in the body are ignored rather than refused, so the dashboard
 * can send one request shape for everyone.
 */
async function streamViewerTurn(
  opts: AgentRoutesOptions,
  project: { id: string; name: string },
  viewerId: string,
  body: AgentPromptBody,
  reply: FastifyReply,
  attribution: OutcomeAttribution,
): Promise<FastifyReply> {
  const disconnected = new AbortController()
  // Set once the turn is acquired, so a disconnect can stop it mid-stream.
  const live: { agent?: Agent } = {}
  const onClose = () => {
    if (!reply.raw.writableEnded) {
      disconnected.abort()
      live.agent?.abort()
    }
  }
  reply.raw.once('close', onClose)
  let turn: Awaited<ReturnType<ViewerAeroSessions['acquireForTurn']>>
  try {
    turn = await opts.viewerSessions!.acquireForTurn(project, viewerId, { context: body.context, signal: disconnected.signal })
  } catch (err) {
    reply.raw.off('close', onClose)
    if (disconnected.signal.aborted) return reply
    throw err
  }
  live.agent = turn.agent
  if (disconnected.signal.aborted) {
    turn.release()
    return reply
  }
  try {
    await streamAgentTurn(reply, turn.agent, {
      projectId: project.id,
      batch: promptMessage(body.prompt, body.context),
      save: () => {},
      detach: () => reply.raw.off('close', onClose),
      viewer: true,
      attribution,
    })
  } finally {
    turn.release()
  }
  return reply
}

/**
 * Registers the built-in Aero routes on the supplied Fastify scope. Callers
 * are expected to invoke this inside the authenticated api-routes scope so
 * these endpoints share canonry's bearer-key / session-cookie auth.
 *
 * Routes (relative paths — the scope's prefix provides /api/v1):
 *   GET    /projects/:name/agent/transcript  — rolling transcript + model config
 *   POST   /projects/:name/agent/prompt      — send a message, SSE stream back
 *   DELETE /projects/:name/agent/transcript  — reset the conversation
 *
 * AUTHORIZATION — every route here is administrator-only.
 *
 * Aero is an operator tool. On an install where the customer's analysts hold
 * viewer accounts, the dashboard can hide the command bar, but hiding it is
 * presentation: a viewer still holds a session cookie and can call these paths
 * directly. `requireInstanceAdministrator` is the boundary; the hidden bar is
 * only courtesy.
 *
 * That gate asks TWO questions, and both are load-bearing here.
 * `requireAdminSession` alone would answer only the first: it reads a role, so
 * it refuses a viewer but passes every API key, since a key carries no role at
 * all. A narrow key — read-only, or confined to one project — would still reach
 * every read. So the gate also refuses any key narrower than the install, and a
 * project-scoped read-only key is exactly the credential an operator hands to a
 * client integration.
 *
 * The prompt route is where it matters most. Aero's tools execute with the
 * INSTALL ROOT key (server.ts builds its ApiClient from `config.apiKey`, which
 * carries the wildcard scope), and the per-turn tool scope is read off the
 * request body. So a caller who reached this route would not be acting with
 * their own authority — they would be driving the operator's, whatever their
 * own credential was narrowed to.
 *
 * The reads are refused outright rather than redacted, deliberately. There is
 * exactly one Aero session per project, so the transcript is not metadata about
 * a conversation, it is the operator's conversation: what they asked, what Aero
 * found, and whatever the tools returned along the way. Memory is the same
 * material — operator notes, plus the compaction summaries Aero writes OF that
 * transcript. Stripping model provenance would have hidden which model answered
 * while still handing over everything it said. Redaction is the right shape for
 * a field that leaks; it is the wrong shape for a body that was never the
 * reader's to see.
 *
 * Which model answers is administrator knowledge for the same reason, so the
 * provider catalog is refused too rather than trimmed: naming which providers
 * exist and which one is configured is most of the answer. The doctor check
 * `config.agent-providers` guards the same fact on a route that is NOT
 * administrator-only, via `callerIsInstanceAdministrator`.
 *
 * The gate runs BEFORE `resolveProject` on purpose: a refused caller gets the
 * same 403 whether or not the project exists, so the refusal cannot be used to
 * probe which projects an install has.
 *
 * SSE envelope: each line is `data: <JSON AgentEvent>\n\n`. Two control frames
 * wrap the stream — `stream_open` immediately after headers flush (so clients
 * can show "connected" UX) and `stream_close` just before `reply.raw.end()`
 * (so clients can distinguish clean closes from network drops).
 */
export function registerAgentRoutes(app: FastifyInstance, opts: AgentRoutesOptions): void {
  registerAgentConversationRoutes(app, { db: opts.db, runtime: opts.sessionRegistry })
  app.get<{ Params: { name: string } }>(
    '/projects/:name/agent/transcript',
    async (request) => {
      const viewerId = viewerAeroCaller(request, opts)
      if (viewerId) {
        const project = resolveProject(opts.db, request.params.name)
        return viewerTranscript(opts, project.name, viewerId)
      }
      requireInstanceAdministrator(request)
      const project = resolveProject(opts.db, request.params.name)
      const row = opts.db.select().from(agentSessions).where(eq(agentSessions.projectId, project.id)).get()
      // What a turn that names no provider or model would run on: the
      // conversation's own model unless a pin overrides it. The dashboard shows
      // this when the operator has picked nothing, so it never shows a model
      // the next turn would not use.
      const nextTurn = opts.sessionRegistry.nextTurnModel(project.name)
      if (!row) {
        return { conversationId: null, messages: [] as AgentMessage[], modelProvider: null, modelId: null, nextTurn, updatedAt: null }
      }
      const messages = parseJsonColumn<AgentMessage[]>(row.messages, [])
      return {
        messages,
        conversationId: row.id,
        isStreaming: opts.sessionRegistry.isBusy(project.name),
        modelProvider: row.modelProvider,
        modelId: row.modelId,
        nextTurn,
        updatedAt: row.updatedAt,
      }
    },
  )

  // Provider catalog + key-resolution status. The dashboard provider picker
  // uses this to render enabled vs. disabled entries; the CLI can consume
  // the same shape to show `canonry agent providers`. Project-scoped path is
  // cosmetic — the response is global today but lives on the project scope
  // so future per-project provider overrides slot in without a URL shuffle.
  app.get<{ Params: { name: string } }>(
    '/projects/:name/agent/providers',
    async (request) => {
      requireInstanceAdministrator(request)
      resolveProject(opts.db, request.params.name)
      return opts.sessionRegistry.providerOptions()
    },
  )

  app.delete<{ Params: { name: string } }>(
    '/projects/:name/agent/transcript',
    // For a viewer this writes nothing: it drops their own in-memory
    // conversation. Everyone else still meets the administrator gate below
    // before anything is written, so the grant widens nothing for them. No
    // project-bound key is an administrator, so the auth hook refuses one
    // with that gate's answer before any scope gate.
    { config: { readSemantic: true, projectBoundRefusal: narrowKeyRefused } },
    async (request) => {
      const viewerId = viewerAeroCaller(request, opts)
      if (viewerId) {
        const project = resolveProject(opts.db, request.params.name)
        opts.viewerSessions!.reset(project.name, viewerId)
        return { status: 'reset' }
      }
      requireInstanceAdministrator(request)
      const project = resolveProject(opts.db, request.params.name)
      if (opts.sessionRegistry.isBusy(project.name)) throw agentBusy(project.name)
      // `reset` (not `evict`) — wipes the in-memory pending follow-up
      // buffer too. Otherwise a system message queued on a hot session
      // would leak into the next prompt after this reset.
      opts.sessionRegistry.reset(project.name)
      opts.db
        .update(agentSessions)
        .set({ messages: '[]', followUpQueue: '[]', updatedAt: new Date().toISOString() })
        .where(eq(agentSessions.projectId, project.id))
        .run()
      return { status: 'reset' }
    },
  )

  app.post<{
    Params: { name: string }
    Body: AgentPromptBody
  }>('/projects/:name/agent/prompt', {
    // A turn is a paid read: it calls the LLM provider. The marker only lets a
    // read-only principal reach this handler; the handler decides. A viewer is
    // served from their own lane when the install allows it, and every other
    // caller still meets `requireInstanceAdministrator`, which no
    // project-bound key passes (`projectBoundRefusal`).
    config: { paidRead: true, projectBoundRefusal: narrowKeyRefused },
  }, async (request, reply) => {
    const viewerId = viewerAeroCaller(request, opts)
    if (!viewerId) requireInstanceAdministrator(request)
    const project = resolveProject(opts.db, request.params.name)
    const parsed = agentPromptRequestSchema.safeParse(request.body)
    if (!parsed.success) throw validationError(parsed.error.issues.map(issue => issue.message).join('; '))
    const body = parsed.data
    if (viewerId) {
      if (body.prompt.length > VIEWER_AERO_MAX_PROMPT_CHARS) {
        throw validationError(`Keep questions under ${VIEWER_AERO_MAX_PROMPT_CHARS} characters.`)
      }
      return streamViewerTurn(opts, project, viewerId, body, reply, turnAttribution(request))
    }
    if (body.conversationId !== undefined) {
      const current = opts.db.select({ id: agentSessions.id }).from(agentSessions).where(eq(agentSessions.projectId, project.id)).get()
      if ((current?.id ?? null) !== body.conversationId) throw validationError('The active conversation changed. Reload the conversation before sending.')
    }
    const promptText = body.prompt

    // Tool-scope policy:
    //   - Dashboard (no `scope` / `read-only`) — default. Prevents the bar
    //     from firing write tools without a confirmation UX.
    //   - CLI / bearer-token consumer passes `scope: 'all'` to opt into the
    //     full tool surface the operator invoked the command with.
    // Any authenticated caller can pass `scope` — the gate is about blast
    // radius for interactive UI, not authorization.
    const requestedScope = body?.scope === AeroToolScopes.all ? AeroToolScopes.all : AeroToolScopes.readOnly
    const requestedProfile = isAeroToolProfile(body?.profile)
      ? body.profile
      : AeroToolProfiles.default

    // acquireForTurn serializes per project: the busy check runs BEFORE any
    // scope / model mutation, so a second request against a busy Agent
    // throws `AGENT_BUSY` (409) without swapping out the in-flight turn's
    // tools or model. Safe to call concurrently from CLI + dashboard.
    const disconnected = new AbortController()
    let agent: Agent | undefined
    // Observe closure during context validation/compaction too, before SSE opens.
    const onClose = () => {
      if (!reply.raw.writableEnded) {
        disconnected.abort()
        agent?.abort()
      }
    }
    reply.raw.once('close', onClose)
    try {
      agent = await opts.sessionRegistry.acquireForTurn(project.name, {
        provider: body.provider,
        modelId: body.modelId,
        toolScope: requestedScope,
        toolProfile: requestedProfile,
        context: body.context,
        limits: body.limits,
        signal: disconnected.signal,
      })
    } catch (err) {
      reply.raw.off('close', onClose)
      if (disconnected.signal.aborted) return reply
      throw err
    }
    if (disconnected.signal.aborted) return reply

    const pending = opts.sessionRegistry.consumePending(project.name)
    const userMessage = promptMessage(promptText, body.context)
    await streamAgentTurn(reply, agent, {
      projectId: project.id,
      batch: pending.length > 0 ? [...pending, userMessage] : userMessage,
      save: () => opts.sessionRegistry.save(project.name),
      detach: () => reply.raw.off('close', onClose),
      attribution: turnAttribution(request),
    })

    // Fastify accepts this as "reply already handled" because we wrote to reply.raw.
    return reply
  })

  // ──────────────────────────────────────────────────────────────────
  // Durable memory — project-scoped notes Aero reads/writes via tools.
  // These endpoints mirror the `remember` / `forget` / `recall` tool set
  // so operators and external agents get full CLI/API parity.
  // ──────────────────────────────────────────────────────────────────

  app.get<{ Params: { name: string }; Querystring: { q?: string; limit?: string } }>(
    '/projects/:name/agent/memory',
    async (request): Promise<AgentMemoryListResponse> => {
      requireInstanceAdministrator(request)
      const project = resolveProject(opts.db, request.params.name)
      const parsed = agentMemoryListQuerySchema.safeParse(request.query)
      if (!parsed.success) {
        throw validationError(parsed.error.issues.map((i) => i.message).join('; '))
      }
      const { q, limit } = parsed.data
      const entries = q !== undefined
        ? searchMemoryEntries(opts.db, project.id, q, { limit })
        : listMemoryEntries(opts.db, project.id, { limit })
      return { entries }
    },
  )

  app.put<{ Params: { name: string }; Body: unknown }>(
    '/projects/:name/agent/memory',
    { config: { projectBoundRefusal: narrowKeyRefused } },
    async (request) => {
      requireInstanceAdministrator(request)
      const project = resolveProject(opts.db, request.params.name)
      const parsed = agentMemoryUpsertRequestSchema.safeParse(request.body)
      if (!parsed.success) {
        throw validationError(parsed.error.issues.map((i) => i.message).join('; '))
      }
      if (parsed.data.key.startsWith(COMPACTION_KEY_PREFIX)) {
        throw validationError(
          `key prefix "${COMPACTION_KEY_PREFIX}" is reserved for compaction notes`,
        )
      }
      if (Buffer.byteLength(parsed.data.value, 'utf8') > AGENT_MEMORY_VALUE_MAX_BYTES) {
        throw validationError(`"value" exceeds ${AGENT_MEMORY_VALUE_MAX_BYTES} bytes`)
      }
      const entry = upsertMemoryEntry(opts.db, {
        projectId: project.id,
        key: parsed.data.key,
        value: parsed.data.value,
        source: MemorySources.user,
      })
      opts.sessionRegistry.rehydrateLiveMemory(project.name)
      return { status: 'ok', entry }
    },
  )

  app.delete<{ Params: { name: string }; Body: unknown }>(
    '/projects/:name/agent/memory',
    { config: { projectBoundRefusal: narrowKeyRefused } },
    async (request) => {
      requireInstanceAdministrator(request)
      const project = resolveProject(opts.db, request.params.name)
      const parsed = agentMemoryDeleteRequestSchema.safeParse(request.body)
      if (!parsed.success) {
        throw validationError(parsed.error.issues.map((i) => i.message).join('; '))
      }
      if (parsed.data.key.startsWith(COMPACTION_KEY_PREFIX)) {
        throw validationError(
          `key prefix "${COMPACTION_KEY_PREFIX}" is reserved; compaction notes are pruned automatically`,
        )
      }
      const removed = deleteMemoryEntry(opts.db, project.id, parsed.data.key)
      if (removed) opts.sessionRegistry.rehydrateLiveMemory(project.name)
      return { status: removed ? 'forgotten' : 'missing', key: parsed.data.key }
    },
  )
}
