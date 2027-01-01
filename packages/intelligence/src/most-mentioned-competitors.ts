import {
  aliasMatchSpans,
  aliasOccurrencesAsWritten,
  answerProseForMentions,
  brandKeyFromText,
  brandLabelFromDomain,
  compareText,
  compileBrandAliases,
  competitorBrandAliases,
  untrackedDomainBrandAliases,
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
  type BrandAliasMatcher,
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
const section = /(?:^|\s)(?:comparisons?(?: table)?|trade[- ]?offs?|add[- ]?ons?|integrations|sync|features|advantages|disadvantages|drawbacks|highlights|limitations|alternatives|recommendations|pricing|pricing plans|use cases|verdict|winner|pros and cons|steps|reviews|coverage|availability|considerations|benefits|options|costs|tips|summary|checklist|conclusion|overview|hours|(?:phone|fax|contact) number|(?:price|cost) range|(?:insurance|plans?) accepted)$/iu
const recommendation = /\b(?:[Rr]ecommend|[Cc]hoose|[Tt]ry|[Cc]onsider|[Pp]ick|[Uu]se)\s+(\p{Lu}[\p{L}\p{N}'’-]+(?:[ \t]+\p{Lu}[\p{L}\p{N}'’-]+){0,4})/gu
const fields = new Set([
  'service', 'services', 'specialties', 'address', 'phone', 'rating', 'contact', 'location', 'website',
  'source', 'sources', 'references', 'calendar sync', 'online booking', 'wait time', 'wait times',
  'wheelchair accessible', 'accessibility', 'book online', 'book now', 'learn more', 'read more',
  'visit website', 'click here', 'contact us', 'call now', 'request a quote', 'cost', 'pros', 'cons',
  'free trial', 'open now', 'good fit', 'free estimates', 'customer support', 'payment processing', 'cost-saving',
])

function plausibleName(name: string): boolean {
  return !instruction.test(name) && !section.test(name) && !fields.has(name.toLowerCase()) && isAutoAliasNameShaped(name)
}

