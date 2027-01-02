import { mockApiClient } from './helpers/mock-api-client.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GaAttributionTrendResponse, GaChannelTrend, GaSocialReferralTrendResponse, GaSourceMover, GaTrafficResponse } from '@canonry/canonry-contracts'
import { gaAttributionTrendResponseSchema, gaSocialReferralTrendResponseSchema } from '@canonry/canonry-contracts'

const gaTraffic = vi.fn()
const gaAttributionTrend = vi.fn()
const gaSocialReferralTrend = vi.fn()

mockApiClient(() => ({ gaTraffic, gaAttributionTrend, gaSocialReferralTrend }))

const { gaAttribution, gaSocialReferralSummary, gaTraffic: showGaTraffic } = await import('../src/commands/ga.js')

async function lines(fn: () => Promise<void>): Promise<string[]> {
  const logs: string[] = []
  const log = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logs.push(...args.join(' ').split('\n'))
  })
  try {
    await fn()
  } finally {
    log.mockRestore()
  }
  return logs
}

/**
 * The share display strings deliberately differ from what the counts would
 * round to under the old whole-percent CLI math (123 / 1000 was `12%`): the CLI
 * prints the server's string for each share, the same one the dashboard shows,
 * and never re-derives it from the counts.
 */
function traffic(overrides: Partial<GaTrafficResponse> = {}): GaTrafficResponse {
  return {
    totalSessions: 1000,
    totalOrganicSessions: 575,
    totalDirectSessions: 200,
    totalUsers: 800,
    topPages: [],
    aiReferrals: [{ source: 'chatgpt.com', medium: 'referral', trafficClass: 'organic', sourceDimension: 'session', sessions: 123, share: 1 }],
    aiReferralLandingPages: [],
    aiSessionsDeduped: 123,
    paidAiSessionsDeduped: 4,
    organicAiSessionsDeduped: 119,
    aiSessionsBySession: 80,
    paidAiSessionsBySession: 3,
    organicAiSessionsBySession: 77,
    socialReferrals: [{ source: 'reddit.com', medium: 'referral', channelGroup: 'Organic Social', sessions: 80, share: 1 }],
    socialSessions: 80,
    channelBreakdown: {
      organic: { sessions: 575, sharePct: 58, sharePctDisplay: '57.5%' },
      social: { sessions: 1, sharePct: 0, sharePctDisplay: '<0.1%' },
      direct: { sessions: 999, sharePct: 100, sharePctDisplay: '>99.9%' },
      ai: { sessions: 80, sharePct: 8, sharePctDisplay: '8.0%' },
      other: { sessions: 300, sharePct: 30, sharePctDisplay: '30.0%' },
    },
    organicSharePct: 58,
    aiSharePct: 12,
    aiSharePctBySession: 8,
    paidAiSharePct: 0,
    paidAiSharePctBySession: 0,
    organicAiSharePct: 12,
    organicAiSharePctBySession: 8,
    directSharePct: 20,
    socialSharePct: 8,
    organicSharePctDisplay: '57.5%',
    aiSharePctDisplay: '12.3%',
    aiSharePctBySessionDisplay: '8.0%',
    paidAiSharePctDisplay: '0.4%',
    paidAiSharePctBySessionDisplay: '0.3%',
    organicAiSharePctDisplay: '11.9%',
    organicAiSharePctBySessionDisplay: '7.7%',
    directSharePctDisplay: '20.0%',
    socialSharePctDisplay: '8.0%',
    otherSessions: 300,
    otherSharePct: 30,
    otherSharePctDisplay: '30.0%',
    lastSyncedAt: null,
    windowStart: '2026-05-01',
    windowEnd: '2026-05-30',
    windowDays: 30,
    periodStart: '2026-05-01',
    periodEnd: '2026-05-30',
    ...overrides,
  } as GaTrafficResponse
}

function channelTrend(trend7dPct: number | null, trend30dPct: number | null): GaChannelTrend {
  return { sessions7d: 10, sessionsPrev7d: 10, trend7dPct, sessions30d: 40, sessionsPrev30d: 40, trend30dPct }
}

