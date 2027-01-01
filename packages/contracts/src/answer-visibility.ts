import { answerProseForMentions } from './answer-prose.js'
import { brandKeyFromText, compileBrandAliases, matchedAliasKeys, type BrandAliasMatcher } from './brand-matching.js'
import type { MentionState, VisibilityState } from './run.js'
import {
  brandLabelFromDomain,
  extractDomainsFromText,
  hostMatchesDomain,
  hostOf,
} from './url-normalize.js'

/** Domain-derived labels need enough specificity to be safe as mention identities. */
export const MIN_DOMAIN_BRAND_KEY_LENGTH = 4

/**
 * The shortest brand alias that may be matched in answer prose.
 *
 * Three, because real brands are three letters (`COS`, `IBM`) and the matcher
 * this feeds requires COMPLETE adjacent words: `cos` never matches inside
 * `cosmetics`, so length is not what protects against a false hit. The one
 * threshold lives here rather than at each call site: the same brand counted by
 * one surface and dropped by another is a silent disagreement about the same
 * answer, which is exactly the class of bug that made a stored citation-side
 * column and this metric report different mention counts for the same run.
 *
 * Operator-curated aliases (project aliases, competitor aliases) take this
 * floor, and so does a tracked competitor's domain label: adding the domain as
 * a competitor approved it, and share of voice and By brand must count the
 * same names. Other labels DERIVED from a domain (the project's own, a cited
 * domain no one added) take the stricter `MIN_DOMAIN_BRAND_KEY_LENGTH`.
 */
export const MIN_BRAND_ALIAS_KEY_LENGTH = 3

/** Aliases worth compiling: short/empty tokens would match noise, not identity. */
export function usableBrandAliases(aliases: readonly string[]): string[] {
  return aliases.filter(alias => brandKeyFromText(alias).length >= MIN_BRAND_ALIAS_KEY_LENGTH)
}

export interface AnswerMentionResult {
  mentioned: boolean
  matchedTerms: string[]
}

/**
 * Approved project/brand identities compiled once so many answers can be
 * matched without re-segmenting the same aliases and domains on every row.
 */
export interface AnswerMentionMatcher {
  match(answerText: string | null | undefined, answerDomains?: readonly string[]): AnswerMentionResult
}

/**
 * Compile brand names and owned domains into a reusable prose matcher.
 * Preserves the exact semantics of `extractAnswerMentions` while compiling
 * `hostOf`, `brandLabelFromDomain`, `brandKeyFromText`, and `compileBrandAliases`
 * once per identity set instead of once per answer.
 */
