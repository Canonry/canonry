import crypto from 'node:crypto'
import { and, eq, inArray, lte } from 'drizzle-orm'
import { latestInspectionByPage, richResultIssueKey, type RichResultInspection } from '@canonry/canonry-api-routes'
import type { DatabaseClient, GscIssuePageState } from '@canonry/canonry-db'
import { gscIssueNotifyState, gscUrlInspections } from '@canonry/canonry-db'
import { compareText, richResultSeverityRank, worseRichResultSeverity, type SearchConsoleIssueAlert } from '@canonry/canonry-contracts'

const MAX_EXAMPLES = 5
const URL_BATCH = 500

type PageStates = Record<string, GscIssuePageState>

const securePage = (url: string): string => url.replace(/^http:\/\//, 'https://')

/** How the saved state names a page: a short hash of its https address. */
export function gscIssuePageKey(url: string): string {
  return crypto.createHash('sha256').update(securePage(url)).digest('hex').slice(0, 16)
}

/** The pages one sweep read. An answer that does not say which problems a page has is left out: it proves nothing. */
export function readSweepInspections(db: DatabaseClient, projectId: string, runId: string): RichResultInspection[] {
  const rows = db.select({
    url: gscUrlInspections.url,
    crawlTime: gscUrlInspections.crawlTime,
    inspectedAt: gscUrlInspections.inspectedAt,
    richResultIssues: gscUrlInspections.richResultIssues,
  }).from(gscUrlInspections)
    .where(and(eq(gscUrlInspections.projectId, projectId), eq(gscUrlInspections.syncRunId, runId)))
    .all()
  // Pick each page's address first: an http answer must not stand in for an https one that does not say.
  return [...latestInspectionByPage(rows).values()]
    .filter(row => row.richResultIssues !== null)
    .sort((a, b) => compareText(a.url, b.url))
}

/** Of these pages, the ones already inspected before the project's baseline: their problems may be old. */
function inspectedBefore(db: Pick<DatabaseClient, 'selectDistinct'>, projectId: string, urls: readonly string[], baselineAt: string): Set<string> {
  const pages = new Set<string>()
  const addresses = urls.flatMap(url => [securePage(url), url.replace(/^https:\/\//, 'http://')])
  for (let start = 0; start < addresses.length; start += URL_BATCH) {
    const rows = db.selectDistinct({ url: gscUrlInspections.url }).from(gscUrlInspections)
      .where(and(
        eq(gscUrlInspections.projectId, projectId),
        inArray(gscUrlInspections.url, addresses.slice(start, start + URL_BATCH)),
        lte(gscUrlInspections.inspectedAt, baselineAt),
      ))
      .all()
    for (const row of rows) pages.add(gscIssuePageKey(row.url))
  }
  return pages
}

export interface GscIssueSweep {
  /** Problems on pages where they were not known before, worst first. */
  issues: SearchConsoleIssueAlert[]
  /** The same problems by page, to remember once someone was told. */
  owed: Record<string, string[]>
}

/**
 * Apply one sweep to the project's saved state and return what is new.
 *
 * | Page in this sweep                             | Its problem           | Result                         |
 * | any, and the project has no state yet          | any                   | baseline: remember, not new    |
 * | first readable answer, inspected before that,  |                       |                                |
 * | or about a crawl before that                   | any                   | baseline for this page         |
 * | first readable answer, otherwise               | any                   | new                            |
 * | known                                          | not remembered        | new                            |
 * | known                                          | remembered            | nothing                        |
 * | known                                          | gone on a newer crawl | forgotten, so a return is new  |
 * | known, answer about an older crawl             | any                   | nothing                        |
 * | not inspected, or an answer that does not say  | -                     | state kept                     |
 */
export function applyGscIssueSweep(db: DatabaseClient, input: {
  projectId: string
  runId: string
  inspections: readonly RichResultInspection[]
  now: string
}): GscIssueSweep {
  return db.transaction((tx) => {
    const { projectId, runId, inspections, now } = input
    const state = tx.select().from(gscIssueNotifyState).where(eq(gscIssueNotifyState.projectId, projectId)).get()
    const pages: PageStates = { ...state?.pages }
    const unknownPages = state ? inspections.filter(row => !pages[gscIssuePageKey(row.url)]).map(row => row.url) : []
    const baseline = state ? Date.parse(state.baselineAt) : null
    const old = state ? inspectedBefore(tx, projectId, unknownPages, state.baselineAt) : null
    const groups = new Map<string, SearchConsoleIssueAlert>()
    const owed: Record<string, string[]> = {}

    for (const row of inspections) {
      const page = gscIssuePageKey(row.url)
      const known = pages[page]
      const crawled = row.crawlTime ? Date.parse(row.crawlTime) : null
      const knownCrawl = known?.crawlTime ? Date.parse(known.crawlTime) : null
      const problems = new Map((row.richResultIssues ?? []).map(issue => [richResultIssueKey(issue.richResultType, issue.message), issue]))
      for (const [key, issue] of problems) {
        const group = groups.get(key) ?? {
          key, richResultType: issue.richResultType, message: issue.message, severity: issue.severity, affectedPages: 0, newPages: 0, examples: [],
        }
        groups.set(key, group)
        group.severity = worseRichResultSeverity(group.severity, issue.severity)
        group.affectedPages += 1
      }
      if (knownCrawl !== null && crawled !== null && crawled < knownCrawl) continue
      if (!known && (old === null || baseline === null || old.has(page) || (crawled !== null && crawled <= baseline))) {
        pages[page] = { crawlTime: row.crawlTime, issues: [...problems.keys()].sort(compareText) }
        continue
      }
      const recrawled = crawled !== null && (knownCrawl === null || crawled > knownCrawl)
      const remembered = (known?.issues ?? []).filter(key => !recrawled || problems.has(key))
      pages[page] = { crawlTime: row.crawlTime ?? known?.crawlTime ?? null, issues: remembered }
      for (const key of problems.keys()) {
        if (remembered.includes(key)) continue
        const group = groups.get(key)!
        group.newPages += 1
        if (group.examples.length < MAX_EXAMPLES) group.examples.push(row.url)
        owed[page] = [...(owed[page] ?? []), key]
      }
    }

    const values = { pages, runId, updatedAt: now }
    tx.insert(gscIssueNotifyState).values({ projectId, baselineAt: now, ...values })
      .onConflictDoUpdate({ target: gscIssueNotifyState.projectId, set: values })
      .run()
    const issues = [...groups.values()].filter(issue => issue.newPages > 0)
      .sort((a, b) => richResultSeverityRank(b.severity) - richResultSeverityRank(a.severity)
        || b.newPages - a.newPages || compareText(a.message, b.message) || compareText(a.key, b.key))
    return { issues, owed }
  }, { behavior: 'immediate' })
}

/** Remember problems a webhook accepted, or that nobody asked to hear about. */
export function rememberGscIssues(db: DatabaseClient, projectId: string, owed: Record<string, string[]>, notifiedAt: string | null): void {
  db.transaction((tx) => {
    const state = tx.select().from(gscIssueNotifyState).where(eq(gscIssueNotifyState.projectId, projectId)).get()
    if (!state) return
    const pages: PageStates = { ...state.pages }
    for (const [page, keys] of Object.entries(owed)) {
      const known = pages[page]
      if (known) pages[page] = { ...known, issues: [...new Set([...known.issues, ...keys])].sort(compareText) }
    }
    tx.update(gscIssueNotifyState).set({ pages, ...(notifiedAt ? { notifiedAt } : {}) })
      .where(eq(gscIssueNotifyState.projectId, projectId)).run()
  }, { behavior: 'immediate' })
}
