import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { getPlaceDetails, hashPlaceDetails } from '../src/place-details-client.js'
import { PlacesApiError } from '../src/types.js'

it('ignores key order but detects an amenity change in the same listing', () => {
  const original = hashPlaceDetails({ id: 'x', servesBreakfast: true, allowsDogs: false })
  expect(hashPlaceDetails({ allowsDogs: false, id: 'x', servesBreakfast: true })).toBe(original)
  expect(hashPlaceDetails({ id: 'x', servesBreakfast: false, allowsDogs: false })).not.toBe(original)
})

const proFields = [
  'id', 'types', 'primaryType', 'primaryTypeDisplayName', 'googleMapsUri', 'websiteUri', 'businessStatus', 'accessibilityOptions',
]
const atmosphereFields = [
  ...proFields, 'editorialSummary', 'servesBreakfast', 'servesLunch', 'servesDinner', 'servesBrunch',
  'restroom', 'goodForChildren', 'goodForGroups', 'allowsDogs', 'parkingOptions', 'outdoorSeating', 'reservable',
]

describe('getPlaceDetails', () => {
  const fetchSpy = vi.fn()
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => {
    originalFetch = globalThis.fetch
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch
    fetchSpy.mockReset()
  })
  afterEach(() => { globalThis.fetch = originalFetch })

  function ok(body: unknown) {
    fetchSpy.mockResolvedValueOnce({ ok: true, status: 200, text: async () => JSON.stringify(body) })
  }
  function err(status: number, gStatus: string, message = 'boom') {
    fetchSpy.mockResolvedValueOnce({
      ok: false, status,
      text: async () => JSON.stringify({ error: { code: status, status: gStatus, message } }),
    })
  }

  it('GETs /v1/places/{placeId} with the API key + field-mask headers', async () => {
    const listing = {
      id: 'ChIJabc', types: ['lodging', 'hotel'], servesBreakfast: true, allowsDogs: false,
      parkingOptions: { freeParkingLot: true },
      accessibilityOptions: { wheelchairAccessibleEntrance: true },
      editorialSummary: { text: 'A boutique hotel by the bay.', languageCode: 'en' },
    }
    ok(listing)
    expect(await getPlaceDetails('ChIJabc', 'KEY123')).toEqual(listing)

    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0]!
    expect(url).toBe('https://places.googleapis.com/v1/places/ChIJabc')
    expect(init.method).toBe('GET')
    const headers = init.headers as Record<string, string>
    expect(headers['X-Goog-Api-Key']).toBe('KEY123')
    expect(headers['X-Goog-FieldMask']!.split(',').sort()).toEqual([...atmosphereFields].sort())
  })

  it('uses the pro field mask when tier=pro', async () => {
    ok({ id: 'ChIJabc' })
    await getPlaceDetails('ChIJabc', 'KEY', { tier: 'pro' })
    const headers = fetchSpy.mock.calls[0]![1].headers as Record<string, string>
    // Even one Atmosphere or review field here would change the billed SKU.
    expect(headers['X-Goog-FieldMask']!.split(',').sort()).toEqual([...proFields].sort())
  })

  it('honors an explicit fieldMask override', async () => {
    ok({ id: 'ChIJabc' })
    await getPlaceDetails('ChIJabc', 'KEY', { fieldMask: 'id,websiteUri' })
    const headers = fetchSpy.mock.calls[0]![1].headers as Record<string, string>
    expect(headers['X-Goog-FieldMask']).toBe('id,websiteUri')
  })

  it('URL-encodes the place id', async () => {
    ok({ id: 'a/b' })
    await getPlaceDetails('a/b', 'KEY')
    expect(fetchSpy.mock.calls[0]![0]).toBe('https://places.googleapis.com/v1/places/a%2Fb')
  })

  it('throws PlacesApiError(400, INVALID_ARGUMENT) on a bad request', async () => {
    err(400, 'INVALID_ARGUMENT', 'Invalid field mask')
    await expect(getPlaceDetails('ChIJabc', 'KEY')).rejects.toMatchObject({
      constructor: PlacesApiError, status: 400, reason: 'INVALID_ARGUMENT',
    })
  })

  it('throws PlacesApiError(403, PERMISSION_DENIED) when the key is not authorized', async () => {
    err(403, 'PERMISSION_DENIED', 'API key not authorized')
    const error = await getPlaceDetails('ChIJabc', 'KEY').catch((cause: unknown) => cause)
    expect(error).toBeInstanceOf(PlacesApiError)
    expect(error).toMatchObject({ status: 403, reason: 'PERMISSION_DENIED' })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('throws PlacesApiError(404, NOT_FOUND) for a stale place id', async () => {
    err(404, 'NOT_FOUND')
    const e = await getPlaceDetails('ChIJgone', 'KEY').catch((x: unknown) => x)
    expect(e).toBeInstanceOf(PlacesApiError)
    expect((e as PlacesApiError).status).toBe(404)
  })

  it('retries a transient 503 then succeeds', async () => {
    err(503, 'UNAVAILABLE')
    ok({ id: 'ChIJabc', servesBreakfast: true })
    const place = await getPlaceDetails('ChIJabc', 'KEY', { retry: { sleep: async () => {} } })
    expect(place.servesBreakfast).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })
})
