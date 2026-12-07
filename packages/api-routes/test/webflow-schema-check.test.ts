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
  it('reports a missing post embed when only its shared author is present', () => {
    const wanted = graph('Live')
    const person = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Person', '@id': '#author', name: 'Test author' })

    expect(compareWebflowSchema(wanted, wanted, blocks(person), true))
      .toMatchObject({ state: 'missing', templateEmbedMissing: true, publicTypes: ['Person'] })
  })

  it('compares each ID-less FAQ question separately and reports the changed answer text', () => {
    const faq = (answer: string) => JSON.stringify({
      '@context': 'https://schema.org', '@type': 'FAQPage',
      mainEntity: [
        { '@type': 'Question', name: 'First question', acceptedAnswer: { '@type': 'Answer', text: 'First answer' } },
        { '@type': 'Question', name: 'Second question', acceptedAnswer: { '@type': 'Answer', text: answer } },
      ],
    })
    const wanted = faq('New second answer')
    const stale = faq('Old second answer')
    expect(compareWebflowSchema(wanted, wanted, blocks(wanted), true))
      .toMatchObject({ state: 'matched', differences: [] })
    const report = compareWebflowSchema(wanted, wanted, blocks(stale), true)
    expect(report).toMatchObject({ state: 'stale', stagedMatchesLive: true, differences: [{
      field: 'text', pointer: '/mainEntity/1/acceptedAnswer',
    }] })
    expect(JSON.stringify(report)).not.toContain('Old second answer')
    expect(compareWebflowSchema(stale, wanted, blocks(wanted), true).stagedMatchesLive).toBe(false)
  })

  it('detects changed graph relationships even when the same entities and titles appear on the page', () => {
    const document = (mainEntity: string) => JSON.stringify({
      '@context': 'https://schema.org',
      '@graph': [
        { '@id': '#page', '@type': 'WebPage', name: 'Release', mainEntity: { '@id': mainEntity } },
        { '@id': '#primary', '@type': 'Product', name: 'First product' },
        { '@id': '#other', '@type': 'Product', name: 'Second product' },
      ],
    })
    const live = document('#primary')
    const stale = document('#other')
    const report = compareWebflowSchema(stale, live, blocks(stale), true)
    expect(report).toMatchObject({ state: 'stale', stagedMatchesLive: false, differences: [{
      field: 'reference', pointer: '/@graph/0/mainEntity',
    }] })
  })

  it('requires complete public HTML and a configured live field to infer a missing embed', () => {
    const raw = graph('Live')
    expect(compareWebflowSchema(raw, raw, [], true).templateEmbedMissing).toBe(true)
    expect(compareWebflowSchema(raw, raw, [], false)).toMatchObject({ state: 'unavailable', templateEmbedMissing: false })
    expect(compareWebflowSchema(raw, null, [], true)).toMatchObject({ state: 'unavailable', templateEmbedMissing: false })
    expect(compareWebflowSchema(raw, raw, blocks('{'), true)).toMatchObject({ state: 'malformed', templateEmbedMissing: false })
  })
})
