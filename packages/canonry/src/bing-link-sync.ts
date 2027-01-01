import { and, eq, gt, isNull, lt } from 'drizzle-orm'
import { bingInboundLinks, bingLinkedPages, bingLinkSyncs, type DatabaseClient } from '@canonry/canonry-db'
import type { BingLinkCounts, BingLinkDetails } from '@canonry/canonry-integration-bing'
import { createLogger } from './logger.js'

const log = createLogger('BingLinkSync')

type Transaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0]

/** Links to a page are read again after this long even when their number stays the same, because one can replace another. */
export const BING_LINKS_REFRESH_DAYS = 7

/**
 * Most calls one sync spends on the links of pages. Each takes two seconds of the
 * account's shared limit, so this is five minutes. The next sync goes on with the rest.
 */
export const BING_LINK_CALLS_MAX_PER_SYNC = 150

/** A count that moved since the last read means links came or went. */
export function bingLinksDue(linksReadAt: string | null, linksReadCount: number | null, linkCount: number, staleBefore: string): boolean {
  return linksReadAt === null || linksReadAt < staleBefore || (linksReadCount !== null && linksReadCount !== linkCount)
}

/**
 * Whether links found now were there before Canonry first looked. A page listed
 * later, or read before, only gains new links.
 */
export function bingLinksPredate(linksReadCount: number | null, firstListedAt: string, firstSyncedAt: string): boolean {
  return linksReadCount === null && firstListedAt <= firstSyncedAt
}

interface BingLinkReads {
  now: () => Date
  readCounts: (page: number) => Promise<BingLinkCounts>
  readLinks: (url: string, page: number) => Promise<BingLinkDetails>
  /** A throttle, a stopped run or a lost sign-in: no later read can work either. */
  endsSection: (err: unknown) => boolean
  requireRunning: (tx: Transaction) => void
  saved: (rows: number) => void
}

interface BingListPage<T> { rows: T[]; pages: number }

/** A Bing list, page by page. An empty page before the last leaves it incomplete: what is missing is not gone. */
async function readList<T>(first: BingListPage<T>, readPage: (page: number) => Promise<BingListPage<T>>) {
  const rows = [...first.rows]
  if (rows.length === 0 && first.pages > 1) return { rows, complete: false }
  for (let page = 1; page < first.pages; page++) {
    const answer = await readPage(page)
    if (answer.rows.length === 0) return { rows, complete: false }
    rows.push(...answer.rows)
  }
  return { rows, complete: true }
}

/**
 * Bing answers with today's list only. Store it, and mark what left it as lost
 * instead of deleting it.
 */
