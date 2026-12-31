import { BING_OAUTH_COMPLETE_MESSAGE, CANONRY_GOOGLE_SIGN_IN_SERVICE, isLoopbackHttpUrl } from '@canonry/canonry-contracts'
import { bingSignIn } from '../api.js'
import { openOAuthPopup, UNEXPECTED_OAUTH_URL_MESSAGE } from './oauth-popup.js'

/** Bing itself, or the service that signs in with Canonry's own Bing app. On this computer, that service is under test. */
function isSignInUrl(url: string): boolean {
  return url.startsWith('https://www.bing.com/webmasters/oauth/authorize?')
    || url.startsWith(`${CANONRY_GOOGLE_SIGN_IN_SERVICE}/bing/start?`)
    || isLoopbackHttpUrl(url)
}

/** Starts a sign-in to Bing Webmaster Tools in a popup. `onFinished` says whether its last page reported success. */
export async function startBingOAuthPopup(projectName: string, onFinished: (completed: boolean) => void): Promise<'popup' | 'redirect'> {
  const { authUrl, redirectUri } = await bingSignIn(projectName)
  if (!isSignInUrl(authUrl)) throw new Error(UNEXPECTED_OAUTH_URL_MESSAGE)
  return openOAuthPopup(authUrl, redirectUri, onFinished, message => message.type === BING_OAUTH_COMPLETE_MESSAGE)
}
