import { expect, it } from 'vitest'
import {
  convertWebflowDraftBody, equivalentWebflowRichText, projectDraftRichText,
} from '../src/webflow-draft-rich-text.js'

it('allows block indentation during readback while preserving a space between inline words', () => {
  const saved = '<h2>Guide</h2><p><strong>two</strong> <em>words</em></p>'
  expect(equivalentWebflowRichText(saved, '\n<h2>Guide</h2>\n  <p><strong>two</strong>\n  <em>words</em></p>')).toBe(true)
  expect(equivalentWebflowRichText(saved, '<h2>Guide</h2><p><strong>two</strong><em>words</em></p>')).toBe(false)
  expect(equivalentWebflowRichText('<p>a&nbsp;b</p>', '<p>a b</p>')).toBe(false)
  expect(equivalentWebflowRichText('<pre><code>a  b</code></pre>', '<pre><code>a b</code></pre>')).toBe(false)
})

it('refuses excessive nesting at conversion and fails closed on deeply nested saved markup', () => {
  const simple = '<p><em><strong>Normal content</strong></em></p>'
  expect(convertWebflowDraftBody({ format: 'html', content: simple })).toBe(simple)
  const deep = '<p>' + '<strong>'.repeat(512) + 'Nested' + '</strong>'.repeat(512) + '</p>'

  expect(() => convertWebflowDraftBody({ format: 'html', content: deep })).toThrow(/nesting depth/)
  expect(equivalentWebflowRichText(deep, deep)).toBe(false)
  expect(() => projectDraftRichText(deep, 'fixture-token')).toThrow(/nesting depth/)
})

it.each([
  '<p><a href=" //other.example/page">Link</a></p>',
  '<p><img src="&#32;//other.example/image.png" alt=""></p>',
  '<p>Hi</p></div>',
  '<p>Hi</p></script>',
])('refuses malformed or protocol-relative input %s', content => {
  expect(() => convertWebflowDraftBody({ format: 'html', content })).toThrow(/cannot round-trip/)
})
