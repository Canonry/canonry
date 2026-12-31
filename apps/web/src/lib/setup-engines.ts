import { isOpenRouterRoute, ProviderKinds, ProviderNames, profileRouteFamily, routeFamiliesOf, type ProviderRouteFamily } from '@canonry/canonry-contracts'

import type { ProviderStatusVm } from '../view-models.js'
import { CDP_PROVIDER_NAME, normalizeProviderName } from './ai-visibility-provider-readiness.js'

/** Where setup lists a connection: accounts that reach several engines, engines direct from their maker, everything else. */
export type SetupEngineGroup = 'accounts' | 'makers' | 'other'

export const isOpenRouterConnection = (provider: Pick<ProviderStatusVm, 'name'>): boolean => normalizeProviderName(provider.name) === ProviderNames.openrouter

export const isAnswerService = (provider: Pick<ProviderStatusVm, 'kind'>): boolean => provider.kind === ProviderKinds['answer-service']

export const isConnected = (provider: Pick<ProviderStatusVm, 'state'>): boolean => provider.state === 'ready' || provider.state === 'configured'

/**
 * Read from the server's catalog, so a new service lands in the right group by
 * itself: one whose profiles each ask a different AI app, such as ChatGPT and
 * Gemini, covers many engines with one key; one whose profiles are its own
 * speeds or efforts is a single engine.
 */
export function setupEngineGroup(provider: ProviderStatusVm): SetupEngineGroup {
  if (isOpenRouterConnection(provider) || provider.kind === ProviderKinds['model-gateway']) return 'accounts'
  if (isAnswerService(provider)) return asksAiApps(provider) ? 'accounts' : 'other'
  const name = normalizeProviderName(provider.name)
  return name === ProviderNames.local || name === CDP_PROVIDER_NAME ? 'other' : 'makers'
}

const AI_APPS: ReadonlySet<string> = new Set(['ChatGPT', 'Gemini', 'Google AI Mode', 'Bing AI Mode', 'Claude', 'Perplexity', 'Copilot', 'Grok'])

/** Whether a service's profiles are AI apps people use, rather than the service's own answer modes. */
export function asksAiApps(provider: Pick<ProviderStatusVm, 'profiles'>): boolean {
  return (provider.profiles ?? []).filter(profile => AI_APPS.has(profile.displayName)).length > 1
}

/** Route families of the listed connections: OpenRouter always, plus one per answer service. */
export function setupRouteFamilies(providers: readonly ProviderStatusVm[]): ProviderRouteFamily[] {
  return routeFamiliesOf(providers.flatMap(provider => provider.profiles?.length
    ? [{ routes: profileRouteFamily(normalizeProviderName(provider.name), provider.profiles.map(profile => profile.id)) }]
    : []))
}

/** The routes of one shared connection a project already runs. */
export function connectionRoutes(provider: ProviderStatusVm, projectProviders: readonly string[]): string[] {
  if (isOpenRouterConnection(provider)) return projectProviders.filter(isOpenRouterRoute)
  return (provider.profiles ?? []).map(profile => profile.route).filter(route => projectProviders.includes(route))
}

/**
 * The project's engine list after someone changes one connection's engines. An
 * empty list means every direct engine, so the first explicit choice writes
 * down the ones already running and none of them stops.
 */
export function withEngines({ projectProviders, directEngines, remove = [], add }: {
  projectProviders: readonly string[]
  /** Connected engines an empty list runs. */
  directEngines: readonly string[]
  remove?: readonly string[]
  add: readonly string[]
}): string[] {
  const current = projectProviders.length > 0 ? projectProviders : directEngines
  return [...new Set([...current.filter(name => !remove.includes(name)), ...add])]
}
