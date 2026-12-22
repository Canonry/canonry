import {
  describeError,
  googleApiDisabledRepair,
  googleAppRefusedRepair,
  googleRepairText,
  googleSignInEndedRepair,
  readGoogleApiDisabled,
  type GoogleApiDisabled,
  type GoogleRepair,
  type GoogleSignIn,
} from '@canonry/canonry-contracts'
import { GoogleApiError, GoogleAuthError } from './types.js'

/** What a failed token refresh needs: a new sign-in, a working Google app, or only time. */
export type GoogleRefreshFailure = 'sign-in-ended' | 'app-refused' | 'rate-limited' | 'unavailable'

/**
 * Sort a failed token refresh by its repair, from the status and the `error`
 * code Google answered with. `invalid_grant` means that the person removed the
 * access, or that the Google app is in testing mode, where a sign-in ends
 * after seven days. Any other 4xx refuses the app itself, such as a wrong
 * client secret.
 */
export function googleRefreshFailure(status: number | null, refreshError: string | null): GoogleRefreshFailure {
  if (status === 429) return 'rate-limited'
  if (refreshError === 'invalid_grant') return 'sign-in-ended'
  return status !== null && status >= 400 && status < 500 ? 'app-refused' : 'unavailable'
}

/**
 * Recover the upstream HTTP status from a GoogleAuthError thrown by
 * refreshAccessToken / exchangeCode. Those set `.statusCode` only for the 429
 * rate-limit case; every other failure embeds the status in the message
 * ("Token refresh failed (400): …"). We deliberately do NOT widen `.statusCode`
 * at the throw site: the global error handler (`errorResponseFor` in
 * api-routes) forwards a non-AppError's `.statusCode` as the HTTP response
 * (only a rate limit becomes a 502), so populating it would flip the unwrapped
 * Business Profile endpoints from a 500 to a raw upstream 4xx, and a leaked
 * 401 would force a dashboard logout. Reading it back out here keeps the
 * status confined to the routes that map it.
 */
export function googleAuthErrorStatus(err: GoogleAuthError): number | null {
  if (err.statusCode != null) return err.statusCode
  const match = err.message.match(/failed \((\d{3})\)/)
  return match ? Number(match[1]) : null
}

/**
 * The repair for a refused token refresh that trying again cannot fix: the
 * sign-in ended, or Google refuses the Google app. Null for a rate limit, an
 * outage and every other error. `reconnectFrom` is described at
 * `googleReconnectSteps`.
 */
export function googleRefreshRepair(err: unknown, signIn: GoogleSignIn, reconnectFrom?: string | null): GoogleRepair | null {
  // A code exchange throws the same class, and its refusal is about the link.
  if (!(err instanceof GoogleAuthError) || !err.message.startsWith('Token refresh failed')) return null
  const failure = googleRefreshFailure(googleAuthErrorStatus(err), err.refreshError ?? null)
  if (failure === 'sign-in-ended') return googleSignInEndedRepair(signIn, reconnectFrom)
  return failure === 'app-refused' ? googleAppRefusedRepair(signIn, reconnectFrom, err.refreshError) : null
}

/** The API that is off, read from a refused Search Console or Indexing API call; null for any other failure. */
export function disabledSearchConsoleApi(err: unknown): GoogleApiDisabled | null {
  return err instanceof GoogleApiError && err.status === 403 ? readGoogleApiDisabled(err.message, err.api) : null
}

/**
 * Why a Google call failed, for a place that stores or lists the cause as
 * text: the API that is off or the refused sign-in with its repair, else the
 * error as it is. A GA4 client error already names an API that is off.
 */
export function describeGoogleFailure(err: unknown, signIn: GoogleSignIn, reconnectFrom?: string | null): string {
  const disabled = disabledSearchConsoleApi(err)
  const repair = disabled ? googleApiDisabledRepair(disabled) : googleRefreshRepair(err, signIn, reconnectFrom)
  return repair ? googleRepairText(repair) : describeError(err)
}
