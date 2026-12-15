import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { webAnalyticsProviderDescriptorSchema } from '@canonry/canonry-contracts'
import { fetchWebAnalyticsAiReferrals, verifyWebAnalyticsConnection, WEB_ANALYTICS_PROVIDERS } from '../src/index.js'
import { PROVIDER_SCENARIOS } from './conformance.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..')

/**
 * The shared matrix every registered provider passes. A provider adds a
 * documentation-derived scenario to `conformance.ts`, never test logic here.
 */
describe.each(WEB_ANALYTICS_PROVIDERS.map(provider => [provider.descriptor.id, provider] as const))('%s', (id, provider) => {
  const descriptor = provider.descriptor
  const scenario = PROVIDER_SCENARIOS[id]

  it('has a conformance scenario', () => {
    expect(scenario, `add a scenario for ${id} to test/conformance.ts`).toBeDefined()
  })

  it('has a descriptor the shared surfaces can render', () => {
    expect(webAnalyticsProviderDescriptorSchema.parse(descriptor)).toEqual(descriptor)
    expect(descriptor.id).toMatch(/^[a-z][a-z0-9-]*$/)
    expect(descriptor.vendorDocsUrl.startsWith('https://')).toBe(true)
    expect(fs.existsSync(path.join(REPO_ROOT, descriptor.docsPath)), descriptor.docsPath).toBe(true)
    const keys = [...descriptor.credentials, ...descriptor.settings].map(field => field.key)
    expect(new Set(keys).size).toBe(keys.length)
    // Secrets are credentials and only credentials, so a setting is always safe to return.
    expect(descriptor.credentials.every(field => field.kind === 'secret')).toBe(true)
    expect(descriptor.settings.every(field => field.kind !== 'secret')).toBe(true)
    expect(descriptor.credentials.every(field => field.default === undefined)).toBe(true)
    for (const key of provider.setupCredentialKeys ?? []) {
      expect(descriptor.credentials.find(field => field.key === key), key)
        .toMatchObject({ required: false, identifiesSource: false })
    }
    for (const field of descriptor.settings.filter(setting => setting.kind === 'choice')) {
      expect(field.options?.length, field.key).toBeGreaterThan(0)
      if (field.default !== undefined) expect(field.options).toContain(field.default)
    }
  })

  it('is unique in the registry', () => {
    expect(WEB_ANALYTICS_PROVIDERS.filter(other => other.descriptor.id === id)).toHaveLength(1)
  })

  it('verifies a working connection with its documented response', async () => {
    const { fetchImpl } = scenario!.fake()
    const verification = await verifyWebAnalyticsConnection(provider, scenario!.connection, { fetchImpl })
    expect(verification.trackedEventSeen).not.toBe(false)
  })

  it('maps its documented responses into the shared aggregate shape', async () => {
    const { fetchImpl, requests } = scenario!.fake()
    const report = await fetchWebAnalyticsAiReferrals(provider, scenario!.connection, scenario!.range, { fetchImpl })

    // One total per day of the range, so every day is measured.
    expect(report.dailyTotals.map(day => day.date)).toEqual(scenario!.dates)
    // Rows carry the shared fields and nothing else: no user, device or event identity.
    for (const row of report.rows) {
      expect(Object.keys(row).sort()).toEqual(['count', 'date', 'engine', 'host', 'landingPage', 'signal', 'source'])
      expect(Number.isInteger(row.count) && row.count > 0).toBe(true)
      // A page is a bare host (or none) and a path: no scheme, port, query or fragment.
      expect(row.host).toMatch(/^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*)?$/)
      expect(row.landingPage).not.toMatch(/[?#]|:\/\//)
    }
    for (const day of report.dailyTotals) {
      const ai = report.rows.filter(row => row.date === day.date).reduce((sum, row) => sum + row.count, 0)
      expect(ai, day.date).toBeLessThanOrEqual(day.count)
    }
    expect(report.rows.length).toBeGreaterThan(0)
    expect(new Set(report.rows.map(row => row.engine))).toEqual(new Set(scenario!.engines))
    expect(report.requests).toBe(requests().length)
    // Every request reads aggregates: no raw export or user endpoint.
    for (const url of requests()) expect(url).not.toMatch(/export|usersearch|useractivity|user_id|device_id/i)
  })
})
