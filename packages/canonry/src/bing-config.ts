import { BingApps, bingSignInEnded, bingSignInNotSaved, describeError, type BingApp } from '@canonry/canonry-contracts'
import { reconnectProject, type BingProject } from '@canonry/canonry-api-routes'
import type { DatabaseClient } from '@canonry/canonry-db'
import { bingSignIn, type BingClient, type BingCredential, type BingOAuthClient } from '@canonry/canonry-integration-bing'
import type { BingConnectionConfigEntry, CanonryConfig } from './config.js'
import { googleSignInService } from './google-sign-in-service.js'
import { createLogger } from './logger.js'
import { isLoopbackBindHost } from './serve-endpoint.js'

const log = createLogger('BingConfig')

/** A domain's Bing connection. The first entry wins, for the routes, the jobs and the refresh queue alike. */
export function getBingConnection(config: CanonryConfig, domain: string): BingConnectionConfigEntry | undefined {
  return config.bing?.connections?.find(connection => connection.domain === domain)
}

/** The app people sign in to Bing through. Undefined until both halves are saved. */
export function getBingOAuthClient(config: CanonryConfig): BingOAuthClient | undefined {
  const { clientId, clientSecret } = config.bing ?? {}
  return clientId && clientSecret ? { clientId, clientSecret } : undefined
}

/** The client of one Bing app: the instance's own, or Canonry's through the same sign-in service as Google's. */
export function getBingClient(config: CanonryConfig, app: BingApp): BingClient | undefined {
  if (app === BingApps.own) return getBingOAuthClient(config)
  const signInService = googleSignInService()
  return signInService ? { signInService } : undefined
}

/** Where the sign-in service sends people back to. Unlike Bing itself, it accepts `localhost`. */
export function bingOneClickRedirectUri(publicUrl: string | undefined): string | undefined {
  if (!publicUrl || !URL.canParse(publicUrl)) return undefined
  return `${publicUrl.replace(/\/$/, '')}/api/v1/bing/callback`
}

/**
 * This machine's name in the address that Bing sends people back to. Bing
 * refuses `localhost` and loopback addresses, and browsers resolve any name
 * below `.localhost` to this machine (Safari only from macOS 26).
 */
export const BING_LOCAL_HOST = 'canonry.localhost'

/** Where Bing sends people back to, on an instance that people open at `publicUrl`. Undefined when that is no usable address. */
export function bingRedirectUri(publicUrl: string | undefined): string | undefined {
  if (!publicUrl || !URL.canParse(publicUrl)) return undefined
  const url = new URL(publicUrl)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return undefined
  if (isLoopbackBindHost(url.hostname)) url.hostname = BING_LOCAL_HOST
  url.pathname = `${url.pathname.replace(/\/$/, '')}/api/v1/bing/callback`
  return url.href
}

/**
 * The Bing account a domain's calls count against: its API key, or the account
 * that signed in, which several sign-ins can share. A sign-in whose account has
 * no site stands alone (`bingSignInAccountKey`). Digest it before use.
 */
export function bingAccountFor(config: CanonryConfig, domain: string): string | undefined {
  const connection = getBingConnection(config, domain)
  return connection?.apiKey || connection?.oauth?.accountKey || undefined
}

/**
 * What a project's Bing calls are made with: its domain's API key, or its
 * domain's sign-in, which renews itself and saves the new tokens through
 * `save` (`saveConnections` in `server.ts`). Undefined when the domain has no
 * connection or nothing usable in it.
 */
export function bingCredentialFor(
  db: DatabaseClient,
  config: CanonryConfig,
  project: BingProject,
  save: (change: (draft: CanonryConfig) => unknown) => unknown,
): BingCredential | undefined {
  const domain = project.canonicalDomain
  const connection = getBingConnection(config, domain)
  if (connection?.apiKey) return connection.apiKey
  const grant = connection?.oauth
  if (!grant?.grantId || !grant.accountKey || !grant.refreshToken) return undefined
  return bingSignIn(grant.accountKey, {
    read: () => getBingConnection(config, domain)?.oauth,
    save: tokens => {
      try {
        // `updatedAt` stays: a renewal is not a new connection, and a queued
        // refresh that saw it move would skip its work (`refresh-revision.ts`).
        save(draft => Object.assign(getBingConnection(draft, domain)!.oauth!, tokens))
      } catch (error) {
        // An AppError, because the Bing client takes any other error for a
        // network failure and would renew again and again.
        log.error('sign-in.save-failed', { domain, error: describeError(error) })
        throw bingSignInNotSaved()
      }
    },
    client: app => getBingClient(config, app),
    ended: () => bingSignInEnded(reconnectProject(db, project, getBingConnection(config, domain))),
  })
}
