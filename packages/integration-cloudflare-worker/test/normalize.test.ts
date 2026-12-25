import { describe, expect, it } from 'vitest'
import {
  TrafficEventConfidences,
  TrafficEvidenceKinds,
  TrafficSourceTypes,
  type CloudflareWorkerEvent,
} from '@canonry/canonry-contracts'
import { normalizeCloudflareWorkerEvent } from '../src/normalize.js'

const FULL_EVENT: CloudflareWorkerEvent = {
  eventId: '8a3d2b0c-cf-ray',
  observedAt: '2026-05-27T15:30:00.123Z',
  method: 'GET',
  host: 'example.com',
  path: '/blog/post',
  queryString: 'utm_source=chatgpt',
  status: 200,
  userAgent: 'GPTBot/1.2',
  remoteIp: '20.171.207.34',
  referer: 'https://chat.openai.com/',
  cf: {
    verifiedBot: true,
    botScore: 30,
    country: 'US',
    asn: 8075,
    asOrganization: 'Microsoft Corporation',
  },
}

describe('normalizeCloudflareWorkerEvent', () => {
  it('preserves raw evidence, namespaced identity and all available edge signals', () => {
    expect(normalizeCloudflareWorkerEvent(FULL_EVENT)).toEqual({
      sourceType: TrafficSourceTypes.cloudflare,
      evidenceKind: TrafficEvidenceKinds['raw-request'],
      confidence: TrafficEventConfidences.observed,
      eventId: 'cloudflare-worker:8a3d2b0c-cf-ray',
      observedAt: '2026-05-27T15:30:00.123Z',
      method: 'GET',
      host: 'example.com',
      path: '/blog/post',
      queryString: 'utm_source=chatgpt',
      requestUrl: 'https://example.com/blog/post?utm_source=chatgpt',
      status: 200,
      userAgent: 'GPTBot/1.2',
      remoteIp: '20.171.207.34',
      referer: 'https://chat.openai.com/',
      requestSizeBytes: null,
      responseSizeBytes: null,
      latencyMs: null,
      providerResource: { type: 'cloudflare_zone', labels: {} },
      providerLabels: { verifiedBot: 'true', botScore: '30', country: 'US', asn: '8075', asOrganization: 'Microsoft Corporation' },
    })
  })

  it('keeps false and zero labels while omitting absent metadata and URL parts', () => {
    const sparse = normalizeCloudflareWorkerEvent({ ...FULL_EVENT, host: null, cf: null })
    expect(sparse?.providerLabels).toEqual({})
    expect(sparse).toMatchObject({
      requestUrl: null, host: null, path: '/blog/post',
    })
    const noQuery = normalizeCloudflareWorkerEvent({
      ...FULL_EVENT,
      queryString: null,
      cf: { verifiedBot: null, botScore: 30, country: null, asn: null, asOrganization: null },
    })
    expect(noQuery?.requestUrl).toBe('https://example.com/blog/post')
    expect(noQuery?.providerLabels).toEqual({ botScore: '30' })
    const empty = normalizeCloudflareWorkerEvent({
      ...FULL_EVENT, host: '', queryString: '',
      cf: { verifiedBot: false, botScore: 99, country: '', asn: 0, asOrganization: '' },
    })
    expect(empty?.providerLabels).toEqual({ verifiedBot: 'false', botScore: '99', asn: '0' })
    expect(empty).toMatchObject({ host: null, requestUrl: null, queryString: null })
  })

  it('requires all three identity fields on replay', () => {
    expect(normalizeCloudflareWorkerEvent({ ...FULL_EVENT, path: '' })).toBeNull()
    expect(normalizeCloudflareWorkerEvent({ ...FULL_EVENT, observedAt: '' })).toBeNull()
    expect(normalizeCloudflareWorkerEvent({ ...FULL_EVENT, eventId: '' })).toBeNull()
  })
})
