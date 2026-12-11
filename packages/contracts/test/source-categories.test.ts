import { describe, it, expect } from 'vitest'
import { LISTING_MARKETPLACE_DOMAINS, categorizeSource, categoryLabel, externalCitationEvidence, isListingMarketplace } from '../src/source-categories.js'

it('separates an owned destination from a sibling without changing stored citation evidence', () => {
  const prefix = 'github.com/Canonry/canonry'
  const snapshot = { citedDomains: ['github.com'], citedUrls: ['https://' + prefix] }
  const sources = [{ uri: 'https://' + prefix + '/issues' }]
  const sibling = { uri: 'https://' + prefix + '-fork' }
  expect(externalCitationEvidence(snapshot, sources, [prefix])).toEqual({ citedDomains: [], groundingSources: [] })
  expect(externalCitationEvidence(snapshot, [...sources, sibling], [prefix])).toEqual({
    citedDomains: ['github.com'], groundingSources: [sibling],
  })
  expect(externalCitationEvidence(snapshot, sources, [])).toEqual({ citedDomains: ['github.com'], groundingSources: sources })
})

describe('categorizeSource', () => {
  it('categorizes Reddit as forum', () => {
    const result = categorizeSource('https://www.reddit.com/r/programming/comments/abc')
    expect(result.category).toBe('forum')
    expect(result.label).toBe('Reddit')
    expect(result.domain).toBe('reddit.com')
  })

  it('categorizes LinkedIn as social', () => {
    const result = categorizeSource('https://linkedin.com/in/someone')
    expect(result.category).toBe('social')
    expect(result.label).toBe('LinkedIn')
  })

  it('categorizes Wikipedia as reference', () => {
    const result = categorizeSource('https://en.wikipedia.org/wiki/Test')
    expect(result.category).toBe('reference')
    expect(result.label).toBe('Wikipedia')
  })

  it('categorizes YouTube as video', () => {
    const result = categorizeSource('https://youtube.com/watch?v=abc123')
    expect(result.category).toBe('video')
    expect(result.label).toBe('YouTube')
  })

  it('categorizes youtu.be as video', () => {
    const result = categorizeSource('https://youtu.be/abc123')
    expect(result.category).toBe('video')
  })

  it('categorizes Medium as blog', () => {
    const result = categorizeSource('https://medium.com/@user/article')
    expect(result.category).toBe('blog')
    expect(result.label).toBe('Medium')
  })

  it.each(['https://www.forbes.com/article', 'forbes.com'])('categorizes Forbes as news from %s', (uri) => {
    expect(categorizeSource(uri)).toEqual({ category: 'news', label: 'Forbes', domain: 'forbes.com' })
  })

  it('categorizes Amazon as ecommerce', () => {
    const result = categorizeSource('https://amazon.com/dp/B123')
    expect(result.category).toBe('ecommerce')
  })

  it('categorizes .edu domains as academic', () => {
    const result = categorizeSource('https://cs.stanford.edu/research')
    expect(result.category).toBe('academic')
    expect(result.label).toBe('Academic (.edu)')
  })

  it('categorizes arxiv as academic', () => {
    const result = categorizeSource('https://arxiv.org/abs/2301.00001')
    expect(result.category).toBe('academic')
  })

  it('categorizes major travel OTAs as directory (placement-target aggregators)', () => {
    expect(categorizeSource('https://www.tripadvisor.com/Hotel_Review').category).toBe('directory')
    expect(categorizeSource('https://www.booking.com/hotel/x.html').category).toBe('directory')
    expect(categorizeSource('expedia.com/h12345').category).toBe('directory')
  })

  it('falls back to other for unknown domains', () => {
    const result = categorizeSource('https://my-random-site.io/page')
    expect(result.category).toBe('other')
    expect(result.label).toBe('Independent sites')
    expect(result.domain).toBe('my-random-site.io')
  })

  it('handles URIs without protocol', () => {
    const result = categorizeSource('reddit.com/r/test')
    expect(result.category).toBe('forum')
  })

  it('strips www prefix from domain', () => {
    const result = categorizeSource('https://www.stackoverflow.com/questions/123')
    expect(result.domain).toBe('stackoverflow.com')
    expect(result.category).toBe('forum')
  })

  it('handles subdomains correctly', () => {
    const result = categorizeSource('https://old.reddit.com/r/test')
    expect(result.category).toBe('forum')
  })

  it('handles malformed URIs', () => {
    const result = categorizeSource('')
    expect(result.category).toBe('other')
  })
})

describe('categoryLabel', () => {
  it('returns human-readable labels', () => {
    expect(categoryLabel('forum')).toBe('Forums & Q&A')
    expect(categoryLabel('social')).toBe('Social Media')
    expect(categoryLabel('competitor')).toBe('Tracked competitors')
    expect(categoryLabel('directory')).toBe('Directories & review sites')
    expect(categoryLabel('other')).toBe('Independent sites')
  })
})

describe('isListingMarketplace', () => {
  it('recognises listing marketplaces by bare host, subdomain or URL', () => {
    expect(isListingMarketplace('apartments.com')).toBe(true)
    expect(isListingMarketplace('www.zillow.com')).toBe(true)
    expect(isListingMarketplace('https://www.rentcafe.com/apartments/tx/dallas/')).toBe(true)
  })

  it('leaves directories, OTAs and platforms alone: each is a real rival in some vertical', () => {
    for (const domain of ['yelp.com', 'booking.com', 'shopify.com', 'reddit.com', 'stanford.edu', 'rival-homes.example']) {
      expect(isListingMarketplace(domain)).toBe(false)
    }
  })

  it('keeps listing marketplaces out of the relabelling table that feeds every sources view', () => {
    for (const domain of LISTING_MARKETPLACE_DOMAINS) expect(categorizeSource(domain).category).toBe('other')
  })
})
