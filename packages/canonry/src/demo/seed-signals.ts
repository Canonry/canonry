/**
 * Stored-only data for the public demo.  These records intentionally use .example
 * domains and explicit fixture copy: they are never credentials or live provider
 * responses, and this module never starts a job or makes a network request.
 */
import { demoGscReport } from './gsc-report.js'
import {
  domainAuthorityScore, GA_OVERVIEW_WINDOWS, gaOverviewComparisonRanges, GSC_AI_START_DATE, GSC_STORED_SURFACES, gscAiReportTypeSchema, GscReportScopes, RunKinds, RunStatuses,
  RunTriggers, shiftIsoCalendarDate, type AuditAction,
} from '@canonry/canonry-contracts'
import {
  adsAdGroups,
  adsAds,
  adsCampaigns,
  adsConnections,
  adsInsightsDaily,
  auditLog,
  backlinkDomainRanks,
  backlinkDomains,
  backlinkSummaries,
  bingConnections,
  bingCoverageSnapshots,
  bingKeywordStats,
  bingUrlInspections,
  conversionTrackingContracts,
  gaAcquisitionDaily,
  gaLeadEventsDaily,
  gaMeasurementSyncStates,
  gaPageMetrics,
  gaPageWindows,
  gaSearchLandingPages,
  gaSearchLandingWindows,
  gaTrafficSnapshots,
  gaTrafficSummaries,
  gaTrafficWindowSummaries,
  gbpDailyMetrics,
  gbpKeywordImpressions,
  gbpKeywordMonthly,
  gbpLocations,
  gbpPlaceActions,
  gbpReviewRatings,
  gbpReviews,
  googleConnections,
  gscCoverageSnapshots,
  gscAiPageMonths,
  gscAiPageReads,
  gscSurfaceCoverage,
  gscSurfaceDailyTotals,
  gscDailyTotals,
  gscDataWatermarks,
  gscQueryDailyTotals,
  gscSearchData,
  gscUrlInspections,
  healthSnapshots,
  insights,
  projectNotes,
  runs,
  storedSearchSites,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { DEMO_GA4_PROPERTY_ID, type DemoSeedContext, type DemoSeedProject } from './types.js'
import { seedSiteCrawl } from './seed-site-crawl.js'
import { seedGaReferrals } from './seed-ga-referrals.js'
import { demoDays, seedGaOverview } from './seed-ga-overview.js'
import { seedGscReport } from './seed-gsc-report.js'
import { harborResortsInventory } from './site-inventories/harbor-resorts.js'
import { summitRoofingInventory } from './site-inventories/summit-roofing.js'

const day = (at: Date, offset: number): string => {
  const value = new Date(at)
  value.setUTCDate(value.getUTCDate() + offset)
  return value.toISOString().slice(0, 10)
}

const at = (date: string): string => `${date}T12:00:00.000Z`

export async function seedDemoSignals(db: DatabaseClient, context: DemoSeedContext): Promise<void> {
  for (const [index, project] of [context.simple, context.portfolio].entries()) {
    await seedProjectSignals(db, project, context.now, index)
  }
}

/**
 * GA4's Search Console landing-page report for each supported window. Each
 * Total is GA4's own figure, so it deliberately differs from the sum of the two
 * sample rows: GA4 reports 24 pages and the sample stores two, which the
 * window records as capped, so no surface presents the two as the whole report.
 */
function seedSearchLandingPages(
  db: DatabaseClient,
  input: { projectId: string; prefix: string; syncRunId: string; nowIso: string; now: Date; variant: number },
): void {
  const windows = [['7d', 7, 1], ['28d', 28, 4], ['90d', 90, 12], ['180d', 180, 24]] as const
  for (const [windowKey, days, scale] of windows) {
    const clicks = (140 + input.variant * 25) * scale
    const impressions = (5200 + input.variant * 640) * scale
    db.insert(gaSearchLandingWindows).values({
      id: `${input.prefix}-ga-search-window-${windowKey}`,
      projectId: input.projectId,
      propertyId: DEMO_GA4_PROPERTY_ID,
      windowKey,
      periodStart: day(input.now, -days),
      periodEnd: day(input.now, -1),
      timeZone: 'UTC',
      totalClicks: clicks,
      totalImpressions: impressions,
      totalCtr: clicks / impressions,
      totalAveragePosition: 7.4 - input.variant * 0.6,
      totalActiveUsers: (170 + input.variant * 30) * scale,
      reportRowCount: 24,
      rowsCapped: true,
      syncedAt: input.nowIso,
      syncRunId: input.syncRunId,
      createdAt: input.nowIso,
    }).run()
    const pages = [
      ['/', 0.55, 0.32, 5.1],
      ['/services/', 0.21, 0.27, 7.8],
    ] as const
    for (const [landingPage, clickShare, impressionShare, position] of pages) {
      const pageClicks = Math.round(clicks * clickShare)
      const pageImpressions = Math.round(impressions * impressionShare)
      db.insert(gaSearchLandingPages).values({
        id: `${input.prefix}-ga-search-page-${windowKey}-${landingPage}`,
        projectId: input.projectId,
        windowKey,
        landingPage,
        clicks: pageClicks,
        impressions: pageImpressions,
        ctr: pageClicks / pageImpressions,
        averagePosition: position,
        activeUsers: Math.round(pageClicks * 1.2),
        syncedAt: input.nowIso,
        syncRunId: input.syncRunId,
        createdAt: input.nowIso,
      }).run()
    }
  }
}

async function seedProjectSignals(db: DatabaseClient, project: DemoSeedProject, now: Date, variant: number): Promise<void> {
  const nowIso = now.toISOString()
  const prefix = `demo-signals-${project.id}`
  const gscRunId = `${prefix}-gsc-sync`
  const bingRunId = `${prefix}-bing-inspect-sitemap`
  const gaRunId = `${prefix}-ga-sync`
  const gbpRunId = `${prefix}-gbp-sync`
  const adsRunId = `${prefix}-ads-sync`
  const crawlRunId = `${prefix}-crawl`
  const root = `https://${project.domain}/`
  const attemptId = `${prefix}-crawl-attempt`
  const campaignId = `${prefix}-campaign`
  const groupId = `${prefix}-ad-group`
  const locationName = `locations/demo-${variant + 1}`

  db.insert(runs).values([
    { id: gscRunId, kind: RunKinds['gsc-sync'] },
    { id: bingRunId, kind: RunKinds['bing-inspect-sitemap'] },
    { id: gaRunId, kind: RunKinds['ga-sync'] },
    { id: gbpRunId, kind: RunKinds['gbp-sync'] },
    { id: adsRunId, kind: RunKinds['ads-sync'] },
    { id: crawlRunId, kind: RunKinds['site-audit'] },
  ].map(run => ({ ...run, projectId: project.id, status: RunStatuses.completed, trigger: RunTriggers.manual, startedAt: nowIso, finishedAt: nowIso, createdAt: nowIso }))).run()

  // Safe connection metadata lets the existing status readers render context;
  // neither table holds OAuth material.
  db.insert(googleConnections).values({ id: `${prefix}-gsc`, domain: project.domain, connectionType: 'gsc', propertyId: `sc-domain:${project.domain}`, scopes: [], createdByProjectId: project.id, createdAt: nowIso, updatedAt: nowIso }).run()
  db.insert(bingConnections).values({ id: `${prefix}-bing`, domain: project.domain, siteUrl: root, createdByProjectId: project.id, createdAt: nowIso, updatedAt: nowIso }).run()
  // GA connection rows contain a required private key, so GA status metadata
  // belongs in the demo server's synthetic credential store rather than SQLite.

  const searchTerms = variant === 0
    ? ['roof replacement costs', 'emergency roof repair options']
    : ['family resorts near the coast', 'coastal resort amenities']
  const dates = Array.from({ length: 14 }, (_, i) => day(now, i - 14))
  // The same figures the demo's live AI report shows, so both views agree.
  const aiRange = { startDate: day(now, -95), endDate: day(now, -4) }
  for (const { scope, type } of GSC_STORED_SURFACES) {
    const startDate = scope === GscReportScopes.generativeAi && aiRange.startDate < GSC_AI_START_DATE ? GSC_AI_START_DATE : aiRange.startDate
    if (startDate > aiRange.endDate) continue
    const { rows } = demoGscReport(project, { ...aiRange, startDate, scope, type, limit: '1000' }, now)
    db.insert(gscSurfaceDailyTotals).values(rows.map(row => ({ projectId: project.id, scope, type, date: row.key!, clicks: row.clicks, impressions: row.impressions }))).run()
    db.insert(gscSurfaceCoverage).values({ projectId: project.id, scope, type, coveredFrom: startDate, coveredThrough: aiRange.endDate, syncedAt: nowIso }).run()
  }
  const thisMonth = aiRange.endDate.slice(0, 7)
  const monthStart = thisMonth + '-01'
  const previousMonth = shiftIsoCalendarDate(monthStart, -1)
  for (const [startDate, endDate] of [[previousMonth.slice(0, 7) + '-01', previousMonth], [monthStart, aiRange.endDate]] as const) {
    if (startDate < GSC_AI_START_DATE) continue
    for (const type of gscAiReportTypeSchema.options) {
      const { rows } = demoGscReport(project, { startDate, endDate, type, dimension: 'page', limit: '1000' }, now)
      const month = startDate.slice(0, 7)
      if (rows.length > 0) db.insert(gscAiPageMonths).values(rows.map(row => ({ projectId: project.id, type, month, page: row.key!, clicks: row.clicks, impressions: row.impressions }))).run()
      db.insert(gscAiPageReads).values({ projectId: project.id, type, month, coveredFrom: startDate, coveredThrough: endDate, syncedAt: nowIso }).run()
    }
  }
  const searchDays = dates.map((date, i) => ({
    date, clicks: 34 + i * 3 + variant * 5, impressions: 620 + i * 31 + variant * 55, position: Number((8.8 - i * 0.08).toFixed(2)),
  }))
  for (const [i, { date, clicks, impressions, position }] of searchDays.entries()) {
    db.insert(gscDailyTotals).values({ id: `${prefix}-gsc-total-${date}`, projectId: project.id, date, clicks, impressions, position: position.toFixed(2), createdAt: at(date) }).run()
    for (const [termIndex, query] of searchTerms.entries()) {
      const queryClicks = Math.max(3, Math.round(clicks / (termIndex + 2)))
      const queryImpressions = Math.round(impressions / (termIndex + 2))
      db.insert(gscQueryDailyTotals).values({ id: `${prefix}-gsc-query-${i}-${termIndex}`, projectId: project.id, date, query, clicks: queryClicks, impressions: queryImpressions, position: (7.1 + termIndex + i * 0.03).toFixed(2), syncedAt: nowIso, syncRunId: gscRunId, createdAt: at(date) }).run()
      db.insert(gscSearchData).values({ id: `${prefix}-gsc-page-${i}-${termIndex}`, projectId: project.id, syncRunId: gscRunId, date, query, page: termIndex === 0 ? root : `${root}services/`, country: 'usa', device: 'DESKTOP', clicks: queryClicks, impressions: queryImpressions, ctr: (queryClicks / queryImpressions).toFixed(4), position: (7.1 + termIndex).toFixed(2), createdAt: at(date) }).run()
    }
    db.insert(bingCoverageSnapshots).values({ id: `${prefix}-bing-coverage-${date}`, projectId: project.id, syncRunId: bingRunId, date, indexed: 48 + i, notIndexed: 3, unknown: 2, createdAt: at(date) }).run()
  }
  // Every daily total the sync keeps, and each window's GA4 totals for the overview.
  seedGaOverview(db, { projectId: project.id, prefix, syncRunId: gaRunId, now, variant })
  seedGaChannels(db, { projectId: project.id, prefix, syncRunId: gaRunId, nowIso, now, variant, hostName: project.domain })
  db.insert(storedSearchSites).values({ projectId: project.id, engine: 'google', site: `sc-domain:${project.domain}` }).run()
  db.insert(gscDataWatermarks).values({ projectId: project.id, dataThroughDate: dates.at(-1)!, syncedThroughDate: dates.at(-1)!, updatedAt: nowIso }).run()
  db.insert(gscCoverageSnapshots).values({ id: `${prefix}-gsc-coverage`, projectId: project.id, syncRunId: gscRunId, date: dates.at(-1)!, indexed: 1, notIndexed: 0, unknownPages: 0, verifiedByInspection: 1, derivedFromImpressions: 0, reasonBreakdown: {}, createdAt: nowIso }).run()
  db.insert(gscUrlInspections).values({ id: `${prefix}-gsc-inspection`, projectId: project.id, syncRunId: gscRunId, url: `${root}services/`, indexingState: 'INDEXING_ALLOWED', verdict: 'PASS', coverageState: 'Submitted and indexed', pageFetchState: 'SUCCESSFUL', robotsTxtState: 'ALLOWED', crawlTime: nowIso, lastCrawlResult: 'SUCCESSFUL', isMobileFriendly: true, richResults: ['Sample FAQ'], richResultIssues: [{ richResultType: 'Sample FAQ', message: 'Invalid datetime value for "dateModified"', severity: 'WARNING', itemCount: 1, itemNames: [] }], referringUrls: [root], inspectedAt: nowIso, createdAt: nowIso }).run()
  db.insert(bingKeywordStats).values(searchTerms.map((query, i) => ({ id: `${prefix}-bing-keyword-${i}`, projectId: project.id, query, impressions: 310 - i * 70, clicks: 22 - i * 4, ctr: '0.071', averagePosition: String(6 + i), syncedAt: nowIso, createdAt: nowIso }))).run()
  db.insert(bingUrlInspections).values({ id: `${prefix}-bing-inspection`, projectId: project.id, url: root, httpCode: 200, inIndex: true, lastCrawledDate: dates.at(-2)!, inIndexDate: dates.at(-8)!, inspectedAt: nowIso, syncRunId: bingRunId, createdAt: nowIso, documentSize: 24120, anchorCount: 18, discoveryDate: dates[0]! }).run()
  db.insert(gaMeasurementSyncStates).values({ projectId: project.id, acquisitionStatus: 'ready', acquisitionSyncedAt: nowIso, leadStatus: 'ready', leadSyncedAt: nowIso, leadAttributionScope: 'landing-page', leadEventNames: ['generate_lead'], keyEventNames: ['form_start', 'generate_lead'], searchLandingStatus: 'ready', searchLandingSyncedAt: nowIso, searchLandingAttemptedAt: nowIso, updatedAt: nowIso }).run()
  seedSearchLandingPages(db, { projectId: project.id, prefix, syncRunId: gaRunId, nowIso, now, variant })
  seedGaPageMetrics(db, { projectId: project.id, prefix, syncRunId: gaRunId, nowIso, now, variant })

  const inventory = variant === 0 ? summitRoofingInventory() : harborResortsInventory()
  const guides = inventory.pages.filter(page => page.kind === 'html' && /\/guides\/[^/]+\/$/.test(page.path)).slice(0, 7)
  seedGscReport(db, {
    projectId: project.id,
    pages: [root, ...guides.map(page => new URL(page.path, root).href)],
    days: searchDays,
    createdAt: nowIso,
  })
  const crawl = await seedSiteCrawl(db, { project, prefix, root, crawlRunId, attemptId, nowIso, inventory })
  // The link insight names a page that really carries a broken link, preferring a guide.
  const brokenLinkSource = (crawl.findings.find(finding => finding.sourceNodeKey?.startsWith('/guides/')) ?? crawl.findings.at(0))?.sourceUrl ?? root
  seedLocalAndCommercialSignals(db, { project, prefix, root, gbpRunId, adsRunId, campaignId, groupId, locationName, nowIso, dates, variant })

  // The simple project's health and insights come from its stored sweeps
  // (seed-answer-intelligence.ts). The portfolio's fixed health and opportunity
  // examples have no producing sweep; only its crawl insight names a real run.
  if (variant === 1) {
    db.insert(healthSnapshots).values({ id: `${prefix}-health`, projectId: project.id, overallCitedRate: '0.61', overallMentionRate: '0.74', totalPairs: 42, citedPairs: 26, mentionedPairs: 31, providerBreakdown: { openai: { citedRate: 0.62, mentionRate: 0.76, cited: 13, mentioned: 16, total: 21 }, perplexity: { citedRate: 0.6, mentionRate: 0.71, cited: 13, mentioned: 15, total: 21 } }, createdAt: nowIso }).run()
    db.insert(insights).values([
      { id: `${prefix}-insight-1`, projectId: project.id, type: 'opportunity', severity: 'medium', title: 'Expand service comparison guidance', query: searchTerms[0]!, provider: 'openai', recommendation: { action: 'Draft a comparison section', target: `${root}services/`, reason: 'Sample insight for the public dashboard.' }, cause: { cause: 'Sample answer-history gap', details: 'This is stored sample data.' }, dismissed: false, createdAt: nowIso },
      { id: `${prefix}-insight-2`, projectId: project.id, runId: crawlRunId, type: 'persistent-gap', severity: 'low', title: 'Review one internal link target', query: searchTerms[1]!, provider: 'perplexity', recommendation: { action: 'Repair the illustrative link', target: brokenLinkSource, reason: 'Sample finding for the public dashboard.' }, cause: { cause: 'Sample crawl finding', details: 'This is stored sample data.' }, dismissed: false, createdAt: nowIso },
    ]).run()
  }
  db.insert(auditLog).values([
    { id: `${prefix}-audit-1`, projectId: project.id, actor: 'sample-data', action: 'demo.seeded', entityType: 'project', entityId: project.id, diff: 'Synthetic public demo signals seeded; no provider was contacted.', createdAt: nowIso },
    { id: `${prefix}-audit-2`, projectId: project.id, actor: 'sample-data', action: 'demo.site-health.snapshot', entityType: 'site-crawl', entityId: crawlRunId, diff: 'Synthetic completed crawl graph and findings stored.', createdAt: nowIso },
    { id: `${prefix}-audit-3`, projectId: project.id, actor: 'user:demo-team', action: 'project.updated', entityType: 'project', entityId: project.id, diff: 'Updated tracked query set and weekly schedule for the sample project.', createdAt: at(day(now, -18)) },
    { id: `${prefix}-audit-4`, projectId: project.id, actor: 'user:demo-team', action: 'competitor.added', entityType: 'competitor', entityId: project.id, diff: 'Added a synthetic competitor domain to track share of voice.', createdAt: at(day(now, -5)) },
  ] satisfies Array<typeof auditLog.$inferInsert & { action: AuditAction }>).run()
  const noteEntries = variant === 0
    ? [
        { offset: -45, body: 'Published updated roof inspection checklist pages and refreshed service FAQs.', clientVisible: true },
        { offset: -22, body: 'Aligned internal navigation links to highlight emergency repair guides.', clientVisible: false },
        { offset: -6, body: 'Confirmed structured data markup on all regional service landing pages.', clientVisible: true },
      ]
    : [
        { offset: -45, body: 'Updated seasonal package pages across coastal destinations with clearer pricing notes.', clientVisible: true },
        { offset: -22, body: 'Reviewed comparison guide headings before the autumn content refresh.', clientVisible: false },
        { offset: -6, body: 'Added property amenity summaries for mobile visitors and AI readers.', clientVisible: true },
      ]
  db.insert(projectNotes).values(noteEntries.map((note, idx) => {
    const occurredOn = day(now, note.offset)
    const timestamp = at(occurredOn)
    return {
      id: `${prefix}-note-${idx + 1}`,
      projectId: project.id,
      occurredOn,
      body: note.body,
      clientVisible: note.clientVisible,
      authorId: 'demo-team',
      authorName: 'Demo team',
      createdAt: timestamp,
      updatedAt: timestamp,
    }
  })).run()
}

/** Two 30-day periods, so every channel has an earlier period to compare with. */
const GA_CHANNEL_DAYS = 60

/**
 * Visits and conversions by channel. Google counts every visit once, so each
 * day's search, direct and referral visits add up to the overview's total for
 * that day, and its conversions are part of the overview's key events.
 */
function seedGaChannels(
  db: DatabaseClient,
  input: { projectId: string; prefix: string; syncRunId: string; nowIso: string; now: Date; variant: number; hostName: string },
): void {
  const { projectId, prefix, syncRunId, nowIso, now, variant, hostName } = input
  const synced = { syncedAt: nowIso, syncRunId }
  const landing = { landingPage: '/', landingPageNormalized: '/' }
  const overviewDays = demoDays(now, GA_CHANNEL_DAYS, variant)
  const referralVisits = seedGaReferrals(db, { projectId, prefix, syncRunId, nowIso, dates: overviewDays.map(entry => entry.date), hostName })
  const visits = overviewDays.map(entry => ({
    ...entry,
    directSessions: entry.sessions - entry.organicSessions - (referralVisits.get(entry.date) ?? 0),
  }))
  const search = { channelGroup: 'Organic Search', source: 'google', medium: 'organic', hostName, ...landing }
  for (const { date, sessions, organicSessions, directSessions, users, keyEvents } of visits) {
    db.insert(gaTrafficSnapshots).values({ id: `${prefix}-ga-page-${date}`, projectId, date, ...landing, sessions, organicSessions, directSessions, users, ...synced }).run()
    db.insert(gaAcquisitionDaily).values({ id: `${prefix}-ga-acquisition-${date}`, projectId, date, ...search, sessions: organicSessions, ...synced, createdAt: at(date) }).run()
    db.insert(gaLeadEventsDaily).values({ id: `${prefix}-ga-lead-${date}`, projectId, date, ...search, eventName: 'generate_lead', attributionScope: 'landing-page', eventCount: Math.round(keyEvents * 0.6), ...synced, createdAt: at(date) }).run()
  }
  const sum = (days: typeof visits, key: 'sessions' | 'organicSessions' | 'directSessions') => days.reduce((total, entry) => total + entry[key], 0)
  const summary = (days: typeof visits) => ({
    periodStart: days[0]!.date,
    periodEnd: days.at(-1)!.date,
    totalSessions: sum(days, 'sessions'),
    totalOrganicSessions: sum(days, 'organicSessions'),
    totalUsers: Math.round(sum(days, 'sessions') * 0.75),
  })
  const latest = visits.slice(-30)
  db.insert(gaTrafficSummaries).values({ id: `${prefix}-ga-summary`, projectId, ...summary(visits), ...synced }).run()
  db.insert(gaTrafficWindowSummaries).values({ id: `${prefix}-ga-window`, projectId, windowKey: '30d', ...summary(latest), totalDirectSessions: sum(latest, 'directSessions'), ...synced }).run()
}

function seedGaPageMetrics(
  db: DatabaseClient,
  input: { projectId: string; prefix: string; syncRunId: string; nowIso: string; now: Date; variant: number },
): void {
  const pages = [
    { path: '/', sessions: 420, users: 340, views: 980, avgSeconds: 82 },
    { path: '/services/', sessions: 265, users: 218, views: 610, avgSeconds: 94 },
    { path: '/guides/', sessions: 190, users: 162, views: 440, avgSeconds: 126 },
    { path: '/pricing/', sessions: 112, users: 95, views: 215, avgSeconds: 68 },
    { path: '/about/', sessions: 68, users: 60, views: 118, avgSeconds: 51 },
    { path: '/press/', sessions: 6, users: 5, views: 9, avgSeconds: 37 },
  ] as const
  const scaleByWindow = { '7d': 0.25, '30d': 1, '90d': 2.8, '180d': 5.4 } as const
  for (const windowKey of GA_OVERVIEW_WINDOWS) {
    const range = gaOverviewComparisonRanges(windowKey, input.now).current
    const scale = scaleByWindow[windowKey]
    const scaled = pages.map((page, idx) => {
      const sessions = page.path === '/press/'
        ? (windowKey === '7d' ? 2 : windowKey === '30d' ? 6 : 8)
        : Math.max(12, Math.round((page.sessions + input.variant * (18 - idx * 2)) * scale))
      const activeUsers = Math.max(1, Math.round(sessions * (page.users / page.sessions)))
      const views = Math.max(sessions, Math.round(sessions * (page.views / page.sessions)))
      const engagementSeconds = Math.round(sessions * page.avgSeconds)
      return { pagePath: page.path, sessions, activeUsers, views, engagementSeconds }
    })
    db.insert(gaPageWindows).values({
      id: `${input.prefix}-ga-page-window-${windowKey}`,
      projectId: input.projectId,
      propertyId: DEMO_GA4_PROPERTY_ID,
      windowKey,
      periodStart: range.startDate,
      periodEnd: range.endDate,
      timeZone: 'UTC',
      totalSessions: scaled.reduce((sum, r) => sum + r.sessions, 0) + Math.round(140 * scale),
      totalActiveUsers: scaled.reduce((sum, r) => sum + r.activeUsers, 0) + Math.round(110 * scale),
      totalViews: scaled.reduce((sum, r) => sum + r.views, 0) + Math.round(280 * scale),
      totalEngagementSeconds: scaled.reduce((sum, r) => sum + r.engagementSeconds, 0) + Math.round(8400 * scale),
      reportRowCount: 18,
      rowsCapped: true,
      syncedAt: input.nowIso,
      syncRunId: input.syncRunId,
      createdAt: input.nowIso,
    }).run()
    db.insert(gaPageMetrics).values(scaled.map((row) => ({
      id: `${input.prefix}-ga-page-metric-${windowKey}-${row.pagePath}`,
      projectId: input.projectId,
      windowKey,
      ...row,
      syncedAt: input.nowIso,
      syncRunId: input.syncRunId,
      createdAt: input.nowIso,
    }))).run()
  }
}

/** Made-up Google reviews of the roofer and of the resorts, in this order. */
const SAMPLE_REVIEWS: ReadonlyArray<ReadonlyArray<{ stars: number; from: string; daysAgo: number; comment: string; reply?: string }>> = [
  [
    { stars: 5, from: 'Avery T.', daysAgo: 4, comment: 'They found the leak in an hour and fixed it the same day.', reply: 'Thank you, Avery. Call us if it ever drips again.' },
    { stars: 4, from: 'Jordan P.', daysAgo: 12, comment: 'Good work on the gutters. Rain moved the start by a week.' },
    { stars: 5, from: 'Sam R.', daysAgo: 23, comment: 'New roof in two days, and they left the yard clean.' },
    { stars: 2, from: 'Casey L.', daysAgo: 41, comment: 'It took five days to hear back about my quote.', reply: 'Sorry, Casey. We now answer every quote request within a day.' },
    { stars: 5, from: 'Morgan D.', daysAgo: 58, comment: 'Clear price, and the inspection report had photos of every problem.' },
  ],
  [
    { stars: 5, from: 'Riley K.', daysAgo: 3, comment: 'The pool and the ocean view were worth the trip.' },
    { stars: 5, from: 'Quinn B.', daysAgo: 9, comment: 'Quiet rooms and a kind front desk.', reply: 'Thank you, Quinn. We will pass it on to the team.' },
    { stars: 4, from: 'Taylor M.', daysAgo: 20, comment: 'Lovely stay. Breakfast was busy at nine.' },
    { stars: 2, from: 'Drew S.', daysAgo: 34, comment: 'Our room was not ready until six.', reply: 'Sorry about the wait, Drew. We now text guests when their room is ready.' },
    { stars: 5, from: 'Jamie W.', daysAgo: 47, comment: 'The spa weekend was the best part.' },
  ],
]

function seedLocalAndCommercialSignals(db: DatabaseClient, input: { project: DemoSeedProject; prefix: string; root: string; gbpRunId: string; adsRunId: string; campaignId: string; groupId: string; locationName: string; nowIso: string; dates: string[]; variant: number }): void {
  const { project, prefix, root, gbpRunId, adsRunId, campaignId, groupId, locationName, nowIso, dates, variant } = input
  const reviews = SAMPLE_REVIEWS[variant]!
  const business = variant === 0
    ? { category: 'Roofing contractor', campaign: 'Spring roof inspection campaign' }
    : { category: 'Resort hotel', campaign: 'Spring resort stays campaign' }
  db.insert(gbpLocations).values({ id: `${prefix}-gbp-location`, projectId: project.id, accountName: 'accounts/demo-fixture', locationName, displayName: `${project.displayName} - Sample`, primaryCategoryDisplayName: business.category, storefrontAddress: '100 Example Avenue, Demo City', websiteUri: root, placeId: `demo-place-${project.id}`, mapsUri: `https://maps.example/${project.id}`, description: 'Sample listing for the public, view-only Canonry dashboard.', selected: true, reviewsAccess: 'ok', reviewsCheckedAt: nowIso, syncedAt: nowIso, createdAt: nowIso, updatedAt: nowIso }).run()
  db.insert(gbpDailyMetrics).values(dates.slice(-7).flatMap((date, i) => [
    { id: `${prefix}-gbp-impressions-${date}`, projectId: project.id, locationName, date, metric: 'BUSINESS_IMPRESSIONS_DESKTOP_MAPS', value: 44 + i * 2, syncRunId: gbpRunId },
    { id: `${prefix}-gbp-clicks-${date}`, projectId: project.id, locationName, date, metric: 'WEBSITE_CLICKS', value: 7 + (i % 3), syncRunId: gbpRunId },
  ])).run()
  db.insert(gbpKeywordImpressions).values({ id: `${prefix}-gbp-keyword`, projectId: project.id, locationName, periodStart: dates[0]!.slice(0, 7), periodEnd: dates.at(-1)!.slice(0, 7), keyword: 'sample local service', valueCount: 148, valueThreshold: null, syncRunId: gbpRunId }).run()
  db.insert(gbpKeywordMonthly).values({ id: `${prefix}-gbp-monthly`, projectId: project.id, locationName, month: dates.at(-1)!.slice(0, 7), keyword: 'sample local service', valueCount: 148, valueThreshold: null, syncRunId: gbpRunId, syncedAt: nowIso }).run()
  db.insert(gbpPlaceActions).values({ id: `${prefix}-gbp-action`, projectId: project.id, locationName, placeActionLinkName: `${locationName}/placeActionLinks/demo`, placeActionType: 'APPOINTMENT', uri: `${root}contact/`, isPreferred: true, providerType: 'MERCHANT', syncRunId: gbpRunId }).run()
  db.insert(gbpReviews).values(reviews.map((review, i) => {
    const postedAt = new Date(Date.parse(nowIso) - review.daysAgo * 86_400_000).toISOString()
    return { id: `${prefix}-gbp-review-${i}`, projectId: project.id, locationName, origin: 'gbp' as const, reviewName: `${locationName}/reviews/demo-${i}`, starRating: review.stars, comment: review.comment, reviewerName: review.from, createTime: postedAt, updateTime: postedAt, replyComment: review.reply ?? null, replyUpdateTime: review.reply ? postedAt : null, firstSeenAt: nowIso, lastSeenAt: nowIso, syncRunId: gbpRunId, alertState: 'baseline' as const }
  })).run()
  db.insert(gbpReviewRatings).values({ id: `${prefix}-gbp-rating`, projectId: project.id, locationName, origin: 'gbp', rating: reviews.reduce((sum, review) => sum + review.stars, 0) / reviews.length, reviewCount: reviews.length, firstObservedAt: nowIso, observedAt: nowIso, syncRunId: gbpRunId }).run()
  db.insert(backlinkSummaries).values({ id: `${prefix}-backlinks`, projectId: project.id, source: 'commoncrawl', release: 'DEMO-2026-09', targetDomain: project.domain, totalLinkingDomains: 3, totalHosts: 12, top10HostsShare: '0.42', queriedAt: nowIso, createdAt: nowIso }).run()
  db.insert(backlinkDomains).values(['partners.demo.example', 'local-guides.demo.example', 'trade-directory.demo.example'].map((linkingDomain, i) => ({ id: `${prefix}-backlink-domain-${i}`, projectId: project.id, source: 'commoncrawl' as const, release: 'DEMO-2026-09', targetDomain: project.domain, linkingDomain, numHosts: 5 - i, createdAt: nowIso }))).run()
  const demoRank = variant === 0 ? 142_000 : 28_500
  const demoSites = 100_000_000
  db.insert(backlinkDomainRanks).values({
    domain: project.domain.toLowerCase(),
    releaseId: 'DEMO-2026-09',
    rank: demoRank,
    harmonicCentrality: variant === 0 ? 0.000182 : 0.000641,
    domainAuthority: domainAuthorityScore(demoRank, demoSites),
    fetchedAt: nowIso,
  }).run()
  db.insert(adsConnections).values({ id: `${prefix}-ads-connection`, projectId: project.id, adAccountId: `demo-account-${project.id}`, displayName: 'Sample Ad Account', currencyCode: 'USD', timezone: 'UTC', status: 'active', reviewStatus: 'approved', integrityReviewStatus: 'sample', integrityDecision: 'synthetic', lastSyncedAt: nowIso, conversionTrackingConfigured: true, createdAt: nowIso, updatedAt: nowIso }).run()
  db.insert(adsCampaigns).values({ id: campaignId, projectId: project.id, name: business.campaign, description: 'Sample stored campaign for the public dashboard.', status: 'ACTIVE', biddingType: 'MAXIMIZE_CONVERSIONS', dailySpendLimitMicros: 45000000, conversionEventSettingIds: ['demo-conversion-setting'], targeting: { sampleData: true }, syncRunId: adsRunId, syncedAt: nowIso }).run()
  db.insert(adsAdGroups).values({ id: groupId, projectId: project.id, campaignId, name: 'Service comparison intent', description: 'Sample stored ad group.', status: 'ACTIVE', billingEventType: 'CPC', maxBidMicros: 3200000, contextHints: ['sample service\nsample comparison'], syncRunId: adsRunId, syncedAt: nowIso }).run()
  db.insert(adsAds).values({ id: `${prefix}-ad`, projectId: project.id, adGroupId: groupId, name: 'Sample responsive ad', status: 'ACTIVE', creative: { sampleData: true, headline: 'Sample service guidance' }, reviewStatus: 'APPROVED', syncRunId: adsRunId, syncedAt: nowIso }).run()
  db.insert(adsInsightsDaily).values(dates.slice(-7).map((date, i) => ({ id: `${prefix}-ads-insight-${date}`, projectId: project.id, level: 'campaign', entityId: campaignId, date, impressions: 340 + i * 20, clicks: 22 + i, spendMicros: 1800000 + i * 100000, conversions: 2 + (i % 3), syncRunId: adsRunId }))).run()
  db.insert(conversionTrackingContracts).values({ id: `${prefix}-conversion`, projectId: project.id, name: 'Sample lead', eventName: 'generate_lead', googleAds: { customerId: 'demo-customer', conversionActionId: 'demo-action', conversionId: 'AW-123456', conversionLabel: 'demo-label', campaignIds: [campaignId], requireBiddableGoal: true, requirePrimaryAction: true }, gtm: { accountId: 'demo-account', containerId: 'demo-container', tagId: 'demo-tag', triggerIds: ['demo-trigger'], variableIds: ['demo-value', 'demo-currency'] }, runtime: { verificationRequired: true, requireTransactionId: true, requireValue: true, requireCurrency: true, productionHosts: [project.domain] }, createdAt: nowIso, updatedAt: nowIso }).run()
}
