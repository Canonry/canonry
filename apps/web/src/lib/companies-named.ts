import { brandKeyFromText, competitorLabelFromDomain, compileBrandAliases, matcherMatchesText, type CompetitorLandscapeResponse } from '@canonry/canonry-contracts'

/** What makes two spellings of a name one company: case, spaces and punctuation aside. */
export function companyKey(name: string): string {
  return brandKeyFromText(name) || name.toLowerCase()
}

/** Names a tracked competitor: `given` is the name it was stored with, where it has one. */
export type CompetitorNamer = (domain: string, given?: string) => string

/**
 * One name for a tracked competitor on every page: the name it was given, else the way answers spell it
 * ("RoofCraft"), else its site without the ending ("roofcraft"). `spellings` come most used first.
 */
export function competitorNamer(spellings: Iterable<string>): CompetitorNamer {
  const spelled = new Map<string, string>()
  for (const raw of spellings) {
    const name = raw.trim()
    const seen = spelled.get(companyKey(name))
    // "Shipwell" beats "shipwell", whichever came first.
    if (name && (seen === undefined || (seen === seen.toLowerCase() && name !== name.toLowerCase()))) spelled.set(companyKey(name), name)
  }
  return (domain, given) => {
    const site = domain.replace(/^www\./, '')
    const label = competitorLabelFromDomain(site)
    const own = given?.trim()
    if (own && own !== label && own.toLowerCase() !== site.toLowerCase()) return own
    return spelled.get(companyKey(label)) ?? label
  }
}

/** The same names, from answers: the spelling most of them use comes first. */
export function competitorNamerFrom(answers: readonly { recommendedCompetitors?: readonly string[] }[]): CompetitorNamer {
  const uses = new Map<string, number>()
  for (const name of answers.flatMap(answer => answer.recommendedCompetitors ?? [])) uses.set(name, (uses.get(name) ?? 0) + 1)
  return competitorNamer([...uses].sort((a, b) => b[1] - a[1]).map(([name]) => name))
}

/** The same names, from a competitor report. It also has the name each competitor was given. */
export function competitorNamerOf(report: Pick<CompetitorLandscapeResponse, 'pinned' | 'observedNames'> | undefined): (domain: string) => string {
  const given = new Map((report?.pinned ?? []).map(row => [row.domain.toLowerCase(), row.label]))
  const nameOf = competitorNamer((report?.observedNames ?? []).map(row => row.name))
  return domain => nameOf(domain, given.get(domain.toLowerCase()))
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
}, nameOf: CompetitorNamer = competitorNamer(answer.recommendedCompetitors ?? [])): string[] {
  const tracked = [...new Set((answer.mentionedCompetitorDomains ?? []).map(domain => domain.replace(/^www\./, '')))]
  const matched = compileBrandAliases(answer.mentionedCompetitorTerms ?? [])
  const labels = new Set(tracked.map(domain => companyKey(competitorLabelFromDomain(domain))))
  const others = new Map<string, string>()
  for (const raw of answer.recommendedCompetitors ?? []) {
    const name = raw.trim()
    if (!name) continue
    const key = companyKey(name)
    if (labels.has(key) || others.has(key) || matcherMatchesText(matched, name)) continue
    others.set(key, name)
  }
  return [...new Set([...tracked.map(domain => nameOf(domain)), ...others.values()])]
}
