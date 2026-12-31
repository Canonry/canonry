import { z } from 'zod'
import { aiReferralEngineSchema } from './ai-referral-engine.js'
import { trafficPathClassSchema } from './traffic.js'
import type { TrafficPathClass } from './traffic-path.js'

/**
 * The per-page read (`GET /projects/:name/traffic/pages`): for each page
 * path, AI crawler hits, AI user fetches, AI referral arrivals and the
 * answers that cite the page, over one window. It replaces three traffic
 * reads, two cited-page reads and a client-side join.
 */

export const TRAFFIC_PAGES_DEFAULT_LIMIT = 100
export const TRAFFIC_PAGES_MAX_LIMIT = 1000
/** The window when `since` is left out: the 30 days of whole hours that end with the hour holding `until`. */
export const TRAFFIC_PAGES_DEFAULT_WINDOW_DAYS = 30

/**
 * Row order, largest first. `cited` (default): non-brand cited answers
 * (unclassified ones when the project cannot classify queries), then organic
 * AI referral arrivals, AI user fetches, AI crawler hits, branded and then
 * unclassified cited answers. `arrivals` leads with organic arrivals
 * (`aiReferralOrganicArrivals`), so paid clicks never move a page up;
 * `user-fetches` and `crawls` lead with their own figure. Each then follows
 * the `cited` order. Ties by path. A figure that `engine` leaves null on
 * every row orders none of them, so the next key decides.
 */
export const trafficPagesSortSchema = z.enum(['cited', 'arrivals', 'user-fetches', 'crawls'])
export type TrafficPagesSort = z.infer<typeof trafficPagesSortSchema>
export const TrafficPagesSorts = trafficPagesSortSchema.enum

/** Whether the observed bounds of one capable Worker span the requested hours. Today (UTC) may still be open. */
export const webBotAuthCoverageSchema = z.enum(['unmeasured', 'partial', 'full'])
export type WebBotAuthCoverage = z.infer<typeof webBotAuthCoverageSchema>
export const WebBotAuthCoverages = webBotAuthCoverageSchema.enum

/**
 * How the read put each cited answer in a query class.
 * - `plan-assignments`: the published measurement plan's frozen assignments
 *   (an Advanced portfolio with a schema-v2 plan);
 * - `brand-names`: the project's brand names and aliases, read against the
 *   query text;
 * - `unavailable`: the project has no usable brand name or alias, so no
 *   answer has a class and every cited answer is `unclassified`.
 */
export const trafficPagesQueryClassBasisSchema = z.enum(['plan-assignments', 'brand-names', 'unavailable'])
export type TrafficPagesQueryClassBasis = z.infer<typeof trafficPagesQueryClassBasisSchema>
export const TrafficPagesQueryClassBases = trafficPagesQueryClassBasisSchema.enum

/** `advanced` when a measurement plan is published; `simple` otherwise. */
export const trafficPagesScopeModeSchema = z.enum(['simple', 'advanced'])
export type TrafficPagesScopeMode = z.infer<typeof trafficPagesScopeModeSchema>
export const TrafficPagesScopeModes = trafficPagesScopeModeSchema.enum

/** A dimension of an Advanced portfolio that a read may be unable to split by. */
export const trafficPagesDimensionSchema = z.enum(['property', 'target', 'market'])
export type TrafficPagesDimension = z.infer<typeof trafficPagesDimensionSchema>
export const TrafficPagesDimensions = trafficPagesDimensionSchema.enum

/** The `pathClass` value that keeps every class. */
export const TRAFFIC_PAGES_ALL_PATH_CLASSES = 'all'

/** What `pathClass` accepts, for error messages. */
export const TRAFFIC_PAGES_PATH_CLASS_HINT = `${TRAFFIC_PAGES_ALL_PATH_CLASSES}, or one or more (comma-separated) of: ${trafficPathClassSchema.options.join(', ')}`

/**
 * Reads `pathClass`: `all` (every class, returned as an empty list) or a
 * comma-separated list of path classes, each once in the order given. Null
 * when the list is empty or names something that is not a class. The route,
 * the CLI and the MCP tool share it.
 */
export function parseTrafficPagesPathClasses(value: string): TrafficPathClass[] | null {
  if (value.trim() === TRAFFIC_PAGES_ALL_PATH_CLASSES) return []
  const classes: TrafficPathClass[] = []
  for (const member of value.split(',').map((part) => part.trim()).filter(Boolean)) {
    const parsed = trafficPathClassSchema.safeParse(member)
    if (!parsed.success) return null
    if (!classes.includes(parsed.data)) classes.push(parsed.data)
  }
  return classes.length > 0 ? classes : null
}