/** Movers exactly as the server states them (see `buildSourceMover`). */
const NEW_SOURCE: GaSourceMover = { source: 'perplexity.ai', sessions7d: 9, sessionsPrev7d: 0, changeSessions: 9, changePct: null, changeBasis: 'new' }
const STOPPED_SOURCE: GaSourceMover = { source: 'reddit.com', sessions7d: 0, sessionsPrev7d: 40, changeSessions: -40, changePct: -100, changeBasis: 'percent' }
const SMALL_BASE_SOURCE: GaSourceMover = { source: 'reddit.com', sessions7d: 2, sessionsPrev7d: 8, changeSessions: -6, changePct: -75, changeBasis: 'small-base' }
const PERCENT_SOURCE: GaSourceMover = { source: 'chatgpt.com', sessions7d: 75, sessionsPrev7d: 30, changeSessions: 45, changePct: 150, changeBasis: 'percent' }

function attributionTrend(overrides: Partial<GaAttributionTrendResponse> = {}): GaAttributionTrendResponse {
  return gaAttributionTrendResponseSchema.parse({
    organic: channelTrend(12, -3),
    ai: channelTrend(150, null),
    social: channelTrend(0, 100),
    direct: channelTrend(-100, 7),
    total: channelTrend(1, -1),
    aiBiggestMover: PERCENT_SOURCE,
    socialBiggestMover: SMALL_BASE_SOURCE,
    ...overrides,
  })
}

async function stdoutJson(fn: () => Promise<void>): Promise<Record<string, unknown>> {
  return JSON.parse((await lines(fn)).join('\n')) as Record<string, unknown>
}

