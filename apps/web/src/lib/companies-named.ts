import { brandKeyFromText, brandLabelFromDomain, compileBrandAliases, matcherMatchesText } from '@canonry/canonry-contracts'

/** What makes two spellings of a name one company: case, spaces and punctuation aside. */
export function companyKey(name: string): string {
  return brandKeyFromText(name) || name.toLowerCase()
}

/**
 * The companies one answer names, each once: tracked competitors by their domain, as Competitors lists
 * them, then the others. A name that holds the name the server matched for a tracked competitor is that
 * competitor, so "Shipwell" and "Shipwell Inc" add nothing to `shipwell.com`.
 */
export function companiesNamed(answer: {
  mentionedCompetitorDomains?: readonly string[]
  mentionedCompetitorTerms?: readonly string[]
  recommendedCompetitors?: readonly string[]
}): string[] {
  const tracked = [...new Set((answer.mentionedCompetitorDomains ?? []).map(domain => domain.replace(/^www\./, '')))]
  const matched = compileBrandAliases(answer.mentionedCompetitorTerms ?? [])
  const labels = new Set(tracked.map(domain => companyKey(brandLabelFromDomain(domain) || domain)))
  const others = new Map<string, string>()
  for (const raw of answer.recommendedCompetitors ?? []) {
    const name = raw.trim()
    if (!name) continue
    const key = companyKey(name)
    if (labels.has(key) || others.has(key) || matcherMatchesText(matched, name)) continue
    others.set(key, name)
  }
  return [...tracked, ...others.values()]
}
