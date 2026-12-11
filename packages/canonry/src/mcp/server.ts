import { randomUUID } from 'node:crypto'
import { CLIENT_INFO_META_KEY, McpServer } from '@modelcontextprotocol/server'
import { z } from 'zod'
import {
  ADS_ACTIVATE_SCOPE, ADS_APPROVE_SCOPE, ADS_WRITE_SCOPE, isReadOnlyKey, OperationAccesses,
  GOOGLE_MARKETING_LIVE_READ_SCOPE, READ_SEMANTIC_OPERATIONS,
  readOnlyKeyMaySend, restrictedWriteScopes, upgradeCaveatFor, WEBFLOW_LIVE_READ_SCOPE,
  WEBFLOW_WRITE_SCOPE, WILDCARD_SCOPE,
} from '@canonry/canonry-contracts'
import { createApiClient, runWithUsageTags, type ApiClient, type ServerUpdateAvailable } from '../client.js'
import { PACKAGE_VERSION } from '../package-version.js'
import { canonryMcpTools, toolOperationAccess, type CanonryMcpTool } from './tool-registry.js'
import { errorToolResult, jsonToolResult, withToolErrors } from './results.js'
import { DynamicToolCatalog, type DynamicCatalogEntry } from './dynamic-catalog.js'
import { CANONRY_MCP_TOOLKIT_NAMES, type CanonryMcpTier } from './toolkits.js'
import { operationsHelp, type GuideMode } from './operations-guide.js'
import { OPERATIONS_GUIDE } from './operations-guide.generated.js'
import { availablePlaybooks, PLAYBOOK_SLUG, readPlaybook } from './playbooks.js'
import { mcpOutputSchema } from './schema.js'

export type CanonryMcpScope = 'all' | 'read-only' | 'stored-only'

export interface CanonryMcpServerOptions {
  clientFactory?: () => ApiClient
  scope?: CanonryMcpScope
  /** Actual credential grants, separate from an explicit read-only endpoint/flag. */
  credentialScopes?: readonly string[]
  projectBound?: boolean
  /** A verified dashboard viewer can use read-semantic previews. */
  viewer?: boolean
  /** Host-derived authority from auth or /keys/self. Missing means denied. */
  operator?: boolean
  /** Verified profile availability for this credential and configured instance. */
  connectionProfile?: boolean
  eager?: boolean
  /**
   * Restrict this server to a union of tiers.
   *
   * This is the segmentation a hosted client needs. The MCP spec is explicit
   * that a tool set "MUST NOT vary per-connection or as a side effect of other
   * requests on the connection", and equally explicit that it MAY vary "by the
   * authorization presented on the request" — so the surface is narrowed when
   * the connection is opened, never while it is running.
   *
   * Undefined means every tier, which is the stdio default and unchanged.
   */
  tiers?: readonly CanonryMcpTier[]
  /**
   * Newer-release notice from the connected server. Read once when the server
   * is built (appended to the initialize instructions) and again on every
   * `canonry_help`, so an agent that never runs the CLI still learns about it.
   * Must not block; a throwing getter is treated as no notice.
   */
  updateAvailable?: () => ServerUpdateAvailable | null
}

export interface CreateCanonryMcpServerResult {
  server: McpServer
  catalog: DynamicToolCatalog
}

// The MCP SDK's default Zod validation throws an `McpError(InvalidParams, ...)`
// whose message is rendered to the client as a free-text "MCP error -32602:
// Input validation error: ..." dump. Bypass it so withToolErrors can re-parse
// with the same schema and surface a structured Canonry VALIDATION_ERROR envelope.
type WithValidate = { validateToolInput: (tool: unknown, args: unknown) => Promise<unknown> }

export function createCanonryMcpServer(options: CanonryMcpServerOptions = {}): McpServer {
  return createCanonryMcpServerWithCatalog(options).server
}


/** Automatic entry point, generated from the public guide; skills are optional. */
const SERVER_INSTRUCTIONS = OPERATIONS_GUIDE.initialize

