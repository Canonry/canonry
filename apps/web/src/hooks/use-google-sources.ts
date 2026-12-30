import { useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameGaStatusOptions, getApiV1ProjectsByNameGoogleConnectionsOptions, getApiV1ProjectsByNameRunsOptions, getApiV1SettingsOptions } from '@canonry/canonry-api-client/react-query'
import { RunKinds, type GoogleSettingsSummaryDto } from '@canonry/canonry-contracts'

import { heyClient } from '../api.js'
import { isTerminalRunStatus } from '../lib/run-tracker-store.js'

export type GoogleSource = 'gsc' | 'ga4'

export interface GoogleSourceState {
  source: GoogleSource
  /** Someone signed in with Google for this source. It reads nothing until a property is chosen. */
  signedIn: boolean
  /** The Search Console site or Analytics property that syncs read. Null until one is connected. */
  property: string | null
}

export interface GoogleSources {
  loading: boolean
  failed: boolean
  settings: GoogleSettingsSummaryDto | undefined
  sources: GoogleSourceState[]
  /** Every source has a property to read. */
  connected: boolean
  refresh: () => Promise<GoogleSourceState[]>
}

type Connections = ReadonlyArray<{ connectionType: string; propertyId?: string | null }>

function sourceStates(sources: readonly GoogleSource[], connections: Connections | undefined, analytics: { connected: boolean; propertyId?: string | null } | undefined): GoogleSourceState[] {
  return sources.map(source => {
    const connection = connections?.find(item => item.connectionType === source)
    // Analytics may also be connected with a service account, which has no Google sign-in.
    const property = source === 'ga4' ? (analytics?.connected ? analytics.propertyId : null) : connection?.propertyId
    return { source, signedIn: connection !== undefined, property: property ?? null }
  })
}

/** What this project has connected at Google, from saved state alone. Nothing here calls Google. */
export function useGoogleSources(projectName: string, sources: readonly GoogleSource[], enabled = true): GoogleSources {
  const path = { name: projectName }
  const active = enabled && projectName !== ''
  const settings = useQuery({ ...getApiV1SettingsOptions({ client: heyClient }), enabled: active })
  const connections = useQuery({ ...getApiV1ProjectsByNameGoogleConnectionsOptions({ client: heyClient, path }), enabled: active })
  const withAnalytics = sources.includes('ga4')
  const analytics = useQuery({ ...getApiV1ProjectsByNameGaStatusOptions({ client: heyClient, path }), enabled: active && withAnalytics })
  const states = sourceStates(sources, connections.data, analytics.data)
  const missing = [settings, connections, ...(withAnalytics ? [analytics] : [])].filter(query => query.data === undefined)
  return {
    loading: active && missing.some(query => !query.isError),
    failed: missing.some(query => query.isError),
    settings: settings.data?.google,
    sources: states,
    connected: missing.length === 0 && states.every(state => state.property !== null),
    refresh: async () => {
      const [, latest, traffic] = await Promise.all([
        settings.data === undefined ? settings.refetch() : undefined,
        connections.refetch(),
        withAnalytics ? analytics.refetch() : undefined,
      ])
      return sourceStates(sources, latest.data, traffic?.data)
    },
  }
}

export const GOOGLE_SYNC_KINDS = { gsc: RunKinds['gsc-sync'], ga4: RunKinds['ga-sync'] } as const satisfies Record<GoogleSource, string>
const SYNC_POLL_MS = 2_000

export function latestGoogleSyncOptions(projectName: string, source: GoogleSource) {
  return getApiV1ProjectsByNameRunsOptions({ client: heyClient, path: { name: projectName }, query: { kind: GOOGLE_SYNC_KINDS[source], limit: 1 } })
}

/** The source's newest sync, whoever started it. Read again every two seconds until it ends. */
export function useLatestGoogleSync(projectName: string, source: GoogleSource, enabled: boolean) {
  const latest = useQuery({
    ...latestGoogleSyncOptions(projectName, source),
    enabled,
    refetchInterval: query => {
      const run = query.state.data?.[0]
      return run && !isTerminalRunStatus(run.status) ? SYNC_POLL_MS : false
    },
  }).data?.[0]
  return { latest, running: latest !== undefined && !isTerminalRunStatus(latest.status) }
}