describe('ga human output — percentages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('ga traffic prints the server share strings, not a share re-derived from counts', async () => {
    gaTraffic.mockResolvedValue(traffic())
    const out = await lines(() => showGaTraffic('p', {}))
    expect(out).toContain('  AI Sessions (deduped):   123 (12.3% of total)')
    expect(out).toContain('    Paid AI:               4 (0.4% of total)')
    expect(out).toContain('  Social Sessions:         80 (8.0% of total)')
  })

  it('ga traffic prints each row share the server sent, never one re-derived from counts', async () => {
    // Every share disagrees with its counts on purpose: 123 of 123 AI sessions
    // would re-derive to 100%, 80 of 80 social sessions to 100%, and 50 organic
    // of 80 page sessions to 62.5%. The CLI prints the server's value.
    gaTraffic.mockResolvedValue(traffic({
      aiReferrals: [{ source: 'chatgpt.com', medium: 'referral', trafficClass: 'organic', sourceDimension: 'session', sessions: 123, share: 0.625 }],
      socialReferrals: [{ source: 'reddit.com', medium: 'referral', channelGroup: 'Organic Social', sessions: 80, share: 0.0004 }],
      topPages: [
        { landingPage: '/pricing', sessions: 80, organicSessions: 50, directSessions: 0, users: 60, organicShare: 0.25 },
        { landingPage: '/ghost', sessions: 0, organicSessions: 3, directSessions: 0, users: 0, organicShare: null },
      ],
    }))
    const out = await lines(() => showGaTraffic('p', {}))
    expect(out).toContain('  SOURCE                     MEDIUM           CLASS     ATTRIBUTION   SESSIONS    SHARE')
    expect(out).toContain('  chatgpt.com                referral         organic   session       123         62.5%')
    expect(out).toContain('  SOURCE                     MEDIUM           CHANNEL       SESSIONS    SHARE')
    expect(out).toContain('  reddit.com                 referral         organic       80          <0.1%')
    expect(out).toContain('  PAGE             SESSIONS  ORGANIC   ORGANIC %')
    expect(out).toContain('  /pricing         80        50        25.0%')
    // A share the server could not know reads as a dash, never 0%.
    expect(out).toContain('  /ghost           0         3         —')

    const json = await stdoutJson(() => showGaTraffic('p', { format: 'json' }))
    const body = json as unknown as GaTrafficResponse
    expect(body.aiReferrals.map((row) => row.share)).toEqual([0.625])
    expect(body.socialReferrals.map((row) => row.share)).toEqual([0.0004])
    expect(body.topPages.map((page) => page.organicShare)).toEqual([0.25, null])
  })

  it('ga traffic prints the engine and platform groups the server sent, with paid social', async () => {
    const chatgpt = { source: 'chatgpt.com', medium: 'ai-assistant', trafficClass: 'organic' as const, sourceDimension: 'session' as const, sessions: 12, share: 0.3 }
    const unknown = { source: 'assistant.example', medium: 'ai-assistant', trafficClass: 'organic' as const, sourceDimension: 'session' as const, sessions: 2, share: 0.05 }
    const ig = { source: 'ig', medium: 'social', channelGroup: 'Organic Social', sessions: 47, share: 0.5 }
    const igPaid = { source: 'ig', medium: 'paidsocial', channelGroup: 'Paid Social', sessions: 6, share: 0.06 }
    // Each group share disagrees with its counts on purpose: the CLI prints the server's.
    gaTraffic.mockResolvedValue(traffic({
      aiReferrals: [chatgpt, unknown],
      aiEngines: [
        { engine: 'chatgpt', label: 'ChatGPT', sessions: 12, organicSessions: 12, paidSessions: 0, share: 0.7, sources: [chatgpt] },
        { engine: null, label: 'Unattributed AI', sessions: 2, organicSessions: 2, paidSessions: 0, share: 0.0004, sources: [unknown] },
      ],
      socialReferrals: [ig, igPaid],
      socialPlatforms: [
        { platform: 'instagram', label: 'Instagram', sessions: 53, organicSessions: 47, paidSessions: 6, share: 0.9, sources: [ig, igPaid] },
      ],
      socialSessions: 53,
      paidSocialSessions: 6,
      paidSocialShare: 0.25,
    }))
    const out = await lines(() => showGaTraffic('p', {}))
    expect(out).toContain('  AI REFERRALS BY ENGINE')
    expect(out).toContain('  ENGINE           SESSIONS  ORGANIC  PAID    SHARE   SOURCES')
    expect(out).toContain('  ChatGPT          12        12       0       70.0%   1')
    expect(out).toContain('  Unattributed AI  2         2        0       <0.1%   1')
    expect(out).toContain('    Paid Social:           6 (25.0% of social)')
    expect(out).toContain('  SOCIAL PLATFORMS')
    expect(out).toContain('  Instagram  53        47       6       90.0%   2')
    // The raw source tables still follow, row for row.
    expect(out).toContain('  AI REFERRAL SOURCES')
    expect(out).toContain('  SOCIAL REFERRAL SOURCES')
  })

  it('ga traffic prints social platforms in the server rank order with its rates', async () => {
    const platform = (label: string, platformId: string, sessions: number, conversions: number, display: string, rank: number | null, enoughSessions: boolean) => ({
      key: platformId,
      platform: platformId as 'facebook',
      label,
      sessions,
      organicSessions: 0,
      paidSessions: sessions,
      share: 0.3,
      conversions,
      conversionsPerThousandSessions: null,
      conversionsPerThousandSessionsDisplay: display,
      enoughSessions,
      rank,
      paid: { sessions, conversions, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: display },
      organic: { sessions: 0, conversions: 0, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: '—' },
      channelGroups: ['Paid Other'],
      sources: [],
    })
    const block = {
      status: 'ready' as const,
      unavailableReason: null,
      sessions: 3200,
      sharePct: 32,
      sharePctDisplay: '32.0%',
      paidSessions: 1500,
      paidShare: 0.47,
      conversions: 26,
      conversionRateAvailable: true,
      conversionRateUnavailableReason: null,
      countedEventNames: ['purchase'],
      minSessions: 1000,
      site: { sessions: 10000, conversions: 56, conversionsPerThousandSessions: 5.6, conversionsPerThousandSessionsDisplay: '5.6' },
      platforms: [
        platform('Facebook', 'facebook', 1600, 6, '3.7', 2, true),
        platform('Instagram', 'instagram', 1200, 12, '9.9', 1, true),
        platform('ShopMy', 'shopmy', 400, 8, '20.0', null, false),
      ],
      daily: { series: [], otherCount: 0, days: [] },
    }
    gaTraffic.mockResolvedValue(traffic({ socialPlatformPerformance: block }))
    const out = await lines(() => showGaTraffic('p', {}))
    const start = out.indexOf('  SOCIAL PLATFORMS BY CONVERSIONS (every GA4 channel)')
    expect(start).toBeGreaterThan(-1)
    expect(out.slice(start, start + 8)).toEqual([
      '  SOCIAL PLATFORMS BY CONVERSIONS (every GA4 channel)',
      '  Counted events: purchase. Ranked from 1,000 sessions.',
      '  RANK  PLATFORM    SESSIONS  PAID     CONVERSIONS  PER 1K',
      '  ────  ──────────  ──────────────────────────────────────',
      '  1     Instagram   1200      1200     12           9.9',
      '  2     Facebook    1600      1600     6            3.7',
      '  -     ShopMy      400       400      8            20.0  too few sessions',
      '        Whole site  10000              56           5.6',
    ])

    gaTraffic.mockResolvedValue(traffic({ socialPlatformPerformance: { ...block, conversionRateAvailable: false, conversionRateUnavailableReason: 'sessions-before-leads' } }))
    const withheld = await lines(() => showGaTraffic('p', {}))
    expect(withheld).toContain('  Note: this window starts before conversions were first stored, so rates are hidden; pick a shorter window.')
    expect(withheld.some(line => line.includes('too few sessions'))).toBe(false)
  })

  it('ga traffic prints platform history the page and referral tables do not hold', async () => {
    const block = {
      status: 'ready' as const,
      unavailableReason: null,
      sessions: 1200,
      sharePct: 0,
      sharePctDisplay: '—',
      paidSessions: 0,
      paidShare: 0,
      conversions: 12,
      conversionRateAvailable: true,
      conversionRateUnavailableReason: null,
      countedEventNames: ['purchase'],
      minSessions: 1000,
      site: { sessions: 9000, conversions: 90, conversionsPerThousandSessions: 10, conversionsPerThousandSessionsDisplay: '10.0' },
      platforms: [{
        key: 'instagram',
        platform: 'instagram' as const,
        label: 'Instagram',
        sessions: 1200,
        organicSessions: 1200,
        paidSessions: 0,
        share: 1,
        conversions: 12,
        conversionsPerThousandSessions: 10,
        conversionsPerThousandSessionsDisplay: '10.0',
        enoughSessions: true,
        rank: 1,
        paid: { sessions: 0, conversions: 0, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: '—' },
        organic: { sessions: 1200, conversions: 12, conversionsPerThousandSessions: 10, conversionsPerThousandSessionsDisplay: '10.0' },
        channelGroups: ['Organic Social'],
        sources: [],
      }],
      daily: { series: [], otherCount: 0, days: [] },
    }
    gaTraffic.mockResolvedValue(traffic({
      totalSessions: 0,
      topPages: [],
      aiReferrals: [],
      aiReferralLandingPages: [],
      socialReferrals: [],
      aiSessionsDeduped: 0,
      socialPlatformPerformance: block,
      lastSyncedAt: '2026-11-13T06:00:00.000Z',
    }))
    const out = await lines(() => showGaTraffic('p', { window: '180d' }))
    expect(out.some(line => line.startsWith('No GA4 traffic data'))).toBe(false)
    expect(out).toContain('  SOCIAL PLATFORMS BY CONVERSIONS (every GA4 channel)')
    expect(out).toContain('  1     Instagram   1200      0        12           10.0')
  })

  it('ga traffic keeps an undefined share visibly absent during a partial sync', async () => {
    // Referral rows are synced but the totals that drive the denominator are
    // not: the share is undefined, which the server says with a dash.
    gaTraffic.mockResolvedValue(traffic({ totalSessions: 0, aiSessionsDeduped: 5, paidAiSessionsDeduped: 0, aiSharePctDisplay: '—' }))
    const out = await lines(() => showGaTraffic('p', {}))
    expect(out).toContain('  AI Sessions (deduped):   5 (— of total)')
    expect(out).not.toContain('  AI Sessions (deduped):   5 (0% of total)')
  })

  it('ga social-referral-summary prints the share string and 0..100 trends through formatPercent', async () => {
    gaTraffic.mockResolvedValue(traffic())
    const socialTrend: GaSocialReferralTrendResponse = gaSocialReferralTrendResponseSchema.parse({
      socialSessions7d: 115,
      socialSessionsPrev7d: 100,
      trend7dPct: 15,
      socialSessions30d: 0,
      socialSessionsPrev30d: 0,
      trend30dPct: null,
      biggestMover: { source: 'reddit.com', sessions7d: 4, sessionsPrev7d: 0, changeSessions: 4, changePct: null, changeBasis: 'new' },
    })
    gaSocialReferralTrend.mockResolvedValue(socialTrend)

    expect(await lines(() => gaSocialReferralSummary('p', {}))).toContain('  Sessions: 80 (8.0% of 1000 total)')

    const withTrend = await lines(() => gaSocialReferralSummary('p', { trend: true }))
    expect(withTrend).toContain('  Sessions: 80 (8.0% of 1000 total)')
    expect(withTrend).toContain('  7d trend:  +15.0% (115 vs 100)')
    expect(withTrend).toContain('  30d trend: n/a (0 vs 0)')
    // A source with no sessions last week is new: a change from zero has no percentage.
    expect(withTrend).toContain('  Mover:     reddit.com (new, 0→4)')
    expect(withTrend.find((line) => line.startsWith('  Mover:'))).not.toMatch(/%/)
  })

  it('ga social-referral-summary --trend --format json passes the new mover through with no percentage', async () => {
    gaTraffic.mockResolvedValue(traffic())
    gaSocialReferralTrend.mockResolvedValue(gaSocialReferralTrendResponseSchema.parse({
      socialSessions7d: 9,
      socialSessionsPrev7d: 0,
      trend7dPct: null,
      socialSessions30d: 9,
      socialSessionsPrev30d: 0,
      trend30dPct: null,
      biggestMover: NEW_SOURCE,
    }))
    const out = await stdoutJson(() => gaSocialReferralSummary('p', { trend: true, format: 'json' }))
    expect((out.trend as GaSocialReferralTrendResponse).biggestMover).toEqual({
      source: 'perplexity.ai',
      sessions7d: 9,
      sessionsPrev7d: 0,
      changeSessions: 9,
      changePct: null,
      changeBasis: 'new',
    })
  })

  it('ga attribution --trend keeps every row under the trend headings with six-wide share cells', async () => {
    gaTraffic.mockResolvedValue(traffic())
    gaAttributionTrend.mockResolvedValue(attributionTrend())

    const out = await lines(() => gaAttribution('p', { trend: true }))
    const header = out.find((line) => line.startsWith('  CHANNEL BREAKDOWN'))!
    const row = (label: string) => out.find((line) => line.startsWith(`    ${label}`))!
    expect(row('Organic Search:')).toBe('    Organic Search: 575    ( 57.5%)    +12.0%       -3.0%')
    expect(row('Direct:')).toBe('    Direct:         999    (>99.9%)    -100%        +7.0%')
    expect(row('Social:')).toBe('    Social:         1      ( <0.1%)    +0%          +100%')
    expect(row('Total:')).toBe('    Total:          1000               +1.0%        -1.0%')
    const sevenDay = header.indexOf('7d trend')
    const thirtyDay = header.indexOf('30d trend')
    for (const [label, sevenDayValue, thirtyDayValue] of [
      ['Organic Search:', '+12.0%', '-3.0%'],
      ['Direct:', '-100%', '+7.0%'],
      ['Total:', '+1.0%', '-1.0%'],
    ] as const) {
      expect(row(label).indexOf(sevenDayValue)).toBe(sevenDay)
      expect(row(label).indexOf(thirtyDayValue)).toBe(thirtyDay)
    }
    // A percent on a base of 30 or more; the session change below it (MIN_PCT_BASE).
    expect(out).toContain('  AI Mover:     chatgpt.com (+150.0%, 30→75 sessions/7d)')
    expect(out).toContain('  Social Mover: reddit.com (-6 sessions, 8→2 sessions/7d)')
  })

  it('ga attribution --trend calls a source with no prior sessions new and one that stopped -100%', async () => {
    gaTraffic.mockResolvedValue(traffic())
    gaAttributionTrend.mockResolvedValue(attributionTrend({ aiBiggestMover: NEW_SOURCE, socialBiggestMover: STOPPED_SOURCE }))

    const out = await lines(() => gaAttribution('p', { trend: true }))
    expect(out.filter((line) => line.includes('Mover:'))).toEqual([
      '  AI Mover:     perplexity.ai (new, 0→9 sessions/7d)',
      '  Social Mover: reddit.com (-100%, 40→0 sessions/7d)',
    ])

    const json = await stdoutJson(() => gaAttribution('p', { trend: true, format: 'json' }))
    const trend = json.trend as GaAttributionTrendResponse
    expect(trend.aiBiggestMover).toEqual(NEW_SOURCE)
    expect(trend.aiBiggestMover?.changePct).toBeNull()
    expect(trend.socialBiggestMover).toEqual(STOPPED_SOURCE)
  })
})
