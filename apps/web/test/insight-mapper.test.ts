import { test, expect } from 'vitest'

import type { InsightDto } from '@canonry/canonry-contracts'
import { mapInsightDtosToVms } from '../src/mappers/insight-mapper.js'

/* ── helpers ─────────────────────────────────────────── */

function makeInsightDto(overrides: Partial<InsightDto> = {}): InsightDto {
  return {
    id: 'ins_1',
    projectId: 'proj_1',
    runId: 'run_1',
    type: 'regression',
    severity: 'high',
    title: 'Lost citation on ChatGPT',
    query: 'roof repair phoenix',
    provider: 'chatgpt',
    recommendation: { action: 'Re-submit to index', reason: 'Page not re-indexed' },
    cause: { cause: 'competitor displacement', competitorDomain: 'rival.com', details: 'rival.com now cited instead' },
    dismissed: false,
    createdAt: '2026-04-01T00:00:00Z',
    ...overrides,
  }
}

test('keeps each active query with its provider, direction, evidence and best available explanation', () => {
  const insights = mapInsightDtosToVms([
    makeInsightDto(),
    makeInsightDto({ id: 'dismissed', dismissed: true }),
    makeInsightDto({ id: 'new', type: 'gain', query: 'solar quotes', provider: 'gemini', recommendation: undefined, cause: { cause: 'new content' } }),
    makeInsightDto({ id: 'gap', type: 'opportunity', recommendation: undefined, cause: undefined }),
  ])
  expect(insights).toMatchObject([
    { id: 'ins_1', tone: 'negative', actionLabel: 'Regression', nextStep: 'Re-submit to index', detail: 'rival.com now cited instead',
      affectedPhrases: [{ query: 'roof repair phoenix', provider: 'chatgpt', citationState: 'lost', siteCitation: true }] },
    { id: 'new', tone: 'positive', actionLabel: 'Gain', detail: 'new content',
      affectedPhrases: [{ query: 'solar quotes', provider: 'gemini', citationState: 'emerging', siteCitation: true }] },
    { id: 'gap', tone: 'caution', actionLabel: 'Opportunity', detail: '',
      affectedPhrases: [{ citationState: 'not-cited', siteCitation: true }] },
  ])
})

test('does not attribute competitor or Business Profile events to the project’s site', () => {
  const types = ['first-citation', 'provider-pickup', 'persistent-gap', 'competitor-gained', 'competitor-lost', 'gbp-lodging-gap', 'gbp-metric-drop'] as const
  const mapped = mapInsightDtosToVms(types.map(type => makeInsightDto({ type })))
  expect(mapped.map(item => item.affectedPhrases[0]!.siteCitation)).toEqual([true, true, true, false, false, false, false])
})
