import { useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameGaStatusOptions, getApiV1ProjectsByNameGoogleConnectionsOptions, getApiV1SettingsOptions } from '@canonry/canonry-api-client/react-query'
import { RunKinds, type GoogleSettingsSummaryDto } from '@canonry/canonry-contracts'

import { heyClient } from '../api.js'
import { isAccessRefused } from '../lib/extract-error-message.js'
import { latestSyncOptions } from './use-latest-sync.js'

export type GoogleSource = 'gsc' | 'ga4'

export interface GoogleSourceState {
  source: GoogleSource
  /** Someone signed in with Google for this source. It reads nothing until a property is chosen. */
  signedIn: boolean
  /** The Search Console site or Analytics property that syncs read. Null until one is connected. */
  property: string | null
  /** The Analytics connection shown here. Sent with a new property, so the server refuses it if someone changed the connection meanwhile. */
  revision?: string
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

function sourceStates(sources: readonly GoogleSource[], connections: Connections | undefined, analytics: { connected: boolean; propertyId?: string | null; revision?: string } | undefined): GoogleSourceState[] {
  return sources.map(source => {
    const connection = connections?.find(item => item.connectionType === source)
    // Analytics may also be connected with a service account, which has no Google sign-in.
    const property = source === 'ga4' ? (analytics?.connected ? analytics.propertyId : null) : connection?.propertyId
    return { source, signedIn: connection !== undefined, property: property ?? null, revision: source === 'ga4' ? analytics?.revision : undefined }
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
  // The cache keeps an earlier answer when a later read fails. A refusal ends that answer too.
  const missing = [settings, connections, ...(withAnalytics ? [analytics] : [])]
    .filter(query => query.data === undefined || isAccessRefused(query.error))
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

export function latestGoogleSyncOptions(projectName: string, source: GoogleSource) {
  return latestSyncOptions(projectName, GOOGLE_SYNC_KINDS[source])
}