export async function syncBingLinks(db: DatabaseClient, projectId: string, reads: BingLinkReads) {
  const countsPage = (page: number) => reads.readCounts(page).then(answer => ({ rows: answer.Links, pages: answer.TotalPages }))
  const counts = new Map<string, number>()
  const list = await readList(await countsPage(0), countsPage)
  for (const { Url, Count } of list.rows) if (Url) counts.set(Url, Math.max(0, Count ?? 0))
  const listed = [...counts].filter(([, count]) => count > 0)
  const known = and(eq(bingLinkedPages.projectId, projectId), gt(bingLinkedPages.linkCount, 0))
  const outcome = { written: 0, attempts: 0, failures: 0, lastError: undefined as unknown }
  if (!list.complete || (listed.length === 0 && db.select({ url: bingLinkedPages.url }).from(bingLinkedPages).where(known).get())) {
    // Every link gone in one day is far likelier an empty answer than the truth.
    log.warn('incomplete-list-ignored', { projectId, pages: listed.length })
    return outcome
  }

  const listedAt = reads.now().toISOString()
  const live = (url: string) => and(eq(bingInboundLinks.projectId, projectId), eq(bingInboundLinks.url, url), isNull(bingInboundLinks.lostAt))
  db.transaction((tx) => {
    reads.requireRunning(tx)
    tx.insert(bingLinkSyncs).values({ projectId, firstSyncedAt: listedAt, syncedAt: listedAt })
      .onConflictDoUpdate({ target: bingLinkSyncs.projectId, set: { syncedAt: listedAt } }).run()
    for (const [url, linkCount] of listed) {
      tx.insert(bingLinkedPages).values({ projectId, url, linkCount, firstListedAt: listedAt })
        .onConflictDoUpdate({ target: [bingLinkedPages.projectId, bingLinkedPages.url], set: { linkCount } }).run()
    }
    const now = new Set(listed.map(([url]) => url))
    for (const { url, linksReadCount } of tx.select().from(bingLinkedPages).where(known).all()) {
      if (now.has(url)) continue
      // A page whose links were never read stays so: if it returns, its links are not new.
      tx.update(bingLinkedPages).set({ linkCount: 0, ...(linksReadCount === null ? {} : { linksReadAt: listedAt, linksReadCount: 0 }) })
        .where(and(eq(bingLinkedPages.projectId, projectId), eq(bingLinkedPages.url, url))).run()
      tx.update(bingInboundLinks).set({ lostAt: listedAt }).where(live(url)).run()
    }
  }, { behavior: 'immediate' })

  const { firstSyncedAt } = db.select().from(bingLinkSyncs).where(eq(bingLinkSyncs.projectId, projectId)).get()!
  const staleBefore = new Date(reads.now().getTime() - BING_LINKS_REFRESH_DAYS * 86_400_000).toISOString()
  const due = db.select().from(bingLinkedPages).where(known).all()
    .filter(page => bingLinksDue(page.linksReadAt, page.linksReadCount, page.linkCount, staleBefore))
    // Never-read pages first, then the stalest.
    .sort((a, b) => (a.linksReadAt ?? '').localeCompare(b.linksReadAt ?? '') || b.linkCount - a.linkCount)
  let calls = 0
  for (const page of due) {
    if (calls >= BING_LINK_CALLS_MAX_PER_SYNC) break
    const linksPage = (index: number) => {
      calls += 1
      return reads.readLinks(page.url, index).then(answer => ({ rows: answer.Details, pages: answer.TotalPages }))
    }
    const thisPage = and(eq(bingLinkedPages.projectId, projectId), eq(bingLinkedPages.url, page.url))
    const fresh = calls === 0
    let complete = true
    outcome.attempts += 1
    const found = new Map<string, string | null>()
    try {
      const first = await linksPage(0)
      const left = BING_LINK_CALLS_MAX_PER_SYNC - calls
      if (first.pages - 1 > left) {
        // The next sync starts with this page. One that never fits is stored in part, which proves no link lost.
        if (!fresh) {
          outcome.attempts -= 1
          break
        }
        complete = false
      }
      const answer = await readList({ ...first, pages: Math.min(first.pages, left + 1) }, linksPage)
      complete &&= answer.complete
      for (const { Url, AnchorText } of answer.rows) if (Url && !found.has(Url)) found.set(Url, AnchorText || null)
    } catch (err) {
      if (reads.endsSection(err)) throw err
      outcome.failures += 1
      outcome.lastError = err
      // Goes to the back of the queue. Without this, pages Bing always refuses would be all a sync ever asks for.
      const failedAt = reads.now().toISOString()
      db.transaction((tx) => {
        reads.requireRunning(tx)
        tx.update(bingLinkedPages).set({ linksReadAt: failedAt, ...(page.linksReadCount === null ? {} : { linksReadCount: page.linkCount }) }).where(thisPage).run()
      }, { behavior: 'immediate' })
      continue
    }
    const readAt = reads.now().toISOString()
    db.transaction((tx) => {
      reads.requireRunning(tx)
      // Bing counts links here but names none, so this read proves nothing about them.
      if (found.size === 0) {
        tx.update(bingLinkedPages).set({ linksReadAt: readAt }).where(thisPage).run()
        return
      }
      const firstSeenAt = bingLinksPredate(page.linksReadCount, page.firstListedAt, firstSyncedAt) ? null : readAt
      for (const [sourceUrl, anchorText] of found) {
        tx.insert(bingInboundLinks).values({ projectId, url: page.url, sourceUrl, anchorText, firstSeenAt, lastSeenAt: readAt })
          .onConflictDoUpdate({
            target: [bingInboundLinks.projectId, bingInboundLinks.url, bingInboundLinks.sourceUrl],
            set: { anchorText, lastSeenAt: readAt, lostAt: null },
          }).run()
      }
      if (complete) tx.update(bingInboundLinks).set({ lostAt: readAt }).where(and(live(page.url), lt(bingInboundLinks.lastSeenAt, readAt))).run()
      tx.update(bingLinkedPages).set({ linksReadAt: readAt, ...(complete || page.linksReadCount !== null ? { linksReadCount: page.linkCount } : {}) }).where(thisPage).run()
      outcome.written += found.size
    }, { behavior: 'immediate' })
    reads.saved(outcome.written)
  }
  return outcome
}
