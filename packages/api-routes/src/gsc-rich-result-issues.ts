import crypto from 'node:crypto'
import { compareText, MAX_RICH_RESULT_ISSUE_PAGES, richResultSeverityRank, worseRichResultSeverity, type GscRichResultIssue, type GscRichResultIssuesDto } from '@canonry/canonry-contracts'

/** One saved URL inspection. `richResultIssues` is null when it does not say. */
export interface RichResultInspection {
  url: string
  crawlTime: string | null
  inspectedAt: string
  richResultIssues: GscRichResultIssue[] | null
}

/** The same problem keeps this id across inspections, whatever pages it is on. */
export function richResultIssueKey(richResultType: string, message: string): string {
  return crypto.createHash('sha256').update(JSON.stringify([richResultType, message])).digest('hex').slice(0, 16)
}

/**
 * Group the rich result problems of each page's latest inspection. An http://
 * and an https:// address are one page, read from its https inspection, as in
 * the coverage summary.
 */
export function buildRichResultIssues(inspections: readonly RichResultInspection[]): GscRichResultIssuesDto {
  const latest = new Map<string, RichResultInspection>()
  for (const row of inspections) {
    const page = row.url.replace(/^http:\/\//, 'https://')
    const kept = latest.get(page)
    const secure = row.url.startsWith('https://')
    const keptSecure = kept?.url.startsWith('https://') ?? false
    if (!kept || (secure && !keptSecure) || (secure === keptSecure && row.inspectedAt > kept.inspectedAt)) latest.set(page, row)
  }

  const groups = new Map<string, GscRichResultIssuesDto['issues'][number]>()
  let pagesChecked = 0
  let pagesUnknown = 0
  let lastInspectedAt: string | null = null
  for (const row of [...latest.values()].sort((a, b) => compareText(a.url, b.url))) {
    if (lastInspectedAt === null || row.inspectedAt > lastInspectedAt) lastInspectedAt = row.inspectedAt
    if (row.richResultIssues === null) {
      pagesUnknown += 1
      continue
    }
    pagesChecked += 1
    for (const issue of row.richResultIssues) {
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
