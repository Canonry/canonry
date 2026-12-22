import fc from 'fast-check'
import {
  TrafficEventConfidences,
  TrafficEvidenceKinds,
  TrafficSourceTypes,
  type NormalizedTrafficRequest,
} from '@canonry/canonry-contracts'
import { describe, expect, it } from 'vitest'
import {
  buildTrafficProbeReport,
  classifyAiReferral,
} from '../src/index.js'

function event(overrides: Partial<NormalizedTrafficRequest>): NormalizedTrafficRequest {
  return {
    sourceType: TrafficSourceTypes['cloud-run'],
    evidenceKind: TrafficEvidenceKinds['raw-request'],
    confidence: TrafficEventConfidences.observed,
    eventId: overrides.eventId ?? crypto.randomUUID(),
    observedAt: overrides.observedAt ?? '2026-06-15T12:30:00.000Z',
    method: overrides.method ?? 'GET',
    requestUrl: overrides.requestUrl ?? 'https://example.com/',
    host: overrides.host ?? 'example.com',
    path: overrides.path ?? '/',
    queryString: overrides.queryString ?? null,
    status: overrides.status ?? 200,
    userAgent: overrides.userAgent ?? 'Mozilla/5.0',
    remoteIp: overrides.remoteIp ?? '203.0.113.10',
    referer: overrides.referer ?? null,
    latencyMs: overrides.latencyMs ?? null,
    requestSizeBytes: overrides.requestSizeBytes ?? null,
    responseSizeBytes: overrides.responseSizeBytes ?? null,
    providerResource: overrides.providerResource ?? { type: 'cloud_run_revision', labels: {} },
    providerLabels: overrides.providerLabels ?? {},
  }
}

describe('AI referral traffic class', () => {
  it('attributes paid intent independently of the engine evidence, including cached landings', () => {
    for (const [trafficClass, suffix] of [['organic', ''], ['paid', '&utm_medium=cpc']] as const) {
      const tags = 'utm_source=chatgpt' + suffix
      expect(classifyAiReferral(event({ referer: 'https://chatgpt.com/', queryString: tags + (suffix ? '&utm_campaign=openai_ads' : '') })))
        .toMatchObject({ evidenceType: 'referer', trafficClass })
      expect(classifyAiReferral(event({ queryString: 'utm_source=perplexity' + suffix })))
        .toMatchObject({ evidenceType: 'utm', trafficClass })
      expect(classifyAiReferral(event({ path: '/_next/static/chunk.js', referer: 'https://example.com/pricing?' + tags })))
        .toMatchObject({ evidenceType: 'referer-utm', trafficClass })
    }
  })

  it('counts each landing once and preserves paid intent even when only the redirect carries it', () => {
    // Each actor has one visit in this minute. A paid tag may be first, last, or in the middle.
    const visit = fc.array(fc.boolean(), { minLength: 1, maxLength: 5 })
    fc.assert(fc.property(fc.array(visit, { maxLength: 8 }), visits => {
      const paidHits = visits.filter(hits => hits.includes(true)).length
      const organicHits = visits.length - paidHits
      const arrivals = visits.flatMap((hits, actor) => hits.map((paid, i) => event({
        eventId: `${actor}-${i}`, remoteIp: `203.0.113.${actor + 1}`, path: '/pricing',
        observedAt: new Date(Date.UTC(2026, 5, 15, 12, 30, i * 5)).toISOString(),
        // Same path across a www-to-apex redirect. Longer visits exercise repeated page hits.
        status: hits.length === 2 && i === 0 ? 301 : 200,
        referer: 'https://chatgpt.com/', queryString: paid ? 'utm_medium=cpc' : null,
      })))
      const report = buildTrafficProbeReport([...arrivals, event({ eventId: 'bot', userAgent: 'Mozilla/5.0 GPTBot/1.2' })])
      expect(report.totals).toMatchObject({
        aiReferralHits: arrivals.length, aiReferralSessions: visits.length,
        aiReferralPaidSessions: paidHits, aiReferralOrganicSessions: organicHits,
      })
      expect(report.aiReferralEventsHourly).toMatchObject(visits.length === 0 ? [] : [{
        tsHour: '2026-06-15T12:00:00.000Z', product: 'ChatGPT', landingPathNormalized: '/pricing',
        status: 200, hits: visits.length, paidHits, organicHits,
      }])
    }), {
      seed: 1617, numRuns: 16,
      examples: [[[]], [[[false]]], [[[true], [true], [false]]], [[[true, false]]], [[[false, true, false], [false, true]]]],
    })
  })
})
