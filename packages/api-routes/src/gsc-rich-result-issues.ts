import crypto from 'node:crypto'
import { compareText, latestPageInspections, MAX_RICH_RESULT_ISSUE_PAGES, richResultSeverityRank, worseRichResultSeverity, type GscRichResultIssue, type GscRichResultIssuesDto } from '@canonry/canonry-contracts'

/** One saved URL inspection. `richResultIssues` is null when it does not say. */
export interface RichResultInspection {
  url: string
  indexingState: string | null
  crawlTime: string | null
  inspectedAt: string
  richResultIssues: GscRichResultIssue[] | null
}

/** The same problem keeps this id across inspections, whatever pages it is on. */
export function richResultIssueKey(richResultType: string, message: string): string {
  return crypto.createHash('sha256').update(JSON.stringify([richResultType, message])).digest('hex').slice(0, 16)
}

/**
 * Group the rich result problems of each page. `latest` is every address's newest
 * inspection and `readable` its newest one that says which problems it has. Several
 * addresses are one page, and one of them speaks for it, by the coverage summary's rule.
 * A page whose newest inspection does not say counts as unknown and keeps the problems
 * it last had: dropping them would read as fixed.
 */
export function buildRichResultIssues(
  latest: readonly RichResultInspection[],
  readable: readonly RichResultInspection[],
  projectDomain: string,
): GscRichResultIssuesDto {
  const lastRead = latestPageInspections(readable, projectDomain)

  const groups = new Map<string, GscRichResultIssuesDto['issues'][number]>()
  let pagesChecked = 0
  let pagesUnknown = 0
  let lastInspectedAt: string | null = null
  for (const [page, { latest: newest }] of [...latestPageInspections(latest, projectDomain)].sort(([a], [b]) => compareText(a, b))) {
    if (lastInspectedAt === null || newest.inspectedAt > lastInspectedAt) lastInspectedAt = newest.inspectedAt
    if (newest.richResultIssues === null) pagesUnknown += 1
    else pagesChecked += 1
    const row = newest.richResultIssues === null ? lastRead.get(page)?.latest ?? newest : newest
    for (const issue of row.richResultIssues ?? []) {
      const key = richResultIssueKey(issue.richResultType, issue.message)
      let group = groups.get(key)
      if (!group) {
        group = { key, richResultType: issue.richResultType, message: issue.message, severity: issue.severity, affectedPages: 0, pages: [] }
        groups.set(key, group)
      }
      group.severity = worseRichResultSeverity(group.severity, issue.severity)
      group.affectedPages += 1
      if (group.pages.length < MAX_RICH_RESULT_ISSUE_PAGES) {
        group.pages.push({ url: row.url, itemCount: issue.itemCount, itemNames: issue.itemNames, crawlTime: row.crawlTime, inspectedAt: row.inspectedAt })
      }
    }
  }
  const issues = [...groups.values()].sort((a, b) => richResultSeverityRank(b.severity) - richResultSeverityRank(a.severity)
    || b.affectedPages - a.affectedPages || compareText(a.message, b.message) || compareText(a.key, b.key))
  return { pagesChecked, pagesUnknown, lastInspectedAt, issues }
}