export function compileAnswerMentionMatcher(
  brandNames: readonly string[],
  domains: readonly string[],
): AnswerMentionMatcher {
  const normalizedDomains: Array<{ domain: string; lower: string; brandKey: string }> = []
  for (const domain of domains) {
    const normalizedDomain = hostOf(domain)
    if (!normalizedDomain || !normalizedDomain.includes('.')) continue
    normalizedDomains.push({
      domain: normalizedDomain,
      lower: normalizedDomain.toLowerCase(),
      brandKey: brandKeyFromText(brandLabelFromDomain(normalizedDomain)),
    })
  }

  // ONE segmentation for every approved identity, names and domain labels
  // together. Asking per term re-walked the whole answer each time, and this
  // runs over every stored answer of every property.
  const candidates: Array<{ term: string; lower: string; key: string }> = []
  for (const brandName of brandNames) {
    if (!brandName || !brandName.trim()) continue
    const key = brandKeyFromText(brandName)
    if (key) candidates.push({ term: brandName, lower: brandName.toLowerCase(), key })
  }
  // A domain is operator-approved project identity too. Its registrable brand
  // label is useful when no display name exists, but only as an exact
  // presentation-normalized match.
  for (const domain of domains) {
    const brand = brandLabelFromDomain(domain)
    const key = brandKeyFromText(brand)
    if (key.length >= MIN_DOMAIN_BRAND_KEY_LENGTH) {
      candidates.push({ term: brand, lower: brand.toLowerCase(), key })
    }
  }
  const aliasMatcher: BrandAliasMatcher | null = candidates.length > 0
    ? compileBrandAliases(candidates.map(c => c.term))
    : null

  // Linkify preserves the written host, and hostMatchesDomain compares it
  // to hostOf(entry.domain). A matching ASCII host or subdomain must contain
  // that text after URL whitespace removal and case folding. Only reject
  // impossible matches here. Leave non-ASCII identities to the full parser.
  const hosts = normalizedDomains.map(entry => hostOf(entry.domain))
  const needsFullScan = hosts.some(host => !host || /\P{ASCII}/u.test(host))
  function proseDomains(prose: string): string[] {
    if (!hosts.length) return []
    if (!needsFullScan) {
      const lower = prose.replace(/[\t\n\r]/g, '').toLowerCase()
      if (!hosts.some(host => host && lower.includes(host))) return []
    }
    return extractDomainsFromText(prose)
  }

  return {
    match(answerText, answerDomains) {
      if (!answerText) return { mentioned: false, matchedTerms: [] }
      const prose = answerProseForMentions(answerText)
      const extractedAnswerDomains = answerDomains ?? proseDomains(prose)

      const matchedDomainTerms = new Set<string>()
      const domainBrandKeys = new Set<string>()
      const seenTerms = new Set<string>()
      const unique: Array<{ term: string; isDomain: boolean; key: string }> = []

      for (const entry of normalizedDomains) {
        if (!extractedAnswerDomains.some(candidate => hostMatchesDomain(candidate, entry.domain))) continue
        matchedDomainTerms.add(entry.domain)
        if (entry.brandKey) domainBrandKeys.add(entry.brandKey)
        if (!seenTerms.has(entry.lower)) {
          seenTerms.add(entry.lower)
          unique.push({ term: entry.domain, isDomain: true, key: entry.brandKey })
        }
      }

      if (aliasMatcher !== null) {
        const hits = matchedAliasKeys(aliasMatcher, prose)
        // Push in the original order: names before domain labels, which the
        // dedup below depends on.
        for (const candidate of candidates) {
          if (!hits.has(candidate.key)) continue
          if (seenTerms.has(candidate.lower)) continue
          seenTerms.add(candidate.lower)
          unique.push({ term: candidate.term, isDomain: false, key: candidate.key })
        }
      }

      // Remove tokens already subsumed by a domain match — e.g. if 'ainyc.ai'
      // is in matchedTerms, don't also show 'ainyc'.
      const dedupedFinal: string[] = []
      for (const entry of unique) {
        if (entry.isDomain || matchedDomainTerms.has(entry.term) || !domainBrandKeys.has(entry.key)) {
          dedupedFinal.push(entry.term)
        }
      }
      return { mentioned: dedupedFinal.length > 0, matchedTerms: dedupedFinal }
    },
  }
}

/**
 * Which approved identities the answer's PROSE names.
 *
 * Both halves (owned domains written out, and brand names or domain labels)
 * read `answerProseForMentions(answerText)`, never the raw text: a citation
 * chip or source link in the answer is a citation, not a mention.
 *
 * `answerDomains`, when given, must be the hosts of that same prose,
 * `extractDomainsFromText(answerProseForMentions(answerText))`. It exists so
 * a request that reads one answer for several signals parses it once.
 */
export function extractAnswerMentions(
  answerText: string | null | undefined,
  brandNames: string[],
  domains: string[],
  answerDomains?: readonly string[],
): AnswerMentionResult {
  if (!answerText) return { mentioned: false, matchedTerms: [] }
  return compileAnswerMentionMatcher(brandNames, domains).match(answerText, answerDomains)
}

export function determineAnswerMentioned(
  answerText: string | null | undefined,
  brandNames: string[],
  domains: string[],
  answerDomains?: readonly string[],
): boolean {
  return extractAnswerMentions(answerText, brandNames, domains, answerDomains).mentioned
}

export function visibilityStateFromAnswerMentioned(answerMentioned: boolean | null | undefined): VisibilityState {
  return answerMentioned ? 'visible' : 'not-visible'
}

/**
 * Canonical-vocabulary equivalent of `visibilityStateFromAnswerMentioned`.
 * Returns `'mentioned'` / `'not-mentioned'` — the language new APIs, CLI
 * flags, and UI labels must use per the AGENTS.md vocabulary rules.
 */
export function mentionStateFromAnswerMentioned(answerMentioned: boolean | null | undefined): MentionState {
  return answerMentioned ? 'mentioned' : 'not-mentioned'
}
