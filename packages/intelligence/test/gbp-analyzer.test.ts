import { describe, it, expect } from 'vitest'
import { analyzeGbp, type GbpLocationSignals } from '../src/gbp-analyzer.js'

/** A fully-healthy location: no gaps, no drops. Override fields per test. */
function healthy(overrides: Partial<GbpLocationSignals> = {}): GbpLocationSignals {
  return {
    locationName: 'locations/1',
    displayName: 'Test Hotel',
    metricRecent7d: { WEBSITE_CLICKS: 100, BUSINESS_DIRECTION_REQUESTS: 50, CALL_CLICKS: 20 },
    metricPrior7d: { WEBSITE_CLICKS: 100, BUSINESS_DIRECTION_REQUESTS: 50, CALL_CLICKS: 20 },
    metricDeltaPct: { WEBSITE_CLICKS: 0, BUSINESS_DIRECTION_REQUESTS: 0, CALL_CLICKS: 0 },
    lodgingCapable: true,
    lodgingEmpty: false,
    descriptionMissing: false,
    placesAmenities: [],
    placeActionCount: 2,
    hasDirectMerchantCta: true,
    keywordRecentMonth: '2026-04',
    keywordPriorMonth: '2026-03',
    keywordPoints: [{ keyword: 'harborview beach hotel', recent: 100, prior: 100 }],
    ...overrides,
  }
}