const count = () => z.number().int().nonnegative()
/**
 * A traffic figure: never null without `engine`. With it, null for an
 * unsupported kind or an empty signature-only count without full coverage.
 */
const figure = () => count().nullable()

/**
 * Answers per query class. Branded and non-brand are separate figures and
 * never share a denominator. An Advanced answer whose query is assigned with
 * both classes counts in both (`citations.answersInBothClasses` says how many),
 * so never add `nonBrand` and `branded`. Both are null when the project cannot
 * classify queries (`queryClassBasis: unavailable`).
 */
export const trafficPagesClassCountsSchema = z.object({
  nonBrand: count().nullable(),
  branded: count().nullable(),
  /** Answers whose query has no class: no tracked query text, or no assignment in the plan. Every answer when the project cannot classify. */
  unclassified: count(),
})
export type TrafficPagesClassCounts = z.infer<typeof trafficPagesClassCountsSchema>

/**
 * Hits answered with a Location redirect (301, 302, 303, 307 or 308): hops,
 * not reads or arrivals. Counted apart, never in the figures beside them. A
 * 304 is a served page and status 0 (not observed) is not a proven hop, so
 * neither is here.
 */
export const trafficPagesRedirectHopsSchema = z.object({
  aiCrawler: figure(),
  searchEngineCrawler: figure(),
  aiUserFetch: figure(),
  aiReferral: figure(),
})
export type TrafficPagesRedirectHops = z.infer<typeof trafficPagesRedirectHopsSchema>

/**
 * The traffic figures of one page, or of every page in scope. With `engine`,
 * only the rows of its operator (`scope.engine.operator`), each in the figure
 * it is in without `engine`: Googlebot stays a search-engine crawler under
 * `gemini`. A figure the operator fills no row of is null (`figure`).
 */
const trafficFigures = {
  /** Requests from AI crawlers (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, ...), every verification status, no redirect hops. */
  aiCrawlerHits: figure(),
  /** The part of `aiCrawlerHits` verified through a published IP range or Web Bot Auth signature. */
  aiCrawlerVerifiedHits: figure(),
  /** Requests from classic search-engine crawlers (Googlebot, Bingbot, DuckDuckBot, YandexBot, Baiduspider), no redirect hops. Never in `aiCrawlerHits`. */
  searchEngineCrawlerHits: figure(),
  /** Pages AI products fetched while answering a person (ChatGPT-User, Perplexity-User, ...), no redirect hops. */
  aiUserFetchHits: figure(),
  /**
   * Visitors who arrived from an AI product: no redirect hops, and no file
   * requests (scripts, styles, images) riding a page's referrer. The sum of
   * the organic, paid and unknown arrivals below.
   */
  aiReferralArrivals: figure(),
  /** Arrivals with no paid-attribution evidence: visitors an AI answer sent. `sort=arrivals` ranks by these. */
  aiReferralOrganicArrivals: figure(),
  /** Arrivals carrying paid-attribution evidence, such as an ad click's UTM tags. They never move a page up the order. */
  aiReferralPaidArrivals: figure(),
  /** Arrivals stored before arrivals were split into paid and organic: unknown, never counted as organic. */
  aiReferralUnknownArrivals: figure(),
  redirectHops: trafficPagesRedirectHopsSchema,
}

export const trafficPageEntrySchema = z.object({
  /**
   * The page, written one way: no host, query string or fragment; number,
   * long hex and UUID segments as `:id`, as stored traffic paths are; no
   * trailing slash; escaped one way however a link or log wrote it. So
   * `/pricing/` and `https://acme.example/pricing?ref=x` are the row
   * `/pricing`, `/%7Eteam` is `/~team`, and `/café` is `/caf%C3%A9`. Case
   * counts.
   */
  path: z.string(),
  /** Coarse class of the path: content, sitemap, robots, asset or other. */
  pathClass: trafficPathClassSchema,
  ...trafficFigures,
  /**
   * Answers in scope that cite this page, by query class: one credit per
   * answer, however many links to the page it has. With `engine`, only the
   * answers of its sweep providers. Mentions are a separate signal and are
   * not in this read. Null when no answer in the window had its pages
   * captured (`citations.sweepsWithPages` is 0: no sweep, only answers stored
   * before page capture or from engines that return no sources, or an
   * `engine` no sweep provider answers as): the page's citations were not
   * measured, which is not "cited by no answer".
   */
  citedAnswers: trafficPagesClassCountsSchema.nullable(),
  /**
   * The project's own hosts whose links to this page were cited. A host is
   * the project's own as the answering sweep saw it: the sites a published
   * plan froze for its sweeps, the project's domains now for any other sweep.
   * More than one means the row joins pages of several sites.
   */
  citedHosts: z.array(z.string()),
})
export type TrafficPageEntry = z.infer<typeof trafficPageEntrySchema>

