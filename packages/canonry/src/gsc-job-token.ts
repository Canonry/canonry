import { commitGoogleTokenRefresh, refreshAccessToken } from '@canonry/canonry-integration-google'
import { saveConfigPatch, type CanonryConfig, type GoogleConnectionConfigEntry } from './config.js'
import { getGoogleConnection, patchGoogleConnection } from './google-config.js'

/** Scheduled syncs and inspections share the live server's Google config. */
export async function gscJobAccessToken(
  opts: { config: CanonryConfig; saveConfigPatch?: (patch: Partial<CanonryConfig>) => void },
  connection: GoogleConnectionConfigEntry, clientId: string, clientSecret: string, assertRunning?: () => void,
): Promise<string> {
  const expiresAt = Date.parse(connection.tokenExpiresAt ?? '')
  if (connection.accessToken && expiresAt > Date.now() + 5 * 60 * 1000) return connection.accessToken

  const before = { ...connection }
  // The run is checked before each attempt, so no retry goes out after a
  // cancel, and again once the refresh answers.
  const tokens = await refreshAccessToken(clientId, clientSecret, before.refreshToken!, { beforeRequest: assertRunning })
  assertRunning?.()
  const { config } = opts
  const current = getGoogleConnection(config, before.domain, 'gsc')
  return commitGoogleTokenRefresh(before, current, tokens, patch => {
    const draft = { ...config, google: structuredClone(config.google) }
    const updated = patchGoogleConnection(draft, before.domain, 'gsc', patch)
    if (updated) {
      const persist = opts.saveConfigPatch ?? saveConfigPatch
      persist({ google: draft.google })
      config.google = draft.google
    }
    return updated
  }).accessToken
}
