import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { conflict } from '@canonry/canonry-contracts'
import { loadConfigRaw, type CanonryConfig, type WebAnalyticsConnectionConfigEntry } from './config.js'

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

const savedConnections = z.object({
  webAnalytics: z.object({
    connections: z.array(z.object({
      projectId: z.string().min(1), projectName: z.string(), provider: z.string().min(1), targetKey: z.string().min(1).optional(),
      credentials: z.record(z.string(), z.string()), settings: z.record(z.string(), z.string()),
      connectedAt: z.string(), updatedAt: z.string(), revision: z.string().min(1).optional(),
    })).optional(),
  }).optional(),
})

type Section = Pick<CanonryConfig, 'webAnalytics'>

/** Edit one target against a fresh snapshot. Publish to memory only after the atomic save. */
export function createWebAnalyticsCredentialStore(
  config: CanonryConfig,
  persist: (patch: Section, expected: Section) => void,
  configPath?: string,
) {
  const current = (): CanonryConfig => {
    if (!configPath) return config
    const disk = loadConfigRaw(configPath)
    if (disk && savedConnections.safeParse(disk).success) {
      const entries = disk.webAnalytics?.connections ?? []
      const keys = entries.map(entry => JSON.stringify([entry.projectId, entry.provider, entry.targetKey ?? '']))
      if (new Set(keys).size === entries.length) return disk
    }
    throw conflict('Cannot read web analytics settings. Check the server configuration before retrying.', {
      reason: 'web-analytics-config-invalid',
    })
  }
  const changed = (disk: CanonryConfig, entry: WebAnalyticsConnectionConfigEntry) =>
    !isDeepStrictEqual(entry, getWebAnalyticsConnection(disk, entry.projectId, entry.provider, entry.targetKey))
  const connectionChanged = () => conflict('The web analytics connection changed. Reload the server configuration and retry.', {
    reason: 'web-analytics-connection-changed',
  })
  const checked = (projectId: string, provider?: string, targetKey?: string) => {
    const disk = current()
    const selected = (source: CanonryConfig) => provider === undefined
      ? listWebAnalyticsConnections(source, projectId)
      : getWebAnalyticsConnection(source, projectId, provider, targetKey)
    if (!isDeepStrictEqual(selected(config), selected(disk))) throw connectionChanged()
    return disk
  }
  const commit = (disk: CanonryConfig, edit: (draft: CanonryConfig) => boolean): boolean => {
    const draft = { ...disk, webAnalytics: structuredClone(disk.webAnalytics) }
    if (!edit(draft)) return false
    persist({ webAnalytics: draft.webAnalytics }, { webAnalytics: disk.webAnalytics })
    // New siblings may join the runtime. For known siblings edited or removed
    // outside the server, keep the original baseline so their reads and
    // in-flight writes still fail the comparison against disk.
    const published = { ...draft, webAnalytics: structuredClone(draft.webAnalytics) }
    for (const entry of config.webAnalytics?.connections ?? []) {
      if (changed(disk, entry)) upsertWebAnalyticsConnection(published, entry)
    }
    config.webAnalytics = published.webAnalytics
    return true
  }
  return {
    get: (projectId: string, provider: string, targetKey?: string) =>
      getWebAnalyticsConnection(checked(projectId, provider, targetKey), projectId, provider, targetKey),
    list: (projectId: string, scope?: { provider?: string; targetKey?: string }) => {
      const disk = current()
      const matches = (entry: WebAnalyticsConnectionConfigEntry) =>
        (scope?.provider === undefined || entry.provider === scope.provider) &&
        (scope?.targetKey === undefined || entry.targetKey === scope.targetKey)
      if (listWebAnalyticsConnections(config, projectId).some(entry => matches(entry) && changed(disk, entry))) {
        throw connectionChanged()
      }
      return listWebAnalyticsConnections(disk, projectId).filter(matches)
    },
    hasConnection: (projectId: string): boolean => {
      if (listWebAnalyticsConnections(config, projectId).length > 0) return true
      try {
        return listWebAnalyticsConnections(current(), projectId).length > 0
      } catch {
        // The file cannot be read, and the server knew of no connection before that.
        return false
      }
    },
    sourceCandidates: (projectId: string) => {
      const disk = current()
      const prior = listWebAnalyticsConnections(config, projectId).filter(entry => changed(disk, entry))
      return [...listWebAnalyticsConnections(disk, projectId), ...prior]
    },
    upsert: (connection: WebAnalyticsConnectionConfigEntry): void => {
      commit(checked(connection.projectId, connection.provider, connection.targetKey), (draft) => {
        upsertWebAnalyticsConnection(draft, connection)
        return true
      })
    },
    delete: (projectId: string, provider: string, targetKey?: string): boolean =>
      commit(checked(projectId, provider, targetKey), draft => removeWebAnalyticsConnections(draft, projectId, provider, targetKey)),
    prepareProjectDelete: (projectId: string) => {
      const disk = checked(projectId)
      const previous = listWebAnalyticsConnections(disk, projectId)
      if (!commit(disk, draft => removeWebAnalyticsConnections(draft, projectId))) return undefined
      return () => {
        commit(checked(projectId), draft => {
          for (const entry of previous) upsertWebAnalyticsConnection(draft, entry)
          return true
        })
      }
    },
  }
}