/** Keep examples, structured source metadata and URLs out of name discovery. */
export function mentionRankingAnswerBody(text: string | null): string {
  if (!text) return ''
  if (/^\s*[[{]/u.test(text)) {
    try {
      JSON.parse(text)
      return ''
    } catch { /* A markdown link can also open the answer. */ }
  }
  const lines: string[] = []
  let fenced = false
  let jsonDepth = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      fenced = !fenced
      continue
    }
    if (fenced) continue
    const heading = trimmed.replace(/^#{1,6}\s+/u, '').replaceAll('**', '').replaceAll('__', '')
    // A response can append a pretty-printed source object after its prose.
    if (jsonDepth || /^metadata:\s*[[{]/iu.test(heading) || trimmed.startsWith('{') || /^\[\s*(?:[{"]|$)/u.test(trimmed)) {
      for (const token of trimmed.match(/"(?:\\.|[^"\\])*"|[{}[\]]/gu) ?? []) {
        if (token === '{' || token === '[') jsonDepth++
        if (token === '}' || token === ']') jsonDepth = Math.max(0, jsonDepth - 1)
      }
      continue
    }
    if (/^(?:sources|references|citations)(?:\s+(?:and|&)\s+(?:sources|references|citations))?(?:\s*\([^)]*\))?\s*(?::|$)/iu.test(heading)) break
    if (/^source\s*:?$/iu.test(heading)) break
    if (/^source\s*:/iu.test(heading)) continue
    lines.push(line)
  }
  return lines.join('\n')
}

function possibleNames(text: string): string[] {
  // A line break can separate two recommendations. Never join adjacent bullets.
  const names: string[] = []
  let serviceList = false
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    // A service menu has the same markdown as a list of businesses. Its
    // labels alone cannot establish a new identity. Known names still match
    // the full prose below, as do names established by other recommendations.
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/u.test(line)
    if (!bullet) {
      const heading = line.replaceAll('**', '').trim()
      serviceList = /(?:^#{0,6}\s*|\b(?:following|available|our|these|offers|provides|typical|common)\s+)(?:services|procedures|treatments|features|fees|prices|pricing|rates|packages)(?: include)?[.:]?$/iu.test(heading)
    }
    if (bullet && serviceList) continue
    const bare = /^(?:[-*•]|\d+[.)])\s+([^*:]{3,52})$/u.exec(line.trim())?.[1]
    if (bare) names.push(bare.trim())
    for (const match of line.matchAll(recommendation)) names.push(match[1]!)
    // A list item's separator can sit on either side of the closing bold mark.
    const item = line.replace(/\*\*([^*]{1,52}):\*\*/gu, '**$1**:')
    // The generic layout detector also accepts a dash as a separator. In
    // "Built-in financing" it yields "Built", which then matches ordinary prose.
    const lead = item.trim().replace(/^(?:[-*•]|\d+[.)])\s+(?:\*\*)?/u, '')
    for (const candidate of extractBusinessNameCandidates(item)) {
      if (lead.startsWith(candidate + '-') && /^\p{L}/u.test(lead.slice(candidate.length + 1))) {
        // Keep full hyphenated names such as Bright-Desk, never just Bright.
        const label = /^([^:*]{3,52}?)(?=\*{2}|:|\s[-–—]\s|$)/u.exec(lead)?.[1]
        if (label && /-\p{Lu}/u.test(label)) names.push(label)
        continue
      }
      names.push(candidate)
    }
  }
  return names
}

type Site = { name: string; domain: string; citingAnswers: number; trusted: boolean }

/** A short name earns credit only when written independently of a longer
 * identity, including our own: the longest match at each word wins, left to
 * right, one line at a time. The spans come from the canonical matcher's walk
 * (`aliasMatchSpans`), so its word boundaries and short-name rule hold. */
function distinctMentionKeys(matcher: BrandAliasMatcher, prose: string): Set<string> {
  const found = new Set<string>()
  for (const line of prose.split('\n')) {
    const longestAt = new Map<number, { key: string; end: number }>()
    for (const [key, spans] of aliasMatchSpans(matcher, line)) {
      for (const [start, end] of spans) {
        const best = longestAt.get(start)
        if (!best || end > best.end) longestAt.set(start, { key, end })
      }
    }
    let next = 0
    for (const start of [...longestAt.keys()].sort((left, right) => left - right)) {
      if (start < next) continue
      const best = longestAt.get(start)!
      found.add(best.key)
      next = best.end + 1
    }
  }
  return found
}

/** Discover spellings before counting, so an unformatted mention in an earlier
 * answer gets the same credit as a later heading. No guessed domain or pin. */
export async function rankMentionedCompetitors(
  options: BuildCompetitorSuggestionsOptions,
  ranking: NonNullable<BuildCompetitorSuggestionsOptions['mentionRanking']>,
  candidates: readonly CompetitorSuggestion[],
  classifications: ReadonlyMap<string, CompetitorLandscapeSurfaceClass>,
  yieldToEventLoop: () => Promise<void>,
): Promise<{ mostMentioned: MentionedCompetitor[]; competitorMentions: number; competitorCount: number }> {
  const own = compileBrandAliases(ranking.ownNames)
  const owned = [options.project.domain, ...(options.project.domains ?? [])]
  // A rejected spelling must not return via a new link label or as an
  // uncited competitor. Explicit aliases and canonical domain names still win.
  const blocked = new Set(options.tracked.flatMap(row => (row.blockedAliases ?? []).map(brandKeyFromText)))
  const excluded = new Set([...sourceNames, ...blocked])
  const sites = new Map<string, Site>()
  const byDomain = new Map(candidates.map(row => [row.domain, row]))
  const tracked = new Map(options.tracked.map(row => [normalizeCompetitorDomain(row.domain), row]))
  const identityKeys = [...owned, ...tracked.keys()].map(domain => brandKeyFromText(brandLabelFromDomain(domain)))
  for (const domain of new Set([...byDomain.keys(), ...classifications.keys(), ...tracked.keys()])) {
    await yieldToEventLoop()
    const candidate = byDomain.get(domain)
    const pin = tracked.get(domain)
    const surface = classifications.get(domain)
    const aliases = pin ? competitorBrandAliases(pin) : untrackedDomainBrandAliases(domain)
    const domainName = brandLabelFromDomain(domain)
    const trusted = Boolean(pin || surface === 'direct-competitor')
    const paired = candidate?.names.filter(item => item.pairedAnswers && plausibleName(item.name)) ?? []
    if (!trusted) {
      if ((surface && surface !== 'unknown') || excluded.has(brandKeyFromText(domainName))
        || candidate?.reason === 'claimed-by-alias') {
        // Directory listings name real businesses on a third-party site.
        // Exclude the host's names, leaving unrelated labels unlinked.
        for (const alias of aliases) excluded.add(brandKeyFromText(alias))
        continue
      }
    }
    // Multiple hosts make a site match ambiguous. A recommendation in the
    // prose can still qualify independently, without a site or citation count.
    if (!trusted && candidate?.reason === 'shared-host') continue
    // A directory can link many independent companies. An arbitrary link label
    // must neither merge those companies nor rename a tracked business.
    const approved = compileBrandAliases(aliases)
    const aligned = paired.filter(item => approved.keys.has(brandKeyFromText(item.name))
      || (!blocked.has(brandKeyFromText(item.name)) && hasDomainLabelAffinity(item.name, domain, identityKeys)))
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
    const text = mentionRankingAnswerBody(answer.answerText)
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
  // A product heading (e.g. GAF Present) often repeats its brand in
  // prose. Fold only independently discovered, cited brands. A
  // shared word such as Bright in Bright Dental is insufficient on its own.
  const citedLabels = new Set(candidates.map(row => brandKeyFromText(brandLabelFromDomain(row.domain))))
  for (const [key, name] of names) {
    if (sites.has(key)) continue
    const [first, second] = name.split(/\s+/u)
    if (!first || !second) continue
    const prefix = brandKeyFromText(first)
    if (names.has(prefix) && citedLabels.has(prefix)) names.delete(key)
  }
  const matcher = compileBrandAliases([...sites.keys(), ...names.keys(), ...own.keys])
  const rows = new Map<string, MentionedCompetitor>()
  for (const answer of answers) {
    await yieldToEventLoop()
    const seen = new Set<string>()
    for (const key of distinctMentionKeys(matcher, answerProseForMentions(answer))) {
      const site = sites.get(key)
      const identity = site?.domain ?? key
      if (seen.has(identity) || (!site?.trusted && excluded.has(key)) || own.keys.has(key)) continue
      const name = site?.name ?? names.get(key)
      if (!name || matcherMatchesText(own, name)) continue
      seen.add(identity)
      const row = rows.get(identity) ?? {
        name, answerCount: 0, domain: site?.domain ?? null, citingAnswers: site?.citingAnswers ?? null,
      }
      row.answerCount++
      rows.set(identity, row)
    }
  }
  // The threshold and display cap must never boost the visible brands' shares.
  const all = [...rows.values()]
  const mostMentioned = all
    .filter(row => row.answerCount >= options.minAnswers)
    .sort((a, b) => b.answerCount - a.answerCount || (b.citingAnswers ?? 0) - (a.citingAnswers ?? 0) || compareText(a.name, b.name))
    .slice(0, ranking.limit)
  return { mostMentioned, competitorMentions: all.reduce((sum, row) => sum + row.answerCount, 0), competitorCount: all.length }
}
