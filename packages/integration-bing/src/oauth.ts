import { bingOAuthClientRefused, describeFetchError, escapeRegExp, isRetryableHttpError } from '@canonry/canonry-contracts'
import { BING_OAUTH_AUTHORIZE_URL, BING_OAUTH_SCOPE, BING_OAUTH_TOKEN_URL, BING_REQUEST_TIMEOUT_MS } from './constants.js'
import { bingClientLog } from './log.js'

/** The app an operator registers in Bing Webmaster Tools (Settings, API Access, OAuth Client). */
export interface BingOAuthClient {
  clientId: string
  clientSecret: string
}

/** Who asks Bing for tokens: an operator's own app, or Canonry's sign-in service, which adds the ID and secret of Canonry's app. */
export type BingClient = BingOAuthClient | { signInService: string }

export interface BingTokens {
  accessToken: string
  expiresInSeconds: number
  /** The one sent with the first tokens is kept for good, whatever a renewal sends (`renew` in `sign-in.ts`). */
  refreshToken?: string
}

/** Bing gave no tokens: it could not answer now, or it refused the code or the sign-in that was sent. */
export class BingAuthError extends Error {
  constructor(
    message: string,
    /** Null when Bing could not be reached. */
    public readonly status: number | null,
    /** Whether the same request can work later. If not, only a new sign-in helps. */
    public readonly isTemporary: boolean,
    /** How long Bing asked to be left alone, read by `retryAfterDelayMs`. */
    public readonly retryAfter: string | null = null,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'BingAuthError'
  }
}

/** Where a sign-in through Canonry's service starts. The challenge proves later that the same server asks for the tokens. */
export function bingSignInServiceUrl(signInService: string, returnTo: string, state: string, codeChallenge: string): string {
  return `${signInService}/bing/start?${new URLSearchParams({
    return_to: returnTo, state, code_challenge: codeChallenge, code_challenge_method: 'S256',
  }).toString()}`
}

export function bingAuthorizeUrl(clientId: string, redirectUri: string, state: string, scope = BING_OAUTH_SCOPE): string {
  const url = new URL(BING_OAUTH_AUTHORIZE_URL)
  url.search = new URLSearchParams({
    response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope, state,
  }).toString()
  return url.toString()
}

/** What Bing documents. */
const DEFAULT_TOKEN_SECONDS = 3_599
const MAX_TOKEN_SECONDS = 86_400

/** How long a token lasts. A missing or odd value must not read as one that never ends, nor make a date that does not exist. */
function tokenLifetimeSeconds(seconds: number): number {
  return seconds > 0 && seconds <= MAX_TOKEN_SECONDS ? seconds : DEFAULT_TOKEN_SECONDS
}

function jsonObject(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>
  } catch {
    // An HTML error page, say. The status still tells the caller what happened.
  }
  return {}
}

/**
 * What a refused token request is about: Bing itself, which passes, this
 * instance's own client, or the code or refresh token that was sent. The last
 * is the answer for any refusal without a better one, so that a person is told
 * to sign in again and not to wait for something that never changes.
 */
function tokenRefusal(passes: boolean, status: number, code: string | null): 'bing' | 'client' | 'grant' {
  if (code === 'invalid_client' || code === 'unauthorized_client') return 'client'
  if (passes || code === 'temporarily_unavailable' || code === 'server_error') return 'bing'
  return code === null && status === 401 ? 'client' : 'grant'
}

async function requestTokens(client: BingClient, grant: Record<string, string>): Promise<BingTokens> {
  const viaService = 'signInService' in client
  const tokenUrl = viaService ? `${client.signInService}/bing/token` : BING_OAUTH_TOKEN_URL
  const credentials: Record<string, string> = viaService ? {} : { client_id: client.clientId, client_secret: client.clientSecret }
  let res: Response
  let text: string
  try {
    res = await fetch(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ ...credentials, ...grant }),
      signal: AbortSignal.timeout(BING_REQUEST_TIMEOUT_MS),
    })
    text = await res.text()
  } catch (error) {
    throw new BingAuthError(describeFetchError(error, tokenUrl), null, true, null, { cause: error })
  }

  const body = jsonObject(text)
  if (!res.ok) {
    const code = typeof body.error === 'string' && body.error ? body.error : null
    // `Message` is where the rest of Bing's API puts its words, a throttle among them.
    let detail = [code, body.error_description, body.Message].filter(part => typeof part === 'string' && part).join(': ')
    for (const secret of [credentials.client_secret, grant.code, grant.refresh_token, grant.code_verifier]) {
      if (secret) detail = detail.replace(new RegExp(escapeRegExp(secret), 'g'), '***')
    }
    const message = `Bing refused the sign-in request (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`
    const retryAfter = res.headers.get('retry-after')
    const refusal = tokenRefusal(
      isRetryableHttpError(Object.assign(new Error(message), { status: res.status, retryAfter })), res.status, code,
    )
    bingClientLog('error', 'http.token-refused', { httpStatus: res.status, error: detail.slice(0, 200), refusal })
    if (refusal === 'client') throw bingOAuthClientRefused()
    throw new BingAuthError(message, res.status, refusal === 'bing', retryAfter)
  }
  if (typeof body.access_token !== 'string' || !body.access_token) {
    throw new BingAuthError('Bing answered the sign-in request without an access token', 502, true)
  }
  return {
    accessToken: body.access_token,
    expiresInSeconds: tokenLifetimeSeconds(Number(body.expires_in)),
    ...(typeof body.refresh_token === 'string' && body.refresh_token ? { refreshToken: body.refresh_token } : {}),
  }
}

/** Trade the code Bing sent back for tokens. Never retried: a code works once. */
export async function exchangeBingCode(
  client: BingClient, code: string, redirectUri: string, codeVerifier?: string,
): Promise<BingTokens & { refreshToken: string }> {
  const { refreshToken, ...tokens } = await requestTokens(client, {
    grant_type: 'authorization_code', code, redirect_uri: redirectUri,
    // Only the sign-in service knows PKCE. Bing does not.
    ...(codeVerifier && 'signInService' in client ? { code_verifier: codeVerifier } : {}),
  })
  if (!refreshToken) throw new BingAuthError('Bing answered the sign-in request without a refresh token', 502, true)
  return { ...tokens, refreshToken }
}

/** A new access token. Asks once: `bingFetch` repeats a renewal that failed, with the call that needed it. */
export async function renewBingToken(client: BingClient, refreshToken: string): Promise<BingTokens> {
  return requestTokens(client, { grant_type: 'refresh_token', refresh_token: refreshToken })
}
