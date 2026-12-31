import { describe, expect, test } from 'vitest'
import { TrafficEventKinds, TrafficPathClasses, VerificationStatuses, WEB_BOT_AUTH_MANIFEST_PREFIX, type TrafficEventEntry } from '@canonry/canonry-contracts'

import {
  bucketForChartClick,
  bucketKeyFor,
  bucketTimeRange,
  filterTrafficEvents,
  identityOf,
  pathOf,
  verificationLabel,
  verificationOf,
  type TrafficEventFilters,
} from '../src/lib/traffic-event-filter.js'

const hour = '2026-05-07T23:00:00.000Z'
const midnight = '2026-05-08T00:00:00.000Z'
const base = { sourceId: 'src-1', tsHour: hour, operator: 'OpenAI', hits: 1 }
const referral = { ...base, evidenceType: 'referer', paidHits: 0, organicHits: 1, unknownHits: 0 }
const crawler = {
  ...base, kind: TrafficEventKinds.crawler, botId: 'GPTBot', pathNormalized: '/sitemap.xml',
  pathClass: TrafficPathClasses.sitemap, status: 200, verificationStatus: VerificationStatuses.claimed_unverified,
}
const robots = {
  ...crawler, tsHour: '2026-05-07T22:00:00.000Z', operator: 'Anthropic', botId: 'ClaudeBot',
  pathNormalized: '/robots.txt', pathClass: TrafficPathClasses.robots, status: 404, verificationStatus: VerificationStatuses.verified,
  verificationManifests: [{ manifestId: 'anthropic-crawler-ips', manifest: null, hits: 1 }],
}
const userFetch = {
  ...base, kind: TrafficEventKinds['ai-user-fetch'], botId: 'ChatGPT-User',
  pathNormalized: '/blog/post', status: 204, verificationStatus: VerificationStatuses.verified,
  verificationManifests: [{ manifestId: `${WEB_BOT_AUTH_MANIFEST_PREFIX}https://example.com:key`, manifest: null, hits: 1 }],
}
const ai = {
  ...referral, kind: TrafficEventKinds['ai-referral'], product: 'ChatGPT', tsHour: midnight,
  sourceDomain: 'chat.openai.com', landingPathNormalized: '/blog/post', status: 301,
}
const social = {
  ...referral, kind: TrafficEventKinds['social-referral'], operator: 'Meta', platform: 'Instagram',
  sourceDomain: 'instagram.com', landingPathNormalized: '/sitemap.xml', landedHits: 1, status: 500,
}
const events: TrafficEventEntry[] = [crawler, robots, userFetch, ai, social]
const defaults: TrafficEventFilters = {
  selectedBucket: null, identity: '', operator: '', pathQuery: '', statusClass: 'all', verification: 'all',
}

describe('filterTrafficEvents', () => {
  test('an unfiltered list shows each source identity and path, with claims only for bot traffic', () => {
    const rows = filterTrafficEvents(events, defaults, 'hour')
    expect(rows.map(event => [identityOf(event), pathOf(event), verificationOf(event), verificationLabel(event)])).toEqual([
      ['GPTBot', '/sitemap.xml', VerificationStatuses.claimed_unverified, 'Not proven'],
      ['ClaudeBot', '/robots.txt', VerificationStatuses.verified, 'Yes'],
      ['ChatGPT-User', '/blog/post', VerificationStatuses.verified, 'Yes, signed'],
      ['ChatGPT', '/blog/post', null, ''],
      ['Instagram', '/sitemap.xml', null, ''],
    ])
  })

  test('a clicked hour or UTC day includes exactly the rows in the requested time range', () => {
    const byHour = bucketKeyFor(hour, 'hour')
    expect(bucketTimeRange(byHour, 'hour')).toEqual({ since: hour, until: hour })
    expect(filterTrafficEvents(events, { ...defaults, selectedBucket: byHour }, 'hour')).toEqual([crawler, userFetch, social])

    const byDay = bucketKeyFor(hour, 'day')
    expect(bucketTimeRange(byDay, 'day')).toEqual({ since: '2026-05-07T00:00:00.000Z', until: '2026-05-07T23:59:59.999Z' })
    expect(filterTrafficEvents(events, { ...defaults, selectedBucket: byDay }, 'day')).toEqual([crawler, robots, userFetch, social])
    expect(bucketKeyFor(midnight, 'day')).toBe('2026-05-08')
  })

  test('a selected identity cannot escape its hour or match a related bot name', () => {
    const identity = { ...defaults, identity: 'ChatGPT', pathQuery: '   ' }
    expect(filterTrafficEvents(events, identity, 'hour')).toEqual([ai])
    expect(filterTrafficEvents(events, { ...identity, selectedBucket: hour }, 'hour')).toEqual([])
    expect(filterTrafficEvents(events, { ...identity, identity: 'GPTBot', selectedBucket: hour }, 'hour')).toEqual([crawler])
  })

  test('status classes partition the rows and narrow a trimmed, case-insensitive path search', () => {
    expect(filterTrafficEvents(events, { ...defaults, statusClass: '2xx' }, 'hour')).toEqual([crawler, userFetch])
    expect(filterTrafficEvents(events, { ...defaults, statusClass: '3xx' }, 'hour')).toEqual([ai])
    expect(filterTrafficEvents(events, { ...defaults, statusClass: '4xx' }, 'hour')).toEqual([robots])
    expect(filterTrafficEvents(events, { ...defaults, statusClass: '5xx' }, 'hour')).toEqual([social])
    const paths = { ...defaults, pathQuery: '  SITEMap ' }
    expect(filterTrafficEvents(events, paths, 'hour')).toEqual([crawler, social])
    expect(filterTrafficEvents(events, { ...paths, statusClass: '2xx' }, 'hour')).toEqual([crawler])
  })

  test('verification narrows operator results and excludes referrals even from that operator', () => {
    const openAI = { ...defaults, operator: 'OpenAI' }
    expect(filterTrafficEvents(events, openAI, 'hour')).toEqual([crawler, userFetch, ai])
    expect(filterTrafficEvents(events, { ...defaults, verification: VerificationStatuses.verified }, 'hour')).toEqual([robots, userFetch])
    expect(filterTrafficEvents(events, { ...openAI, verification: VerificationStatuses.verified }, 'hour')).toEqual([userFetch])
    expect(filterTrafficEvents(events, { ...openAI, verification: VerificationStatuses.claimed_unverified }, 'hour')).toEqual([crawler])
  })
})

describe('bucketForChartClick', () => {
  const chartData = [{ bucket: hour }, { bucket: midnight }]

  test('selects a bucket for both the Recharts 3 string index and the typed numeric index', () => {
    // Recharts 3 serializes the tooltip index. A number-only fixture missed real clicks in #458.
    expect(bucketForChartClick({ activeTooltipIndex: '1', activeLabel: '5/8 00:00' }, chartData)).toBe(midnight)
    expect(bucketForChartClick({ activeTooltipIndex: 0 }, chartData)).toBe(hour)
  })

  test('missing, legacy and invalid indices cannot accidentally select a bucket', () => {
    expect(bucketForChartClick(null, chartData)).toBeNull()
    expect(bucketForChartClick(undefined, chartData)).toBeNull()
    expect(bucketForChartClick({ activePayload: [{ payload: chartData[0] }] }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: null }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: '' }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: true }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: 'foo' }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: -1 }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: '2' }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: 0.5 }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: '0.5' }, chartData)).toBeNull()
    expect(bucketForChartClick({ activeTooltipIndex: Number.NaN }, chartData)).toBeNull()
  })
})