describe('analyzeGbp', () => {
  it('produces no insights for empty input or a healthy location', () => {
    expect(analyzeGbp([])).toEqual([])
    expect(analyzeGbp([healthy()])).toEqual([])
  })

  it('scopes gaps by location even when the display names match', () => {
    const insights = analyzeGbp([
      healthy({ lodgingEmpty: true }),
      healthy({ locationName: 'locations/2', placeActionCount: 3, hasDirectMerchantCta: false }),
      healthy({ locationName: 'locations/3', descriptionMissing: true }),
      healthy({ locationName: 'locations/4', placeActionCount: 0, hasDirectMerchantCta: false }),
    ])
    expect(insights).toHaveLength(3)
    expect(insights).toContainEqual(expect.objectContaining({
      locationName: 'locations/2', type: 'gbp-cta-gap', severity: 'medium',
    }))
    const lodging = insights.find(item => item.locationName === 'locations/1')
    expect(lodging).toMatchObject({ provider: 'gbp', query: 'Test Hotel', type: 'gbp-lodging-gap', severity: 'low' })
    expect(lodging?.recommendation?.reason).toMatch(/Hotel details/)
    expect(lodging?.recommendation?.reason).toMatch(/not a confirmed gap/)
    expect(insights.find(item => item.locationName === 'locations/3')).toMatchObject({
      provider: 'gbp', query: 'Test Hotel', type: 'gbp-description-missing', severity: 'low',
      recommendation: { action: expect.stringMatching(/description/i) },
    })
  })

  it('substitutes Places evidence for a lodging gap only on unreadable lodging profiles', () => {
    const insights = analyzeGbp([
      healthy({ lodgingEmpty: true, placesAmenities: ['breakfast', 'parking', 'pet-friendly'] }),
      healthy({ locationName: 'locations/2', lodgingEmpty: true, placesAmenities: ['breakfast'] }),
      healthy({ locationName: 'locations/3', placesAmenities: ['breakfast', 'parking'] }),
      healthy({ locationName: 'locations/4', lodgingCapable: false, lodgingEmpty: true, placesAmenities: ['breakfast'] }),
      healthy({ locationName: 'locations/5', lodgingCapable: false, lodgingEmpty: true }),
    ])
    expect(insights).toHaveLength(2)
    const multiple = insights.find(item => item.locationName === 'locations/1')
    expect(multiple).toMatchObject({ type: 'gbp-listing-discrepancy', severity: 'medium', provider: 'gbp' })
    expect(multiple?.title).toContain('3 amenities')
    expect(multiple?.recommendation?.reason).toContain('breakfast, parking, and pet-friendly')
    const single = insights.find(item => item.locationName === 'locations/2')
    expect(single?.type).toBe('gbp-listing-discrepancy')
    expect(single?.title).toContain('1 amenity')
    expect(single?.title).not.toContain('amenities')
  })

  it('reports the worst eligible headline drop per location using the unrounded delta', () => {
    const insights = analyzeGbp([
      healthy({
        metricPrior7d: { WEBSITE_CLICKS: 30, BUSINESS_IMPRESSIONS_DESKTOP_MAPS: 1000 },
        metricRecent7d: { WEBSITE_CLICKS: 17, BUSINESS_IMPRESSIONS_DESKTOP_MAPS: 100 },
        metricDeltaPct: { WEBSITE_CLICKS: -43.333333, BUSINESS_IMPRESSIONS_DESKTOP_MAPS: -90 },
      }),
      healthy({
        locationName: 'locations/2',
        metricPrior7d: { WEBSITE_CLICKS: 100, CALL_CLICKS: 100 },
        metricRecent7d: { WEBSITE_CLICKS: 50, CALL_CLICKS: 10 },
        metricDeltaPct: { WEBSITE_CLICKS: -50, CALL_CLICKS: -90 },
      }),
      healthy({
        locationName: 'locations/3',
        metricPrior7d: { BUSINESS_DIRECTION_REQUESTS: 100 },
        metricRecent7d: { BUSINESS_DIRECTION_REQUESTS: 30 },
        metricDeltaPct: { BUSINESS_DIRECTION_REQUESTS: -70 },
      }),
      healthy({
        locationName: 'locations/4',
        metricPrior7d: { WEBSITE_CLICKS: 1000, CALL_CLICKS: 4, BUSINESS_DIRECTION_REQUESTS: 0 },
        metricRecent7d: { WEBSITE_CLICKS: 604, CALL_CLICKS: 1, BUSINESS_DIRECTION_REQUESTS: 0 },
        metricDeltaPct: { WEBSITE_CLICKS: -39.6, CALL_CLICKS: -75, BUSINESS_DIRECTION_REQUESTS: null },
      }),
    ])
    expect(insights).toHaveLength(3)
    expect(insights.find(item => item.locationName === 'locations/1')).toMatchObject({
      type: 'gbp-metric-drop', severity: 'medium', title: 'Test Hotel: Website clicks down 43.3% week-over-week',
    })
    expect(insights.find(item => item.locationName === 'locations/2')).toMatchObject({
      type: 'gbp-metric-drop', severity: 'high', title: expect.stringContaining('Call clicks'),
    })
    expect(insights.find(item => item.locationName === 'locations/3')).toMatchObject({
      type: 'gbp-metric-drop', severity: 'high', title: expect.stringContaining('Direction requests'),
    })
  })

  it('escalates the worst keyword loss only where actions fell with it', () => {
    const keywordPoints = [
      { keyword: 'mild drop', recent: 60, prior: 100 },
      { keyword: 'harborview hotel', recent: 10, prior: 100 },
    ]
    const insights = analyzeGbp([
      healthy({ keywordPoints }),
      healthy({ locationName: 'locations/2', keywordPoints, metricDeltaPct: { WEBSITE_CLICKS: -60, CALL_CLICKS: -55, BUSINESS_DIRECTION_REQUESTS: -50 } }),
      healthy({ locationName: 'locations/3', keywordPoints, keywordPriorMonth: null }),
    ]).filter(item => item.type === 'gbp-keyword-drop')
    expect(insights).toHaveLength(2)
    expect(insights.find(item => item.locationName === 'locations/1')).toMatchObject({
      severity: 'medium', title: expect.stringContaining('harborview hotel'),
    })
    expect(insights.find(item => item.locationName === 'locations/2')).toMatchObject({
      severity: 'high', title: expect.stringContaining('harborview hotel'),
    })
  })

  it('excludes small and redacted baselines before ranking and rounding keyword drops', () => {
    const insights = analyzeGbp([
      healthy({ keywordPoints: [{ keyword: 'venice hotel', recent: 170, prior: 300 }] }),
      healthy({ locationName: 'locations/2', keywordPoints: [
        { keyword: 'below floor', recent: 604, prior: 1000 },
        { keyword: 'rare term', recent: 1, prior: 5 },
        { keyword: 'redacted recent', recent: null, prior: 100 },
        { keyword: 'redacted prior', recent: 30, prior: null },
      ] }),
    ])
    expect(insights).toMatchObject([{
      locationName: 'locations/1', type: 'gbp-keyword-drop', severity: 'medium',
      title: 'Test Hotel: "venice hotel" impressions down 43.3% month-over-month (2026-03→2026-04)',
    }])
  })
})
