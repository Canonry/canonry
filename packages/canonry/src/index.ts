import type { createServer as createServerImpl } from './server.js'

// Config and Google Marketing consumers don't need Fastify or the provider SDKs.
export async function createServer(opts: Parameters<typeof createServerImpl>[0]): ReturnType<typeof createServerImpl> {
  return (await import('./server.js')).createServer(opts)
}

export { loadConfig, type CanonryConfig } from './config.js'
export {
  GoogleMarketingRuntimeError,
  createGoogleMarketingCredentialStore,
  createGoogleMarketingRuntime,
} from './google-marketing-runtime.js'
export type {
  GoogleAdsCustomerDetailsInput,
  GoogleAdsCustomerDiscoveryOptions,
  GoogleAdsSyncInput,
  GoogleAdsSyncResult,
  GoogleMarketingCredentialStore,
  GoogleMarketingListOptions,
  GoogleMarketingProjectRef,
  GoogleMarketingRuntime,
  GoogleMarketingRuntimeOptions,
  GtmSyncInput,
} from './google-marketing-runtime.js'
