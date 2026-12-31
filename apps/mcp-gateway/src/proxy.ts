import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'

import { Client, StreamableHTTPClientTransport, type McpSubscription } from '@modelcontextprotocol/client'
import { createMcpHandler, isLegacyRequest, LOG_LEVEL_META_KEY, ProtocolError, SdkHttpError, Server, type ServerContext, type McpHttpHandler, type SubscriptionFilter, type ServerEvent, type Notification, type JSONRPCRequest, type Result, type ServerCapabilities, type Tool, type LoggingLevel } from '@modelcontextprotocol/server'
import { NodeStreamableHTTPServerTransport, toNodeHandler, toWebRequest } from '@modelcontextprotocol/node'
import {
  CallToolRequestSchema,
  InitializeRequestSchema,
  ListToolsResultSchema,
  ResultSchema,
  SubscriptionsListenRequestSchema,
  SetLevelRequestSchema,
  LoggingLevelSchema,
} from '@modelcontextprotocol/core'

import { TenantHttpPool, tenantFetch } from './upstream.js'
import { gatewayProfileTool, withGatewaySecurity, type GatewayProfile } from './profile.js'

export interface GatewayBinding {
  grantId: string
  tenantId: string
  userId: string
  /** Fingerprint of the OUTER bearer. Never an upstream token fingerprint. */
  tokenFingerprint: string
  /** Effective authority exposed by the fresh instance profile, not a role revision. */
  authorityFingerprint: string
  accessToken: string
  mcpUrl: string
  origin: string
  allowPrivateNetwork: boolean
  protocolVersions: string[]
  catalogVersion: string
  profile: GatewayProfile
}

export type GatewayValidator = (options?: { fresh?: boolean }) => Promise<void>

interface RequestContext {
  toolTimeoutMs?: number
  binding: GatewayBinding
  validate: GatewayValidator
  report: (error: unknown) => void
}

interface Upstream {
  client: Client
  transport: StreamableHTTPClientTransport
  accessToken: string
  catalogEpoch: number
  lost?: boolean
  catalog?: { expiresAt: number; tools: Map<string, Tool> }
  catalogLoading?: { epoch: number; promise: Promise<Map<string, Tool>> }
}

interface Lease {
  binding: GatewayBinding
  upstream?: Upstream
  active: boolean
  cacheable: boolean
  invalidated: boolean
  retired: boolean
  createdAt: number
  lastUsedAt: number
}

interface Session {
  binding: GatewayBinding
  validate: GatewayValidator
  lease: Lease
  activeRequests: number
  server: Server
  transport?: NodeStreamableHTTPServerTransport
  modern?: McpHttpHandler
  subscription?: McpSubscription
  subscriptionFilter?: SubscriptionFilter
  logLevel?: LoggingLevel
  requestNotifications?: { notify: ServerContext['mcpReq']['notify']; deliveries: Promise<void>[] }
  upstream: Upstream
  reconnecting?: Promise<void>
  lastSeenAt: number
  closed: boolean
}

const READ_METHODS = new Map<string, keyof ServerCapabilities | undefined>([
  ['ping', undefined], ['tools/list', 'tools'], ['tools/call', 'tools'],
  ['resources/list', 'resources'], ['resources/templates/list', 'resources'],
  ['resources/read', 'resources'], ['resources/subscribe', 'resources'], ['resources/unsubscribe', 'resources'],
  ['prompts/list', 'prompts'], ['prompts/get', 'prompts'],
  ['completion/complete', 'completions'], ['logging/setLevel', 'logging'],
])
const FORWARDED_NOTIFICATIONS = new Set([
  'notifications/tools/list_changed', 'notifications/resources/list_changed',
  'notifications/resources/updated', 'notifications/prompts/list_changed', 'notifications/message',
])
const SESSION_IDLE_MS = 10 * 60_000
const MAX_SESSIONS = 1_000
const MAX_GRANT_SESSIONS = 16
const MAX_USER_SESSIONS = 32
const MAX_CATALOG_PAGES = 100
const CATALOG_TTL_MS = 5_000
const POOL_IDLE_MS = 60_000
const POOL_MAX_AGE_MS = 5 * 60_000

interface GatewayCapacity {
  grantFull: boolean
  userFull: boolean
  globalFull: boolean
}

