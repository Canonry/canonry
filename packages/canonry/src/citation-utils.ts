import type { CitationState, NormalizedQueryResult } from '@canonry/canonry-contracts'
import { CitationStates, findOwnedUrlPrefix, hostMatchesAnyDomain, hostMatchesDomain, isCitationMeasurable } from '@canonry/canonry-contracts'

/** Prefer a project domain over a prefix. A shared host alone never labels a gain or loss. */
export function pickProjectCitedDomain(
  citedDomains: readonly string[],
  projectDomains: readonly string[],
  prefixes: readonly string[] = [],
  citedUrls: readonly string[] | null = null,
  sources: readonly { uri: string }[] = [],
): string | undefined {
  for (const cited of citedDomains) {
    if (hostMatchesAnyDomain(cited, projectDomains)) return cited
  }
  if (!prefixes.length) return undefined
  for (const url of citedUrls ?? []) {
    const match = findOwnedUrlPrefix(url, prefixes)
    if (match) return match
  }
  for (const source of sources) {
    const match = findOwnedUrlPrefix(source.uri, prefixes)
    if (match) return match
  }
  return undefined
}

/** Only source URLs carry path evidence. Gemini titles may still identify an owned domain. */
export function determineCitationState(
  normalized: Pick<NormalizedQueryResult, 'citedDomains' | 'groundingSources' | 'citationMeasurable'>,
  domains: readonly string[],
  prefixes: readonly string[] = [],
  citedUrls: readonly string[] | null = null,
): CitationState {
  if (!isCitationMeasurable(normalized)) return CitationStates['not-measured']
  if (pickProjectCitedDomain(normalized.citedDomains, domains, prefixes, citedUrls, normalized.groundingSources)) {
    return CitationStates.cited
  }
  for (const source of normalized.groundingSources) {
    if (hostMatchesAnyDomain(source.uri, domains) || hostMatchesAnyDomain(source.title, domains)) return CitationStates.cited
  }
  return CitationStates['not-cited']
}

/** Domains from the final citation list that belong to tracked competitors. */
export function computeCitedCompetitorDomains(
  citedDomains: readonly string[],
  competitorDomains: readonly string[],
): string[] {
  const citedCompetitors = new Set<string>()
  for (const citedDomain of citedDomains) {
    for (const competitorDomain of competitorDomains) {
      if (hostMatchesDomain(citedDomain, competitorDomain)) citedCompetitors.add(competitorDomain)
    }
  }
  return [...citedCompetitors]
}
