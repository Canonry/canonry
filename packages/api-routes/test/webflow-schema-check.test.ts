import { describe, expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { extractWebflowHtml } from '../src/webflow-seo-extract.js'
import { compareWebflowSchema } from '../src/webflow-schema-check.js'

const url = new URL('https://test.webflow.io/blog/article')
const graph = (headline: string, id = '#post') => JSON.stringify({
  '@context': 'https://schema.org', '@graph': [
    { '@type': 'BlogPosting', '@id': id, headline, author: { '@id': '#author' }, datePublished: '2026-10-10' },
    { '@type': 'Person', '@id': '#author', name: 'Test author' },
  ],
})
function blocks(...documents: string[]) {
  const markup = documents.map(document => '<script type="application/ld+json">' + document + '</script>').join('')
  return extractWebflowHtml(markup, url, new Set([url.hostname]), createHash('sha256').update(markup).digest('hex'), null).schema
}

describe('Webflow JSON-LD publication evidence', () => {
  it('separates the staged edit, live CMS and matching public graph, retaining unrelated malformed blocks', () => {
    const result = compareWebflowSchema(graph('Draft'), graph('Live'), blocks('{', graph('Live')), true)
    expect(result.state).toBe('matched')
    expect(result.stagedMatchesLive).toBe(false)
    expect(result.blocks.map(block => block.state)).toEqual(['invalid', 'valid'])
    expect(result.publicTypes).toEqual(['BlogPosting', 'Person'])
    expect(result.blocks[1]?.entities[0]?.references).toEqual([{ pointer: '/@graph/0/author', entityId: '#author' }])
    expect(result.templateEmbedMissing).toBe(false)
  })
  it('attributes mismatches to exact facts and identifies conflicting definitions', () => {
    const wanted = graph('Live')
    const actual = blocks(graph('Old', '#previous'))
    const report = compareWebflowSchema(wanted, wanted, actual, true)
    expect(report.state).toBe('stale')
    expect(report.differences.map(row => row.field).sort()).toEqual(['@id', 'headline'])
    expect(report.differences.every(row => row.blockId === actual[0]!.id)).toBe(true)
    expect(compareWebflowSchema(wanted, wanted, blocks(wanted, graph('Other')), true).state).toBe('conflict')
  })
  it('requires complete public HTML and a configured live field to infer a missing embed', () => {
    const raw = graph('Live')
    expect(compareWebflowSchema(raw, raw, [], true).templateEmbedMissing).toBe(true)
    expect(compareWebflowSchema(raw, raw, [], false)).toMatchObject({ state: 'unavailable', templateEmbedMissing: false })
    expect(compareWebflowSchema(raw, null, [], true)).toMatchObject({ state: 'unavailable', templateEmbedMissing: false })
    expect(compareWebflowSchema(raw, raw, blocks('{'), true)).toMatchObject({ state: 'malformed', templateEmbedMissing: false })
  })
})
