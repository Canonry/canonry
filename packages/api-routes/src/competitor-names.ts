import { and, desc, eq } from 'drizzle-orm'
import {
  brandKeyFromText, brandLabelFromDomain, competitorBrandAliases, competitorIdentityAliases, effectiveBrandNames,
  normalizeCompetitorAliases, normalizeCompetitorDomain, repeatsAddress, RunKinds,
} from '@canonry/canonry-contracts'
import { projects, querySnapshots, runs, type DatabaseClient } from '@canonry/canonry-db'
import { readStoredCompetitors } from './competitor-writes.js'
import { notProbeRun } from './helpers.js'
import { readMarketCompetitorNames } from './market-competitor-names.js'
import { observedCompetitorNames } from './mention-share-inputs.js'
import { readPublishedMarkets, type MarketPinGroup } from './plan-competitors.js'

/** The most answers, newest first, that say how a name is spelled. */
const SPELLING_ANSWER_LIMIT = 2_000

export interface NamedCompetitor {
  domain: string
  label: string
}

export interface CompetitorNames {
  /** Every competitor tracked now, for the whole project or in one market, and those only an older plan tracked. */
  all: () => NamedCompetitor[]
  /** The name of the competitor at a website. */
  of: (domain: string) => string
  /** The tracked competitor that a name in an answer means, if it means one. */
  inAnswer: (written: string) => NamedCompetitor | undefined
}

interface Rival {
  domain: string
  /** Tracked now, not only by an older plan or a draft. */
  current: boolean
  /** The name someone saved. */
  saved: string | undefined
  /** Every name it answers to, those someone saved first. */
  names: string[]
}

type MarketPin = NonNullable<MarketPinGroup['competitors']>[number]

/**
 * WHAT EVERY PAGE CALLS A COMPETITOR.
 * 1. The name someone saved for it: in the published Advanced plan, else on the project. One that only an older
 *    plan tracked keeps the name it had there.
 * 2. The name AI answers use: their spelling of its address ("RoofCraft", "Hotels.com"), else one detected for its site.
 * 3. Its full address. Never the address without its ending ("roofcraft"), which reads as a misspelled name.
 *
 * A name that could mean two competitors, or the project itself, says too little, so those show their addresses.
 *
 * It reads the project and not a page's filters, so another period or engine never renames a competitor. Clients see
 * these names, so an unpublished draft gives none, unless the caller already shows the draft's competitors and passes
 * them as `unpublished`. It is for display: `competitorBrandAliases` decides what counts as a mention.
 */
export function readCompetitorNames(db: DatabaseClient, projectId: string, unpublished: readonly MarketPin[] = []): CompetitorNames {
  const rivals = readRivals(db, projectId, unpublished)
  const byDomain = new Map(rivals.map(rival => [rival.domain, rival]))
  const project = db.select({
    displayName: projects.displayName, aliases: projects.aliases, canonicalDomain: projects.canonicalDomain, ownedDomains: projects.ownedDomains,
  }).from(projects).where(eq(projects.id, projectId)).get()
  const own = new Set(effectiveBrandNames(project ?? {}).map(brandKeyFromText))
  const isCurrent = (rival: Rival) => Number(rival.current)

  const wordOwners = ownersOf(rivals, rival => [wordOf(rival.domain)], isCurrent)
  let spellings: ReturnType<typeof readSpellings> | undefined
  /** How answers spell a site's address, or the word before its ending unless another competitor has that word too. */
  function spelledName(domain: string, rival?: Rival): string | undefined {
    spellings ??= readSpellings(db, projectId)
    const word = wordOwners.get(wordOf(domain)) === rival ? spellings.get(wordOf(domain)) : undefined
    const address = spellings.get(brandKeyFromText(domain))
    return (address && (!word || address.place < word.place) ? address : word)?.name
  }

  const names = new Map(rivals.map(rival => [
    rival, rival.saved ?? spelledName(rival.domain, rival) ?? writtenName(rival.domain, rival.names) ?? rival.domain,
  ]))
  // A saved name stays, whatever answers call another competitor.
  const nameOwners = ownersOf(rivals, rival => [brandKeyFromText(names.get(rival)!)], rival => isCurrent(rival) * 2 + (rival.saved ? 1 : 0))
  const labelFor = (domain: string, name: string, rival?: Rival) => {
    const key = brandKeyFromText(name)
    return own.has(key) || nameOwners.get(key) !== rival ? domain : name
  }
  const named = new Map(rivals.map(rival => [rival, { domain: rival.domain, label: labelFor(rival.domain, names.get(rival)!, rival) }]))

  let writtenOwners: ReturnType<typeof ownersOf> | undefined
  return {
    all: () => [...named.values()],
    of(domain) {
      const site = normalizeCompetitorDomain(domain)
      const rival = byDomain.get(site)
      return rival ? named.get(rival)!.label : labelFor(site, spelledName(site) ?? site)
    },
    // The whole name must match: "Challenger Motors" is not the competitor "Challenger Homes".
    inAnswer(written) {
      writtenOwners ??= ownersOf(
        rivals, rival => competitorBrandAliases({ domain: rival.domain, aliases: rival.names }).map(brandKeyFromText), isCurrent,
      )
      const key = brandKeyFromText(written)
      const rival = own.has(key) ? undefined : writtenOwners.get(key)
      return rival ? named.get(rival) : undefined
    },
  }
}

