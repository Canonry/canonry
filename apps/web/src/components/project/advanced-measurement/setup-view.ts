import { formatModelName, isOpenRouterRoute, isSweepProvider, measurementRebindFinder, measurementV2UsageEdgeKey, openRouterRouteModel, unconfirmedTargetNames } from '@canonry/canonry-contracts'
import type { MeasurementDraftAuthoring } from '@canonry/canonry-contracts'

import { providerDisplayName } from '../../../lib/visibility-trend-helpers.js'
import type { SharedPropertyName } from './setup-checks.js'
import type { SetupEngine, SetupGroup, SetupMarket, SetupMarketAssignment, SetupProperty, SetupQuery } from './setup-model.js'
import { counted, folderAddress, listed } from './setup-text.js'

type DraftTarget = MeasurementDraftAuthoring['targets'][number]
type TrackedQuery = { id: string; query: string }

function propertyUrls(target: DraftTarget): string[] {
  return [...new Set([...(target.discoveredUrl ? [target.discoveredUrl] : []), ...target.urlMatchers])]
}

const STATES = { included: 'included', excluded: 'left-out', proposed: 'new' } as const

export function setupProperties(
  authoring: MeasurementDraftAuthoring,
  sharedNames: readonly SharedPropertyName[],
  brandNames: readonly string[],
): SetupProperty[] {
  const names = new Map(authoring.targets.map(target => [target.stableKey, target.label]))
  const possibleProperties = measurementRebindFinder(authoring.targets)
  const uncounted = unconfirmedTargetNames(authoring.targets.filter(target => target.status === 'included'), brandNames)
  return authoring.targets.map(target => ({
    id: target.stableKey,
    name: target.label,
    urls: propertyUrls(target),
    aliases: target.aliases,
    identityAliases: target.identityAliases ?? [],
    isUncounted: uncounted.includes(target),
    state: STATES[target.status],
    groupIds: authoring.groups.filter(group => group.targetKeys.includes(target.stableKey)).map(group => group.stableKey),
    sharedNames: sharedNames.filter(shared => shared.propertyIds.includes(target.stableKey)).map(shared => ({
      name: shared.name,
      others: shared.propertyIds.filter(id => id !== target.stableKey).map(id => names.get(id) ?? 'a Property'),
    })),
    matches: target.status !== 'proposed' || !target.discoveryIdentity ? [] : possibleProperties(target.discoveryIdentity).flatMap(({ targetKey }) => {
      const property = authoring.targets.find(candidate => candidate.stableKey === targetKey)
      return property ? [{ id: targetKey, name: property.label, url: propertyUrls(property)[0] }] : []
    }),
  }))
}

/** The project's queries with the Properties each is checked for, then those the project no longer tracks. */
export function setupQueries(authoring: MeasurementDraftAuthoring, tracked: readonly TrackedQuery[]): SetupQuery[] {
  const propertyIds = new Map<string, Set<string>>(tracked.map(query => [query.id, new Set()]))
  for (const { queryId, targetKey } of authoring.assignments) {
    propertyIds.set(queryId, (propertyIds.get(queryId) ?? new Set()).add(targetKey))
  }
  return [...propertyIds].map(([id, assigned]) => ({
    id,
    text: tracked.find(query => query.id === id)?.query ?? null,
    propertyIds: [...assigned],
  }))
}

export function setupGroups({ groups }: MeasurementDraftAuthoring): SetupGroup[] {
  return groups.map(group => ({
    id: group.stableKey,
    name: group.label,
    propertyIds: group.targetKeys,
    competitors: group.competitors.map(competitor => competitor.domain),
    hasSubgroups: groups.some(other => other.parentGroupKey === group.stableKey),
  }))
}

export function setupMarkets(authoring: MeasurementDraftAuthoring): SetupMarket[] {
  return (authoring.reportingScopes ?? []).map(market => ({
    id: market.stableKey,
    label: market.label,
    measurementCount: market.usageEdges.length,
    assignmentIds: market.usageEdges.map(measurementV2UsageEdgeKey),
    ...(market.groupKey ? { groupId: market.groupKey } : {}),
  }))
}

type UsageEdge = Parameters<typeof measurementV2UsageEdgeKey>[0]

/** Assignments that ran under a published setup, each with the engine and location a market can report on. */
export function setupMarketAssignments(authoring: MeasurementDraftAuthoring, tracked: readonly TrackedQuery[]): (SetupMarketAssignment & { edge: UsageEdge })[] {
  return authoring.assignments.flatMap(assignment => {
    const target = authoring.targets.find(candidate => candidate.stableKey === assignment.targetKey && candidate.status === 'included')
    if (!target) return []
    return (assignment.executionContexts ?? []).flatMap(context => {
      if (!context.executionNodeKey) return []
      const edge = { executionNodeKey: context.executionNodeKey, targetKey: assignment.targetKey, queryId: assignment.queryId }
      return [{
        id: measurementV2UsageEdgeKey(edge),
        edge,
        property: target.label,
        query: tracked.find(query => query.id === assignment.queryId)?.query ?? 'Unavailable query',
        context: `${context.providers.map(provider => `${providerDisplayName(provider)}${context.models[provider] && context.models[provider] !== openRouterRouteModel(provider) ? ` · ${formatModelName(context.models[provider])}` : ''}`).join(', ')} · ${context.location?.label ?? 'No location'}`,
        queryClass: assignment.queryClass === 'branded' ? 'Branded' : assignment.queryClass === 'non-brand' ? 'Non-brand' : 'Unknown class',
        groupIds: authoring.groups.filter(group => group.targetKeys.includes(assignment.targetKey)).map(group => group.stableKey),
      }]
    })
  })
}

/** The project's engines, and every engine and model the setup already uses. */
export function setupEngines(
  authoring: MeasurementDraftAuthoring,
  providers: readonly string[],
  providerModels: Readonly<Record<string, string>>,
): SetupEngine[] {
  const engines = new Map<string, SetupEngine>()
  function add(names: readonly string[], models: Readonly<Record<string, string>> = {}) {
    for (const provider of names) {
      if (!isSweepProvider(provider)) continue
      const model = isOpenRouterRoute(provider) ? undefined : models[provider]
      // A direct provider may appear with several frozen models in one portfolio.
      const id = model === undefined ? provider : JSON.stringify([provider, model])
      if (engines.has(id)) continue
      engines.set(id, {
        id,
        provider,
        label: model ? `${providerDisplayName(provider)} · ${formatModelName(model)}` : providerDisplayName(provider),
        ...(model ? { model } : {}),
      })
    }
  }

  add(providers, providerModels)
  const { defaultContext } = authoring
  add(defaultContext.providers, defaultContext.models)
  for (const { contextOverride, executionContexts } of authoring.assignments) {
    if (contextOverride) add(contextOverride.providers ?? defaultContext.providers, contextOverride.models ?? defaultContext.models)
    for (const context of executionContexts ?? []) add(context.providers, context.models)
  }
  return [...engines.values()]
}

/** "12 pages from example.com/hotels/." A published setup does not keep how its pages were added, so this says where they are. */
export function importSummary({ targets }: MeasurementDraftAuthoring): string {
  if (targets.length === 0) return 'No pages yet.'
  const folders = new Set(targets.flatMap(target => propertyUrls(target).slice(0, 1)).map(folderAddress))
  return `${counted(targets.length, 'page')}${folders.size > 0 ? ` from ${listed([...folders])}` : ''}.`
}
