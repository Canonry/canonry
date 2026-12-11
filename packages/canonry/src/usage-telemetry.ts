import {
  AGENT_NONE,
  normalizeAgentSlug,
  usageSurfaceSchema,
  type UsageSurface,
} from '@canonry/canonry-contracts'
import type { ApiRequestCompletedInfo } from '@canonry/canonry-api-routes'
import { bucketCliCommandDuration, trackEvent, type TelemetryProperties, type TrackEventOptions } from './telemetry.js'

/**
 * Server-side usage telemetry for the agent surfaces: MCP (stdio and hosted),
 * the built-in Aero agent, and raw API callers.
 *
 * WHY ON THE SERVER. Every one of those surfaces reaches Canonry as an API
 * request, and the MCP adapter is barred from importing telemetry
 * (src/mcp/AGENTS.md, MCP adapter boundary). So the first-party clients LABEL their
 * requests with `USAGE_TELEMETRY_HEADERS` and the server, which already emits
 * as `cli-server`, turns each labelled request into an event.
 *
 * WHAT IS NOT EMITTED. CLI requests are already one `cli.command` per command,
 * so their API calls would double count. Dashboard requests are polling-heavy
 * and are measured by the onboarding funnel instead.
 *
 * VOLUME. An agent loop can issue thousands of calls, so `api.request` is
 * capped per process by a token bucket; suppressed calls are counted and
 * reported on the next event as `droppedBefore`, never silently lost.
 */

/**
 * The cap is sized to the canonry.ai collector, not to the agent. The collector
 * allows 100 events per minute and 1,000 per hour PER IP, and once an IP is over
 * either limit it drops EVERY event from that IP, including `cli.command`,
 * `run.completed`, and `telemetry.disabled`. A burst of 20 refilling one token
 * per 10s bounds this stream at 360/hour, which leaves the rest of the install's
 * events room even under a sustained agent loop. Several servers behind one NAT
 * share that budget, so do not raise this without raising the collector's.
 */
export const API_REQUEST_BUCKET_CAPACITY = 20
export const API_REQUEST_REFILL_PER_MS = 1 / 10_000
const MAX_TRACKED_MCP_SESSIONS = 2000
const MAX_ROUTE_LENGTH = 200
// The Cloudflare Worker's ingest push is machine traffic with its own sampled
// outcome (`server_traffic`/`ingest`), not an agent surface.
const SKIPPED_ROUTE_PATTERN = /(?:^|\/)(?:health|openapi\.json|telemetry|traffic\/cloudflare\/ingest)(?:\/|$)/
const MCP_CALL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MCP_TOOL_PATTERN = /^[a-z][a-z0-9_]{0,79}$/

export type UsageEventEmitter = (event: string, properties: TelemetryProperties, options?: TrackEventOptions) => void

/**
 * Attribute a request to a surface. An explicit, valid label wins; otherwise
 * the user agent decides, which also classifies clients older than the label:
 * `canonry-cli/<v>` is the CLI, `canonry-mcp/<v>` the hosted MCP inner hop,
 * bare `canonry-mcp` the stdio adapter, and a browser the dashboard.
 */
export function classifyUsageSurface(info: Pick<ApiRequestCompletedInfo, 'userAgent' | 'usageLabels'>): UsageSurface {
  const labelled = usageSurfaceSchema.safeParse(info.usageLabels.surface)
  if (labelled.success) return labelled.data
  const ua = info.userAgent ?? ''
  if (ua.startsWith('canonry-cli')) return 'cli'
  if (ua.startsWith('canonry-mcp/')) return 'mcp-http'
  if (ua === 'canonry-mcp') return 'mcp-stdio'
  if (ua.startsWith('Mozilla/')) return 'dashboard'
  return 'api'
}

function statusClass(statusCode: number): string {
  if (statusCode >= 500) return '5xx'
  if (statusCode >= 400) return '4xx'
  if (statusCode >= 300) return '3xx'
  return '2xx'
}

export interface ApiUsageTelemetryOptions {
  emit?: UsageEventEmitter
  now?: () => number
}

