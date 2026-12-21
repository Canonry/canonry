import { describe, expect, it } from 'vitest'
import { resolveSentimentInstallConfig, sentimentInstallReadiness } from '../src/index.js'

describe('sentiment install configuration', () => {
  it('distinguishes the default off switch from an invalid install', () => {
    const config = resolveSentimentInstallConfig({ TYPESAFE_API_KEY: 'private-test-key' })
    const readiness = sentimentInstallReadiness(config)
    expect(readiness).toEqual({ enabled: false, ready: false, reason: 'install-disabled' })
    expect(JSON.stringify(readiness)).not.toContain('private-test-key')
    expect(sentimentInstallReadiness({ ...config, invalid: true })).toEqual({ enabled: false, ready: false, reason: 'invalid-config' })
  })
  it('resolves env over config and never silently changes the pinned model', () => {
    expect(resolveSentimentInstallConfig({ CANONRY_SENTIMENT_ENABLED: 'false' }, { enabled: true }).enabled).toBe(false)
    expect(resolveSentimentInstallConfig({ CANONRY_SENTIMENT_ENABLED: 'invalid' }, { enabled: true }).enabled).toBe(false)
    expect(sentimentInstallReadiness(resolveSentimentInstallConfig({}, { enabled: true, apiKey: 'key', model: 'jev-latest' })).reason).toBe('unsupported-model')
    expect(sentimentInstallReadiness(resolveSentimentInstallConfig({}, { enabled: true })).reason).toBe('missing-credentials')
    const config = resolveSentimentInstallConfig({ TYPESAFE_API_KEY: 'env-key' }, { enabled: true })
    expect(sentimentInstallReadiness(config)).toEqual({ enabled: true, ready: true, reason: null })
    expect(sentimentInstallReadiness({ ...config, invalid: true })).toEqual({ enabled: true, ready: false, reason: 'invalid-config' })
  })
})
