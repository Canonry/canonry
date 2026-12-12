import { describe, expect, it } from 'vitest'
import {
  AiReferralTrafficClasses,
  SocialPlatforms,
  TrafficEventConfidences,
  TrafficEvidenceKinds,
  TrafficSourceTypes,
  type NormalizedTrafficRequest,
} from '@canonry/canonry-contracts'
import {
  buildTrafficProbeReport,
  classifySocialReferral,
  classifySocialReferralTrafficClassFromEvent,
} from '../src/index.js'

function makeEvent(overrides: Partial<NormalizedTrafficRequest> = {}): NormalizedTrafficRequest {
  return {
    sourceType: TrafficSourceTypes.vercel,
    evidenceKind: TrafficEvidenceKinds['raw-request'],
    confidence: TrafficEventConfidences.observed,
    eventId: `evt-${Math.random().toString(36).slice(2, 10)}`,
    observedAt: '2026-12-01T14:10:00.000Z',
    method: 'GET',
    requestUrl: 'https://example.com/blog/roof-care',
    host: 'example.com',
    path: '/blog/roof-care',
    queryString: null,
    status: 200,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36',
    remoteIp: '198.51.100.25',
    referer: null,
    latencyMs: 42,
    requestSizeBytes: null,
    responseSizeBytes: 2400,
    providerResource: { type: 'vercel', labels: {} },
    providerLabels: {},
    ...overrides,
  }
}

