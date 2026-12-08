import { describe, expect, it } from 'vitest'
import { encodeWebflowStructuredData } from '../src/webflow-structured-data.js'

const article = { '@type': 'BlogPosting', '@id': '#post', headline: 'Test', author: { '@id': '#author' } }
const author = { '@type': 'Person', '@id': '#author', name: 'A' }
const graph = (...nodes: unknown[]) => JSON.stringify({ '@context': 'https://schema.org', '@graph': nodes })

describe('structured data destined for a Webflow template embed', () => {
  it('preserves a shared author and round-trips hostile text without closing the script', () => {
    const headline = '</ScRiPt><img src=x onerror=alert(1)>&'
    const input = graph({ ...article, headline }, author, { '@type': 'Review', author: article.author })
    const encoded = encodeWebflowStructuredData(input)
    expect(encoded).not.toMatch(/[<>&]/u)
    expect(JSON.parse(encoded)).toEqual(JSON.parse(input))
    expect(encodeWebflowStructuredData(input, encoded.length)).toEqual(encoded)
    expect(() => encodeWebflowStructuredData(input, encoded.length - 1)).toThrow(
      new RegExp(encoded.length + '.*' + (encoded.length - 1)))
  })

  it.each([
    ['{no', /JSON/],
    [JSON.stringify(article), /@context/],
    [graph({ name: 'No type' }), /@type/],
    [graph(article), /@id.*#author/],
    [graph(article, author, { ...author, name: 'Different' }), /[Cc]onflict.*#author/],
    [graph(article, author, { ...article, '@id': '#second' }), /[Dd]uplicate.*BlogPosting/],
    [graph({ '@type': 'FAQPage', mainEntity: [{ '@id': '#missing' }] }), /@id.*#missing/],
  ] as const)('rejects an invalid graph before submission (%#)', (raw, message) => {
    expect(() => encodeWebflowStructuredData(raw)).toThrow(message)
  })
})
