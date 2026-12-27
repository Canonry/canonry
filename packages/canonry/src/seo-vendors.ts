import type { SeoInstallConfig } from '@canonry/canonry-config'
import { SeoProviders, parseBasicCredential, type SeoAdapter, type SeoProvider } from '@canonry/canonry-contracts'
import { createCloroSeoAdapter } from '@canonry/canonry-integration-cloro'
import { createDataForSeoAdapter } from '@canonry/canonry-integration-dataforseo'

export type SeoConnection = SeoInstallConfig['connections'][string]
type ConnectionOf<P extends SeoProvider> = Extract<SeoConnection, { provider: P }>

/** What Canonry needs to know about one SEO data vendor's account. */
interface SeoVendor<C> {
  /** Whether the connection names no account, so it runs on the key saved for AI answers. */
  usesSavedKey(connection: C): boolean
  /** The connection's own account as the key AI answers send, or null when it has none in that form. */
  ownKey(connection: C): string | null
  /** The adapter on the connection's own account, else on the saved key; null when neither gives one. */
  adapter(connection: C, savedKey: string | null): SeoAdapter | null
}

/** Every SEO data vendor. A new one is an entry here, its connection fields in `packages/config/src/seo.ts` and its id in `seoProviderSchema`. */
const SEO_VENDORS: { [P in SeoProvider]: SeoVendor<ConnectionOf<P>> } = {
  [SeoProviders.dataforseo]: {
    usesSavedKey: connection => connection.login === undefined,
    ownKey: ({ login, password }) => {
      if (!login || !password) return null
      const key = `${login}:${password}`
      // A login that holds a colon cannot be sent as `login:password`.
      return parseBasicCredential(key)?.login === login ? key : null
    },
    adapter: ({ login, password }, savedKey) => {
      const account = login && password ? { login, password } : parseBasicCredential(savedKey)
      return account && createDataForSeoAdapter(account)
    },
  },
  [SeoProviders.cloro]: {
    usesSavedKey: connection => connection.apiKey === undefined,
    ownKey: connection => connection.apiKey ?? null,
    adapter: ({ apiKey = null, creditMicros }, savedKey) => {
      const key = apiKey ?? savedKey
      return key ? createCloroSeoAdapter({ apiKey: key, creditMicros }) : null
    },
  },
}

/** The vendor that a connection names, typed for that connection. */
export function seoVendorOf(connection: SeoConnection): SeoVendor<SeoConnection> {
  return SEO_VENDORS[connection.provider] as SeoVendor<SeoConnection>
}