const wordOf = (domain: string) => brandKeyFromText(brandLabelFromDomain(domain))

/**
 * The first name that says more than the address. Setup fills in the address for a website added without a name.
 * One without a letter or a digit is no name: nothing tells it from another, and nothing can count it.
 */
function writtenName(domain: string, names: readonly string[]): string | undefined {
  return names.find(name => brandKeyFromText(name) && !repeatsAddress(domain, name))?.trim()
}

function readRivals(db: DatabaseClient, projectId: string, unpublished: readonly MarketPin[]): Rival[] {
  const rivals = new Map<string, Rival>()
  const add = (website: string, names: readonly string[], current: boolean, saved: string | undefined) => {
    const domain = normalizeCompetitorDomain(website)
    const rival = rivals.get(domain)
    if (!rival) rivals.set(domain, { domain, current, saved, names: [...names] })
    // What an older plan or a draft calls a competitor tracked now is not its name.
    else if (rival.current === current) {
      rival.saved ??= saved
      rival.names.push(...names)
    }
  }
  const addPins = (pins: readonly MarketPin[], current: boolean) => {
    for (const pin of pins) {
      const { domain, names } = typeof pin === 'string' ? { domain: pin, names: [] } : { domain: pin.domain, names: [pin.label, ...pin.aliases] }
      add(domain, names, current, writtenName(domain, names))
    }
  }
  const pinsOf = (markets: readonly MarketPinGroup[]) => markets.flatMap(market => market.competitors ?? [])
  const { active, superseded } = readPublishedMarkets(db, projectId)
  addPins(pinsOf(active), true)
  for (const row of readStoredCompetitors(db, projectId)) {
    const typed = normalizeCompetitorAliases(row.aliases)
    add(row.domain, competitorIdentityAliases(row), true, writtenName(row.domain, typed) ?? typed.find(brandKeyFromText))
  }
  addPins(superseded.flatMap(({ groups }) => pinsOf(groups)), false)
  addPins(unpublished, false)
  const detected = readMarketCompetitorNames(db, projectId)
  for (const rival of rivals.values()) rival.names.push(...detected.get(rival.domain) ?? [])
  return [...rivals.values()].sort((left, right) => left.domain.localeCompare(right.domain))
}

/** Which competitor each key belongs to: the one that ranks first among those that have it, or null when two do. */
function ownersOf(
  rivals: readonly Rival[], keysOf: (rival: Rival) => readonly string[], rankOf: (rival: Rival) => number,
): Map<string, Rival | null> {
  const owners = new Map<string, Rival | null>()
  const ranks = new Map<string, number>()
  for (const rival of rivals) {
    const rank = rankOf(rival)
    for (const key of new Set(keysOf(rival))) {
      const first = ranks.get(key) ?? -1
      if (rank < first) continue
      owners.set(key, rank > first ? rival : null)
      ranks.set(key, rank)
    }
  }
  return owners
}

/** How the newest answers spell each company, whichever spelling most of them use, and its place among all of them. */
function readSpellings(db: DatabaseClient, projectId: string): Map<string, { name: string; place: number }> {
  const answers = db.select({ recommendedCompetitors: querySnapshots.recommendedCompetitors })
    .from(runs).innerJoin(querySnapshots, eq(querySnapshots.runId, runs.id))
    .where(and(eq(runs.projectId, projectId), eq(runs.kind, RunKinds['answer-visibility']), notProbeRun()))
    .orderBy(desc(runs.createdAt), desc(runs.id), querySnapshots.id).limit(SPELLING_ANSWER_LIMIT).all()
  const spellings = new Map<string, { name: string; place: number }>()
  for (const { name } of observedCompetitorNames(answers)) {
    const key = brandKeyFromText(name)
    // "Hotels.com" is a name, while "hotels.com" is only an address.
    if (key && name !== name.toLowerCase() && !spellings.has(key)) spellings.set(key, { name, place: spellings.size })
  }
  return spellings
}
