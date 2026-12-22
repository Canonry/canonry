import { expect, test } from 'vitest'
import type { NormalizedQueryResult } from '@canonry/canonry-contracts'

import { determineCitationState } from '../src/citation-utils.js'

// The competitor matchers (`computeCompetitorOverlap`,
// `extractRecommendedCompetitors`) live in contracts and are tested in
// packages/contracts/test/competitor-matching.test.ts.

function buildResult(answer: string, overrides?: Partial<NormalizedQueryResult>): NormalizedQueryResult {
  return {
    provider: 'test',
    answerText: answer,
    citedDomains: [],
    groundingSources: [],
    searchQueries: [],
    ...overrides,
  }
}

test('only direct page evidence can match a prefix when redirect resolution fails', () => {
  const prefix = 'github.com/Canonry/canonry'
  const source = { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AUZIYQ', title: prefix }
  const result = buildResult('See the source for installation instructions.', { citedDomains: ['github.com'], groundingSources: [source] })
  expect(determineCitationState(result, ['canonry.ai'], [prefix, 'vertexaisearch.cloud.google.com/grounding-api-redirect'])).toBe('not-cited')
  expect(determineCitationState(result, ['github.com'], [prefix])).toBe('cited')
  source.uri = 'https://github.com/Canonry/canonry/releases'
  expect(determineCitationState(result, ['canonry.ai'], [prefix])).toBe('cited')
  expect(determineCitationState({ ...result, citationMeasurable: false }, ['canonry.ai'], [prefix])).toBe('not-measured')
})

test('domain identity matching rejects hostname and prose substrings', () => {
  const result = buildResult('Acmeology links to notacme.com.', {
    groundingSources: [{ uri: 'https://notacme.com/path/acme.com', title: 'Not Acme' }],
  })
  expect(determineCitationState(result, ['acme.com'])).toBe('not-cited')
})

test('source fallback admits third-party subdomains and excludes the answering engine', () => {
  const result = buildResult('No domain is written in prose.', {
    provider: 'cdp:chatgpt',
    groundingSources: [
      { uri: 'https://docs.acme.com/guide', title: 'Guide' },
      { uri: '/share/abc', title: 'openai.com' },
      { uri: 'https://chatgpt.com/share/abc', title: 'ChatGPT' },
    ],
  })
  expect(determineCitationState(result, ['acme.com'])).toBe('cited')
  expect(determineCitationState(result, ['openai.com'])).toBe('not-cited')
  expect(determineCitationState(result, [], ['chatgpt.com/share'])).toBe('not-cited')
  expect(determineCitationState({ ...result, provider: 'gemini' }, ['openai.com'])).toBe('cited')
})
