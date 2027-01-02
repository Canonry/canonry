import crypto from 'node:crypto'
import { BingApps, bingConnectionChanged, bingOAuthNotConfigured, builtInBingSignInOff, type BingApp } from '@canonry/canonry-contracts'
import { BingAuthError, renewBingToken, type BingClient, type BingTokens } from './oauth.js'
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
  /** The app that asked for these tokens; Bing renews them for no other. Absent on older sign-ins, which used the instance's own. */
  app?: BingApp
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
  save: (tokens: Pick<BingGrant, 'accessToken' | 'tokenExpiresAt'>) => void
  /** The client of the app that a sign-in used. Undefined when this instance no longer has it. */
  client: (app: BingApp) => BingClient | undefined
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
  const app = grant.app ?? BingApps.own
  const client = store.client(app)
  if (!client) throw app === BingApps.canonry ? builtInBingSignInOff() : bingOAuthNotConfigured()
  const isCurrent = () => store.read()?.grantId === grant.grantId
  let tokens: BingTokens
  try {
    tokens = await renewBingToken(client, grant.refreshToken)
  } catch (error) {
    if (!isCurrent()) return null
    throw error
  }
  if (!isCurrent()) return null
  // A refresh token that comes with a renewal is not saved. Bing documents the
  // first one as valid until the person revokes it, and developers report that
  // it refuses the later ones, which ended their sign-ins within hours:
  // https://learn.microsoft.com/en-us/answers/questions/5583571
  store.save({
    accessToken: tokens.accessToken,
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
