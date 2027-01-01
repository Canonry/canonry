import { describe, expect, it } from 'vitest'
import { domainAuthoritySchema, domainAuthorityScore, rankedDomain } from '../src/domain-authority.js'

describe('rankedDomain', () => {
  it('gives a subdomain its domain, and a site on a shared platform no domain at all', () => {
    const ranked = (sites: string[]) => sites.map(site => [site, rankedDomain(site)])
    expect(ranked(['example.com', 'https://www.Example.com/rooms', 'stays.example.co.uk', 'wordpress.com', 'vercel.app', 'maps.google.com'])).toEqual([
      ['example.com', 'example.com'], ['https://www.Example.com/rooms', 'example.com'], ['stays.example.co.uk', 'example.co.uk'],
      ['wordpress.com', 'wordpress.com'], ['vercel.app', 'vercel.app'], ['maps.google.com', 'google.com'],
    ])
    // Neither the platform's own score nor a 0 says anything about these sites.
    expect(ranked(['harbor.wordpress.com', 'harbor.strikingly.com', 'harbor.vercel.app', 'blog.harbor.github.io', 'sites.google.com'])).toEqual([
      ['harbor.wordpress.com', ''], ['harbor.strikingly.com', ''], ['harbor.vercel.app', ''], ['blog.harbor.github.io', ''], ['sites.google.com', ''],
    ])
  })
})

describe('domainAuthorityScore', () => {
  it('computes the clamped 0..100 integer log-scale rank score', () => {
    expect(domainAuthorityScore(1, 145_593_231)).toBe(100)
    expect(domainAuthorityScore(10, 10_000)).toBe(75)
    expect(domainAuthorityScore(100, 10_000)).toBe(50)
    expect(domainAuthorityScore(1_000, 10_000)).toBe(25)
    expect(domainAuthorityScore(10_000, 10_000)).toBe(0)
    // Out-of-range rank clamps to 0.
    expect(domainAuthorityScore(50_000, 10_000)).toBe(0)
    // Real Common Crawl release scale (~145.6M ranked sites).
    expect(domainAuthorityScore(1_234_567, 145_593_231)).toBe(25)
  })

  it('returns 0 cleanly for unranked, zero, negative, non-finite, or degenerate inputs', () => {
    expect(domainAuthorityScore(null, 145_593_231)).toBe(0)
    expect(domainAuthorityScore(0, 145_593_231)).toBe(0)
    expect(domainAuthorityScore(-5, 145_593_231)).toBe(0)
    expect(domainAuthorityScore(1, 0)).toBe(0)
    expect(domainAuthorityScore(1, 1)).toBe(0)
    expect(domainAuthorityScore(1, -100)).toBe(0)
    expect(domainAuthorityScore(Number.NaN, 10_000)).toBe(0)
    expect(domainAuthorityScore(10, Number.NaN)).toBe(0)
    expect(domainAuthorityScore(Number.POSITIVE_INFINITY, 10_000)).toBe(0)
    expect(domainAuthorityScore(10, Number.POSITIVE_INFINITY)).toBe(0)
    expect(domainAuthorityScore(1e12, 1e15)).toBe(20)
  })
})

describe('domainAuthoritySchema', () => {
  it('accepts ranked and unranked readings and rejects invalid bounds', () => {
    expect(domainAuthoritySchema.parse({
      score: 54,
      place: 1_234_567,
      sitesInRelease: 145_593_231,
      release: 'cc-main-2026-sep-oct-nov',
    }).score).toBe(54)

    expect(domainAuthoritySchema.parse({
      score: 0,
      place: null,
      sitesInRelease: 145_593_231,
      release: 'cc-main-2026-sep-oct-nov',
    }).place).toBeNull()

    expect(domainAuthoritySchema.safeParse({
      score: 101,
      place: 1,
      sitesInRelease: 100,
      release: 'cc-main-2026-sep-oct-nov',
    }).success).toBe(false)

    expect(domainAuthoritySchema.safeParse({
      score: 0,
      place: 0,
      sitesInRelease: 100,
      release: 'cc-main-2026-sep-oct-nov',
    }).success).toBe(false)
  })
})
