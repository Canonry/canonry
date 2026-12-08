import { z } from 'zod'
import { citationStateSchema } from './run.js'
import { projectSearchSnapshotMeasurementSchema } from './composites.js'
import { queryClassSchema } from './query-class.js'
import { fraction } from './ratio-unit.js'
import { seoMarketRankingSchema, seoRankedKeywordSchema } from './seo.js'
import { isSensitiveDiagnosticQueryKey } from './log-redaction.js'
import { stripTrackingUrlQuery } from './url-normalize.js'

const signedParameter = /^(?:auth|sig(?:nature)?|policy|key-pair-id|awsaccesskeyid|x-amz-.+|x-goog-.+|preview_nonce)$/i

export function isPrivateWebflowUrlKey(key: string, value?: string): boolean {
  // Public policy names are common. Treat opaque CDN policy payloads as credentials.
  if (key.toLowerCase() === 'policy' && value && /^[a-z][a-z-]{0,31}$/i.test(value)) return false
  return signedParameter.test(key) || isSensitiveDiagnosticQueryKey(key)
}

export function hasPrivateWebflowUrlFields(url: URL): boolean {
  return Boolean(url.username || url.password || [...url.searchParams].some(([key, value]) => isPrivateWebflowUrlKey(key, value)))
}

/** Canonical join key for public URL evidence. Aliases and other hosts remain distinct. */
export function webflowSeoUrlKey(input: string | null | undefined): string | null {
  if (!input) return null
  try {
    const url = new URL(input)
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || hasPrivateWebflowUrlFields(url)) return null
    return url.origin + url.pathname + stripTrackingUrlQuery(url)
  } catch {
    return null
  }
}

const count = z.number().int().nonnegative()
const day = z.iso.date()
const time = z.iso.datetime()
const id = z.string()
const gscMetrics = z.object({
  clicks: count,
  impressions: count,
  ctr: fraction(z.number().nonnegative()).nullable(),
  position: z.number().nonnegative().nullable(),
})

const coverageSchema = z.object({
  state: z.enum(['observed', 'partial', 'stale', 'unavailable', 'unauthorized']),
  sourceAt: time.nullable(),
  matched: count.nullable(),
  returned: count,
  truncated: z.boolean(),
  reason: z.string().nullable(),
  collect: z.string().nullable(),
})
export type WebflowSeoSignalCoverage = z.infer<typeof coverageSchema>

const crawlPage = z.object({
  id,
  url: z.string(),
  resolvedUrl: z.string().nullable(),
  canonicalUrl: z.string().nullable(),
  discoverySource: z.string(),
  fetchState: z.string(),
  httpStatus: count.nullable(),
  fetchedAt: time.nullable(),
  indexabilityState: z.string(),
  indexabilityReasons: z.array(z.string()),
  auditScore: z.number().nullable(),
  depth: count.nullable(),
  inboundOccurrences: count,
  outboundOccurrences: count,
})
const crawlLink = z.object({
  id,
  sourceUrl: z.string(),
  targetUrl: z.string(),
  occurrences: count,
  followableOccurrences: count,
  anchors: z.array(z.string()),
  template: z.boolean().nullable(),
  navigationOccurrences: count.nullable(),
  contentOccurrences: count.nullable(),
  unknownOccurrences: count.nullable(),
})
const finding = z.object({
  code: z.string(),
  summary: z.string(),
  peers: z.array(z.string()),
  evidenceIds: z.array(id).min(1),
})

const searchRow = gscMetrics.extend({
  id, date: day, syncedAt: time, runId: id, page: z.string(), query: z.string(),
  country: z.string().nullable(), device: z.string().nullable(),
})
const searchDaily = gscMetrics.extend({ date: day })
const inspection = z.object({
  id, runId: id.nullable(), url: z.string(), inspectedAt: time,
  indexingState: z.string().nullable(), verdict: z.string().nullable(),
  coverageState: z.string().nullable(), pageFetchState: z.string().nullable(),
  robotsTxtState: z.string().nullable(), referringUrls: z.array(z.string()),
})

