import type { CitationState, NormalizedQueryResult } from '@canonry/canonry-contracts'
import {
  AI_ENGINE_DOMAINS, AI_ENGINE_SELF_DOMAINS, CitationStates, ProviderNames, VERTEX_AI_SEARCH_PROXY_DOMAIN,
  findOwnedUrlPrefix, hostMatchesAnyDomain, hostMatchesDomain, isCitationMeasurable,
} from '@canonry/canonry-contracts'

// Keep the original links for evidence. A source hidden by the answering
// engine's own citation filter must stay hidden during attribution and rescore.
function citationEngine(provider: string): keyof typeof AI_ENGINE_SELF_DOMAINS | 'muse' | null {
  if (provider === ProviderNames.cdpChatgpt || provider === ProviderNames.openai) return 'chatgpt'
  if (provider === ProviderNames.gemini) return 'gemini'
  if (provider === ProviderNames.claude) return 'claude'
  if (provider === ProviderNames.perplexity) return 'perplexity'
  if (provider === ProviderNames.muse) return 'muse'
  return null
}

const geminiHosts = [...AI_ENGINE_SELF_DOMAINS.gemini, VERTEX_AI_SEARCH_PROXY_DOMAIN]
function excludedHosts(provider: string): readonly string[] {
  const engine = citationEngine(provider)
  if (!engine) return []
  if (engine === 'gemini') return geminiHosts
  if (engine === 'muse') return [AI_ENGINE_DOMAINS.metaAi]
  return AI_ENGINE_SELF_DOMAINS[engine]
}

/** Prefer a project domain over a prefix. A shared host alone never labels a gain or loss. */
export function pickProjectCitedDomain(
  provider: string,
  citedDomains: readonly string[],
  projectDomains: readonly string[],
  prefixes: readonly string[] = [],
  citedUrls: readonly string[] | null = null,
  sources: readonly { uri: string }[] = [],
): string | undefined {
  const excluded = excludedHosts(provider)
  for (const cited of citedDomains) {
    if (hostMatchesAnyDomain(cited, projectDomains) && !hostMatchesAnyDomain(cited, excluded)) return cited
  }
  if (!prefixes.length) return undefined
  for (const url of citedUrls ?? []) {
    const match = findOwnedUrlPrefix(url, prefixes)
    if (match && !hostMatchesAnyDomain(url, excluded)) return match
  }
  for (const source of sources) {
    const match = findOwnedUrlPrefix(source.uri, prefixes)
    if (match && !hostMatchesAnyDomain(source.uri, excluded)) return match
  }
  return undefined
}

/** Only source URLs carry path evidence. Gemini titles may still identify an owned domain. */
export function determineCitationState(
  normalized: Pick<NormalizedQueryResult, 'provider' | 'citedDomains' | 'groundingSources' | 'citationMeasurable'>,
  domains: readonly string[],
  prefixes: readonly string[] = [],
  citedUrls: readonly string[] | null = null,
): CitationState {
  if (!isCitationMeasurable(normalized)) return CitationStates['not-measured']
  if (pickProjectCitedDomain(normalized.provider, normalized.citedDomains, domains, prefixes, citedUrls, normalized.groundingSources)) {
    return CitationStates.cited
  }
  const excluded = excludedHosts(normalized.provider)
  const matches = (value: string) => hostMatchesAnyDomain(value, domains) && !hostMatchesAnyDomain(value, excluded)
  for (const source of normalized.groundingSources) {
    if (matches(source.uri) || matches(source.title)) return CitationStates.cited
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
