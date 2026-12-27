import { SeoScopeKinds, type SeoProfile } from '@canonry/canonry-contracts'

/** Settings for the whole project first, then the ones that read more reports, then the newest. */
export function byFullestProfile(a: SeoProfile, b: SeoProfile): number {
  return Number(b.scope.kind === SeoScopeKinds.project) - Number(a.scope.kind === SeoScopeKinds.project)
    || b.capabilities.length - a.capabilities.length
    || b.updatedAt.localeCompare(a.updatedAt)
}
