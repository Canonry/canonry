import { GoogleApps, googleAppOfConnection, isTransientNetworkError, operationInProgress, withRetry, type GoogleApp } from '@canonry/canonry-contracts'
import { GOOGLE_AUTH_URL, GOOGLE_TOKEN_URL, GOOGLE_REQUEST_TIMEOUT_MS } from './constants.js'
import type { GoogleTokenResponse } from './types.js'
import { GoogleAuthError } from './types.js'

/**
 * Who asks Google: an app with its own ID and secret, or Canonry's sign-in
 * service, which adds the ID and secret of Canonry's app and passes the answer on.
 */
export type GoogleClient = { clientId: string; clientSecret: string } | { signInService: string }

/**
 * The client of the app that a connection signed in with, or that a new sign-in could use. Null when this server
 * has none: a built-in connection cannot borrow the saved app, because Google would refuse its tokens.
 */
export function googleClientOfConnection(
  connection: { googleApp?: GoogleApp } | undefined,
  saved: { clientId?: string; clientSecret?: string } | undefined,
  signInService: string | undefined,
): GoogleClient | null {
  const own = saved?.clientId && saved.clientSecret ? { clientId: saved.clientId, clientSecret: saved.clientSecret } : null
  if (googleAppOfConnection(connection !== undefined, connection?.googleApp, own !== null) === GoogleApps.own) return own
  return signInService ? { signInService } : null
}

function tokenRequest(client: GoogleClient): { url: string; credentials: Record<string, string>; secrets: string[] } {
  if ('signInService' in client) return { url: googleTokenUrl(client), credentials: {}, secrets: [] }
  validateClientId(client.clientId)
  validateClientSecret(client.clientSecret)
  return {
    url: GOOGLE_TOKEN_URL,
    credentials: { client_id: client.clientId, client_secret: client.clientSecret },
    secrets: [client.clientId, client.clientSecret],
  }
}

/** The address that answers a token request, to name in an error. */
export function googleTokenUrl(client: GoogleClient): string {
  return 'signInService' in client ? `${client.signInService}/google/token` : GOOGLE_TOKEN_URL
}

/** Where a sign-in through Canonry's service starts. The challenge proves later that the same server asks for the tokens. */
export function getSignInServiceUrl(signInService: string, source: string, returnTo: string, state: string, codeChallenge: string): string {
  return `${signInService}/google/start?${new URLSearchParams({
    source, return_to: returnTo, state, code_challenge: codeChallenge, code_challenge_method: 'S256',
  }).toString()}`
}

function redact(text: string, secrets: string[]): string {
  return secrets.reduce((result, secret) => result.replaceAll(secret, '***'), text)
}

function validateClientId(clientId: string): void {
  if (!clientId || typeof clientId !== 'string' || clientId.trim().length === 0) {
    throw new GoogleAuthError('Client ID is required and must be a non-empty string')
  }
}

function validateClientSecret(clientSecret: string): void {
  if (!clientSecret || typeof clientSecret !== 'string' || clientSecret.trim().length === 0) {
    throw new GoogleAuthError('Client secret is required and must be a non-empty string')
  }
}

function validateRedirectUri(redirectUri: string): void {
  if (!redirectUri || typeof redirectUri !== 'string' || redirectUri.trim().length === 0) {
    throw new GoogleAuthError('Redirect URI is required and must be a non-empty string')
  }
  try {
    const url = new URL(redirectUri)
    if (!url.protocol.startsWith('http')) {
      throw new GoogleAuthError('Redirect URI must be an HTTP or HTTPS URL')
    }
  } catch {
    throw new GoogleAuthError('Redirect URI must be a valid URL')
  }
}

function validateCode(code: string): void {
  if (!code || typeof code !== 'string' || code.trim().length === 0) {
    throw new GoogleAuthError('Authorization code is required and must be a non-empty string')
  }
}

function validateScopes(scopes: string[]): void {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new GoogleAuthError('At least one scope is required')
  }
  for (const scope of scopes) {
    if (!scope || typeof scope !== 'string' || scope.trim().length === 0) {
      throw new GoogleAuthError('Scope must be a non-empty string')
    }
  }
}

function validateRefreshToken(refreshToken: string): void {
  if (!refreshToken || typeof refreshToken !== 'string' || refreshToken.trim().length === 0) {
    throw new GoogleAuthError('Refresh token is required and must be a non-empty string')
  }
}

export function getAuthUrl(
  clientId: string,
  redirectUri: string,
  scopes: string[],
  state?: string,
  codeChallenge?: string,
): string {
  validateClientId(clientId)
  validateRedirectUri(redirectUri)
  validateScopes(scopes)
  if (state && (typeof state !== 'string' || state.trim().length === 0)) {
    throw new GoogleAuthError('State must be a non-empty string if provided')
  }
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
  })
  if (state) params.set('state', state)
  if (codeChallenge) {
    params.set('code_challenge', codeChallenge)
    params.set('code_challenge_method', 'S256')
  }
  return `${GOOGLE_AUTH_URL}?${params.toString()}`
}