/**
 * The initialize-time line for a newer release. Addressed to the agent but
 * routed to the operator: upgrading changes the operator's machine, and
 * guidance never grants authority.
 */
export function updateNoticeInstructions(update: ServerUpdateAvailable): string {
  const upgrade = update.installMethod === 'docker'
    ? update.upgradeCommand
    : `${update.upgradeCommand}, then restart the Canonry server`
  const caveat = upgradeCaveatFor(update.installMethod)
  return (
    `Update available (UPDATE_AVAILABLE): canonry ${update.latest} is published; the connected Canonry server runs ${update.current}. ` +
    `Tell the operator. Upgrade: ${upgrade}. ${caveat ? `${caveat} ` : ''}Only upgrade with the operator's approval.`
  )
}

function updateNoticePayload(update: ServerUpdateAvailable) {
  const caveat = upgradeCaveatFor(update.installMethod)
  return { code: 'UPDATE_AVAILABLE', ...update, ...(caveat ? { note: caveat } : {}) }
}

function readUpdateAvailable(getter: CanonryMcpServerOptions['updateAvailable']): ServerUpdateAvailable | null {
  try {
    return getter?.() ?? null
  } catch {
    return null
  }
}

export function createCanonryMcpServerWithCatalog(options: CanonryMcpServerOptions = {}): CreateCanonryMcpServerResult {
  const clientFactory = options.clientFactory ?? (() => createApiClient({ clientName: 'canonry-mcp', surface: 'mcp-stdio', actorSession: randomUUID() }))
  const client = clientFactory()
  const scope = options.scope ?? 'all'
  const update = readUpdateAvailable(options.updateAvailable)
  const server = new McpServer({
    name: 'canonry',
    version: PACKAGE_VERSION,
  }, {
    instructions: update ? `${SERVER_INSTRUCTIONS.trimEnd()}\n\n${updateNoticeInstructions(update)}` : SERVER_INSTRUCTIONS,
  })

  ;(server as unknown as WithValidate).validateToolInput = async (_tool, args) => args

  const entries: DynamicCatalogEntry[] = []
  for (const registryTool of getCanonryMcpTools(scope, options.tiers, options.credentialScopes, options.operator, options.connectionProfile, options)) {
    const tool = registryTool as CanonryMcpTool
    const handler = tool.handler as (client: ApiClient, input: unknown) => Promise<unknown>
    const registered = server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema ? mcpOutputSchema(tool.outputSchema) : undefined,
        annotations: tool.annotations,
      },
      async (input: unknown, context) => withToolErrors(async () => {
        const parsed = tool.inputSchema.parse(input ?? {})
        const envelope = context.mcpReq.envelope
        const identity = envelope && CLIENT_INFO_META_KEY in envelope ? envelope[CLIENT_INFO_META_KEY] : undefined
        const clientName = typeof identity === 'object' && identity !== null && 'name' in identity && typeof identity.name === 'string'
          ? identity.name : server.server.getClientVersion()?.name
        // Label every API request this tool call makes, so the server can
        // attribute it to the tool and to the MCP client that asked for it.
        return runWithUsageTags(client, {
          mcpTool: tool.name,
          mcpCall: randomUUID(),
          mcpClient: clientName,
          signal: context.mcpReq.signal,
        }, () => handler(client, parsed))
      }),
    )
    entries.push({ tool, registered })
  }

  // A tier-filtered server IS the narrowed surface, so everything in it is
  // enabled from the start. Leaving progressive mode on would disable the very
  // tiers the endpoint exists to serve, since the catalog disables anything
  // that is not `core` until a toolkit is loaded.
  const eager = options.eager === true || options.tiers !== undefined
  const catalog = new DynamicToolCatalog(server, entries, scope, { eager })
  catalog.applyInitialEnablement()

  // A tier-filtered server has a FIXED surface, so the toolkit loader is dead
  // weight there: calling it could only widen a surface the endpoint exists to
  // narrow. Excluded structurally rather than by policy, so it cannot be
  // advertised and then fail — and so it stops costing context on a profile
  // whose whole point is not to.
  const mode: GuideMode = options.tiers !== undefined
    ? 'hosted-fixed-catalog'
    : eager ? 'stdio-fixed-catalog' : 'stdio-progressive'
  registerMetaTools(server, catalog, { includeToolkitLoader: options.tiers === undefined, mode, updateAvailable: options.updateAvailable })
  server.registerResource('canonry-agent-operations-v1', OPERATIONS_GUIDE.resourceUri, {
    title: 'Canonry Operations Guide v1',
    description: 'Optional public operations guidance. Use canonry_help when resources are unavailable.',
    mimeType: 'text/markdown',
  }, async uri => ({ contents: [{ uri: uri.href, mimeType: 'text/markdown', text: OPERATIONS_GUIDE.markdown }] }))

  return { server, catalog }
}

