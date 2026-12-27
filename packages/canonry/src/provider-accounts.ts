import { SeoFundingModes } from '@canonry/canonry-config'
import type { SeoAdapter, SeoProvider } from '@canonry/canonry-contracts'
import type { CanonryConfig, ProviderConfigEntry } from './config.js'
import { seoVendorOf, type SeoConnection } from './seo-vendors.js'

/**
 * One vendor account serves both SEO data and AI answers. It can be saved in
 * either place: `providers.<vendor>.apiKey`, or on the SEO connection itself.
 * A value saved where it is used always wins, and nothing here is written back.
 */

type AccountConfig = Pick<CanonryConfig, 'providers' | 'seo'>

/** Whether AI answers may run on an SEO connection's account: only where its `aiAnswers` says so. A hosted install funds SEO data for its customers, so its account is never lent. */
function lendsSeoAccount(ownKey: boolean, allowed: boolean, seoEnabled: boolean, connectionEnabled: boolean, selfHosted: boolean): boolean {
  return !ownKey && allowed && seoEnabled && connectionEnabled && selfHosted
}

function savedKey(config: AccountConfig, provider: SeoProvider): string | null {
  // A provider key left empty in YAML parses as null.
  return config.providers?.[provider]?.apiKey?.trim() || null
}

/** The connection's adapter on its own account, else on the one saved for AI answers, or null when neither place has one. */
export function seoAdapterFor(connection: SeoConnection, config: AccountConfig): SeoAdapter | null {
  return seoVendorOf(connection).adapter(connection, savedKey(config, connection.provider))
}

/** The SEO connection whose account an AI answer provider runs on when it has no key of its own. */
export function borrowedSeoAccount(name: string, config: AccountConfig): { label: string; apiKey: string } | null {
  const ownKey = Boolean(config.providers?.[name]?.apiKey)
  for (const connection of Object.values(config.seo?.connections ?? {})) {
    if (connection.provider !== name) continue
    if (!lendsSeoAccount(ownKey, connection.aiAnswers === true, config.seo?.enabled === true, connection.enabled, config.seo?.fundingMode === SeoFundingModes['self-hosted'])) continue
    const apiKey = seoVendorOf(connection).ownKey(connection)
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
    .some(connection => connection.provider === name && connection.enabled && seoVendorOf(connection).usesSavedKey(connection))
}
