import { randomUUID } from 'node:crypto'
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio'
import { describeError, isReadOnlyKey } from '@canonry/canonry-contracts'
import { createApiClient, type ApiClient } from '../client.js'
import { autoSyncSkills } from '../skills-autosync.js'
import { createCanonryMcpServer, type CanonryMcpScope } from './server.js'
import { CANONRY_MCP_TIERS, mcpUploadBodyLimit } from './toolkits.js'
import { createUpdateNoticeSource } from './update-notice.js'

export const HELP_TEXT = `Usage: canonry-mcp [--read-only | --stored-only | --scope=<all|read-only|stored-only>] [--eager]

Stdio MCP adapter over the Canonry public API. Inherits config from
~/.canonry/config.yaml (or $CANONRY_CONFIG_DIR/config.yaml).

Flags:
  --read-only          Expose read tools only
  --stored-only        Expose stored reads only
  --scope=<all|read-only|stored-only>
                       Same as --read-only when "read-only"
  --eager              Load all toolkits at start (skip progressive discovery)
  --help, -h           Show this message

Environment variables:
  CANONRY_MCP_SCOPE    "all" (default), "read-only", or "stored-only"
  CANONRY_MCP_EAGER    "1" / "true" / "yes" to enable eager mode
`

export class HelpRequested extends Error {
  constructor() {
    super('canonry-mcp --help requested')
    this.name = 'HelpRequested'
  }
}

export interface CanonryMcpCliOptions {
  scope: CanonryMcpScope
  eager: boolean
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  let options: CanonryMcpCliOptions
  try {
    options = parseCliOptions(argv)
  } catch (error) {
    if (error instanceof HelpRequested) {
      process.stderr.write(HELP_TEXT)
      return
    }
    throw error
  }
  if (options.scope === 'stored-only') process.env.CANONRY_STORED_ONLY = '1'
  // Heal installed skills here too, not only in the `cnry` CLI. A plugin host
  // launches THIS binary and may never invoke the CLI at all, so gating the
  // refresh on a CLI run leaves exactly the MCP-only user — the one who never
  // types a canonry command — reading a playbook for an older engine.
  //
  // SILENT, unlike the CLI. The conflict notice is human guidance ("run
  // `canonry skills install --force`"), and the CLI prints it only on a TTY.
  // Nothing here is a terminal: stdout is the JSON-RPC framing and must never
  // be written to, and stderr is the host's log, where a line addressed to a
  // person who is not reading it is noise on every single launch. The heal
  // itself still happens; only the narration is dropped.
  //
  // Stored-only mode keeps startup free of local skill writes and update
  // checks. The sync swallows its own errors in ordinary MCP modes.
  if (options.scope !== 'stored-only') void autoSyncSkills()

  // Build the client once, auto-detect a read-only key, then reuse the same
  // client for the server (keeps one client per server instance).
  // `actorSession` is a per-process correlation value: the server counts one
  // MCP session per value. It is never accepted as identity or authority.
  const client = createApiClient({ clientName: 'canonry-mcp', surface: 'mcp-stdio', actorSession: randomUUID() })
  // The update notice rides the same startup round-trip as the key probe. An
  // MCP-only agent never runs the CLI, so this is the only place it can learn
  // that the install is behind. Best-effort, opt-out aware, and refreshed
  // hourly for hosts that keep this process alive for days.
  const updateNotice = options.scope === 'stored-only'
    ? { refresh: async () => undefined, get: () => null }
    : createUpdateNoticeSource(client)
  const [authorization] = await Promise.all([
    resolveEffectiveAuthorization(client, options.scope),
    updateNotice.refresh(),
  ])
  const connectionProfile = await probeConnectionProfile(client, authorization)
  serveStdio(() => createCanonryMcpServer({
    ...authorization,
    connectionProfile,
    eager: options.eager,
    clientFactory: () => client,
    updateAvailable: updateNotice.get,
  }), {
    // A full WordPress image exceeds the SDK's default 10 MiB line buffer after encoding.
    transport: authorization.scope === 'all'
      ? new StdioServerTransport(undefined, undefined, { maxBufferSize: mcpUploadBodyLimit(CANONRY_MCP_TIERS) })
      : undefined,
    onerror: error => { process.stderr.write(`canonry-mcp: ${describeError(error)}\n`) },
  })
}

/**
 * Resolve the effective tool scope by combining the requested scope with the
 * configured key's actual capability.
 *
 * A read-only key can only ever NARROW the catalog, never widen it: when the
 * configured key is read-only we force `read-only` so the adapter never
 * advertises write tools that the API would 403 at call time. Even with
 * `--read-only`, probe host-approved operator authority; never infer it from scopes.
 *
 * Best-effort: the probe is a live `GET /keys/self`. On any failure — the API
 * is down, an older server lacks the endpoint, the key is unreadable — we keep
 * the flag/env scope rather than block startup.
 */