describe('classifySocialReferral', () => {
  it('classifies referer hosts and mobile app referers accurately', () => {
    expect(classifySocialReferral(makeEvent({ referer: 'https://l.instagram.com/' }))).toEqual({
      platform: SocialPlatforms.instagram,
      sourceDomain: 'l.instagram.com',
      evidenceType: 'referer',
      trafficClass: AiReferralTrafficClasses.organic,
    })

    expect(classifySocialReferral(makeEvent({ referer: 'https://lnkd.in/e4k8a' }))).toEqual({
      platform: SocialPlatforms.linkedin,
      sourceDomain: 'lnkd.in',
      evidenceType: 'referer',
      trafficClass: AiReferralTrafficClasses.organic,
    })

    expect(classifySocialReferral(makeEvent({ referer: 'android-app://com.linkedin.android/' }))).toEqual({
      platform: SocialPlatforms.linkedin,
      sourceDomain: 'android-app://com.linkedin.android',
      evidenceType: 'referer',
      trafficClass: AiReferralTrafficClasses.organic,
    })
  })

  it('keeps fbclid and twclid organic while marking li_fat_id, ttclid, and paid UTMs as paid', () => {
    // Organic Meta click (fbclid alone is NOT paid evidence)
    const fbOrganic = classifySocialReferral(makeEvent({ queryString: 'fbclid=IwAR123456' }))
    expect(fbOrganic).toEqual({
      platform: SocialPlatforms.facebook,
      sourceDomain: 'fbclid',
      evidenceType: 'click-id',
      trafficClass: AiReferralTrafficClasses.organic,
    })

    // Organic X click (twclid alone is NOT paid evidence)
    const xOrganic = classifySocialReferral(makeEvent({ queryString: 'twclid=2n93abc' }))
    expect(xOrganic).toEqual({
      platform: SocialPlatforms.x,
      sourceDomain: 'twclid',
      evidenceType: 'click-id',
      trafficClass: AiReferralTrafficClasses.organic,
    })

    // Paid Meta click (fbclid + utm_medium=paidsocial)
    const fbPaid = classifySocialReferral(makeEvent({
      referer: 'https://m.facebook.com/',
      queryString: 'fbclid=IwAR999&utm_source=facebook&utm_medium=paidsocial',
    }))
    expect(fbPaid).toEqual({
      platform: SocialPlatforms.facebook,
      sourceDomain: 'm.facebook.com',
      evidenceType: 'referer',
      trafficClass: AiReferralTrafficClasses.paid,
    })

    // Paid LinkedIn ad click (li_fat_id proves paid even without referer or UTMs)
    const liPaid = classifySocialReferral(makeEvent({ queryString: 'li_fat_id=abc-987' }))
    expect(liPaid).toEqual({
      platform: SocialPlatforms.linkedin,
      sourceDomain: 'li_fat_id',
      evidenceType: 'click-id',
      trafficClass: AiReferralTrafficClasses.paid,
    })

    // Paid TikTok ad click (ttclid proves paid)
    const ttPaid = classifySocialReferral(makeEvent({ queryString: 'ttclid=E_C_P_123' }))
    expect(ttPaid).toEqual({
      platform: SocialPlatforms.tiktok,
      sourceDomain: 'ttclid',
      evidenceType: 'click-id',
      trafficClass: AiReferralTrafficClasses.paid,
    })

    // Compound token `promo-x` must NOT false-positive as X, while exact `utm_source=x` does
    expect(classifySocialReferral(makeEvent({ queryString: 'utm_source=promo-x' }))).toBeNull()
    expect(classifySocialReferral(makeEvent({ queryString: 'utm_source=x' }))).toMatchObject({
      platform: SocialPlatforms.x,
      evidenceType: 'utm',
      trafficClass: AiReferralTrafficClasses.organic,
    })

    expect(classifySocialReferralTrafficClassFromEvent(makeEvent({ queryString: 'utm_medium=paid-social' }))).toBe(
      AiReferralTrafficClasses.paid,
    )
  })

  it('excludes social link-preview bots, non-browser fetchers, and HEAD/OPTIONS', () => {
    for (const userAgent of [
      'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'facebookcatalog/1.0',
      'LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)',
      'Twitterbot/1.0',
      'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
      'WhatsApp/2.23.20.0',
      'Pinterest/0.1',
      'Scrapy/2.11.0 (+https://scrapy.org)',
      'Embedly/0.2',
      'CFNetwork/1494.0.7 Darwin/23.4.0',
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
    ]) {
      expect(classifySocialReferral(makeEvent({
        userAgent,
        referer: 'https://www.facebook.com/',
        queryString: 'utm_source=facebook',
      })), userAgent).toBeNull()
    }

    for (const method of ['HEAD', 'OPTIONS']) {
      expect(classifySocialReferral(makeEvent({
        method,
        referer: 'https://www.facebook.com/',
        queryString: 'fbclid=IwAR1',
      })), method).toBeNull()
    }
  })

  it('guards against prototype keys, app-scheme path bleed, schemeless/cross-origin referers, accounts.youtube.com, and AI referral overlap', () => {
    // Prototype-key query params must never match or throw (H1)
    expect(classifySocialReferral(makeEvent({ queryString: 'constructor=1&__proto__=2&toString=3' }))).toBeNull()
    expect(classifySocialReferral(makeEvent({ referer: 'https://example.com/?constructor=1&__proto__=2' }))).toBeNull()

    // App-scheme path/query must not bleed into social matching (M1)
    expect(classifySocialReferral(makeEvent({ referer: 'android-app://com.google.android.gm/mail?via=facebook' }))).toBeNull()

    // Schemeless referer containing a platform token must not match (M1)
    expect(classifySocialReferral(makeEvent({ referer: 'com.example.site/reddit' }))).toBeNull()

    // Cross-origin referer carrying a click ID / UTM must not steal attribution (M1)
    expect(classifySocialReferral(makeEvent({ referer: 'https://other-site.example/page?fbclid=IwAR1&utm_source=facebook' }))).toBeNull()

    // OAuth bounce from accounts.youtube.com must not count as YouTube referral (M1)
    expect(classifySocialReferral(makeEvent({ referer: 'https://accounts.youtube.com/ServiceLogin' }))).toBeNull()

    // Direct call on an AI referral must return null (disjointness, M2)
    expect(classifySocialReferral(makeEvent({
      referer: 'https://chatgpt.com/',
      queryString: 'utm_source=linkedin',
    }))).toBeNull()
  })

  it('handles uppercase/repeated UTMs and enforces paid-before-network click-ID precedence', () => {
    expect(classifySocialReferral(makeEvent({
      referer: 'https://m.facebook.com/',
      queryString: 'UTM_MEDIUM=social&UTM_MEDIUM=paidsocial',
    }))).toMatchObject({
      platform: SocialPlatforms.facebook,
      trafficClass: AiReferralTrafficClasses.paid,
    })

    // Paid click ID takes deterministic precedence over network click ID regardless of query order
    expect(classifySocialReferral(makeEvent({
      queryString: 'fbclid=IwAR1&li_fat_id=ad-99',
    }))).toEqual({
      platform: SocialPlatforms.linkedin,
      sourceDomain: 'li_fat_id',
      evidenceType: 'click-id',
      trafficClass: AiReferralTrafficClasses.paid,
    })
  })
})

