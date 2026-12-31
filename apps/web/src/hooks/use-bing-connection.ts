import { useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameBingStatusOptions, getApiV1SettingsOptions } from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../api.js'

/** What this project has connected at Bing, from saved state alone. Nothing here calls Bing. */
export function useBingConnection(projectName: string, enabled = true) {
  const active = enabled && projectName !== ''
  const settings = useQuery({ ...getApiV1SettingsOptions({ client: heyClient }), enabled: active })
  const status = useQuery({ ...getApiV1ProjectsByNameBingStatusOptions({ client: heyClient, path: { name: projectName } }), enabled: active })
  const missing = [settings, status].filter(query => query.data === undefined)
  return {
    loading: active && missing.some(query => !query.isError),
    failed: missing.some(query => query.isError),
    /** Whether this server's own OAuth client is saved, and whether one click works without it. */
    oauth: settings.data?.bing?.oauth,
    signedIn: status.data?.connected === true,
    authMethod: status.data?.authMethod ?? null,
    /** The site that syncs read. Null until one is selected. */
    siteUrl: status.data?.connected ? status.data.siteUrl : null,
    refresh: async () => {
      const [latest] = await Promise.all([status.refetch(), settings.refetch()])
      return latest.data
    },
  }
}
