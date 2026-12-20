import fc from 'fast-check'
import { expect, test } from 'vitest'
import { forwardDomain, reverseDomain } from '../src/reverse-domain.js'

test('encodes and decodes Common Crawl domains one whole label at a time', () => {
  const labels = fc.array(fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/), { minLength: 1, maxLength: 10 })
  fc.assert(fc.property(labels, parts => {
    const domain = parts.join('.')
    const vertex = parts.reduce((suffix, label) => `${label}.${suffix}`)
    expect(reverseDomain(domain)).toBe(vertex)
    expect(forwardDomain(vertex)).toBe(domain)
  }), {
    seed: 4371, numRuns: 32,
    examples: [[['localhost']], [['roots', 'io']], [['www', 'example', 'com']], [['a', 'b', 'c', 'd']]],
  })
})
