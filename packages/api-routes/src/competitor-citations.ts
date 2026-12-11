import { sql } from 'drizzle-orm'
import { externalCitationEvidence } from '@canonry/canonry-contracts'
import { parseJsonColumn, projects, querySnapshots, runs } from '@canonry/canonry-db'
import { readStoredGroundingSources } from './snapshot-competitor-refresh.js'

// Join snapshots to runs and projects. An explicit empty list stays empty.
// Only legacy answers with neither a backfill override nor a dispatch pin
// fall back to the project settings.
export const citationPrefixes = sql<string>`coalesce(
  json_extract(coalesce(${querySnapshots.rescoredOwnership}, ${runs.citationOwnership}), '$.ownedUrlPrefixes'),
  ${projects.ownedUrlPrefixes}
)`

// Project only links, never the provider payload. Ordinary domain-only
// projects skip the raw JSON entirely.
const hasPrefixes = sql`${citationPrefixes} != '[]'`
export const competitorLinkColumns = {
  citationPrefixes,
  citedUrls: sql`case when ${hasPrefixes} then ${querySnapshots.citedUrls} end`.mapWith(querySnapshots.citedUrls),
  citationGrounding: sql<string | null>`case when ${hasPrefixes} then case when json_valid(${querySnapshots.rawResponse})
    then json_object('groundingSources', json_extract(${querySnapshots.rawResponse}, '$.groundingSources')) end end`,
}

/** Preserve the metric's domain denominator, excluding only hosts explained entirely by owned links. */
export function competitorCitationDomains(row: {
  citedDomains: string[]
  citedUrls: string[] | null
  citationPrefixes: string
  citationGrounding: string | null
}): string[] {
  if (row.citationPrefixes === '[]') return row.citedDomains
  const sources = readStoredGroundingSources(row.citationGrounding)
  return externalCitationEvidence(row, sources, parseJsonColumn<string[]>(row.citationPrefixes, [])).citedDomains
}
