import type { WebAnalyticsProviderDefinition } from '../core/types.js'
import { amplitudeProvider } from './amplitude/index.js'
import { posthogProvider } from './posthog/index.js'

/**
 * The single registration list. A provider adds its folder under
 * `src/providers/<id>/` (descriptor, request builders, parsers, adapter) and
 * one entry here; nothing else in the repository changes.
 */
export const WEB_ANALYTICS_PROVIDERS: readonly WebAnalyticsProviderDefinition[] = [
  amplitudeProvider,
  posthogProvider,
]

/** The provider registered under `id`, or undefined. */
export function findWebAnalyticsProvider(
  id: string,
  providers: readonly WebAnalyticsProviderDefinition[] = WEB_ANALYTICS_PROVIDERS,
): WebAnalyticsProviderDefinition | undefined {
  return providers.find(provider => provider.descriptor.id === id)
}
