export const UNEXPECTED_OAUTH_URL_MESSAGE = 'Unexpected OAuth redirect URL. Please try again.'

/**
 * Opens a sign-in page in a popup and waits for it to end.
 *
 * Returns once the popup is open (`'popup'`) or the page is navigating there
 * because the browser blocked it (`'redirect'`). `onFinished` runs once: `true`
 * when the callback page posts the message that `isComplete` accepts, `false`
 * when the popup closes without it. The caller checks `authUrl` first.
 */
export function openOAuthPopup(
  authUrl: string,
  redirectUri: string | undefined,
  onFinished: (completed: boolean) => void,
  isComplete: (message: Record<string, unknown>) => boolean,
): 'popup' | 'redirect' {
  const popup = window.open(authUrl, '_blank', 'width=600,height=700')
  if (!popup) {
    window.location.assign(authUrl)
    return 'redirect'
  }

  const callbackOrigin = redirectUri ? new URL(redirectUri).origin : window.location.origin
  let finished = false
  const finish = (completed: boolean) => {
    if (finished) return
    finished = true
    window.clearInterval(timer)
    window.removeEventListener('message', handleMessage)
    onFinished(completed)
  }
  function handleMessage(event: MessageEvent) {
    if (event.source !== popup || event.origin !== callbackOrigin) return
    if (event.data && typeof event.data === 'object' && isComplete(event.data as Record<string, unknown>)) finish(true)
  }
  window.addEventListener('message', handleMessage)
  const timer = window.setInterval(() => {
    if (popup.closed) finish(false)
  }, 1000)
  return 'popup'
}