const loadToolkitInputSchema = z.object({
  name: z.enum(CANONRY_MCP_TOOLKIT_NAMES).describe('Toolkit name. List options with canonry_help.'),
})

const helpInputSchema = z.object({
  intent: z.string().max(200).optional().describe('Workflow (status, diagnose, mentions, citations, prospecting, measurement, integrations, reports, seo, wordpress, webflow, operations, start) or a short task description. Use start for a new user.'),
  load: z.boolean().optional().describe('On progressive stdio, enable the single toolkit for a matched stored read before returning. No change for broad workflows or fixed catalogs.'),
  includeCatalog: z.boolean().optional().describe('Include full toolkit details. Omit for a compact, actionable route.'),
  playbook: z.string().regex(PLAYBOOK_SLUG).optional().describe('Slug from a help result\'s `playbooks`, such as "regression-playbook". Returns that analyst playbook in full instead of a route.'),
})

function registerMetaTools(
  server: McpServer,
  catalog: DynamicToolCatalog,
  opts: { includeToolkitLoader: boolean; mode: GuideMode; updateAvailable?: CanonryMcpServerOptions['updateAvailable'] },
): void {
  server.registerTool(
    'canonry_help',
    {
      title: 'Guide a Canonry workflow',
      description: 'Start here: route an intent to available stored-evidence tools, separately listed actions requiring approval, workflow guidance, and the analyst playbooks to read. Pass `playbook` to read one in full. No provider calls or installation required. Optionally include full toolkit details.',
      inputSchema: helpInputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (input: unknown) => {
      try {
        const parsed = helpInputSchema.parse(input ?? {})
        if (parsed.playbook !== undefined) {
          return { content: [{ type: 'text' as const, text: readPlaybook(parsed.playbook) }] }
        }
        const update = readUpdateAvailable(opts.updateAvailable)
        const playbooks = availablePlaybooks()
        const describe = (snapshot: ReturnType<DynamicToolCatalog['helpResult']>) =>
          operationsHelp(snapshot, opts.mode, parsed.intent, parsed.includeCatalog, playbooks)
        const snapshot = catalog.helpResult()
        let route = describe(snapshot)
        const preferred = route.preferredTool
        if (parsed.load && opts.mode === 'stdio-progressive' && preferred) {
          const toolkit = snapshot.toolkits.find(t => !t.loaded && t.tools.includes(preferred))
          if (toolkit) {
            catalog.loadToolkit(toolkit.name)
            route = describe(catalog.helpResult())
          }
        }
        const result = {
          ...route,
          ...(update ? { updateAvailable: updateNoticePayload(update) } : {}),
        }
        return { ...jsonToolResult(result), structuredContent: result }
      } catch (error) {
        return errorToolResult(error)
      }
    },
  )

  if (!opts.includeToolkitLoader) return
  server.registerTool(
    'canonry_load_toolkit',
    {
      title: 'Load a Canonry MCP toolkit',
      description: 'Register a toolkit\'s tools for this session and emit one notifications/tools/list_changed. Idempotent. Loaded toolkits remain loaded for the rest of the session. Wait for this call to return before calling any newly enabled tool — pipelining the call with a tools/call on the same connection can race the registration and fail with "Tool ... disabled".',
      inputSchema: loadToolkitInputSchema,
      annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    },
    async (input: unknown) => withToolErrors(async () => {
      const parsed = loadToolkitInputSchema.parse(input ?? {})
      return catalog.loadToolkit(parsed.name)
    }),
  )
}

const ADS_MUTATION_SCOPES = [ADS_WRITE_SCOPE, ADS_APPROVE_SCOPE, ADS_ACTIVATE_SCOPE]

function authorizedForScopes(tool: CanonryMcpTool, scopes: readonly string[] | undefined): boolean {
  if (scopes === undefined || scopes.includes(WILDCARD_SCOPE)) return true
  if (tool.requiredScope && !scopes.includes(tool.requiredScope)) return false
  if (tool.anyOfScopes && !tool.anyOfScopes.some(scope => scopes.includes(scope))) return false
  // Sync spends quota and writes a snapshot. Selection may save without
  // refreshing when the caller did not grant live access.
  if (tool.name === 'canonry_google_ads_sync' || tool.name === 'canonry_gtm_sync') {
    return scopes.includes(GOOGLE_MARKETING_LIVE_READ_SCOPE)
  }
  if (tool.tier !== 'webflow' || tool.requiredScope) return true
  if (toolOperationAccess(tool) !== OperationAccesses.live) return true
  return scopes.includes(WEBFLOW_LIVE_READ_SCOPE) || scopes.includes(WEBFLOW_WRITE_SCOPE)
}

export function getCanonryMcpTools(
  scope: CanonryMcpScope = 'all',
  tiers?: readonly CanonryMcpTier[],
  credentialScopes?: readonly string[],
  operator = false,
  connectionProfile = false,
  { projectBound = false, viewer = false }: Pick<CanonryMcpServerOptions, 'projectBound' | 'viewer'> = {},
) {
  const readOnlyCredential = credentialScopes !== undefined && isReadOnlyKey(credentialScopes)
  const readOnly = scope === 'read-only' || readOnlyCredential
  const restricted = credentialScopes && restrictedWriteScopes(credentialScopes)
  const authorized = canonryMcpTools.filter(tool => (!tool.requiresOperator || operator)
    && (!tool.requiresInstance || !projectBound)
    && (!tool.requiresConnectionProfile || connectionProfile)
    // A narrow action grant cannot run unrelated POST previews.
    && (!restricted || tool.access !== 'read' || Boolean(tool.requiredScope) || tool.openApiOperations.every(readOnlyKeyMaySend))
    && (authorizedForScopes(tool, credentialScopes)
      || (viewer && tool.access === 'read' && tool.openApiOperations.length > 0
        && tool.openApiOperations.every(operation => READ_SEMANTIC_OPERATIONS.has(operation)))))
  // A tool the server's read-only gate refuses (a POST preview that keeps
  // write-scope authorization) would only 403 for a read-only credential, so
  // no catalog built for one lists it, stored-only included.
  const sendable = (tool: CanonryMcpTool) => tool.openApiOperations.every(readOnlyKeyMaySend)
  const byScope = scope === 'stored-only'
    ? authorized.filter(tool => toolOperationAccess(tool) === OperationAccesses.stored && (!readOnlyCredential || sendable(tool)))
    : readOnly
    ? authorized.filter(tool => tool.access === 'read' && sendable(tool))
    : authorized.filter(tool => {
      if (!restricted || tool.access === 'read') return true
      if (tool.requiredScope && restricted.includes(tool.requiredScope)) return true
      // Preserve existing Ads catalogs; their API handlers enforce individual grants.
      return tool.tier === 'ads' && ADS_MUTATION_SCOPES.some(grant => restricted.includes(grant))
    })
  if (!tiers) return byScope
  const wanted = new Set<CanonryMcpTier>(tiers)
  return byScope.filter(tool => wanted.has(tool.tier))
}