export async function resolveEffectiveScope(
  client: Pick<ApiClient, 'getApiKeySelf'>,
  flagScope: CanonryMcpScope,
): Promise<CanonryMcpScope> {
  return (await resolveEffectiveAuthorization(client, flagScope)).scope
}

export interface EffectiveAuthorization {
  scope: CanonryMcpScope
  credentialScopes?: readonly string[]
  projectBound?: boolean
  operator: boolean
  /** False when `/keys/self` proved the key can have no connection profile; absent when unknown. */
  profileEligible?: boolean
}

export async function resolveEffectiveAuthorization(
  client: Pick<ApiClient, 'getApiKeySelf'>,
  flagScope: CanonryMcpScope,
): Promise<EffectiveAuthorization> {
  try {
    const self = await client.getApiKeySelf()
    // A profile needs a named account on an instance-wide key. An older
    // server omits `namedAccount`, so eligibility stays unknown there.
    const profileEligible = self.namedAccount === undefined ? undefined : self.namedAccount && self.projectId === null
    const known = {
      ...(self.projectId ? { projectBound: true } : {}),
      ...(profileEligible === undefined ? {} : { profileEligible }),
    }
    // Compute from `scopes` (the source of truth the server itself derives
    // `readOnly` from) so detection works even if a response omits the flag.
    if (isReadOnlyKey(self.scopes)) {
      process.stderr.write(
        'canonry-mcp: configured API key is read-only — restricting to read tools.\n',
      )
      return { scope: flagScope === 'stored-only' ? 'stored-only' : 'read-only', credentialScopes: self.scopes, operator: self.operator === true, ...known }
    }
    return { scope: flagScope, credentialScopes: self.scopes, operator: self.operator === true, ...known }
  } catch {
    // Best-effort detection — fall back to the requested scope.
  }
  return { scope: flagScope, operator: false }
}

/**
 * Whether to advertise the connection profile tool. Only a key that acts for a
 * named account can read a profile, so a key `/keys/self` proved ineligible is
 * not probed: the probe would earn a 403 on every start. Unknown eligibility
 * (an older server) keeps the probe.
 */
export async function probeConnectionProfile(
  client: Pick<ApiClient, 'getMcpProfile'>,
  authorization: Pick<EffectiveAuthorization, 'profileEligible'>,
): Promise<boolean> {
  if (authorization.profileEligible === false) return false
  return client.getMcpProfile().then(() => true, () => false)
}

export function parseCliOptions(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): CanonryMcpCliOptions {
  // Honor --help / -h before consulting env so users with a misconfigured
  // CANONRY_MCP_SCOPE can still recover via `canonry-mcp --help`.
  if (argv.includes('--help') || argv.includes('-h')) {
    throw new HelpRequested()
  }
  let scope = normalizeScope(env.CANONRY_MCP_SCOPE)
  let storedOnlyRequested = ['1', 'true'].includes((env.CANONRY_STORED_ONLY ?? '').toLowerCase()) || scope === 'stored-only'
  if (storedOnlyRequested) scope = 'stored-only'
  let eager = parseEagerEnv(env.CANONRY_MCP_EAGER)

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--read-only') {
      if (!storedOnlyRequested) scope = 'read-only'
      continue
    }
    if (arg === '--stored-only') {
      storedOnlyRequested = true
      scope = 'stored-only'
      continue
    }
    if (arg === '--eager') {
      eager = true
      continue
    }
    if (arg === '--scope') {
      const next = argv[i + 1]
      if (!next) throw new Error('Missing value for --scope')
      const requestedScope = normalizeScope(next)
      if (requestedScope === 'stored-only') storedOnlyRequested = true
      if (!storedOnlyRequested) scope = requestedScope
      i += 1
      continue
    }
    if (arg?.startsWith('--scope=')) {
      const requestedScope = normalizeScope(arg.slice('--scope='.length))
      if (requestedScope === 'stored-only') storedOnlyRequested = true
      if (!storedOnlyRequested) scope = requestedScope
      continue
    }
    throw new Error(`Unknown canonry-mcp argument: ${arg}`)
  }
  return { scope: storedOnlyRequested || scope === 'stored-only' ? 'stored-only' : scope, eager }
}

function normalizeScope(value: string | undefined): CanonryMcpScope {
  if (!value || value === 'all') return 'all'
  if (value === 'read-only') return 'read-only'
  if (value === 'stored-only') return 'stored-only'
  throw new Error(`Invalid MCP scope "${value}". Expected "all", "read-only", or "stored-only".`)
}

function parseEagerEnv(value: string | undefined): boolean {
  if (!value) return false
  const normalized = value.trim().toLowerCase()
  return normalized === '1' || normalized === 'true' || normalized === 'yes'
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : 'canonry-mcp failed'
    process.stderr.write(`${message}\n`)
    process.exitCode = 1
  })
}