function gatewayCapacity(grant: number, user: number, total: number): GatewayCapacity {
  return { grantFull: grant >= MAX_GRANT_SESSIONS, userFull: user >= MAX_USER_SESSIONS, globalFull: total >= MAX_SESSIONS }
}

function acceptsTool(actions: boolean, readOnly: boolean | undefined, destructive: boolean | undefined): boolean {
  return (readOnly === true && destructive === false) || (actions && readOnly === false && destructive === true)
}

// Six-minute upstream jobs need time to return a receipt. Only an approved
// write-capable tool gets the longer deadline, even on a mixed connection.
function toolTimeoutMs(actions: boolean, destructive: boolean | undefined, normal: number): number {
  return actions && destructive === true ? 420_000 : normal
}

function canReplay(method: string, actions: boolean): boolean {
  // The action endpoint can mix reads and writes. Tool hints never authorize replay.
  return !actions || method !== 'tools/call'
}

// An eviction must free a slot in every saturated pool simultaneously.
function canEvictLease(active: boolean, grantFull: boolean, sameGrant: boolean, userFull: boolean, sameUser: boolean): boolean {
  return !active && (!grantFull || sameGrant) && (!userFull || sameUser)
}

/**
 * Terminates both MCP transports. Routing and authority are supplied only by
 * the authenticated grant; neither headers nor tool arguments choose a host.
 */
export class GatewayProxy {
  private readonly sessions = new Map<string, Session>()
  private readonly requests = new AsyncLocalStorage<RequestContext>()
  private readonly sweep: ReturnType<typeof setInterval>
  private readonly leases = new Set<Lease>()
  private readonly exchanges = new Set<Session>()
  private closed = false

  constructor(private readonly timeoutMs = 30_000, private readonly network = new TenantHttpPool(), private readonly onBackgroundError?: (error: unknown, tenantId: string) => void) {
    this.sweep = setInterval(() => {
      const cutoff = Date.now() - SESSION_IDLE_MS
      for (const session of this.sessions.values()) {
        if (session.lastSeenAt < cutoff) void this.drop(session)
      }
      for (const lease of this.leases) {
        if (!lease.active && this.expired(lease)) void this.retire(lease)
      }
    }, 15_000)
    this.sweep.unref()
  }

  async handle(
    req: IncomingMessage,
    res: ServerResponse,
    body: unknown,
    binding: GatewayBinding,
    validateAuthority: GatewayValidator,
    onError?: (error: unknown) => void,
  ): Promise<void> {
    let validation: Promise<void> | undefined
    let reported = false
    const validate: GatewayValidator = options => options?.fresh ? validateAuthority(options) : (validation ??= validateAuthority())
    const report = (error: unknown) => { if (!reported) { reported = true; onError?.(error) } }
    try {
      await this.requests.run({ binding, validate, report }, () => this.handleAuthorized(req, res, body, binding, validate))
    } catch (error) { report(error); throw error }
  }

  private async handleAuthorized(req: IncomingMessage, res: ServerResponse, body: unknown, binding: GatewayBinding, validate: GatewayValidator): Promise<void> {
    await validate()
    if (this.closed) { this.reject(res, 503, 'MCP gateway is closing.'); return }
    if (binding.catalogVersion !== 'canonry-readonly-v1' && binding.catalogVersion !== 'canonry-actions-v1') throw new Error('Unsupported catalog policy.')
    if (!await isLegacyRequest(await toWebRequest(req, body))) {
      await this.modern(req, res, body, binding, validate)
      return
    }
    const sessionId = req.headers['mcp-session-id']
    if (sessionId !== undefined) {
      const session = typeof sessionId === 'string' ? this.sessions.get(sessionId) : undefined
      if (!session || !this.sameAuthority(session.binding, binding)) {
        this.reject(res, 404, 'Unknown MCP session. Initialize a new session.')
        return
      }
      session.binding = { ...binding }
      session.validate = validate
      session.lastSeenAt = Date.now()
      if (req.method === 'POST') session.activeRequests++
      try { await session.transport!.handleRequest(req, res, body) }
      finally { if (req.method === 'POST') session.activeRequests-- }
      return
    }

    const initialize = InitializeRequestSchema.safeParse(body)
    if (req.method !== 'POST' || !initialize.success) {
      this.reject(res, 400, 'Expected an initialize request.')
      return
    }
    const lease = await this.acquire(binding, false)
    if (!lease) {
      this.reject(res, 503, 'MCP session capacity reached.')
      return
    }
    let session: Session | undefined
    try {
      session = await this.open(binding, validate, lease)
      const opened = session
      await opened.transport!.handleRequest(req, res, body)
    } finally {
      if (session && (res.statusCode >= 400 || !session.transport?.sessionId)) await this.drop(session)
      if (!session) await this.retire(lease)
    }
  }