export const trafficPagesResponseSchema = z.object({
  /**
   * The whole UTC hours both halves read, from `since` up to, not including,
   * `until`: the traffic hours that start in it and the sweeps created in it.
   * The hours that start at or after the requested `since`, through the hour
   * that holds the requested `until` (a date-only `until`: through that day).
   * This `until` is exclusive and the parameter is not: sent back as `until`,
   * it reads one hour more. To read the same hours again, pass the hour
   * before it, or page on with `nextCursor`. Timestamp bounds read the hours
   * `GET /traffic/events` reads; a date-only `until` there reads only that
   * day's first hour.
   */
  window: z.object({ since: z.string(), until: z.string() }),
  filters: z.object({
    /** Traffic from this source only. Cited pages are not split by source. */
    sourceId: z.string().nullable(),
    /**
     * Cited pages on this own host or its subdomains only: one of the
     * project's domains, or a site the plan of a sweep in the window froze as
     * its own. Traffic rows keep no host, so it narrows cited pages only.
     */
    domain: z.string().nullable(),
    /** A page and the pages under it (`/faq` matches `/faq/x`, never `/faqs`), written as `path` is. */
    path: z.string().nullable(),
    /** The path classes kept; empty for every class. */
    pathClasses: z.array(trafficPathClassSchema),
    sort: trafficPagesSortSchema,
    /**
     * Both halves narrowed to one answer engine (`scope.engine` says what
     * stands for it in each); null when the read covers every engine.
     */
    engine: aiReferralEngineSchema.nullable(),
  }),
  scope: z.object({
    mode: trafficPagesScopeModeSchema,
    planRevision: z.number().int().nullable(),
    queryClassBasis: trafficPagesQueryClassBasisSchema,
    /**
     * Dimensions this read cannot split by. Traffic rows keep no host or
     * Property, so an Advanced portfolio's Property, Target and market are
     * here: the read is project-wide for Simple and Advanced alike. Locations
     * are not listed because no portfolio splits a page by them here either:
     * cited answers count every location's answers together. Engines are not
     * listed because `engine` narrows both halves to one.
     */
    unavailableDimensions: z.array(trafficPagesDimensionSchema),
    /**
     * What stands for `filters.engine` in each half; null without it. The
     * traffic figures count the rows of `operator`, the company the traffic
     * rules name for each bot and referrer (OpenAI for `chatgpt`), and a
     * figure none of its rows fill is null. Cited answers count the answers
     * of `sweepProviders`, in the sweeps that hold one. Empty when no sweep
     * provider answers as the engine: then no sweep is in scope and every
     * row's `citedAnswers` is null.
     */
    engine: z.object({
      /** The engine's display name (`ChatGPT`). */
      label: z.string(),
      operator: z.string(),
      sweepProviders: z.array(z.string()),
    }).nullable(),
  }),
  /**
   * Totals over every page in scope, all filters applied, not only this page
   * of rows. `engine` narrows the figures, never the coverage below: that
   * describes the selected sources.
   */
  traffic: z.object({
    ...trafficFigures,
    /**
     * Present for engines with signature-only figures. Only full permits a
     * measured zero. The bounds cannot establish uptime or how often the
     * agent signs requests. Recorded hits count even with partial coverage.
     */
    webBotAuthCoverage: webBotAuthCoverageSchema.optional(),
    /** The earliest stored traffic hour of the selected sources, in any window; null when none was ever stored. Hours before it read 0 because nothing was recording. */
    coverageStart: z.string().nullable(),
    /**
     * How far the selected sources were read (their newest sync). Hours after
     * it read 0 because they were not read yet. Null when none has synced, and
     * also when a selected source pushes its events as they happen (a
     * Cloudflare Worker): such a source has no sync point to report.
     */
    recordedThrough: z.string().nullable(),
    /**
     * How far every selected source with a sync point was read (their oldest
     * sync). A source whose syncs keep failing holds it still while the others
     * move on. A source that has never synced has no sync point, so it is not
     * here: `sourcesNeverSynced` counts it. A source that pulls a Cloudflare
     * Worker's queue gives its last pull, though its next pull can still
     * bring requests made before it (`partialFrom` holds those hours back).
     * Null when no selected source has a sync point: none has synced, or each
     * pushes its events as they happen (a Cloudflare Worker).
     */
    allSourcesRecordedThrough: z.string().nullable(),
    /**
     * Selected sources that pull their events and have never synced, among
     * those that should have read an hour of the window. Each has read none
     * of it: from the window's first hour, or from the hour it was connected
     * when it collects only from then on, its traffic is missing.
     */
    sourcesNeverSynced: z.number().int().nonnegative(),
    /**
     * The first hour of the window that not every selected source has read,
     * the earliest of: the hour that holds `allSourcesRecordedThrough`; the
     * hour where a source that has never synced should have begun
     * (`sourcesNeverSynced`); and, for a source that pulls a Cloudflare
     * Worker's queue, the hour half an hour before the last time it had taken
     * every request queued, because its next pull can still bring requests
     * made before then. That is its last pull when the pull left nothing
     * waiting, or when its sync took every request waiting when it began and
     * stopped at its deadline, pull cap or empty pulls with no more than 1,000
     * left. Otherwise
     * (the sync stopped early or failed) it is the last pull that found the
     * same queue empty. Without matching queue history the whole window is
     * partial: configured retention does not prove the live queue's oldest request.
     * The window's first hour when that is earlier still. From here to
     * `window.until` the figures can miss a source's traffic, so a 0 there is
     * not a measured 0. Null when every selected source was read through the
     * end of the window, or pushes its events as they happen.
     */
    partialFrom: z.string().nullable(),
    /**
     * Referral hours before this instant were counted by an older rule and
     * can read high; null when none were, or when `engine` leaves the
     * referral figures null. With `engine`, the end of the last hour of its
     * operator's referrals counted that way: a source's change covers every
     * engine at once.
     */
    aiReferralCountingChangedAt: z.string().nullable(),
    /**
     * User-fetch hours before this instant counted browser agents under older
     * rules and can read high or low; null when none did, or with an `engine`
     * whose operator runs no hosted browser agent (only their fetches were
     * counted another way). With `engine`, the end of the last hour of its
     * operator's browser agents counted that way, likely-fake visits included.
     */
    aiUserFetchCountingChangedAt: z.string().nullable(),
  }),
  citations: z.object({
    /**
     * The latest sweep in the window, or null when none is. A multi-location
     * sweep is one sweep. With `engine`, sweeps count only when they hold an
     * answer from one of its sweep providers, here and in `runCount`.
     */
    latestRun: z.object({ id: z.string(), createdAt: z.string() }).nullable(),
    /** Sweeps in the window: completed or partial, never probes or spot checks. */
    runCount: count(),
    /** Sweeps in the window with at least one answer whose pages were captured. */
    sweepsWithPages: count(),
    /**
     * Answers in scope whose engine returns sources and whose pages were
     * captured, by query class: the population the rows' `citedAnswers`
     * are counted from. `engine` narrows it to its sweep providers' answers;
     * the `domain`, `path` and `pathClass` filters do not narrow it.
     */
    answers: trafficPagesClassCountsSchema,
    /** Answers stored before page capture existed. Their pages are unknown, never "cited nothing"; left out of every count. */
    answersPagesNotCaptured: count(),
    /** Answers whose page capture was partial or failed. Their captured pages count. */
    answersPagesIncomplete: count(),
    /** Answers counted under both classes (Advanced plans can assign one query with each class). Always 0 for Simple projects. */
    answersInBothClasses: count(),
    /** The project's own hosts whose pages the rows count. More than one means rows can join pages of several sites. */
    citedHosts: z.array(z.string()),
  }),
  /** Pages that match, across all pages. */
  total: count(),
  returned: count(),
  /** True when another page follows; read it with `nextCursor`. */
  truncated: z.boolean(),
  /**
   * Pass as `cursor`, with the same filters, for the next page; null on the
   * last page. The cursor keeps the first page's window. Once the traffic or
   * sweeps in that window change, its answers would be classed another way
   * (the project's brand names or plan changed), or a change to the project's
   * own sites moves a cited page (sweeps of no published plan read the current
   * sites), a later page is refused with `details.reason: evidence-changed`:
   * read the first page again. To page while sources sync, read it with
   * `since` set to `window.since` and `until` set to `pagingUntil`: that
   * window ends before `traffic.partialFrom` and the current hour, out of
   * reach of routine syncs. It can still change: a sweep in it finishes, the
   * classing or the project's own sites change, a backfill, reclassify or
   * recount rewrites its hours, a paused source is resumed and catches up,
   * or a late pushed batch lands.
   */
  nextCursor: z.string().nullable(),
  /**
   * An `until` for paging while sources sync: the hour before the earlier of
   * `traffic.partialFrom` and the current hour, so a window that ends with it
   * holds no hour a routine sync still writes. Read the first page again with
   * `since` set to `window.since` and `until` set to this. Null on the last
   * page, when this window already ends there, or when no whole hour of it
   * comes before them.
   */
  pagingUntil: z.string().nullable(),
  pages: z.array(trafficPageEntrySchema),
})
export type TrafficPagesResponse = z.infer<typeof trafficPagesResponseSchema>
