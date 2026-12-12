import { expect, it } from 'vitest'
import { aeroViewFromLocation } from '../src/lib/aero-view.js'

it('carries Advanced report scope, market, provider, class, dates, revision and run together', () => {
  expect(aeroViewFromLocation('/projects/demo', {
    measurementScope: 'property', measurementScopeKey: 'hotel', measurementMarketKey: 'london',
    queryClass: 'non-brand', measurementProvider: 'openai', measurementModel: 'model',
    measurementLocation: 'none', measurementFrom: '2026-09-01T00:00:00.000Z', measurementTo: '2026-09-20T00:00:00.000Z',
    measurementRevision: '3', measurementRunId: 'run-3',
  })).toEqual({ view: 'visibility', selection: {
    mode: 'auto', scope: 'property', scopeKey: 'hotel', marketKey: 'london', queryClass: 'non-brand', provider: 'openai',
    model: 'model', location: 'none', from: '2026-09-01T00:00:00.000Z', to: '2026-09-20T00:00:00.000Z', revision: 3, runId: 'run-3', limit: 25,
  } })
})

it('does not apply carried measurement filters to Property details or Agent Readiness', () => {
  const carried = { measurementMarketKey: 'london', measurementRunId: 'old-run', measurementProvider: 'openai', queryClass: 'branded' }
  expect(aeroViewFromLocation('/projects/demo/properties/hotel', carried)).toEqual({ view: 'property', selection: { mode: 'auto', scope: 'property', scopeKey: 'hotel', queryClass: 'branded', limit: 10 } })
  expect(aeroViewFromLocation('/projects/demo/agent-readiness', carried)).toEqual({ view: 'site-health' })
  // The retired route redirects; a context read in that instant still names the same view.
  expect(aeroViewFromLocation('/projects/demo/technical-aeo', carried)).toEqual({ view: 'site-health' })
  expect(aeroViewFromLocation('/projects/demo/backlinks', carried)).toEqual({ view: 'project' })
})

it('keeps Simple context project-wide and does not treat the run drawer as a measurement filter', () => {
  expect(aeroViewFromLocation('/projects/demo', { runId: 'drawer-run' })).toEqual({ view: 'visibility', selection: { mode: 'auto', scope: 'project', queryClass: 'all', limit: 25 } })
})


it('refuses invalid dates instead of broadening the evidence scope', () => {
  expect(aeroViewFromLocation('/projects/demo', { measurementFrom: 'bad-date' })).toMatchObject({ view: 'visibility', unavailableReason: expect.any(String) })
})

it('does not claim a research workspace displays carried measurement evidence', () => {
  expect(aeroViewFromLocation('/projects/demo/queries', { queryWorkspace: 'research', measurementScope: 'property', measurementScopeKey: 'hotel' })).toEqual({ view: 'project' })
})


it('uses only applied assignment filters for tracked queries', () => {
  const tracked = { view: 'queries', selection: { mode: 'auto', scope: 'property', scopeKey: 'hotel', queryClass: 'branded', limit: 25 } }
  const property = { measurementScope: 'property', measurementScopeKey: 'hotel', queryClass: 'branded' }
  expect(aeroViewFromLocation('/projects/demo/discovery', { ...property, queryWorkspace: 'tracked' })).toEqual(tracked)
  expect(aeroViewFromLocation('/projects/demo/queries', { ...property, queryWorkspace: 'research' }, false)).toEqual(tracked)
  expect(aeroViewFromLocation('/projects/demo/queries', { measurementScope: 'property', measurementScopeKey: 'hotel', measurementMarketKey: 'london', measurementRunId: 'old-run', measurementProvider: 'openai', queryClass: 'branded' })).toEqual(tracked)
})

it('carries the SEO profile, historical refresh and market-rankings drill-in independently of measurement filters', () => {
  expect(aeroViewFromLocation('/projects/demo/seo-data', { seoProfileId: 'france', seoRunId: 'saved-refresh', measurementScope: 'property', measurementScopeKey: 'other' })).toEqual({ view: 'seo', seoProfileId: 'france', seoRunId: 'saved-refresh' })
  expect(aeroViewFromLocation('/projects/demo/seo-data', { seoProfileId: 'markets', seoRegion: 'atlanta', seoMarket: 'decatur', measurementMarketKey: 'london' })).toEqual({ view: 'seo', seoProfileId: 'markets', seoRegionKey: 'atlanta', seoMarketKey: 'decatur' })
  // The drill-in belongs to the SEO view only.
  expect(aeroViewFromLocation('/projects/demo/agent-readiness', { seoRegion: 'atlanta' })).toEqual({ view: 'site-health' })
})
