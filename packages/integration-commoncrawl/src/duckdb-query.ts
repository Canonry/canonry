import { forwardDomain, reverseDomain } from './reverse-domain.js'
import type { BacklinkRow, DomainRanks } from './types.js'

export interface QueryOptions {
  vertexPath: string
  edgesPath: string
  targets: string[]
  limitPerTarget?: number
  duckdb: unknown
}

interface DuckDbModule {
  DuckDBInstance: {
    create(path: string): Promise<DuckDbInstance>
  }
}
interface DuckDbInstance {
  connect(): Promise<DuckDbConnection>
  closeSync?: () => void
}
interface DuckDbConnection {
  runAndReadAll(sql: string): Promise<DuckDbResultReader>
  closeSync?: () => void
  disconnectSync?: () => void
}
interface DuckDbResultReader {
  getRowObjects(): Record<string, unknown>[]
}

export async function queryBacklinks(opts: QueryOptions): Promise<BacklinkRow[]> {
  if (opts.targets.length === 0) return []

  const reversed = opts.targets.map(reverseDomain)
  const targetList = reversed.map(quote).join(', ')

  const limitClause = opts.limitPerTarget
    ? `QUALIFY row_number() OVER (PARTITION BY t.target_rev_domain ORDER BY v.num_hosts DESC) <= ${Math.floor(opts.limitPerTarget)}`
    : ''

  const sql = `
    WITH vertices AS (
      SELECT * FROM read_csv(
        ${quote(opts.vertexPath)},
        delim='\t', header=false,
        columns={'id':'BIGINT','rev_domain':'VARCHAR','num_hosts':'BIGINT'}
      )
    ),
    targets AS (
      SELECT v.id AS target_id, v.rev_domain AS target_rev_domain
      FROM vertices v
      WHERE v.rev_domain IN (${targetList})
    ),
    inbound AS (
      SELECT e.from_id, e.to_id
      FROM read_csv(
        ${quote(opts.edgesPath)},
        delim='\t', header=false,
        columns={'from_id':'BIGINT','to_id':'BIGINT'}
      ) e
      WHERE e.to_id IN (SELECT target_id FROM targets)
    )
    SELECT
      t.target_rev_domain,
      v.rev_domain AS linking_rev_domain,
      v.num_hosts
    FROM inbound i
    JOIN targets t ON t.target_id = i.to_id
    JOIN vertices v ON v.id = i.from_id
    ${limitClause}
    ORDER BY t.target_rev_domain, v.num_hosts DESC
  `

  const rows = await readRows(opts.duckdb, sql)

  return rows.map((r) => ({
    targetDomain: forwardDomain(String(r['target_rev_domain'])),
    linkingDomain: forwardDomain(String(r['linking_rev_domain'])),
    numHosts: Number(r['num_hosts']),
  }))
}

export interface DomainRanksQueryOptions {
  ranksPath: string
  targets: string[]
  duckdb: unknown
}

/**
 * Reads where each target stands in the release's domain ranking, in one pass
 * over the file. A target the file does not rank is left out of `rows`. Columns
 * are picked by name, because later releases add one.
 */
export async function queryDomainRanks(opts: DomainRanksQueryOptions): Promise<DomainRanks> {
  if (opts.targets.length === 0) return { sitesInRelease: 0, rows: [] }

  const targetList = opts.targets.map(target => quote(reverseDomain(target))).join(', ')
  // Every other site shares the one row with no domain, so the highest place is the number of ranked sites.
  const rows = await readRows(opts.duckdb, `
    SELECT
      CASE WHEN "#host_rev" IN (${targetList}) THEN "#host_rev" END AS rev_domain,
      max("#harmonicc_pos") AS place,
      max("#harmonicc_val") AS centrality
    FROM read_csv(${quote(opts.ranksPath)}, delim='\t', header=true, quote='', escape='', comment='')
    GROUP BY 1
  `)

  let sitesInRelease = 0
  const ranked: DomainRanks['rows'] = []
  for (const row of rows) {
    const rank = Number(row['place'])
    sitesInRelease = Math.max(sitesInRelease, rank)
    const domain = row['rev_domain']
    if (typeof domain !== 'string') continue
    ranked.push({ domain: forwardDomain(domain), rank, harmonicCentrality: Number(row['centrality']) })
  }
  return { sitesInRelease, rows: ranked }
}

async function readRows(duckdb: unknown, sql: string): Promise<Record<string, unknown>[]> {
  const instance = await (duckdb as DuckDbModule).DuckDBInstance.create(':memory:')
  const conn = await instance.connect()
  try {
    const reader = await conn.runAndReadAll(sql)
    return reader.getRowObjects()
  } finally {
    conn.disconnectSync?.()
    conn.closeSync?.()
    instance.closeSync?.()
  }
}

function quote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`
}