  async disconnect(grantId: string): Promise<void> {
    await Promise.all([...this.sessions.values(), ...this.exchanges].filter(session => session.binding.grantId === grantId).map(session => this.drop(session)))
    await Promise.all([...this.leases].filter(lease => lease.binding.grantId === grantId).map(lease => this.retire(lease)))
  }

  async close(): Promise<void> {
    this.closed = true
    clearInterval(this.sweep)
    await Promise.all([...this.sessions.values(), ...this.exchanges].map(session => this.drop(session)))
    await Promise.all([...this.leases].map(lease => this.retire(lease)))
    this.network.close()
  }

  private sameAuthority(left: GatewayBinding, right: GatewayBinding): boolean {
    return left.grantId === right.grantId && left.tenantId === right.tenantId
      && left.userId === right.userId && left.tokenFingerprint === right.tokenFingerprint
      && left.authorityFingerprint === right.authorityFingerprint
      && left.mcpUrl === right.mcpUrl && left.catalogVersion === right.catalogVersion
      && left.origin === right.origin && left.allowPrivateNetwork === right.allowPrivateNetwork
      && JSON.stringify(left.protocolVersions) === JSON.stringify(right.protocolVersions)
  }

  private expired(lease: Lease): boolean {
    return lease.invalidated || Date.now() - lease.lastUsedAt >= POOL_IDLE_MS || Date.now() - lease.createdAt >= POOL_MAX_AGE_MS
  }

  private async acquire(binding: GatewayBinding, cacheable: boolean): Promise<Lease | undefined> {
    for (const lease of this.leases) {
      if (lease.binding.grantId === binding.grantId && (!this.sameAuthority(lease.binding, binding) || lease.binding.accessToken !== binding.accessToken)) {
        lease.invalidated = true
        if (lease.upstream) this.invalidateCatalog(lease.upstream)
      }
      if (!lease.active && this.expired(lease)) await this.retire(lease)
    }
    if (this.closed) return undefined
    if (cacheable) {
      const idle = [...this.leases].find(lease => !lease.active && lease.cacheable && !this.expired(lease)
        && this.sameAuthority(lease.binding, binding) && lease.binding.accessToken === binding.accessToken)
      if (idle) { idle.active = true; return idle }
    }
    const sameUser = (lease: Lease) => lease.binding.tenantId === binding.tenantId && lease.binding.userId === binding.userId
    let grantCount = 0
    let userCount = 0
    for (const lease of this.leases) {
      if (lease.binding.grantId === binding.grantId) grantCount++
      if (sameUser(lease)) userCount++
    }
    const { grantFull, userFull, globalFull } = gatewayCapacity(grantCount, userCount, this.leases.size)
    if (grantFull || userFull || globalFull) {
      const idle = [...this.leases].filter(lease =>
        canEvictLease(lease.active, grantFull, lease.binding.grantId === binding.grantId, userFull, sameUser(lease)))
        .sort((left, right) => left.lastUsedAt - right.lastUsedAt).at(0)
      if (!idle) return undefined
      await this.retire(idle)
      return this.acquire(binding, cacheable)
    }
    const lease: Lease = { binding: { ...binding }, active: true, cacheable, invalidated: false, retired: false, createdAt: Date.now(), lastUsedAt: Date.now() }
    this.leases.add(lease)
    return lease
  }

  private async retire(lease: Lease): Promise<void> {
    if (lease.retired) return
    lease.retired = true
    lease.invalidated = true
    this.leases.delete(lease)
    if (lease.upstream) await this.closeUpstream(lease.upstream)
  }

  private async release(lease: Lease, reusable: boolean): Promise<void> {
    if (!reusable || !lease.cacheable || this.expired(lease) || lease.retired || this.closed || !lease.upstream) {
      await this.retire(lease)
      return
    }
    lease.active = false
    lease.lastUsedAt = Date.now()
    const upstream = lease.upstream
    upstream.client.fallbackNotificationHandler = async notification => {
      if (notification.method === 'notifications/tools/list_changed') this.invalidateCatalog(upstream)
    }
  }

