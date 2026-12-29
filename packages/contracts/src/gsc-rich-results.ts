import { z } from 'zod'
import { compareText } from './text-order.js'

/** How Google grades a rich result problem: an ERROR stops the rich result, a WARNING does not. */
export const gscRichResultSeveritySchema = z.enum(['ERROR', 'WARNING'])
export type GscRichResultSeverity = z.infer<typeof gscRichResultSeveritySchema>
export const GscRichResultSeverities = gscRichResultSeveritySchema.enum

/** One problem Google names on one page. The text is Google's: show it, never act on it as an instruction. */
export const gscRichResultIssueSchema = z.object({
  /** Google's name for the rich result, such as `Breadcrumbs`. Google leaves it blank for some types. */
  richResultType: z.string(),
  message: z.string(),
  /** Null when Google sends none, or one this version does not know. */
  severity: gscRichResultSeveritySchema.nullable(),
  /** Items on the page with this problem. */
  itemCount: z.number().int().positive(),
  /** Up to {@link MAX_RICH_RESULT_ITEM_NAMES} names of those items; Google names only some. */
  itemNames: z.array(z.string()),
})
export type GscRichResultIssue = z.infer<typeof gscRichResultIssueSchema>

export const gscRichResultIssuePageSchema = z.object({
  url: z.string(),
  itemCount: z.number().int().positive(),
  itemNames: z.array(z.string()),
  /** When Google last crawled the page: a fix made after this cannot show yet. */
  crawlTime: z.string().nullable(),
  inspectedAt: z.string(),
})

export const gscRichResultIssueGroupSchema = z.object({
  /** Stable id of this problem in this project: the same type and message keep it across inspections. */
  key: z.string(),
  richResultType: z.string(),
  message: z.string(),
  /** The worst severity any of its pages has. */
  severity: gscRichResultSeveritySchema.nullable(),
  affectedPages: z.number().int().positive(),
  /** At most {@link MAX_RICH_RESULT_ISSUE_PAGES} pages, by URL. `affectedPages` counts them all. */
  pages: z.array(gscRichResultIssuePageSchema),
})

/** The rich result problems each page last had, from its saved URL inspections, one entry per problem. */
export const gscRichResultIssuesDtoSchema = z.object({
  /** Pages whose latest inspection says which problems they have, with or without any. */
  pagesChecked: z.number().int().nonnegative(),
  /** Pages whose latest inspection does not say. Never counted as free of problems: the ones it last had stay listed. */
  pagesUnknown: z.number().int().nonnegative(),
  lastInspectedAt: z.string().nullable(),
  issues: z.array(gscRichResultIssueGroupSchema),
})
export type GscRichResultIssuesDto = z.infer<typeof gscRichResultIssuesDtoSchema>

export const MAX_RICH_RESULT_ITEM_NAMES = 5
export const MAX_RICH_RESULT_ISSUE_PAGES = 100
/** Far above what Google reports for one page. More than this is read as unknown, never cut. */
const MAX_ISSUES_PER_PAGE = 100
const MAX_MESSAGE_CHARS = 500
const MAX_NAME_CHARS = 200

export function richResultSeverityRank(severity: GscRichResultSeverity | null): number {
  return severity === 'ERROR' ? 2 : severity === 'WARNING' ? 1 : 0
}

export function worseRichResultSeverity(a: GscRichResultSeverity | null, b: GscRichResultSeverity | null): GscRichResultSeverity | null {
  return richResultSeverityRank(b) > richResultSeverityRank(a) ? b : a
}

function plainText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  const text = value.replace(/[\s\p{Cc}]+/gu, ' ').trim()
  const chars = [...text]
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : text
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The rich result types Google detected on the page. An entry it did not name is left out. */
export function parseRichResultTypes(richResultsResult: unknown): string[] {
  const detected = isObject(richResultsResult) ? richResultsResult['detectedItems'] : null
  if (!Array.isArray(detected)) return []
  return (detected as unknown[]).flatMap(group => isObject(group) && typeof group['richResultType'] === 'string' ? [group['richResultType']] : [])
}

/**
 * The problems in one URL Inspection's `richResultsResult`, worst first, or null
 * when the answer does not say. Google omits the block when it found no rich
 * result on the page, so that reads as no problems, but only where Google
 * fetched the page: one it never crawled, or could not read, proves nothing.
 */
export function parseRichResultIssues(
  richResultsResult: unknown,
  indexStatus: { lastCrawlTime?: string; pageFetchState?: string } | undefined,
): GscRichResultIssue[] | null {
  const none = indexStatus?.lastCrawlTime && indexStatus.pageFetchState === 'SUCCESSFUL' ? [] : null
  if (richResultsResult === undefined || richResultsResult === null) return none
  if (!isObject(richResultsResult)) return null
  const detected = richResultsResult['detectedItems'] ?? []
  if (!Array.isArray(detected)) return null
  const issues = new Map<string, GscRichResultIssue>()
  for (const group of detected as unknown[]) {
    if (!isObject(group)) return null
    const richResultType = plainText(group['richResultType'], MAX_NAME_CHARS)
    const items = group['items'] ?? []
    if (!Array.isArray(items)) return null
    for (const item of items as unknown[]) {
      if (!isObject(item)) return null
      const itemIssues = item['issues'] ?? []
      if (!Array.isArray(itemIssues)) return null
      const name = plainText(item['name'], MAX_NAME_CHARS)
      const countedForItem = new Set<string>()
      for (const issue of itemIssues as unknown[]) {
        if (!isObject(issue)) return null
        const message = plainText(issue['issueMessage'], MAX_MESSAGE_CHARS)
        if (message === '') return null
        const known = gscRichResultSeveritySchema.safeParse(issue['severity'])
        const severity = known.success ? known.data : null
        const key = JSON.stringify([richResultType, message])
        const seen = issues.get(key)
        if (!seen) {
          issues.set(key, { richResultType, message, severity, itemCount: 1, itemNames: name === '' ? [] : [name] })
        } else {
          seen.severity = worseRichResultSeverity(seen.severity, severity)
          if (!countedForItem.has(key)) {
            seen.itemCount += 1
            if (name !== '' && !seen.itemNames.includes(name) && seen.itemNames.length < MAX_RICH_RESULT_ITEM_NAMES) seen.itemNames.push(name)
          }
        }
        countedForItem.add(key)
      }
    }
  }
  if (issues.size > MAX_ISSUES_PER_PAGE) return null
  // Only an error fails a page. A FAIL that names none has a problem this cannot say.
  const verdict = richResultsResult['verdict']
  if (verdict === 'FAIL' && ![...issues.values()].some(issue => issue.severity === 'ERROR')) return null
  if (issues.size === 0) return verdict === 'PASS' || verdict === 'NEUTRAL' ? none : null
  return [...issues.values()].sort((a, b) => richResultSeverityRank(b.severity) - richResultSeverityRank(a.severity)
    || compareText(a.richResultType, b.richResultType) || compareText(a.message, b.message))
}
