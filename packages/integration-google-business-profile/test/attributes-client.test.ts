import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { getAttributes, countAttributes, hashAttributes } from '../src/attributes-client.js'
import { GbpApiError } from '../src/types.js'

// Shape captured from the live Business Information API
// (GET /v1/locations/{id}/attributes), with fictional values. getAttributes
// returns ONLY the attributes the owner has set, with one of four value
// carriers (values / uriValues / repeatedEnumValue). See PR description.
const CAPTURED_HOTEL_RESPONSE = {
  name: 'locations/10000000000000000001/attributes',
  attributes: [
    { name: 'attributes/welcomes_lgbtq', valueType: 'BOOL', values: [true] },
    { name: 'attributes/url_text_messaging', valueType: 'URL', uriValues: [{ uri: 'sms:+13105550123' }] },
    { name: 'attributes/url_instagram', valueType: 'URL', uriValues: [{ uri: 'https://www.instagram.com/harborline.example/' }] },
  ],
}

it('ignores attribute order but detects changes in positive and explicitly unset values', () => {
  const access = { name: 'attributes/access', valueType: 'BOOL', values: [true], unsetValues: [], uris: [] }
  const payments = { name: 'attributes/payments', valueType: 'REPEATED_ENUM', values: ['cash'], unsetValues: ['check'], uris: [] }
  const link = { name: 'attributes/url', valueType: 'URL', values: [], unsetValues: [], uris: ['https://example.com/'] }
  const original = hashAttributes([access, payments, link])
  expect(hashAttributes([link, access, payments])).toBe(original)
  expect(hashAttributes([{ ...access, values: [false] }, payments, link])).not.toBe(original)
  expect(hashAttributes([access, { ...payments, unsetValues: ['credit_card'] }, link])).not.toBe(original)
  expect(hashAttributes([access, payments, { ...link, uris: ['https://example.com/contact'] }])).not.toBe(original)
})

describe('getAttributes', () => {
  const fetchSpy = vi.fn()
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => {
    originalFetch = globalThis.fetch
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch
    fetchSpy.mockReset()
  })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('normalizes the real BOOL + URL response into flat values/uris', async () => {
    fetchSpy.mockResolvedValueOnce({ ok: true, status: 200, text: async () => JSON.stringify(CAPTURED_HOTEL_RESPONSE) })
    const out = await getAttributes('tok', 'locations/10000000000000000001')
    expect(countAttributes(out)).toBe(3)
    expect(out).toEqual([
      { name: 'attributes/welcomes_lgbtq', valueType: 'BOOL', values: [true], unsetValues: [], uris: [] },
      { name: 'attributes/url_text_messaging', valueType: 'URL', values: [], unsetValues: [], uris: ['sms:+13105550123'] },
      { name: 'attributes/url_instagram', valueType: 'URL', values: [], unsetValues: [], uris: ['https://www.instagram.com/harborline.example/'] },
    ])
  })

  it('flattens REPEATED_ENUM set/unset values and ENUM values', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: true, status: 200,
      text: async () => JSON.stringify({
        name: 'locations/1/attributes',
        attributes: [
          { name: 'attributes/payments', valueType: 'REPEATED_ENUM', repeatedEnumValue: { setValues: ['cash', 'credit_card'], unsetValues: ['check'] } },
          { name: 'attributes/service_option', valueType: 'ENUM', values: ['dine_in'] },
        ],
      }),
    })
    const out = await getAttributes('tok', 'locations/1')
    expect(out).toEqual([
      { name: 'attributes/payments', valueType: 'REPEATED_ENUM', values: ['cash', 'credit_card'], unsetValues: ['check'], uris: [] },
      { name: 'attributes/service_option', valueType: 'ENUM', values: ['dine_in'], unsetValues: [], uris: [] },
    ])
  })

  it('preserves REPEATED_ENUM attributes that only carry unsetValues', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: true, status: 200,
      text: async () => JSON.stringify({
        name: 'locations/1/attributes',
        attributes: [
          { name: 'attributes/payments', valueType: 'REPEATED_ENUM', repeatedEnumValue: { unsetValues: ['check'] } },
        ],
      }),
    })
    const out = await getAttributes('tok', 'locations/1')
    expect(out).toEqual([
      { name: 'attributes/payments', valueType: 'REPEATED_ENUM', values: [], unsetValues: ['check'], uris: [] },
    ])
  })

  it('returns [] when the location has no set attributes', async () => {
    fetchSpy.mockResolvedValueOnce({ ok: true, status: 200, text: async () => JSON.stringify({ name: 'locations/1/attributes' }) })
    const out = await getAttributes('tok', 'locations/1')
    expect(String(fetchSpy.mock.calls[0]![0])).toBe('https://mybusinessbusinessinformation.googleapis.com/v1/locations/1/attributes')
    expect(out).toEqual([])
    expect(countAttributes(out)).toBe(0)
  })

  it('returns [] on 404 (no attributes resource for this location)', async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, status: 404, text: async () => JSON.stringify({ error: { code: 404, status: 'NOT_FOUND' } }) })
    expect(await getAttributes('tok', 'locations/1')).toEqual([])
  })

  it('rethrows non-404 errors (e.g. 403)', async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, status: 403, text: async () => JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED' } }) })
    await expect(getAttributes('tok', 'locations/1')).rejects.toBeInstanceOf(GbpApiError)
  })
})
