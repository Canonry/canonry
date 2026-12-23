import crypto from 'node:crypto'
import { bingConnectionChanged, bingOAuthNotConfigured } from '@canonry/canonry-contracts'
import { BingAuthError, renewBingToken, type BingOAuthClient, type BingTokens } from './oauth.js'
import type { BingSite } from './types.js'

/** A person's sign-in to Bing, as the client uses it. Whoever keeps the tokens hands out one that works. */
export interface BingSignIn {
  /** Names the Bing account, so that sign-ins to one account share its throttle cooldown and its queue (`bingSignInAccountKey`). */
  readonly accountKey: string
  /** An access token to call Bing with. `refused` is one that Bing just turned down: never answer with it. */
  accessToken: (refused?: string) => Promise<string>
  /** The error to answer with once Bing accepts no token of this sign-in. It says who can sign in again. */
  ended: () => Error
}

/** What a Bing call is made with: a person's API key, or a sign-in. */
export type BingCredential = string | BingSignIn

/** The Bing account behind a credential, for anything kept per account. For an API key it is the key itself: digest it. */
export function bingAccountKey(credential: BingCredential): string {
  return typeof credential === 'string' ? credential : credential.accountKey
}

/** What a connection keeps for a sign-in. */
export interface BingGrant {
  /** Names this one sign-in. Signing in again makes a new ID, so a late renewal never touches the newer one. */
  grantId: string
  /** `bingSignInAccountKey` at the time of the sign-in. */
  accountKey: string
  accessToken: string
  refreshToken: string
  tokenExpiresAt: string
}

/**
 * Names the account that signed in. Bing sends no account name, but the code
 * it verifies an account's sites with is the same on every site of that
 * account. An account with no site has no code, so its sign-in stands alone.
 */
export function bingSignInAccountKey(sites: readonly BingSite[], grantId: string): string {
  const code = sites.find(site => site.AuthenticationCode)?.AuthenticationCode
  return code ? crypto.createHash('sha256').update(code).digest('hex') : grantId
}

/** Where a connection keeps its sign-in. */
export interface BingGrantStore {
  /** The sign-in the connection has now. Undefined once it was disconnected or got an API key. */
  read: () => BingGrant | undefined
  /** Save renewed tokens. Called only while the connection still has the sign-in they belong to. */
  save: (tokens: Pick<BingGrant, 'accessToken' | 'refreshToken' | 'tokenExpiresAt'>) => void
  /** The app this instance signs in with. */
  client: () => BingOAuthClient | undefined
  /** `BingSignIn.ended`, for the project that this credential is made for. */
  ended: () => Error
}

/** When the tokens Bing just sent stop working. */
export function bingTokenExpiry(tokens: BingTokens, now = Date.now()): string {
  return new Date(now + tokens.expiresInSeconds * 1000).toISOString()
}

/** Renew this long before a token ends, so that it does not end on its way to Bing. */
const RENEW_AHEAD_MS = 60_000

function tokenIsUsable(wasRefused: boolean, expiresAt: number, now: number): boolean {
  return !wasRefused && expiresAt - RENEW_AHEAD_MS > now
}

/** Renew one sign-in and save it. Null when the connection got another sign-in, or none, while Bing answered. */
async function renew(grant: BingGrant, store: BingGrantStore): Promise<string | null> {
  const client = store.client()
  if (!client) throw bingOAuthNotConfigured()
  const isCurrent = () => store.read()?.grantId === grant.grantId
  let tokens: BingTokens
  try {
    tokens = await renewBingToken(client, grant.refreshToken)
  } catch (error) {
    if (!isCurrent()) return null
    throw error
  }
  if (!isCurrent()) return null
  store.save({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken ?? grant.refreshToken,
    tokenExpiresAt: bingTokenExpiry(tokens),
  })
  return tokens.accessToken
}

/** Renewals in flight, by sign-in: calls made at the same time wait for one renewal. */
const renewals = new Map<string, Promise<string | null>>()

function renewOnce(grant: BingGrant, store: BingGrantStore): Promise<string | null> {
  const inFlight = renewals.get(grant.grantId)
  if (inFlight) return inFlight
  const renewal = renew(grant, store).finally(() => { renewals.delete(grant.grantId) })
  renewals.set(grant.grantId, renewal)
  return renewal
}

/** The sign-in a connection keeps in `store`, renewed when it is about to end or when Bing refuses it. */
export function bingSignIn(accountKey: string, store: BingGrantStore): BingSignIn {
  return {
    accountKey,
    ended: store.ended,
    accessToken: async (refused) => {
      const grant = store.read()
      if (!grant) throw bingConnectionChanged()
      if (tokenIsUsable(grant.accessToken === refused, Date.parse(grant.tokenExpiresAt), Date.now())) return grant.accessToken
      let renewed: string | null
      try {
        renewed = await renewOnce(grant, store)
      } catch (error) {
        // Said here, because projects that share the sign-in share one renewal and each needs its own answer.
        if (error instanceof BingAuthError && !error.isTemporary) throw store.ended()
        throw error
      }
      if (renewed !== null) return renewed
      const replacement = store.read()
      if (!replacement) throw bingConnectionChanged()
      return replacement.accessToken
    },
  }
}