  private reject(res: ServerResponse, status: number, message: string): void {
    this.requests.getStore()?.report(ProtocolError.fromError(-32000, message))
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }))
  }

  /** Every modern exchange owns its bridge, including a long-lived listen POST. */
  private async modern(req: IncomingMessage, res: ServerResponse, body: unknown, binding: GatewayBinding, validate: GatewayValidator): Promise<void> {
    if (req.headers['mcp-session-id']) {
      this.reject(res, 400, 'Modern MCP requests do not use sessions.')
      return
    }
    const subscription = SubscriptionsListenRequestSchema.safeParse(body)
    const lease = await this.acquire(binding, !subscription.success)
    if (!lease) {
      this.reject(res, 503, 'MCP request capacity reached.')
      return
    }
    let bridge: Session | undefined
    const handler = createMcpHandler(async () => {
      try {
        bridge = await this.build(binding, validate, lease)
        bridge.modern = handler
        this.exchanges.add(bridge)
        this.listen(bridge, bridge.upstream)
        if (subscription.success) await this.subscribe(bridge, subscription.data.params.notifications)
        return bridge.server
      } catch (error) { this.requests.getStore()?.report(error); throw error }
    }, { legacy: 'reject', responseMode: 'auto', maxSubscriptions: 1 })
    try {
      await toNodeHandler(handler)(req, res, body)
    } finally {
      if (bridge) await this.drop(bridge, res.statusCode < 500 && (!res.destroyed || res.writableFinished))
      else await this.retire(lease)
      await handler.close()
    }
  }

  private changeEvent(notification: Notification): ServerEvent | undefined {
    const params = notification.params
    switch (notification.method) {
      case 'notifications/tools/list_changed': return { kind: 'tools_list_changed', params }
      case 'notifications/prompts/list_changed': return { kind: 'prompts_list_changed', params }
      case 'notifications/resources/list_changed': return { kind: 'resources_list_changed', params }
      case 'notifications/resources/updated': return typeof params?.uri === 'string' ? { kind: 'resource_updated', uri: params.uri, params } : undefined
      default: return undefined
    }
  }

  private async subscribe(session: Session, filter: SubscriptionFilter): Promise<void> {
    session.subscriptionFilter = filter
    if (session.upstream.client.getProtocolEra() === 'modern') {
      const previous = session.subscription
      session.subscription = undefined
      await previous?.close()
      session.subscription = await session.upstream.client.listen(filter, { timeout: this.timeoutMs })
      const subscription = session.subscription
      void subscription.closed.then(reason => {
        if (session.subscription !== subscription || session.closed) return
        if (reason === 'remote') this.onBackgroundError?.(ProtocolError.fromError(-32000, 'Upstream notification stream closed.'), session.binding.tenantId)
        session.subscription = undefined
        if (session.modern) return this.drop(session)
        // A modern upstream has no session to lose. Keep the legacy caller's
        // transport alive; the next request restores its notification stream.
      })
    } else {
      for (const uri of filter.resourceSubscriptions ?? []) {
        await session.upstream.client.subscribeResource({ uri }, { timeout: this.timeoutMs })
      }
    }
  }

  private async closeUpstream(upstream: Upstream): Promise<void> {
    try {
      if (upstream.transport.sessionId) await upstream.transport.terminateSession()
    } catch {
      // Expired bearer or lost process-local session: closing still releases sockets.
    } finally {
      await upstream.client.close().catch(() => {})
    }
  }

  private async connect(binding: GatewayBinding): Promise<Upstream> {
    const destination = new URL(binding.mcpUrl).href
    const client = new Client({ name: 'canonry-mcp-gateway', version: '1.0.0' }, {
      capabilities: {},
      supportedProtocolVersions: binding.protocolVersions,
      versionNegotiation: { mode: 'auto', probe: { timeoutMs: this.timeoutMs } },
      // The SDK otherwise resubmits a call on input_required without a new authorization check.
      inputRequired: { autoFulfill: binding.catalogVersion === 'canonry-readonly-v1' },
    })
    const transport = new StreamableHTTPClientTransport(new URL(destination), {
      requestInit: { headers: { authorization: `Bearer ${binding.accessToken}` }, redirect: 'error' },
      fetch: async (input, init) => {
        if (new URL(input).href !== destination) throw new Error('Unregistered MCP destination.')
        // Keep the HTTP response-header deadline local to this SDK call.
        const timeout = this.requests.getStore()?.toolTimeoutMs ?? this.timeoutMs
        return tenantFetch(binding, timeout, this.network)(input, { ...init, redirect: 'error' })
      },
    })
    try {
      await client.connect(transport, { timeout: this.timeoutMs, ...(binding.protocolVersions.includes('2026-07-28') ? {} : { prior: { kind: 'legacy' as const } }) })
      if (!client.getNegotiatedProtocolVersion() || !binding.protocolVersions.includes(client.getNegotiatedProtocolVersion()!)) {
        throw new Error('Upstream MCP protocol is not provisioned.')
      }
      return { client, transport, accessToken: binding.accessToken, catalogEpoch: 0 }
    } catch (error) {
      await client.close().catch(() => {})
      throw error
    }
  }

  private async build(binding: GatewayBinding, validate: GatewayValidator, lease: Lease): Promise<Session> {
    const upstream = lease.upstream ?? await this.connect(binding)
    if (lease.retired || this.closed) {
      await this.closeUpstream(upstream)
      throw ProtocolError.fromError(-32000, 'MCP connection closed.')
    }
    lease.upstream = upstream
    const upstreamCapabilities = upstream.client.getServerCapabilities() ?? {}
    // Only capabilities that this bridge implements cross the hop.
    const capabilities: ServerCapabilities = {
      ...(upstreamCapabilities.tools ? { tools: upstreamCapabilities.tools } : {}),
      ...(upstreamCapabilities.resources ? { resources: upstreamCapabilities.resources } : {}),
      ...(upstreamCapabilities.prompts ? { prompts: upstreamCapabilities.prompts } : {}),
      ...(upstreamCapabilities.completions ? { completions: upstreamCapabilities.completions } : {}),
      ...(upstreamCapabilities.logging ? { logging: upstreamCapabilities.logging } : {}),
    }
    const server = new Server({ name: 'canonry-mcp-gateway', version: '1.0.0' }, {
      capabilities,
      instructions: upstream.client.getInstructions(),
    })
    const session: Session = { binding: { ...binding }, validate, lease, activeRequests: 0, server, upstream, lastSeenAt: Date.now(), closed: false }
    server.fallbackRequestHandler = (request, extra) => this.forward(session, request, extra)
    server.setRequestHandler('ping', (request, ctx) => this.forward(session, { ...request, jsonrpc: '2.0', id: ctx.mcpReq.id }, ctx))
    if (capabilities.logging) server.setRequestHandler('logging/setLevel', (request, ctx) => this.forward(session, { ...request, jsonrpc: '2.0', id: ctx.mcpReq.id }, ctx))
    return session
  }

  private async open(binding: GatewayBinding, validate: GatewayValidator, lease: Lease): Promise<Session> {
    const session = await this.build(binding, validate, lease)
    const { server, upstream } = session
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: randomUUID, onsessioninitialized: id => { this.sessions.set(id, session) } })
    session.transport = transport
    try {
      this.listen(session, upstream)
      if (upstream.client.getProtocolEra() === 'modern') {
        const caps = upstream.client.getServerCapabilities()
        session.subscriptionFilter = { toolsListChanged: caps?.tools?.listChanged, resourcesListChanged: caps?.resources?.listChanged, promptsListChanged: caps?.prompts?.listChanged }
        await this.subscribe(session, session.subscriptionFilter)
      }
      await server.connect(transport)
    } catch (error) {
      await this.drop(session)
      throw error
    }
    const onclose = transport.onclose
    transport.onclose = () => {
      onclose?.()
      void this.drop(session)
    }
    return session
  }

  private listen(session: Session, upstream: Upstream): void {
    upstream.client.fallbackNotificationHandler = async notification => {
      if (!FORWARDED_NOTIFICATIONS.has(notification.method) || session.closed || session.upstream !== upstream) return
      if (notification.method === 'notifications/tools/list_changed') this.invalidateCatalog(upstream)
      if (session.modern && notification.method === 'notifications/message') {
        const target = session.requestNotifications
        if (!target) return
        const delivery = session.validate().then(() => target.notify(notification)).catch(error => {
          this.onBackgroundError?.(error, session.binding.tenantId)
          return this.drop(session)
        })
        target.deliveries.push(delivery)
        await delivery
        return
      }
      try {
        await session.validate({ fresh: notification.method !== 'notifications/message' || session.activeRequests === 0 })
        if (session.modern) {
          const event = this.changeEvent(notification)
          if (event) session.modern.bus.publish(event)
        } else await session.server.notification(notification)
      } catch (error) {
        this.onBackgroundError?.(error, session.binding.tenantId)
        await this.drop(session)
      }
    }
  }

  private async reconnect(session: Session, binding: GatewayBinding, stale?: Upstream): Promise<void> {
    if (session.reconnecting) {
      await session.reconnecting
      if (session.upstream.accessToken === binding.accessToken && (!stale || session.upstream !== stale)) return
    }
    if (!stale && session.upstream.accessToken === binding.accessToken) return
    if (stale && session.upstream !== stale && session.upstream.accessToken === binding.accessToken) return
    session.reconnecting = (async () => {
      const replacement = await this.connect(binding)
      if (session.closed) {
        await replacement.client.close()
        throw ProtocolError.fromError(-32000, 'MCP session closed.')
      }
      const previous = session.upstream
      session.subscription = undefined
      session.upstream = replacement
      session.lease.upstream = replacement
      session.lease.binding = { ...binding }
      this.listen(session, replacement)
      await this.closeUpstream(previous)
      if (session.logLevel && replacement.client.getProtocolEra() === 'legacy' && replacement.client.getServerCapabilities()?.logging) {
        await replacement.client.setLoggingLevel(session.logLevel, { timeout: this.timeoutMs })
      }
      if (session.subscriptionFilter) await this.subscribe(session, session.subscriptionFilter)
    })()
    try {
      await session.reconnecting
    } finally {
      session.reconnecting = undefined
    }
  }

  private invalidateCatalog(upstream: Upstream): void {
    upstream.catalog = undefined
    upstream.catalogEpoch++
  }

  private async verifyTool(upstream: Upstream, name: string, signal: AbortSignal, actions: boolean): Promise<Tool> {
    if (!upstream.catalog || upstream.catalog.expiresAt <= Date.now()) {
      upstream.catalog = undefined
      const loading = upstream.catalogLoading ??= { epoch: upstream.catalogEpoch, promise: (async () => {
        const tools = new Map<string, Tool>()
        let cursor: string | undefined
        const seen = new Set<string>()
        for (let page = 0; page < MAX_CATALOG_PAGES; page++) {
          const result = await upstream.client.request({ method: 'tools/list', params: cursor !== undefined ? { cursor } : {} }, ListToolsResultSchema, { signal, timeout: this.timeoutMs })
          for (const tool of result.tools) {
            if (!acceptsTool(actions, tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint) || tools.has(tool.name)) {
              throw ProtocolError.fromError(-32603, 'Upstream catalog violates the selected policy.')
            }
            tools.set(tool.name, tool)
          }
          cursor = result.nextCursor
          if (cursor === undefined) return tools
          if (seen.has(cursor)) break
          seen.add(cursor)
        }
        throw ProtocolError.fromError(-32603, 'Upstream catalog pagination is incomplete.')
      })() }
      try {
        const tools = await loading.promise
        if (loading.epoch !== upstream.catalogEpoch) throw ProtocolError.fromError(-32603, 'Upstream catalog changed during validation.')
        upstream.catalog = { tools, expiresAt: Date.now() + CATALOG_TTL_MS }
      } finally { if (upstream.catalogLoading === loading) upstream.catalogLoading = undefined }
    }
    const tool = upstream.catalog.tools.get(name)
    if (!tool || !acceptsTool(actions, tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint)) {
      throw ProtocolError.fromError(-32602, 'Tool is not available in the approved catalog.')
    }
    return tool
  }

  private async forward(session: Session, request: JSONRPCRequest, extra: ServerContext): Promise<Result> {
    try { return await this.forwardAuthorized(session, request, extra) }
    catch (error) {
      const context = this.requests.getStore()
      context?.report(error)
      // Preserve protocol errors. Transport and parsing errors can include raw upstream bodies.
      if (error instanceof ProtocolError) throw error
      const action = context?.binding.catalogVersion === 'canonry-actions-v1' && request.method === 'tools/call'
      throw ProtocolError.fromError(-32603, action
        ? 'Action outcome unconfirmed. Check the saved state before trying again.'
        : 'The upstream request failed.')
    }
  }

  private async forwardAuthorized(session: Session, request: JSONRPCRequest, extra: ServerContext): Promise<Result> {
    if (!READ_METHODS.has(request.method)) throw ProtocolError.fromError(-32601, 'Method is not available on the gateway.')
    // Async tasks can start work that outlives the authorized request.
    if (request.params?.task !== undefined) throw ProtocolError.fromError(-32602, 'Task execution is not available on the gateway.')
    const context = this.requests.getStore()
    if (!context || !this.sameAuthority(session.binding, context.binding)) throw ProtocolError.fromError(-32600, 'Missing request authorization.')
    await context.validate()
    if (request.method === 'tools/call' && request.params?.name === gatewayProfileTool.name) {
      const call = CallToolRequestSchema.safeParse(request)
      if (!call.success || Object.keys(call.data.params.arguments ?? {}).length) throw ProtocolError.fromError(-32602, 'The profile tool accepts no arguments.')
      const profile = { ...context.binding.profile }
      return { structuredContent: profile, content: [{ type: 'text', text: JSON.stringify(profile) }] }
    }
    await this.reconnect(session, context.binding, session.upstream.lost ? session.upstream : undefined)
    const requireCapability = () => {
      const capabilities = session.upstream.client.getServerCapabilities()
      const capability = READ_METHODS.get(request.method)
      if ((capability && !capabilities?.[capability])
        || ((request.method === 'resources/subscribe' || request.method === 'resources/unsubscribe') && !capabilities?.resources?.subscribe)) {
        throw ProtocolError.fromError(-32601, 'Method not found')
      }
    }
    // The client SDK rejects absent capabilities locally. Preserve the MCP
    // method-not-found contract instead of leaking that SDK error as -32603.
    requireCapability()
    if (!session.modern && session.subscriptionFilter && !session.subscription && session.upstream.client.getProtocolEra() === 'modern') {
      await this.subscribe(session, session.subscriptionFilter)
    }
    let pendingLogLevel: LoggingLevel | undefined
    if (request.method === 'logging/setLevel') {
      const level = SetLevelRequestSchema.safeParse(request)
      if (!level.success) throw ProtocolError.fromError(-32602, 'Invalid logging level.')
      pendingLogLevel = level.data.params.level
      if (session.upstream.client.getProtocolEra() === 'modern') {
        session.logLevel = pendingLogLevel
        return {}
      }
    }
    let pendingSubscription: { uri: string; subscribe: boolean } | undefined
    if (request.method === 'resources/subscribe' || request.method === 'resources/unsubscribe') {
      const uri = request.params?.uri
      if (typeof uri !== 'string') throw ProtocolError.fromError(-32602, 'Expected a resource URI.')
      pendingSubscription = { uri, subscribe: request.method === 'resources/subscribe' }
      if (session.upstream.client.getProtocolEra() === 'modern') {
        const uris = new Set(session.subscriptionFilter?.resourceSubscriptions ?? [])
        if (pendingSubscription.subscribe) uris.add(uri)
        else uris.delete(uri)
        await this.subscribe(session, { ...session.subscriptionFilter, resourceSubscriptions: [...uris] })
        return {}
      }
    }
    const actions = context.binding.catalogVersion === 'canonry-actions-v1'
    const execute = async (): Promise<Result> => {
      if (request.method === 'tools/list') this.invalidateCatalog(session.upstream)
      const envelope = extra.mcpReq.envelope
      const requestedLogLevel = LoggingLevelSchema.safeParse(envelope && LOG_LEVEL_META_KEY in envelope ? envelope[LOG_LEVEL_META_KEY] : request.params?._meta?.[LOG_LEVEL_META_KEY])
      const logLevel = requestedLogLevel.success ? requestedLogLevel.data : session.logLevel
      const requestNotifications = { notify: extra.mcpReq.notify, deliveries: [] as Promise<void>[] }
      if (session.modern) session.requestNotifications = logLevel ? requestNotifications : undefined
      if (session.modern && logLevel && session.upstream.client.getProtocolEra() === 'legacy' && session.upstream.client.getServerCapabilities()?.logging) {
        await session.upstream.client.setLoggingLevel(logLevel, { signal: extra.mcpReq.signal, timeout: this.timeoutMs })
      }
      let tool: Tool | undefined
      if (request.method === 'tools/call') {
        const call = CallToolRequestSchema.safeParse(request)
        if (!call.success) throw ProtocolError.fromError(-32602, 'Invalid tools/call parameters.')
        const checked = session.upstream
        tool = await this.verifyTool(checked, call.data.params.name, extra.mcpReq.signal, actions)
        if (actions) {
          await context.validate({ fresh: true })
          if (session.closed || checked.lost || checked !== session.upstream || checked.accessToken !== context.binding.accessToken) throw ProtocolError.fromError(-32000, 'MCP session changed.')
          if (checked.catalog?.tools.get(tool.name) !== tool || checked.catalog.expiresAt <= Date.now()) {
            throw ProtocolError.fromError(-32603, 'Upstream catalog changed during validation.')
          }
        }
      }
      const progressToken = request.params?._meta?.progressToken
      const progressDelivery: Promise<void>[] = []
      const options = {
        signal: extra.mcpReq.signal,
        timeout: toolTimeoutMs(actions, tool?.annotations?.destructiveHint, this.timeoutMs),
        ...(progressToken !== undefined ? {
          onprogress: (progress: { progress: number; total?: number; message?: string }) => {
            progressDelivery.push(context.validate().then(() => extra.mcpReq.notify({ method: 'notifications/progress', params: { ...progress, progressToken } })).catch(error => {
              context.report(error)
              return this.drop(session)
            }))
          },
        } : {}),
      }
      const params = logLevel && session.upstream.client.getProtocolEra() === 'modern'
        ? { ...request.params, _meta: { ...request.params?._meta, [LOG_LEVEL_META_KEY]: logLevel } }
        : request.params
      const result = tool
        ? await this.requests.run({ ...context, toolTimeoutMs: options.timeout }, () =>
          session.upstream.client.callTool(CallToolRequestSchema.parse({ ...request, params }).params, { ...options, toolDefinition: tool }))
        : await session.upstream.client.request({ method: request.method, params }, ResultSchema, options)
      await Promise.all(progressDelivery)
      await Promise.all(requestNotifications.deliveries)
      if (pendingLogLevel) session.logLevel = pendingLogLevel
      if (pendingSubscription) {
        const uris = new Set(session.subscriptionFilter?.resourceSubscriptions ?? [])
        if (pendingSubscription.subscribe) uris.add(pendingSubscription.uri)
        else uris.delete(pendingSubscription.uri)
        session.subscriptionFilter = { ...session.subscriptionFilter, resourceSubscriptions: [...uris] }
      }
      if (request.method === 'tools/list') {
        const catalog = ListToolsResultSchema.parse(result)
        if (catalog.tools.some(tool => !acceptsTool(actions, tool.annotations?.readOnlyHint, tool.annotations?.destructiveHint))) {
          throw ProtocolError.fromError(-32603, 'Upstream catalog violates the selected policy.')
        }
        // Validate with the SDK, but retain extension fields on the original
        // descriptors before adding this gateway's OAuth metadata.
        const descriptors = result.tools as Tool[]
        const tools = request.params?.cursor !== undefined ? descriptors : [gatewayProfileTool, ...descriptors]
        return { ...result, tools: tools.map(tool => withGatewaySecurity(tool, actions)) }
      }
      return result
    }
    const initial = session.upstream
    try {
      return await execute()
    } catch (error) {
      if (!(error instanceof SdkHttpError) || error.status !== 404) throw error
      if (!canReplay(request.method, actions)) {
        initial.lost = true
        this.invalidateCatalog(initial)
        throw error
      }
      if (extra.mcpReq.signal.aborted) throw error
      await context.validate()
      await this.reconnect(session, context.binding, initial)
      requireCapability()
      return execute()
    }
  }

  private async drop(session: Session, reusable = false): Promise<void> {
    if (session.closed) return
    session.closed = true
    this.exchanges.delete(session)
    const id = session.transport?.sessionId
    if (id) this.sessions.delete(id)
    await Promise.allSettled([
      session.server.close(),
      session.modern?.close(),
      session.subscription?.close(),
    ])
    await this.release(session.lease, reusable)
  }
}
