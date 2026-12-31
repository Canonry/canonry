import { CANONRY_GOOGLE_SIGN_IN_SERVICE, isLoopbackHttpUrl } from '@canonry/canonry-contracts'
import { googleConnect } from '../api.js'
import { openOAuthPopup, UNEXPECTED_OAUTH_URL_MESSAGE } from './oauth-popup.js'

export { UNEXPECTED_OAUTH_URL_MESSAGE }

/** The message the OAuth callback page posts to its opener (`googleOAuthSuccessHtml`). */
export const GOOGLE_OAUTH_COMPLETE_MESSAGE = 'canonry:google-oauth-complete'

export type GoogleOAuthConnectionType = 'gsc' | 'gbp' | 'ga4'

/** Google itself, or the service that signs in with Canonry's own Google app. On this computer, that service is under test. */
function isSignInUrl(url: string): boolean {
  return url.startsWith('https://accounts.google.com/')
    || url.startsWith(`${CANONRY_GOOGLE_SIGN_IN_SERVICE}/google/start?`)
    || isLoopbackHttpUrl(url)
}

/**
 * Starts the shared Google OAuth flow for one connection type in a popup.
 *
 * Resolves once the popup is open (`'popup'`) or the page is navigating to
 * Google because the browser blocked it (`'redirect'`). `onFinished` runs once:
 * `true` when the callback page reports this connection type, `false` when the
 * popup closes without that message. Rejects when the flow cannot start.
 */
export async function startGoogleOAuthPopup(
  projectName: string,
  type: GoogleOAuthConnectionType,
  onFinished: (completed: boolean) => void,
): Promise<'popup' | 'redirect'> {
  const { authUrl, redirectUri } = await googleConnect(projectName, type)
  if (!isSignInUrl(authUrl)) throw new Error(UNEXPECTED_OAUTH_URL_MESSAGE)

  return openOAuthPopup(authUrl, redirectUri, onFinished, message =>
    message.type === GOOGLE_OAUTH_COMPLETE_MESSAGE && message.connectionType === type)
}
