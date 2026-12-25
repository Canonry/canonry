import {
  brandKeyFromText, competitorLabelFromDomain, compileBrandAliases, matcherMatchesText, normalizeCompetitorDomain,
} from '@canonry/canonry-contracts'

/** What makes two spellings of a name one company: case, spaces and punctuation aside. */
export function companyKey(name: string): string {
  return brandKeyFromText(name) || name.toLowerCase()
}

/** What every page calls the competitor at a website. */
export type CompetitorNamer = (domain: string) => string

/** A competitor as the server sends it, with the name every page gives it. */
export interface NamedCompetitor {
  domain: string
  label: string
}

/**
 * One name for a tracked competitor on every page. The server picks it (`readCompetitorNames`): the name someone
 * saved, else the one AI answers use, else the full address. A page only looks it up, and never makes one from
 * the address.
 */
export function competitorNamer(rows: readonly NamedCompetitor[] = []): CompetitorNamer {
  const names = new Map(rows.map(row => [normalizeCompetitorDomain(row.domain), row.label]))
  return (domain) => {
    const site = normalizeCompetitorDomain(domain)
    return names.get(site) ?? site
  }
}

/**
 * The companies one answer names, each once: tracked competitors by the name every page gives them, then
 * the others. A name that holds the name the server matched for a tracked competitor is that competitor,
 * so "Shipwell" and "Shipwell Inc" add nothing to `shipwell.com`.
 */
export function companiesNamed(answer: {
  mentionedCompetitorDomains?: readonly string[]
  mentionedCompetitorTerms?: readonly string[]
  recommendedCompetitors?: readonly string[]
}, nameOf: CompetitorNamer): string[] {
  const tracked = [...new Set((answer.mentionedCompetitorDomains ?? []).map(normalizeCompetitorDomain))]
  const matched = compileBrandAliases(answer.mentionedCompetitorTerms ?? [])
  const labels = new Set(tracked.flatMap(domain => [nameOf(domain), competitorLabelFromDomain(domain), domain]).map(companyKey))
  const others = new Map<string, string>()
  for (const raw of answer.recommendedCompetitors ?? []) {
    const name = raw.trim()
    if (!name) continue
    const key = companyKey(name)
    if (labels.has(key) || others.has(key) || matcherMatchesText(matched, name)) continue
    others.set(key, name)
  }
  return [...new Set([...tracked.map(nameOf), ...others.values()])]
}
