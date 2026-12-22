import fc from 'fast-check'
import { expect, test } from 'vitest'
import type { CanonryConfig, CloudRunConnectionConfigEntry, VercelTrafficConnectionConfigEntry, WordpressTrafficConnectionConfigEntry } from '../src/config.js'
import { getCloudRunConnection, listCloudRunConnections, removeCloudRunConnection, upsertCloudRunConnection } from '../src/cloud-run-config.js'
import { getVercelTrafficConnection, listVercelTrafficConnections, removeVercelTrafficConnection, upsertVercelTrafficConnection } from '../src/vercel-traffic-config.js'
import { getWordpressTrafficConnection, listWordpressTrafficConnections, removeWordpressTrafficConnection, upsertWordpressTrafficConnection } from '../src/wordpress-traffic-config.js'

const timestamps = { createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-03-01T00:00:00Z' }

// Rotate a project at any position. Keep a separate copy of the expected
// credentials so mutating an input in place cannot change the oracle.
function checkRotation<T extends { projectName: string }>(store: {
  section: 'cloudRun' | 'wordpressTraffic' | 'vercelTraffic'
  get: (config: CanonryConfig, project: string) => T | undefined
  list: (config: CanonryConfig) => T[]
  save: (config: CanonryConfig, entry: T) => T
  remove: (config: CanonryConfig, project: string) => boolean
  fixture: (project: string, rotated: boolean) => T
  refresh?: (entry: T) => T
}) {
  const projects = fc.uniqueArray(fc.integer({ min: 1, max: 999 }), { minLength: 1, maxLength: 6 })
  fc.assert(fc.property(projects, fc.nat(5), (ids, position) => {
    const config: CanonryConfig = { apiUrl: 'http://localhost:4100', database: ':memory:', apiKey: 'cnry_test' }
    const expected = ids.map(id => store.fixture(`site-${id}`, false))
    const index = position % ids.length
    const original = expected[index]!
    const project = original.projectName

    expect(store.remove(config, project)).toBe(false)
    for (const entry of expected) store.save(config, structuredClone(entry))
    expect(store.get(config, project)).toStrictEqual(original)

    if (store.refresh) {
      const refreshed = store.refresh(original)
      store.save(config, structuredClone(refreshed))
      expect(store.list(config)).toStrictEqual(expected.with(index, refreshed))
    }
    const replacement = store.fixture(project, true)
    store.save(config, structuredClone(replacement))
    expect(store.get(config, project)).toStrictEqual(replacement)
    expect(store.list(config)).toStrictEqual(expected.with(index, replacement))
    expect(store.remove(config, project)).toBe(true)
    expect(store.get(config, project)).toBeUndefined()
    expect(store.list(config)).toStrictEqual(expected.toSpliced(index, 1))
    if (ids.length === 1) expect(config[store.section]).toBeUndefined()
  }), { seed: 493, numRuns: 12, examples: [[[1], 0], [[1, 10, 100], 1]] })
}

test('rotating WordPress application passwords affects only the selected project', () => {
  checkRotation<WordpressTrafficConnectionConfigEntry>({
    section: 'wordpressTraffic', get: getWordpressTrafficConnection, list: listWordpressTrafficConnections,
    save: upsertWordpressTrafficConnection, remove: removeWordpressTrafficConnection,
    fixture: (projectName, rotated) => ({
      ...timestamps, projectName, baseUrl: `https://${projectName}.example`,
      username: rotated ? 'new-editor' : 'canonry-bot',
      applicationPassword: `${projectName} xxxx xxxx xxxx xxxx ${rotated ? 'abcd' : 'efgh'}`,
    }),
  })
})

test('replacing a Vercel project switches team, token and environment together', () => {
  checkRotation<VercelTrafficConnectionConfigEntry>({
    section: 'vercelTraffic', get: getVercelTrafficConnection, list: listVercelTrafficConnections,
    save: upsertVercelTrafficConnection, remove: removeVercelTrafficConnection,
    fixture: (projectName, rotated) => ({
      ...timestamps, projectName, projectId: `prj_${projectName}_${rotated ? 2 : 1}`,
      teamId: rotated ? 'team_b' : 'team_a', token: `vcp_${projectName}_${rotated ? 2 : 1}`,
      environment: rotated ? 'preview' : 'production',
    }),
  })
})

test('switching a Cloud Run project to OAuth drops its old service key and keeps sibling keys', () => {
  checkRotation<CloudRunConnectionConfigEntry>({
    section: 'cloudRun', get: getCloudRunConnection, list: listCloudRunConnections,
    save: upsertCloudRunConnection, remove: removeCloudRunConnection,
    refresh: entry => ({ ...entry, clientEmail: 'rotated@shared.iam.gserviceaccount.com', privateKey: 'rotated-key' }),
    fixture: (projectName, rotated) => rotated ? {
      ...timestamps, projectName, gcpProjectId: 'shared-gcp', authMode: 'oauth',
      refreshToken: `rt_${projectName}`, tokenExpiresAt: '2026-03-01T01:00:00Z',
      scopes: ['https://www.googleapis.com/auth/logging.read'],
    } : {
      ...timestamps, projectName, gcpProjectId: 'shared-gcp', authMode: 'service-account',
      clientEmail: `sa@${projectName}.iam.gserviceaccount.com`, location: 'us-east1', serviceName: projectName,
      privateKey: '-----BEGIN PRIVATE KEY-----\nMIIE...\n-----END PRIVATE KEY-----',
    },
  })

  // A failed save must leave the running server on the credentials that are still on disk.
  const config: CanonryConfig = { apiUrl: 'http://localhost:4100', database: ':memory:', apiKey: 'cnry_test' }
  const saved: CloudRunConnectionConfigEntry = { ...timestamps, projectName: 'site', gcpProjectId: 'gcp', authMode: 'oauth', refreshToken: 'on-disk' }
  upsertCloudRunConnection(config, structuredClone(saved))
  const failToSave = () => { throw new Error('disk full') }
  expect(() => upsertCloudRunConnection(config, { ...saved, refreshToken: 'unsaved' }, failToSave)).toThrow('disk full')
  expect(() => removeCloudRunConnection(config, 'site', failToSave)).toThrow('disk full')
  expect(getCloudRunConnection(config, 'site')).toStrictEqual(saved)
})
