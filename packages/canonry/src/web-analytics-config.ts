import type { CanonryConfig, WebAnalyticsConnectionConfigEntry } from './config.js'

/**
 * config.yaml storage for web analytics connections (`webAnalytics.connections`),
 * one per project and provider, keyed by the immutable project id. Pure
 * edits of the in-memory config; the caller persists the patch.
 */

function sameConnection(entry: WebAnalyticsConnectionConfigEntry, projectId: string, provider: string): boolean {
  return entry.projectId === projectId && entry.provider === provider
}

function copy(entry: WebAnalyticsConnectionConfigEntry): WebAnalyticsConnectionConfigEntry {
  return { ...entry, credentials: { ...entry.credentials }, settings: { ...entry.settings } }
}

export function getWebAnalyticsConnection(config: CanonryConfig, projectId: string, provider: string): WebAnalyticsConnectionConfigEntry | undefined {
  const entry = (config.webAnalytics?.connections ?? []).find(connection => sameConnection(connection, projectId, provider))
  return entry ? copy(entry) : undefined
}

export function listWebAnalyticsConnections(config: CanonryConfig, projectId: string): WebAnalyticsConnectionConfigEntry[] {
  return (config.webAnalytics?.connections ?? []).filter(connection => connection.projectId === projectId).map(copy)
}

export function upsertWebAnalyticsConnection(config: CanonryConfig, entry: WebAnalyticsConnectionConfigEntry): void {
  config.webAnalytics ??= {}
  const connections = config.webAnalytics.connections ?? []
  const index = connections.findIndex(connection => sameConnection(connection, entry.projectId, entry.provider))
  if (index === -1) connections.push(copy(entry))
  else connections[index] = copy(entry)
  config.webAnalytics.connections = connections
}

/** Remove one connection, or every connection of a project when `provider` is omitted. */
export function removeWebAnalyticsConnections(config: CanonryConfig, projectId: string, provider?: string): boolean {
  const connections = config.webAnalytics?.connections
  if (!connections?.length) return false
  const next = connections.filter(connection => connection.projectId !== projectId || (provider !== undefined && connection.provider !== provider))
  if (next.length === connections.length) return false
  if (next.length === 0) delete config.webAnalytics
  else config.webAnalytics = { ...config.webAnalytics, connections: next }
  return true
}