export function createApiUsageTelemetry(options: ApiUsageTelemetryOptions = {}): (info: ApiRequestCompletedInfo) => void {
  const emit: UsageEventEmitter = options.emit ?? trackEvent
  const now = options.now ?? Date.now
  // Failed requests get their own bucket, so a busy agent's successes can
  // never starve out the errors that say what is going wrong.
  const buckets = {
    ok: { tokens: API_REQUEST_BUCKET_CAPACITY, refilledAt: now(), droppedBefore: 0 },
    error: { tokens: API_REQUEST_BUCKET_CAPACITY, refilledAt: now(), droppedBefore: 0 },
  }
  const seenSessions = new Set<string>()

  const takeToken = (bucket: (typeof buckets)['ok']): boolean => {
    const at = now()
    bucket.tokens = Math.min(API_REQUEST_BUCKET_CAPACITY, bucket.tokens + (at - bucket.refilledAt) * API_REQUEST_REFILL_PER_MS)
    bucket.refilledAt = at
    if (bucket.tokens < 1) return false
    bucket.tokens -= 1
    return true
  }

  return (info) => {
    if (info.method === 'OPTIONS' || info.method === 'HEAD') return
    if (SKIPPED_ROUTE_PATTERN.test(info.route)) return
    const surface = classifyUsageSurface(info)
    if (surface === 'cli' || surface === 'dashboard') return

    const labels = info.usageLabels
    const mcpClient = normalizeAgentSlug(labels.mcpClient)
    const detected = normalizeAgentSlug(labels.agent)
    // Server-built clients (hosted MCP, Aero) send no env-detected agent, since
    // the server's environment says nothing about the caller; the MCP client's
    // own name is the better signal there.
    const agent = detected && detected !== AGENT_NONE ? detected : (mcpClient ?? detected ?? AGENT_NONE)
    const mcpTool = labels.mcpTool && MCP_TOOL_PATTERN.test(labels.mcpTool) ? labels.mcpTool : undefined
    const mcpCallId = labels.mcpCall && MCP_CALL_ID_PATTERN.test(labels.mcpCall) ? labels.mcpCall.toLowerCase() : undefined
    const isMcp = surface === 'mcp-stdio' || surface === 'mcp-http'

    // One session event per MCP connection, on its first tool call: that is the
    // first request carrying the client name, which initialize only provides
    // after the adapter's startup probe has already gone out.
    if (isMcp && mcpTool && info.actorSession && !seenSessions.has(info.actorSession)) {
      // Evict the oldest connection only. Clearing the whole set would re-count
      // every still-open session on its next tool call.
      if (seenSessions.size >= MAX_TRACKED_MCP_SESSIONS) {
        const oldest = seenSessions.values().next().value
        if (oldest !== undefined) seenSessions.delete(oldest)
      }
      seenSessions.add(info.actorSession)
      emit('mcp.session.started', { surface, agent, ...(mcpClient ? { mcpClient } : {}) }, { source: 'cli-server' })
    }

    const failed = info.statusCode >= 400
    const bucket = failed ? buckets.error : buckets.ok
    if (!takeToken(bucket)) {
      bucket.droppedBefore += 1
      return
    }
    const droppedBefore = bucket.droppedBefore
    const properties: TelemetryProperties = {
      surface,
      agent,
      method: info.method,
      route: info.route.slice(0, MAX_ROUTE_LENGTH),
      statusClass: statusClass(info.statusCode),
      durationBucket: bucketCliCommandDuration(info.durationMs),
      ...(mcpClient ? { mcpClient } : {}),
      ...(mcpTool ? { mcpTool } : {}),
      ...(mcpCallId ? { mcpCallId } : {}),
      ...(droppedBefore > 0 ? { droppedBefore } : {}),
    }
    bucket.droppedBefore = 0
    emit('api.request', properties, {
      source: 'cli-server',
      ...(failed && info.errorCode ? { errorCode: info.errorCode } : {}),
    })
  }
}
