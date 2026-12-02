import type { CanonryConfig, WebAnalyticsConnectionConfigEntry } from './config.js'

/**
 * config.yaml storage for web analytics connections (`webAnalytics.connections`),
 * keyed by the immutable project id, the provider and the Property the
 * connection is bound to (none for the project-wide connection), so each
 * Property of an Advanced portfolio keeps its own. Pure edits of the
 * in-memory config; the caller persists the patch.
 */

function sameConnection(entry: WebAnalyticsConnectionConfigEntry, projectId: string, provider: string, targetKey: string | undefined): boolean {
  return entry.projectId === projectId && entry.provider === provider && (entry.targetKey ?? '') === (targetKey ?? '')
}

function copy(entry: WebAnalyticsConnectionConfigEntry): WebAnalyticsConnectionConfigEntry {
  return { ...entry, credentials: { ...entry.credentials }, settings: { ...entry.settings } }
}

export function getWebAnalyticsConnection(config: CanonryConfig, projectId: string, provider: string, targetKey?: string): WebAnalyticsConnectionConfigEntry | undefined {
  const entry = (config.webAnalytics?.connections ?? []).find(connection => sameConnection(connection, projectId, provider, targetKey))
  return entry ? copy(entry) : undefined
}

export function listWebAnalyticsConnections(config: CanonryConfig, projectId: string): WebAnalyticsConnectionConfigEntry[] {
  return (config.webAnalytics?.connections ?? []).filter(connection => connection.projectId === projectId).map(copy)
}

export function upsertWebAnalyticsConnection(config: CanonryConfig, entry: WebAnalyticsConnectionConfigEntry): void {
  config.webAnalytics ??= {}
  const connections = config.webAnalytics.connections ?? []
  const index = connections.findIndex(connection => sameConnection(connection, entry.projectId, entry.provider, entry.targetKey))
  if (index === -1) connections.push(copy(entry))
  else connections[index] = copy(entry)
  config.webAnalytics.connections = connections
}

/**
 * Remove one connection (a provider's, bound to `targetKey` or project-wide),
 * or every connection of a project when `provider` is omitted.
 */
export function removeWebAnalyticsConnections(config: CanonryConfig, projectId: string, provider?: string, targetKey?: string): boolean {
  const connections = config.webAnalytics?.connections
  if (!connections?.length) return false
  const next = connections.filter(connection => connection.projectId !== projectId || (provider !== undefined && !sameConnection(connection, projectId, provider, targetKey)))
  if (next.length === connections.length) return false
  if (next.length === 0) delete config.webAnalytics
  else config.webAnalytics = { ...config.webAnalytics, connections: next }
  return true
}

/**
 * The credential store the web analytics routes use. Every write is saved
 * before it takes effect: the change is applied to a copy of the section,
 * `persist` writes that copy, and only then does the running config see it.
 * A failed write leaves the active connection exactly as it was, so a retry
 * never finds the new account already connected.
 */
export function createWebAnalyticsCredentialStore(
  config: CanonryConfig,
  persist: (patch: Pick<CanonryConfig, 'webAnalytics'>) => void,
) {
  const commit = (edit: (draft: CanonryConfig) => boolean): boolean => {
    const draft: CanonryConfig = { ...config, webAnalytics: config.webAnalytics ? structuredClone(config.webAnalytics) : undefined }
    if (!edit(draft)) return false
    persist({ webAnalytics: draft.webAnalytics })
    config.webAnalytics = draft.webAnalytics
    return true
  }
  return {
    get: (projectId: string, provider: string, targetKey?: string) => getWebAnalyticsConnection(config, projectId, provider, targetKey),
    list: (projectId: string) => listWebAnalyticsConnections(config, projectId),
    upsert: (connection: WebAnalyticsConnectionConfigEntry): void => {
      commit((draft) => {
        upsertWebAnalyticsConnection(draft, connection)
        return true
      })
    },
    delete: (projectId: string, provider: string, targetKey?: string): boolean => commit(draft => removeWebAnalyticsConnections(draft, projectId, provider, targetKey)),
  }
}