const analyticsRow = z.object({
  id, date: day, syncedAt: time, runId: id.nullable(), hostName: z.string(), landingPage: z.string(),
  channel: z.string(), source: z.string(), medium: z.string(), sessions: count,
  propertyId: z.string().nullable(), timeZone: z.string().nullable(),
})
const analyticsOutcome = analyticsRow.omit({ sessions: true }).extend({
  eventName: z.string(), eventCount: count,
})
const analyticsLandingWindow = gscMetrics.extend({
  id, propertyId: z.string(), timeZone: z.string().nullable(), window: z.string(),
  start: day, end: day, observedAt: time, runId: id.nullable(), activeUsers: count,
  rowsCapped: z.boolean(), subjectToThresholding: z.boolean(), dataLossFromOtherRow: z.boolean(),
})
const ranking = z.discriminatedUnion('grain', [
  z.object({ grain: z.literal('vendor-estimate'), jobId: id, profileId: id, profileRevision: count, taskId: id, observedAt: time,
    result: seoRankedKeywordSchema }),
  z.object({ grain: z.literal('observed-market-rank'), jobId: id, profileId: id, profileRevision: count, taskId: id, observedAt: time,
    result: seoMarketRankingSchema }),
])
const backlink = z.object({
  id, grain: z.literal('domain'), targetDomain: z.string(), source: z.string(), release: z.string(), observedAt: time,
  linkingDomains: count, linkingHosts: count, referringDomains: z.array(z.object({ id, domain: z.string(), hosts: count })),
})
const citation = z.object({
  id, runId: id, observedAt: time, url: z.string(), queryId: id.nullable(), query: z.string(),
  provider: z.string(), model: z.string().nullable(), queryClass: queryClassSchema.nullable(),
  planVersionId: id.nullable(),
  /** Measurement targets are answer assignments. They do not each establish attribution to this exact URL. */
  answerMeasurement: projectSearchSnapshotMeasurementSchema.nullable(),
  citationState: citationStateSchema,
  mentioned: z.boolean().nullable(),
})
const trafficObservation = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('crawler'), id, sourceId: id, hour: time, path: z.string(), actor: z.string(), status: count,
    verification: z.string(), hits: count }),
  z.object({ kind: z.literal('referral'), id, sourceId: id, hour: time, path: z.string(), actor: z.string(), status: count,
    evidenceType: z.string(), sourceDomain: z.string(), hits: count }),
])

const sourceWindow = z.object({ from: day, to: day })

export const webflowSeoSignalsSchema = z.object({
  url: z.string(),
  capturedAt: time,
  window: sourceWindow,
  crawl: z.object({
    coverage: coverageSchema, runId: id.nullable(), snapshotId: id.nullable(), attemptId: id.nullable(),
    page: crawlPage.nullable(), incoming: z.array(crawlLink), outgoing: z.array(crawlLink),
    orphan: z.enum(['linked', 'candidate', 'unverified']),
    deadLinks: z.array(z.object({ id, sourceUrl: z.string().nullable(), targetUrl: z.string().nullable(), severity: z.string() })),
  }),
  search: z.object({
    coverage: coverageSchema, grain: z.literal('named-page-query-rows'),
    property: z.string().nullable(), timeZone: z.literal('America/Los_Angeles'),
    rows: z.array(searchRow), daily: z.array(searchDaily),
    observedTotals: gscMetrics.nullable(), inspections: z.array(inspection),
  }),
  analytics: z.object({
    coverage: coverageSchema, grain: z.literal('host-and-landing-page'),
    sessions: count.nullable(), daily: z.array(z.object({ date: day, sessions: count })), rows: z.array(analyticsRow),
    outcomes: z.array(analyticsOutcome),
  }),
  rankings: z.object({ coverage: coverageSchema, rows: z.array(ranking) }),
  backlinks: z.object({ coverage: coverageSchema, rows: z.array(backlink) }),
  citations: z.object({ coverage: coverageSchema, rows: z.array(citation) }),
  traffic: z.object({ coverage: coverageSchema, rows: z.array(trafficObservation) }),
  findings: z.array(finding),
})
export type WebflowSeoSignalsDto = z.infer<typeof webflowSeoSignalsSchema>

export const webflowSeoProjectSignalsSchema = z.object({
  capturedAt: time, window: sourceWindow,
  search: z.object({
    coverage: coverageSchema, grain: z.literal('property'), property: z.string().nullable(),
    timeZone: z.literal('America/Los_Angeles'),
    totals: gscMetrics.nullable(), daily: z.array(searchDaily.extend({ id, sourceAt: time })),
  }),
  gaSearchLanding: z.object({
    coverage: coverageSchema, grain: z.literal('property-window'), windows: z.array(analyticsLandingWindow),
  }),
  traffic: z.object({
    coverage: coverageSchema, grain: z.literal('source-and-path'), rows: z.array(trafficObservation),
  }),
})
export type WebflowSeoProjectSignalsDto = z.infer<typeof webflowSeoProjectSignalsSchema>
