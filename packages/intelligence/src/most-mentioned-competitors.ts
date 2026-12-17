import {
  aliasOccurrencesAsWritten,
  answerProseForMentions,
  brandKeyFromText,
  brandLabelFromDomain,
  compareText,
  compileBrandAliases,
  competitorBrandAliases,
  competitorDomainProjectClaim,
  extractAnswerTextAnchors,
  extractBusinessNameCandidates,
  findOwnedUrlPrefix,
  hasDomainLabelAffinity,
  hostOf,
  isAutoAliasNameShaped,
  LISTING_MARKETPLACE_DOMAINS,
  matcherMatchesText,
  MIN_BRAND_ALIAS_KEY_LENGTH,
  normalizeCompetitorDomain,
  SOURCE_CATEGORY_RULES,
  type CompetitorSuggestion,
  type MentionedCompetitor,
} from '@canonry/canonry-contracts'
import type { CompetitorLandscapeSurfaceClass } from './competitor-landscape-history.js'
import type { BuildCompetitorSuggestionsOptions } from './competitor-suggestions.js'

const sourceNames = new Set([
  ...SOURCE_CATEGORY_RULES.flatMap(rule => [rule.label, brandLabelFromDomain(rule.pattern)]),
  ...LISTING_MARKETPLACE_DOMAINS.map(domain => brandLabelFromDomain(domain)),
].map(brandKeyFromText))

// Bold labels and calls to action frequently repeat across unrelated answers.
// They can introduce a recommendation, but aren't themselves company names.
const instruction = /^(?:choose|pick|use|try|consider|avoid|go with|compare|look for|recommended for)\b/iu
const section = /(?:^|\s)(?:tradeoffs?|features|advantages|disadvantages|drawbacks|highlights|limitations|alternatives|recommendations|pricing|pricing plans|use cases|verdict|winner|pros and cons|steps|reviews|coverage|availability|considerations|benefits|options|costs|tips|summary|checklist|conclusion|overview)$/iu
const recommendation = /\b(?:[Rr]ecommend|[Cc]hoose|[Tt]ry|[Cc]onsider|[Pp]ick|[Uu]se)\s+(\p{Lu}[\p{L}\p{N}'’-]+(?:[ \t]+\p{Lu}[\p{L}\p{N}'’-]+){0,4})/gu
const field = /^(?:services?|address|phone|rating|contact|hours|location|website|sources?|references|calendar sync|book online|book now|learn more|read more|visit website|click here|contact us|call now|request a quote)$/iu

function plausibleName(name: string): boolean {
  return !instruction.test(name) && !section.test(name) && !field.test(name) && isAutoAliasNameShaped(name)
}

