import { SeoFundingModes, type SeoInstallConfig } from '@canonry/canonry-config'
import { SeoProviders, parseBasicCredential, type SeoProvider } from '@canonry/canonry-contracts'
import type { CanonryConfig, ProviderConfigEntry } from './config.js'

/**
 * One vendor account serves both SEO data and AI answers. It can be saved in
 * either place: `providers.<vendor>.apiKey`, or on the SEO connection itself.
 * A value saved where it is used always wins, and nothing here is written back.
 */

type SeoConnection = SeoInstallConfig['connections'][string]
type AccountConfig = Pick<CanonryConfig, 'providers' | 'seo'>

/** An SEO connection with its credentials in place, whichever part of the config supplied them. */
export type FundedSeoConnection =
  | { provider: typeof SeoProviders.dataforseo; label: string; login: string; password: string }
  | { provider: typeof SeoProviders.cloro; label: string; apiKey: string; creditMicros: number }

/** Whether AI answers may run on an SEO connection's account: only where its `aiAnswers` says so. A hosted install funds SEO data for its customers, so its account is never lent. */
function lendsSeoAccount(ownKey: boolean, allowed: boolean, seoEnabled: boolean, connectionEnabled: boolean, selfHosted: boolean): boolean {
  return !ownKey && allowed && seoEnabled && connectionEnabled && selfHosted
}

function savedKey(config: AccountConfig, provider: SeoProvider): string | null {
  // A provider key left empty in YAML parses as null.
  return config.providers?.[provider]?.apiKey?.trim() || null
}

/** The connection with its own credentials, else the ones saved for AI answers, else null when neither place has them. */
export function fundedSeoConnection(connection: SeoConnection, config: AccountConfig): FundedSeoConnection | null {
  const { label } = connection
  switch (connection.provider) {
    case SeoProviders.dataforseo: {
      const own = connection.login && connection.password ? { login: connection.login, password: connection.password } : null
      const account = own ?? parseBasicCredential(savedKey(config, connection.provider))
      return account && { provider: connection.provider, label, ...account }
    }
    case SeoProviders.cloro: {
      const apiKey = connection.apiKey ?? savedKey(config, connection.provider)
      return apiKey ? { provider: connection.provider, label, apiKey, creditMicros: connection.creditMicros } : null
    }
  }
}

function ownSeoKey(connection: SeoConnection): string | null {
  switch (connection.provider) {
    case SeoProviders.dataforseo: {
      if (!connection.login || !connection.password) return null
      const value = `${connection.login}:${connection.password}`
      // A login that holds a colon cannot be sent as `login:password`, so it is not lent.
      return parseBasicCredential(value)?.login === connection.login ? value : null
    }
    case SeoProviders.cloro: return connection.apiKey ?? null
  }
}

/** The SEO connection whose account an AI answer provider runs on when it has no key of its own. */
export function borrowedSeoAccount(name: string, config: AccountConfig): { label: string; apiKey: string } | null {
  const ownKey = Boolean(config.providers?.[name]?.apiKey)
  for (const connection of Object.values(config.seo?.connections ?? {})) {
    if (connection.provider !== name) continue
    if (!lendsSeoAccount(ownKey, connection.aiAnswers === true, config.seo?.enabled === true, connection.enabled, config.seo?.fundingMode === SeoFundingModes['self-hosted'])) continue
    const apiKey = ownSeoKey(connection)
    if (apiKey) return { label: connection.label, apiKey }
  }
  return null
}

/** The provider's saved settings, with a borrowed SEO account filled in when it has no key of its own. */
export function providerEntryWithAccount(name: string, config: AccountConfig): ProviderConfigEntry | undefined {
  const entry = config.providers?.[name]
  const borrowed = borrowedSeoAccount(name, config)
  return borrowed ? { ...entry, apiKey: borrowed.apiKey } : entry
}

/** Whether an enabled SEO connection runs on the key saved for this provider. */
export function suppliesSeoAccount(name: string, config: AccountConfig): boolean {
  return config.seo?.enabled === true && Object.values(config.seo.connections)
    .some(connection => connection.provider === name && connection.enabled
      && (connection.provider === SeoProviders.dataforseo ? connection.login : connection.apiKey) === undefined)
}
