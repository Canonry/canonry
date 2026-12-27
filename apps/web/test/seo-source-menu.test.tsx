import { expect, test } from 'vitest'
import type { SeoContext, SeoProfile } from '@canonry/canonry-contracts'
import { seoSourceChoices, trackedQueriesProfile } from '../src/components/project/SeoSourceMenu.js'
import { byFullestProfile } from '../src/components/project/SeoDataSection.js'

const site: SeoProfile = {
  id: 'site', name: 'Whole site', connectionId: 'full', capabilities: ['ranked-keywords', 'domain-intelligence'],
  targets: [{ kind: 'domain', value: 'example.com', includeSubdomains: true }], keywords: [], locationCode: 2840, languageCode: 'en', limit: 100,
  scope: { kind: 'project' }, revision: 3, createdAt: '2026-10-01T12:00:00Z', updatedAt: '2026-10-01T12:00:00Z',
}
const context: SeoContext = {
  available: true, reason: null, access: { canRun: true, canWrite: true },
  connections: [
    { id: 'full', label: 'Main account', provider: 'dataforseo', capabilities: ['ranked-keywords', 'domain-intelligence', 'market-rankings'], locations: [] },
    { id: 'spare', label: 'Spare account', provider: 'dataforseo', capabilities: ['ranked-keywords', 'domain-intelligence', 'market-rankings'], locations: [] },
    { id: 'positions', label: 'Positions only', provider: 'cloro', capabilities: ['market-rankings'], locations: [{ code: 2840, label: 'United States' }] },
    { id: 'metrics', label: 'Metrics only', provider: 'dataforseo', capabilities: ['keyword-metrics'], locations: [] },
  ],
  scopes: [{ kind: 'project', key: null, label: 'Entire project', supported: true, reason: null, capabilities: ['ranked-keywords', 'domain-intelligence', 'market-rankings', 'keyword-metrics'] }],
}
const listed = (choices: ReturnType<typeof seoSourceChoices>) => choices.map(choice => [choice.kind, choice.label])

test('a source is offered for the whole set of reports, or for tracked queries, or not at all', () => {
  expect(listed(seoSourceChoices({ profile: site, siteProfiles: [site], context, canSave: true }))).toEqual([
    ['open', 'Main account'], ['switch', 'Spare account'], ['track', 'Positions only'],
  ])
})

test('someone who may not save only sees the sources this site already has', () => {
  const tracked: SeoProfile = { ...site, id: 'tracked', connectionId: 'positions', capabilities: ['market-rankings'] }
  expect(listed(seoSourceChoices({ profile: site, siteProfiles: [site, tracked], context, canSave: false }))).toEqual([['open', 'Main account'], ['open', 'Positions only']])
})

test('settings on a source that was removed stay open, and name no account', () => {
  const orphan: SeoProfile = { ...site, connectionId: 'gone' }
  expect(listed(seoSourceChoices({ profile: orphan, siteProfiles: [orphan], context, canSave: false }))).toEqual([['open', 'Removed source']])
})

test('tracked queries are saved for the site and country these settings already use', () => {
  const saved = trackedQueriesProfile(site, context.connections[2]!)
  expect(saved).toMatchObject({ connectionId: 'positions', capabilities: ['market-rankings'], targets: site.targets, locationCode: 2840, rankings: { locations: [{ locationCode: 2840, label: 'United States' }], depth: 30 } })
  expect(trackedQueriesProfile(site, { ...context.connections[2]!, maxRankingDepth: 10 }).rankings!.depth).toBe(10)
})

test('an install that lists no accounts names the saved settings instead', () => {
  expect(listed(seoSourceChoices({ profile: site, siteProfiles: [site], context: { ...context, connections: [] }, canSave: false }))).toEqual([['open', 'Whole site']])
})

test('the page opens on the settings for the whole project that read the most, not on the newest', () => {
  const group: SeoProfile = { ...site, id: 'group', scope: { kind: 'group', key: 'g' }, updatedAt: '2026-12-01T12:00:00Z' }
  const tracked: SeoProfile = { ...site, id: 'tracked', capabilities: ['market-rankings'], updatedAt: '2026-11-01T12:00:00Z' }
  const newer: SeoProfile = { ...site, id: 'newer', updatedAt: '2026-10-05T12:00:00Z' }
  expect([group, tracked, site, newer].sort(byFullestProfile).map(profile => profile.id)).toEqual(['newer', 'site', 'tracked', 'group'])
})
