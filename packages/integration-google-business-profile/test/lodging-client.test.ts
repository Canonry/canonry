import fc from 'fast-check'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { getLodging, countPopulatedGroups, hashLodging } from '../src/lodging-client.js'
import { GbpApiError } from '../src/types.js'

it('counts populated lodging groups once regardless of metadata, empty groups or nested field count', () => {
  const groups = [
    ['pools', { pool: true, indoorPool: false }], ['connectivity', { wifiAvailable: true }],
    ['property', { builtYear: 2010 }], ['amenities', ['pool']], ['pets', { allowed: false }],
  ] as const
  const resource = { name: 'locations/1/lodging' }
  expect(countPopulatedGroups(resource)).toBe(0)
  fc.assert(fc.property(fc.subarray([...groups]), selected => {
    const lodging = {
      ...resource, metadata: { someFlag: true }, parking: null, pets: {}, amenities: [],
      ...Object.fromEntries(selected),
    }
    expect(countPopulatedGroups(lodging)).toBe(selected.length)
  }), { seed: 4376, numRuns: 16, examples: [[[]], [[groups[3]]], [groups.slice(0, 3)], [[...groups]]] })
})

it('ignores key order but detects an actual lodging change', () => {
  const pools = { pool: true, indoorPool: false }
  const original = hashLodging({ name: 'x', pools, pets: { allowed: false } })
  expect(hashLodging({ pets: { allowed: false }, name: 'x', pools: { indoorPool: false, pool: true } })).toBe(original)
  expect(hashLodging({ name: 'x', pools: { ...pools, pool: false }, pets: { allowed: false } })).not.toBe(original)
})

describe('getLodging', () => {
  const fetchSpy = vi.fn()
  let originalFetch: typeof globalThis.fetch
  beforeEach(() => {
    originalFetch = globalThis.fetch
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch
    fetchSpy.mockReset()
  })
  afterEach(() => { globalThis.fetch = originalFetch })

  it('returns the raw lodging resource on 200', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: true, status: 200,
      text: async () => JSON.stringify({ name: 'locations/1/lodging', pools: { pool: true } }),
    })
    const out = await getLodging('tok', 'locations/1')
    expect(out).toEqual({ name: 'locations/1/lodging', pools: { pool: true } })
  })

  it('returns null for a non-lodging location (400 FAILED_PRECONDITION)', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: false, status: 400,
      text: async () => JSON.stringify({
        error: { code: 400, status: 'FAILED_PRECONDITION', message: 'This operation is not supported for this location.' },
      }),
    })
    expect(await getLodging('tok', 'locations/1')).toBeNull()
  })

  it('rethrows non-400 errors (e.g. 403)', async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: false, status: 403,
      text: async () => JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED' } }),
    })
    await expect(getLodging('tok', 'locations/1')).rejects.toBeInstanceOf(GbpApiError)
  })
})
