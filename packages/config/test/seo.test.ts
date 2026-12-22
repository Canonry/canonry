import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { seoInstallConfigSchema } from '../src/seo.js'

const config = {
  enabled: true, fundingMode: 'hosted',
  policy: { maxRunCostMicros: 250_000, accountDailyLimitMicros: 1_000_000, accountMonthlyLimitMicros: 10_000_000, projectMonthlyLimitMicros: 2_000_000 },
  connections: { primary: { provider: 'dataforseo', label: 'SEO', enabled: true, login: 'operator@example.com', password: 'local-secret' } },
}
describe('SEO host policy', () => {
  it('requires explicit funding mode and caps instead of silently enabling uncapped work', () => {
    expect(seoInstallConfigSchema.parse(config).fundingMode).toBe('hosted')
    expect(seoInstallConfigSchema.safeParse({ ...config, fundingMode: undefined }).success).toBe(false)
    const field = fc.constantFrom(...Object.keys(config.policy))
    const cap = fc.oneof(fc.integer(), fc.double())
    fc.assert(fc.property(field, cap, (key, value) => {
      const policy = { ...config.policy, [key]: value }
      const parsed = seoInstallConfigSchema.safeParse({ ...config, policy })
      if (Number.isSafeInteger(value) && value > 0) {
        expect(parsed.success && parsed.data.policy).toEqual(policy)
      } else {
        expect(parsed.success).toBe(false)
        if (!parsed.success) expect(parsed.error.issues[0]?.path).toEqual(['policy', key])
      }
    }), {
      seed: 1376, numRuns: 24,
      examples: [
        ['maxRunCostMicros', 0], ['maxRunCostMicros', 0.5], ['accountDailyLimitMicros', Number.MAX_SAFE_INTEGER],
        ['accountMonthlyLimitMicros', Number.MAX_SAFE_INTEGER + 1], ['projectMonthlyLimitMicros', -1],
      ],
    })
    expect(seoInstallConfigSchema.safeParse({ ...config, policy: undefined }).success).toBe(false)
  })
  it('rejects unsupported providers and missing credentials before constructing an adapter', () => {
    expect(seoInstallConfigSchema.safeParse({ ...config, connections: { other: { ...config.connections.primary, provider: 'unsupported' } } }).success).toBe(false)
    expect(seoInstallConfigSchema.safeParse({ ...config, connections: { primary: { ...config.connections.primary, password: '' } } }).success).toBe(false)
  })
})
