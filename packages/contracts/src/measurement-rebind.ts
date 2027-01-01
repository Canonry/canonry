import type { MeasurementDraftTarget } from './measurement-draft.js'
import { normalizeMeasurementHost } from './measurement-plan.js'
import { compareText } from './text-order.js'

export interface MeasurementDiscoveryIdentityParts {
  host: string
  pathTemplate: string
  slug: string
}

/**
 * How similar a discovered page must be to a Target before it may be that
 * Target at a new address. Exceeding it with exactly one Target is the only
 * thing that proposes a rebind; anything else is either a new Target or an
 * ambiguity the operator resolves.
 */
export const MEASUREMENT_REBIND_THRESHOLD = 0.7

export interface MeasurementRebindCandidate {
  targetKey: string
  score: number
}

/**
 * The join key between a discovery run and a Target across time. It is built
 * from normalized URL structure and the extraction fields — host, the path
 * template the rule matched, and the slug it pulled out — and never from the
 * display label, which an operator is free to rewrite at any moment.
 *
 * Structured rather than hashed on purpose: a rebind has to compare the parts,
 * and a digest can only answer "same or not".
 */
export function measurementDiscoveryIdentity(parts: MeasurementDiscoveryIdentityParts): string {
  const host = normalizeMeasurementHost(parts.host.trim().toLowerCase())
  const pathTemplate = `/${parts.pathTemplate.split('/').map(segment => segment.trim().toLowerCase()).filter(Boolean).join('/')}`
  const slug = parts.slug.trim().toLowerCase()
  return ['sitemap', '1', host, pathTemplate, slug].map(value => encodeURIComponent(value)).join(':')
}

export function parseMeasurementDiscoveryIdentity(value: string): MeasurementDiscoveryIdentityParts | null {
  const parts = value.split(':')
  if (parts.length !== 5 || parts[0] !== 'sitemap' || parts[1] !== '1') return null
  try {
    const [host, pathTemplate, slug] = parts.slice(2).map(part => decodeURIComponent(part)) as [string, string, string]
    return host && pathTemplate && slug ? { host, pathTemplate, slug } : null
  } catch {
    return null
  }
}

/**
 * Finds the Targets a discovered page may be at a new address, strongest first.
 * Only a measured Target that came from a sitemap can be one. A manual Target
 * has no structural identity to compare, and matching it on its label alone
 * would guess; a page that itself still waits for a decision cannot be rebound.
 */
export function measurementRebindFinder(targets: readonly MeasurementDraftTarget[]): (discoveryIdentity: string) => MeasurementRebindCandidate[] {
  const movable = targets.flatMap((target) => {
    const page = target.source === 'sitemap' && target.status === 'included' && target.discoveryIdentity
      ? comparedPage(target.discoveryIdentity) : null
    return page ? [{ targetKey: target.stableKey, page }] : []
  })
  return (discoveryIdentity) => {
    const page = comparedPage(discoveryIdentity)
    if (!page) return []
    return movable
      .map(target => ({ targetKey: target.targetKey, score: rebindScore(page, target.page) }))
      .filter(candidate => candidate.score > MEASUREMENT_REBIND_THRESHOLD)
      .sort((left, right) => right.score - left.score || compareText(left.targetKey, right.targetKey))
  }
}

interface ComparedPage extends MeasurementDiscoveryIdentityParts {
  slugTokens: ReadonlySet<string>
}

function comparedPage(discoveryIdentity: string): ComparedPage | null {
  const parts = parseMeasurementDiscoveryIdentity(discoveryIdentity)
  return parts && { ...parts, slugTokens: new Set(parts.slug.split(/[-_]+/).filter(Boolean)) }
}

/**
 * Weighted over the extraction fields, never the label. The slug carries most
 * of it because a restructure usually keeps the slug and moves the path; the
 * host and template make up the rest, so a Target that kept its place scores
 * above one that only shares a word.
 */
function rebindScore(left: ComparedPage, right: ComparedPage): number {
  const slug = left.slug === right.slug ? 1 : jaccard(left.slugTokens, right.slugTokens)
  const host = left.host === right.host ? 1 : 0
  const template = left.pathTemplate === right.pathTemplate ? 1 : 0
  return Math.round((slug * 0.6 + host * 0.2 + template * 0.2) * 10_000) / 10_000
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 || right.size === 0) return 0
  const shared = [...left].filter(token => right.has(token)).length
  return shared / (left.size + right.size - shared)
}
