import { isOpenRouterRoute, ProviderKinds, ProviderNames, profileRouteFamily, routeFamiliesOf, type ProviderCatalogEntryDto, type ProviderRouteFamily } from '@canonry/canonry-contracts'

import type { ProviderStatusVm } from '../view-models.js'
import { normalizeProviderName } from './ai-visibility-provider-readiness.js'

export const isOpenRouterConnection = (provider: Pick<ProviderStatusVm, 'name'>): boolean => normalizeProviderName(provider.name) === ProviderNames.openrouter

export const isAnswerService = (provider: Pick<ProviderStatusVm, 'kind'>): boolean => provider.kind === ProviderKinds['answer-service']

export const isConnected = (provider: Pick<ProviderStatusVm, 'state'>): boolean => provider.state === 'ready' || provider.state === 'configured'

/** What setup shows before "More engines", in order: the easiest start, then the accounts whose one key reaches several AI apps or models. */
const FIRST_ENGINES: readonly string[] = [ProviderNames.gemini, 'cloro', 'dataforseo', ProviderNames.openrouter]

/** The connections the server offers, split into the short first row and the rest. An install that offers none of the first row shows every engine there. */
export function setupEngineOrder(connections: readonly ProviderStatusVm[]): { first: ProviderStatusVm[]; more: ProviderStatusVm[] } {
  const first = FIRST_ENGINES.flatMap(name => connections.find(provider => normalizeProviderName(provider.name) === name) ?? [])
  if (first.length === 0) return { first: [...connections], more: [] }
  // A model someone runs themselves is the least common start, so it goes last.
  const isLocal = (provider: ProviderStatusVm) => normalizeProviderName(provider.name) === ProviderNames.local
  const rest = connections.filter(provider => !first.includes(provider))
  return { first, more: [...rest.filter(provider => !isLocal(provider)), ...rest.filter(isLocal)] }
}

/** What a service calls its one secret, such as an API login and password; undefined for a plain API key. */
export function keyLabelOf(entry: Pick<ProviderCatalogEntryDto, 'settingsFields'> | undefined): string | undefined {
  const label = entry?.settingsFields?.find(field => field.key === 'apiKey')?.label
  return label?.toLowerCase() === 'api key' ? undefined : label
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