describe('buildTrafficProbeReport social referrals', () => {
  it('rolls up paid and organic social sessions disjointly from AI referrals and deduplicates follow-ons', () => {
    const events: NormalizedTrafficRequest[] = [
      // Organic Facebook arrival
      makeEvent({
        eventId: 'fb-1',
        observedAt: '2026-12-01T14:05:00.000Z',
        referer: 'https://m.facebook.com/',
        queryString: 'fbclid=IwAR1',
        path: '/blog/roof-care',
      }),
      // Same visitor's later same-site step carrying fbclid -> must be deduplicated as follow-on
      makeEvent({
        eventId: 'fb-2',
        observedAt: '2026-12-01T14:08:00.000Z',
        referer: 'https://example.com/blog/roof-care?fbclid=IwAR1',
        queryString: 'fbclid=IwAR1',
        path: '/pricing',
      }),
      // Paid LinkedIn arrival (distinct visitor)
      makeEvent({
        eventId: 'li-1',
        observedAt: '2026-12-01T14:15:00.000Z',
        remoteIp: '198.51.100.88',
        referer: 'https://www.linkedin.com/',
        queryString: 'li_fat_id=ad-click-42',
        path: '/blog/roof-care',
      }),
      // AI referral from ChatGPT carrying utm_source=linkedin must stay AI referral, never double-counted as social
      makeEvent({
        eventId: 'ai-1',
        observedAt: '2026-12-01T14:20:00.000Z',
        remoteIp: '198.51.100.99',
        referer: 'https://chatgpt.com/',
        queryString: 'utm_source=linkedin',
        path: '/blog/roof-care',
      }),
      // Facebook preview crawler must not count as social referral
      makeEvent({
        eventId: 'preview-1',
        observedAt: '2026-12-01T14:25:00.000Z',
        userAgent: 'facebookexternalhit/1.1',
        referer: 'https://www.facebook.com/',
        path: '/blog/roof-care',
      }),
    ]

    const report = buildTrafficProbeReport(events)
    expect(report.totals.aiReferralSessions).toBe(1)
    expect(report.totals.socialReferralHits).toBe(3)
    expect(report.totals.socialReferralSessions).toBe(2)
    expect(report.totals.socialReferralPaidSessions).toBe(1)
    expect(report.totals.socialReferralOrganicSessions).toBe(1)
    expect(report.totals.socialReferralPaidSessions + report.totals.socialReferralOrganicSessions).toBe(
      report.totals.socialReferralSessions,
    )
    expect(report.totals.unknownHits).toBe(1) // preview bot stays out of social referrals

    expect(report.socialReferralEventsHourly).toEqual([
      expect.objectContaining({
        platform: SocialPlatforms.facebook, landingPathNormalized: '/pricing', rawHits: 1, hits: 0,
      }),
      {
        tsHour: '2026-12-01T14:00:00.000Z',
        platform: SocialPlatforms.facebook,
        sourceDomain: 'm.facebook.com',
        evidenceType: 'referer',
        landingPathNormalized: '/blog/roof-care',
        status: 200,
        rawHits: 1, hits: 1,
        paidHits: 0,
        organicHits: 1,
      },
      {
        tsHour: '2026-12-01T14:00:00.000Z',
        platform: SocialPlatforms.linkedin,
        sourceDomain: 'linkedin.com',
        evidenceType: 'referer',
        landingPathNormalized: '/blog/roof-care',
        status: 200,
        rawHits: 1, hits: 1,
        paidHits: 1,
        organicHits: 0,
      },
    ])
  })

  it('preserves paid classification when a paid landing shares a session window with a tag-less hit', () => {
    const report = buildTrafficProbeReport([
      makeEvent({
        eventId: 'paid-1',
        observedAt: '2026-12-01T15:00:05.000Z',
        referer: 'https://www.facebook.com/',
        queryString: 'utm_medium=cpc',
      }),
      makeEvent({
        eventId: 'paid-2',
        observedAt: '2026-12-01T15:00:25.000Z',
        referer: 'https://www.facebook.com/',
        queryString: null,
      }),
    ])
    expect(report.totals.socialReferralSessions).toBe(1)
    expect(report.totals.socialReferralPaidSessions).toBe(1)
    expect(report.totals.socialReferralOrganicSessions).toBe(0)
  })

  it('prefers the landed 200 over a preceding 301 redirect hop in the same session while keeping paid attribution (H2)', () => {
    const report = buildTrafficProbeReport([
      makeEvent({
        eventId: 'redir-301',
        observedAt: '2026-12-01T16:00:00.000Z',
        referer: 'https://m.facebook.com/',
        queryString: 'utm_medium=paidsocial',
        path: '/blog/roof-care',
        status: 301,
      }),
      makeEvent({
        eventId: 'landed-200',
        observedAt: '2026-12-01T16:00:01.000Z',
        referer: 'https://m.facebook.com/',
        queryString: null,
        path: '/blog/roof-care',
        status: 200,
      }),
    ])
    expect(report.totals.socialReferralSessions).toBe(1)
    expect(report.totals.socialReferralPaidSessions).toBe(1)
    expect(report.socialReferralEventsHourly).toEqual([
      expect.objectContaining({
        platform: SocialPlatforms.facebook,
        status: 200,
        rawHits: 1, hits: 1,
        paidHits: 1,
        organicHits: 0,
      }),
      expect.objectContaining({ status: 301, rawHits: 1, hits: 0 }),
    ])
  })
})