export async function exchangeCode(
  client: GoogleClient,
  code: string,
  redirectUri: string,
  codeVerifier?: string,
): Promise<GoogleTokenResponse> {
  const request = tokenRequest(client)
  validateCode(code)
  validateRedirectUri(redirectUri)
  const res = await fetch(request.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      ...request.credentials,
      code,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
      ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
    }),
    signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
  })

  if (res.status === 429) {
    throw new GoogleAuthError('Google OAuth rate limit exceeded', 429)
  }

  if (!res.ok) {
    const body = await res.text()
    // Sanitize: Google OAuth errors may include client_secret or redirect_uri details
    let detail = ''
    try {
      const parsed = JSON.parse(body) as { error?: string; error_description?: string }
      if (parsed.error) detail = parsed.error
      if (parsed.error_description) {
        // Redact any values from error_description that might look like secrets
        const sanitized = redact(parsed.error_description, [...request.secrets, code])
        detail += detail ? `: ${sanitized}` : sanitized
      }
    } catch {
      const truncated = body.length <= 120 ? body : `${body.slice(0, 120)}...`
      detail = redact(truncated, [...request.secrets, code])
    }
    throw new GoogleAuthError(`Token exchange failed (${res.status}): ${detail}`)
  }

  return (await res.json()) as GoogleTokenResponse
}

/**
 * One retry when the refresh request could not reach Google (a DNS lookup the
 * resolver could not answer, a refused or reset connection). A refresh is safe
 * to repeat, and these failures usually clear within a second; the wait has a
 * floor so the retry does not land in the same blip. HTTP errors are never
 * retried here.
 */
const TOKEN_REFRESH_RETRY = {
  maxRetries: 1,
  isRetryable: isTransientNetworkError,
  computeDelayMs: (_attempt: number, _err: unknown, jitteredMs: number) => 500 + jitteredMs,
}

export interface RefreshAccessTokenOptions {
  /**
   * Runs before each attempt, a retry included. A job passes its run check: a
   * throw ends the refresh with that error, so no retry goes out after a cancel.
   */
  beforeRequest?: () => void
}

export async function refreshAccessToken(
  client: GoogleClient,
  currentRefreshToken: string,
  options: RefreshAccessTokenOptions = {},
): Promise<GoogleTokenResponse> {
  const request = tokenRequest(client)
  validateRefreshToken(currentRefreshToken)
  const res = await withRetry(() => {
    options.beforeRequest?.()
    return fetch(request.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        ...request.credentials,
        refresh_token: currentRefreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
    })
  }, TOKEN_REFRESH_RETRY)

  if (res.status === 429) {
    throw new GoogleAuthError('Google OAuth rate limit exceeded', 429)
  }

  if (!res.ok) {
    const body = await res.text()
    // Sanitize: avoid leaking sensitive details from raw OAuth error responses
    let detail = ''
    let refreshError: string | undefined
    try {
      const parsed = JSON.parse(body) as { error?: string; error_description?: string }
      refreshError = parsed.error
      if (parsed.error) detail = parsed.error
      if (parsed.error_description) {
        // Redact any values from error_description that might look like secrets
        const sanitized = redact(parsed.error_description, [...request.secrets, currentRefreshToken])
        detail += detail ? `: ${sanitized}` : sanitized
      }
    } catch {
      const truncated = body.length <= 120 ? body : `${body.slice(0, 120)}...`
      detail = redact(truncated, [...request.secrets, currentRefreshToken])
    }
    throw new GoogleAuthError(`Token refresh failed (${res.status}): ${detail}`, undefined, refreshError)
  }

  return (await res.json()) as GoogleTokenResponse
}

interface GoogleGrant {
  grantId?: string
  createdAt: string
  createdByProjectId?: string | null
  refreshToken?: string | null
  accessToken?: string
  tokenExpiresAt?: string | null
  propertyId?: string | null
}

/** Compare the pre-request snapshot with the live grant and write synchronously.
 * OAuth may omit refresh_token on re-consent. Only a new authorization rotates
 * grantId. A sibling refresh of the same grant can safely supply its token. */
export function commitGoogleTokenRefresh(
  before: GoogleGrant,
  current: GoogleGrant | undefined,
  tokens: GoogleTokenResponse,
  save: (patch: { accessToken: string; tokenExpiresAt: string; updatedAt: string }) => GoogleGrant | undefined,
): { accessToken: string; propertyId: string | null } {
  const changed = () => operationInProgress('The Google connection changed while refreshing authorization. Retry the request.')
  if (!current || current.grantId !== before.grantId || current.refreshToken !== before.refreshToken
    || current.createdAt !== before.createdAt || (current.createdByProjectId ?? null) !== (before.createdByProjectId ?? null)
    || (current.propertyId ?? null) !== (before.propertyId ?? null)) throw changed()

  if (current.accessToken !== before.accessToken || current.tokenExpiresAt !== before.tokenExpiresAt) {
    if (!current.accessToken || !(Date.parse(current.tokenExpiresAt ?? '') > Date.now())) throw changed()
    return { accessToken: current.accessToken, propertyId: current.propertyId ?? null }
  }
  const saved = save({
    accessToken: tokens.access_token,
    tokenExpiresAt: new Date(Date.now() + tokens.expires_in * 1000).toISOString(),
    updatedAt: new Date().toISOString(),
  })
  if (!saved) throw changed()
  return { accessToken: tokens.access_token, propertyId: saved.propertyId ?? null }
}
