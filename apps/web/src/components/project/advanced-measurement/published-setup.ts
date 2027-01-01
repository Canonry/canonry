import type { MeasurementDraftAuthoring } from '@canonry/canonry-contracts'
import type { MeasurementPlanResponse } from '@canonry/canonry-api-client'

import { stableKey } from './setup-model.js'

function matcherString(matcher: {
  kind: 'exact' | 'prefix' | 'host'
  url?: string
  host?: string
  pathPrefix?: string
}): string {
  if (matcher.kind === 'exact') return matcher.url ?? ''
  if (matcher.kind === 'prefix') return `https://${matcher.host ?? ''}${matcher.pathPrefix === '/' ? '' : matcher.pathPrefix ?? ''}/*`
  return matcher.host ?? ''
}

/** The setup that is live now, in the shape of a draft, for people who can look at it and not change it. */
export function publishedAuthoring(active: NonNullable<MeasurementPlanResponse['active']>): MeasurementDraftAuthoring {
  const plan = active.plan
  if (plan.schemaVersion === 2) {
    return {
      defaultContext: { providers: [], locations: [] },
      targets: plan.targets.map(target => ({
        stableKey: target.stableKey,
        label: target.label,
        status: 'included',
        aliases: [...target.aliases],
        ...(target.identityAliases ? { identityAliases: [...target.identityAliases] } : {}),
        urlMatchers: target.urlMatchers.map(matcherString).filter(Boolean),
        source: target.discoveryIdentity ? 'sitemap' : 'manual',
        ...(target.discoveryIdentity ? { discoveryIdentity: target.discoveryIdentity } : {}),
      })),
      assignments: plan.assignments.map(assignment => ({
        targetKey: assignment.targetKey,
        queryId: assignment.queryId,
        queryClass: assignment.queryClass,
        classificationSource: 'operator',
      })),
      groups: plan.groups.map(group => ({
        stableKey: group.stableKey,
        label: group.label,
        targetKeys: [...group.targetKeys],
        competitors: group.competitors.map(competitor => ({ ...competitor, aliases: [...competitor.aliases] })),
      })),
    }
  }

  const assignments = plan.targetQuerySelections.flatMap(selection => selection.queryIds.map(queryId => ({
    targetKey: selection.targetKey,
    queryId,
    queryClass: 'unclassified' as const,
    classificationSource: 'rule' as const,
  })))
  return {
    defaultContext: { providers: [], locations: [] },
    targets: plan.targets.map(target => ({
      stableKey: target.stableKey,
      label: target.label,
      status: 'included',
      aliases: [...target.aliases],
      urlMatchers: target.urls.map(matcherString).filter(Boolean),
      source: 'manual',
    })),
    assignments,
    groups: plan.groups.map(group => ({
      stableKey: group.stableKey,
      label: group.label,
      targetKeys: [...group.targetKeys],
      competitors: (group.competitors ?? []).map(domain => ({
        stableKey: stableKey(domain, 'competitor'),
        label: domain,
        domain,
        aliases: [],
      })),
    })),
  }
}
