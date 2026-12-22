import { describe, it, expect } from 'vitest'

import { isBlogShapedQuery } from '../src/query-shape.js'

describe('isBlogShapedQuery', () => {
  it('keeps informational queries and avoids partial intent-word matches', () => {
    expect(isBlogShapedQuery('  Best CRM for SaaS  ')).toBe(true)
    expect(isBlogShapedQuery('how to choose planters')).toBe(true)
  })

  describe('transactional', () => {
    it.each([
      '  BUY CRM software  ',
      'crm software pricing',
      'discount on subscription',
      'free trial',
      'cheap crm tool',
      'enterprise plan cost',
    ])('rejects %s', (query) => {
      expect(isBlogShapedQuery(query)).toBe(false)
    })
  })

  describe('navigational / branded', () => {
    it.each([
      'example.com',
      'crm software login',
      'sign in to brand',
      'contact sales',
      'support page',
      'download brand app',
      'brand.io',
    ])('rejects %s', (query) => {
      expect(isBlogShapedQuery(query)).toBe(false)
    })
  })

  it('rejects blank input', () => {
    expect(isBlogShapedQuery('   ')).toBe(false)
  })
})
