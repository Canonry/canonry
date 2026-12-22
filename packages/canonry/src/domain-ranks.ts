import { and, eq, inArray } from 'drizzle-orm'
import { backlinkDomainRanks, competitors, type DatabaseClient } from '@canonry/canonry-db'
import { describeError, domainAuthorityScore, normalizeProjectDomain } from '@canonry/canonry-contracts'
import type { queryDomainRanks } from '@canonry/canonry-integration-commoncrawl'
import { createLogger } from './logger.js'

const log = createLogger('DomainRanks')

export interface DomainRanksInput {
  release: string
  ranksPath: string
  domains: readonly string[]
  duckdb: unknown
  queryDomainRanks: typeof queryDomainRanks
  now: () => Date
}

/** The competitor domains to rank beside the projects' own, for one project or all of them. */
export function competitorDomains(db: DatabaseClient, projectId?: string): string[] {
  return db
    .selectDistinct({ domain: competitors.domain })
    .from(competitors)
    .where(projectId === undefined ? undefined : eq(competitors.projectId, projectId))
    .all()
    .map(row => row.domain)
}

/** The domains this release has not been read for yet. */
export function domainsWithoutRank(db: DatabaseClient, release: string, domains: readonly string[]): string[] {
  const wanted = [...new Set(domains.map(normalizeProjectDomain).filter(Boolean))]
  if (wanted.length === 0) return []
  const stored = new Set(db
    .select({ domain: backlinkDomainRanks.domain })
    .from(backlinkDomainRanks)
    .where(and(eq(backlinkDomainRanks.releaseId, release), inArray(backlinkDomainRanks.domain, wanted)))
    .all()
    .map(row => row.domain))
  return wanted.filter(domain => !stored.has(domain))
}

/**
 * Stores each domain's place in the release and the authority score it gives,
 * reading the ranks file once for all of them. A domain the file does not rank
 * is stored without a place, so "not ranked" stays apart from "not read".
 *
 * Domain authority is an extra beside the backlinks: a failure is logged, the
 * stored scores stay as they were, and the caller carries on.
 */
export async function storeDomainRanks(db: DatabaseClient, input: DomainRanksInput): Promise<void> {
  const domains = [...new Set(input.domains.map(normalizeProjectDomain).filter(Boolean))]
  if (domains.length === 0) return
  try {
    const { sitesInRelease, rows } = await input.queryDomainRanks({
      ranksPath: input.ranksPath,
      targets: domains,
      duckdb: input.duckdb,
    })
    if (sitesInRelease === 0) throw new Error(`The ranks file of ${input.release} lists no sites`)
    const ranked = new Map(rows.map(row => [row.domain, row]))
    const fetchedAt = input.now().toISOString()
    db.transaction((tx) => {
      for (const domain of domains) {
        const row = ranked.get(domain)
        const values = {
          rank: row?.rank ?? null,
          harmonicCentrality: row?.harmonicCentrality ?? null,
          domainAuthority: domainAuthorityScore(row?.rank ?? null, sitesInRelease),
          fetchedAt,
        }
        tx.insert(backlinkDomainRanks)
          .values({ domain, releaseId: input.release, ...values })
          .onConflictDoUpdate({ target: [backlinkDomainRanks.domain, backlinkDomainRanks.releaseId], set: values })
          .run()
      }
    })
    log.info('ranks.stored', { release: input.release, domains: domains.length, ranked: rows.length })
  } catch (err) {
    log.warn('ranks.failed', { release: input.release, error: describeError(err) })
  }
}