/** Keep examples, structured source metadata and URLs out of name discovery. */
function answerBody(text: string | null): string {
  if (!text) return ''
  if (/^\s*[[{]/u.test(text)) {
    try {
      JSON.parse(text)
      return ''
    } catch { /* A markdown link can also open the answer. */ }
  }
  const lines: string[] = []
  let fenced = false
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      fenced = !fenced
      continue
    }
    if (fenced || (trimmed.startsWith('{') && trimmed.endsWith('}'))) continue
    if (/^(?:#{1,6}\s+)?(?:\*\*)?(?:sources|references|citations):?(?:\*\*)?$/iu.test(trimmed)) break
    lines.push(line)
  }
  return lines.join('\n')
}

function possibleNames(text: string): string[] {
  // A line break can separate two recommendations. Never join adjacent bullets.
  const names: string[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const bare = /^(?:[-*•]|\d+[.)])\s+([^*:]{3,52})$/u.exec(line.trim())?.[1]
    if (bare) names.push(bare.trim())
    for (const match of line.matchAll(recommendation)) names.push(match[1]!)
    const item = line.replace(/^\s*[-*]\s+\*\*([^*]{1,52}):\*\*/u, '')
    names.push(...extractBusinessNameCandidates(item))
  }
  return names
}

type Site = { name: string; domain: string; citingAnswers: number; trusted: boolean }

/** Discover spellings before counting, so an unformatted mention in an earlier
 * answer gets the same credit as a later heading. No guessed domain or pin. */
export async function rankMentionedCompetitors(
  options: BuildCompetitorSuggestionsOptions,
  ranking: NonNullable<BuildCompetitorSuggestionsOptions['mentionRanking']>,
  candidates: readonly CompetitorSuggestion[],
  classifications: ReadonlyMap<string, CompetitorLandscapeSurfaceClass>,
  yieldToEventLoop: () => Promise<void>,
): Promise<MentionedCompetitor[]> {
  const own = compileBrandAliases(ranking.ownNames)
  const owned = [options.project.domain, ...(options.project.domains ?? [])]
  const excluded = new Set(sourceNames)
  const sites = new Map<string, Site>()
  const byDomain = new Map(candidates.map(row => [row.domain, row]))
  const tracked = new Map(options.tracked.map(row => [normalizeCompetitorDomain(row.domain), row]))
  const identityKeys = [...owned, ...tracked.keys()].map(domain => brandKeyFromText(brandLabelFromDomain(domain)))
  for (const domain of new Set([...byDomain.keys(), ...classifications.keys(), ...tracked.keys()])) {
    await yieldToEventLoop()
    const candidate = byDomain.get(domain)
    const pin = tracked.get(domain)
    const surface = classifications.get(domain)
    const aliases = competitorBrandAliases(pin ?? { domain })
    const domainName = brandLabelFromDomain(domain)
    const trusted = Boolean(pin || surface === 'direct-competitor')
    const paired = candidate?.names.filter(item => item.pairedAnswers && plausibleName(item.name)) ?? []
    if (!trusted) {
      if ((surface && surface !== 'unknown') || excluded.has(brandKeyFromText(domainName))
        || candidate?.reason === 'shared-host' || candidate?.reason === 'claimed-by-alias') {
        for (const alias of [...aliases, ...paired.map(item => item.name)]) excluded.add(brandKeyFromText(alias))
        continue
      }
    }
    // A directory can link many independent companies. An arbitrary link label
    // must neither merge those companies nor rename a tracked business.
    const approved = compileBrandAliases(aliases)
    const aligned = paired.filter(item => approved.keys.has(brandKeyFromText(item.name))
      || hasDomainLabelAffinity(item.name, domain, identityKeys))
    if (!trusted && !aligned.length) continue
    aliases.push(...aligned.map(item => item.name))
    const name = (trusted ? aligned.at(0) : aligned.find(item => brandKeyFromText(item.name) !== brandKeyFromText(domainName)))?.name
      ?? aligned.at(0)?.name ?? pin?.aliases?.at(0) ?? domainName
    const site = { name, domain, citingAnswers: candidate?.citingAnswers ?? 0, trusted }
    for (const alias of aliases) {
      const key = brandKeyFromText(alias)
      const previous = sites.get(key)
      if (previous?.trusted && !trusted) continue
      if (previous && previous.domain !== domain && !trusted) excluded.add(key)
      else sites.set(key, site)
    }
  }

  const names = new Map<string, string>()
  const known = compileBrandAliases([...sites.keys()])
  const answers: string[] = []
  for (const answer of options.answers) {
    await yieldToEventLoop()
    const text = answerBody(answer.answerText)
    if (!text) continue
    answers.push(text)
    for (const anchor of extractAnswerTextAnchors(text)) {
      if (competitorDomainProjectClaim(hostOf(anchor.source) ?? '', owned)
        || findOwnedUrlPrefix(anchor.source, options.project.ownedUrlPrefixes ?? [])) {
        excluded.add(brandKeyFromText(anchor.text))
      }
    }
    for (const name of possibleNames(text)) {
      const key = brandKeyFromText(name)
      if (key.length < MIN_BRAND_ALIAS_KEY_LENGTH || names.has(key) || excluded.has(key)
        || !plausibleName(name) || matcherMatchesText(own, name)) continue
      // A longer heading that already contains a resolved name is one company.
      if (!sites.has(key) && aliasOccurrencesAsWritten(known, name).size) continue
      names.set(key, name)
    }
  }
  const matcher = compileBrandAliases([...sites.keys(), ...names.keys()])
  const rows = new Map<string, MentionedCompetitor>()
  for (const answer of answers) {
    await yieldToEventLoop()
    const seen = new Set<string>()
    const matches = aliasOccurrencesAsWritten(matcher, answerProseForMentions(answer))
    for (const [key, occurrences] of matches) {
      const site = sites.get(key)
      const identity = site?.domain ?? key
      if (seen.has(identity) || (!site?.trusted && excluded.has(key)) || own.keys.has(key)) continue
      const name = site?.name ?? names.get(key) ?? occurrences[0]!.join(' ')
      if (matcherMatchesText(own, name)) continue
      seen.add(identity)
      const row = rows.get(identity) ?? {
        name, answerCount: 0, domain: site?.domain ?? null, citingAnswers: site?.citingAnswers ?? null,
      }
      row.answerCount++
      rows.set(identity, row)
    }
  }
  return [...rows.values()]
    .filter(row => row.answerCount >= options.minAnswers)
    .sort((a, b) => b.answerCount - a.answerCount || (b.citingAnswers ?? 0) - (a.citingAnswers ?? 0) || compareText(a.name, b.name))
    .slice(0, ranking.limit)
}
