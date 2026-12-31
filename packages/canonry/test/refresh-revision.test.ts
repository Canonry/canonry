import { RunKinds } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gbpLocations, projects } from '@canonry/canonry-db'
import { eq } from 'drizzle-orm'
import { expect, onTestFinished, test } from 'vitest'
import type { CanonryConfig } from '../src/config.js'
import { refreshRevision } from '../src/refresh-revision.js'

const PROJECT = 'project_harborline'
const DOMAIN = 'harborline.example.com'
const NOW = '2026-12-17T11:00:00.000Z'
const LATER = '2026-12-17T12:00:00.000Z'

function setup() {
  const db = createTestDatabase()
  onTestFinished(() => { db.$client.close() })
  db.insert(projects).values({
    id: PROJECT, name: 'harborline', displayName: 'Harborline', canonicalDomain: DOMAIN,
    country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  const config: CanonryConfig = { apiUrl: 'http://localhost:4100', database: ':memory:', apiKey: 'cnry_test' }
  return { db, config }
}

test('GA4 receipts follow the effective grant and property through token refresh and reauthorization', () => {
  const { db, config } = setup()
  const grant = {
    domain: DOMAIN, connectionType: 'ga4' as const, grantId: '739ed35d-e081-4ff3-9e26-a3c871b02fd9',
    propertyId: '123456789', accessToken: 'test-access-token', refreshToken: 'test-refresh-token', tokenExpiresAt: NOW,
    createdAt: NOW, updatedAt: NOW,
  }
  config.google = { connections: [grant] }
  const revision = () => refreshRevision(db, PROJECT, RunKinds['ga-sync'], DOMAIN, config)
  const initial = revision()
  Object.assign(grant, { accessToken: 'rotated-access-token', tokenExpiresAt: LATER, updatedAt: LATER })
  expect(revision()).toBe(initial)
  grant.grantId = '4fd95f3b-3ad3-4bdc-9daf-7b9ae259bb71'
  expect(revision()).not.toBe(initial)

  config.ga4 = { connections: [{
    projectName: 'harborline', propertyId: '741852963', clientEmail: 'reader@example.iam.gserviceaccount.com',
    privateKey: 'test-service-account-key', createdAt: NOW, updatedAt: NOW,
  }] }
  const serviceAccount = revision()
  grant.propertyId = '111333555'
  expect(revision()).toBe(serviceAccount)
  config.ga4.connections![0]!.propertyId = '111222333'
  expect(revision()).not.toBe(serviceAccount)
})

test('GBP receipts follow selected locations through sync metadata changes and deselection', () => {
  const { db, config } = setup()
  const location = {
    projectId: PROJECT, accountName: 'accounts/2957', createdAt: NOW, updatedAt: NOW,
  }
  db.insert(gbpLocations).values([
    { ...location, id: 'location-west', locationName: 'locations/1038', displayName: 'Harborline West' },
    { ...location, id: 'location-east', locationName: 'locations/3192', displayName: 'Harborline East' },
  ]).run()
  const revision = () => refreshRevision(db, PROJECT, RunKinds['gbp-sync'], DOMAIN, config)
  const initial = revision()
  db.update(gbpLocations).set({ syncedAt: LATER, updatedAt: LATER }).run()
  expect(revision()).toBe(initial)
  db.update(gbpLocations).set({ selected: false }).where(eq(gbpLocations.id, 'location-west')).run()
  expect(revision()).not.toBe(initial)
})

test('web analytics receipts bind all Property connections independent of config ordering', () => {
  const { db, config } = setup()
  const base = {
    projectId: PROJECT, projectName: 'harborline', provider: 'amplitude',
    credentials: { apiKey: 'test-key', secretKey: 'test-secret' }, settings: { region: 'us' },
    connectedAt: NOW, updatedAt: NOW,
  }
  const west = { ...base, targetKey: 'harborline-west', revision: 'new-source-west' }
  const east = { ...base, targetKey: 'harborline-east', revision: 'new-source-east' }
  config.webAnalytics = { connections: [west, east] }
  const revision = () => refreshRevision(db, PROJECT, RunKinds['web-analytics-sync'], DOMAIN, config)
  const initial = revision()
  config.webAnalytics.connections = [east, west]
  expect(revision()).toBe(initial)
  east.targetKey = 'harborline-southeast'
  expect(revision()).not.toBe(initial)
})

test('a social stats receipt follows the connected accounts, not their keys or order', () => {
  const { db, config } = setup()
  const page = {
    projectId: PROJECT, projectName: 'harborline', platform: 'facebook' as const, accountId: '111', accountName: 'Harborline',
    credentials: { accessToken: 'test-key' }, connectedAt: NOW, updatedAt: NOW,
  }
  const second = { ...page, accountId: '222' }
  config.socialStats = { connections: [page, second] }
  const revision = () => refreshRevision(db, PROJECT, RunKinds['social-stats-sync'], DOMAIN, config)
  const initial = revision()
  config.socialStats.connections = [second, { ...page, credentials: { accessToken: 'renewed' }, updatedAt: LATER }]
  expect(revision()).toBe(initial)
  config.socialStats.connections = [second]
  expect(revision()).not.toBe(initial)
})
