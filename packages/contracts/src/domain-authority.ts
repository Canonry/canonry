import { z } from 'zod'
import { isOnSharedPlatform, normalizeCompetitorDomain } from './url-normalize.js'

/**
 * The domain a site's score belongs to. A release ranks whole domains, so a site on a subdomain has its
 * domain's score. A site on a shared platform has none, and gives '': the release ranks the platform alone.
 */
export function rankedDomain(site: string): string {
  return isOnSharedPlatform(site) ? '' : normalizeCompetitorDomain(site)
}

/**
 * Canonry's log-scale Domain authority score derived from a site's harmonic
 * centrality rank in Common Crawl's domain graph (`map-6.json` BL-03):
 * `clamp(round(100 * (1 - ln(place) / ln(sites))), 0, 100)`.
 *
 * Returns `0` when the domain is unranked (`place === null`) or when either
 * input is non-finite or outside the valid domain (`place <= 0`, `sites <= 1`).
 */
export function domainAuthorityScore(place: number | null, sites: number): number {
  if (place === null) return 0
  if (!Number.isFinite(place) || !Number.isFinite(sites)) return 0
  if (place <= 0 || sites <= 1) return 0
  const raw = 100 * (1 - Math.log(place) / Math.log(sites))
  if (!Number.isFinite(raw)) return 0
  return Math.max(0, Math.min(100, Math.round(raw)))
}

export const domainAuthoritySchema = z.object({
  score: z.number().int().min(0).max(100),
  /** 1-based harmonic centrality rank in the release; null means read and not ranked (score 0). */
  place: z.number().int().positive().nullable(),
  sitesInRelease: z.number().int().nonnegative(),
  release: z.string(),
})
export type DomainAuthority = z.infer<typeof domainAuthoritySchema>
