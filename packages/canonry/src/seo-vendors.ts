import type { SeoInstallConfig } from '@canonry/canonry-config'
import { SeoAccountFieldKinds, SeoProviders, parseBasicCredential, seoProviderSchema, type SeoAccountField, type SeoAdapter, type SeoCapability, type SeoProvider } from '@canonry/canonry-contracts'
import { CLORO_SEO_REPORTS, createCloroSeoAdapter } from '@canonry/canonry-integration-cloro'
import { DATAFORSEO_SEO_REPORTS, createDataForSeoAdapter } from '@canonry/canonry-integration-dataforseo'

export type SeoConnection = SeoInstallConfig['connections'][string]
type ConnectionOf<P extends SeoProvider> = Extract<SeoConnection, { provider: P }>

/** What Canonry needs to know about one SEO data vendor's account. */
interface SeoVendor<C> {
  displayName: string
  /** Where a person finds the account's credentials. */
  keyUrl: string
  reports: readonly SeoCapability[]
  /** The connection's own fields in the order Settings asks for them. */
  fields: readonly SeoAccountField[]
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
    displayName: 'DataForSEO',
    keyUrl: 'https://app.dataforseo.com/api-access',
    reports: DATAFORSEO_SEO_REPORTS,
    fields: [
      { key: 'login', label: 'API login', kind: SeoAccountFieldKinds.text },
      { key: 'password', label: 'API password', kind: SeoAccountFieldKinds.secret },
    ],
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
    displayName: 'cloro',
    keyUrl: 'https://dashboard.cloro.dev/api-keys',
    reports: CLORO_SEO_REPORTS,
    fields: [
      { key: 'apiKey', label: 'API key', kind: SeoAccountFieldKinds.secret },
      { key: 'creditMicros', label: 'Price of one credit in USD', kind: SeoAccountFieldKinds['usd-micros'], help: 'cloro bills in credits. $30 for 37,500 credits is 0.0008' },
    ],
    usesSavedKey: connection => connection.apiKey === undefined,
    ownKey: connection => connection.apiKey ?? null,
    adapter: ({ apiKey = null, creditMicros }, savedKey) => {
      const key = apiKey ?? savedKey
      return key ? createCloroSeoAdapter({ apiKey: key, creditMicros }) : null
    },
  },
}

/** Every vendor, for the choices in Settings. */
export function seoVendors(): { id: SeoProvider; vendor: Pick<SeoVendor<never>, 'displayName' | 'keyUrl' | 'reports' | 'fields'> }[] {
  return seoProviderSchema.options.map(id => ({ id, vendor: SEO_VENDORS[id] }))
}

/** The vendor that a connection names, typed for that connection. */
export function seoVendorOf(connection: SeoConnection): SeoVendor<SeoConnection> {
  return SEO_VENDORS[connection.provider] as SeoVendor<SeoConnection>
}
