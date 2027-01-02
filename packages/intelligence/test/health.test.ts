import { formatPercent } from '@canonry/canonry-contracts'
import { expect, it } from 'vitest'
import { computeHealth } from '../src/health.js'
import type { RunData } from '../src/types.js'

function run(snapshots: RunData['snapshots']): RunData {
  return { runId: 'run_1', projectId: 'proj_1', completedAt: '2026-04-01T00:00:00Z', snapshots }
}

it('serializes every provider and formats rates with separate mention and citation denominators', () => {
  const health = computeHealth(run([
    { query: 'k1', provider: '__proto__', cited: true, answerMentioned: false },
    { query: 'k2', provider: '__proto__', cited: false, answerMentioned: true },
    { query: 'k3', provider: '__proto__', cited: false, answerMentioned: null },
    { query: 'k1', provider: 'local', cited: null, answerMentioned: true },
    { query: 'k2', provider: 'local', cited: null, answerMentioned: true },
    { query: 'k3', provider: 'local', cited: null },
  ]))
  expect(JSON.parse(JSON.stringify(health))).toEqual({
    citedPairs: 1, citationNotMeasuredPairs: 3, excludedNoRetrievalPairs: 0, totalPairs: 6, mentionedPairs: 3,
    overallCitedRate: 1 / 3, overallMentionRate: 0.5,
    providerBreakdown: {
      local: { citedRate: null, mentionRate: 2 / 3, cited: 0, mentioned: 2, total: 3, citationNotMeasured: 3, excludedNoRetrieval: 0 },
      ['__proto__']: { citedRate: 1 / 3, mentionRate: 1 / 3, cited: 1, mentioned: 1, total: 3, citationNotMeasured: 0, excludedNoRetrieval: 0 },
    },
  })
  expect([formatPercent(health.overallCitedRate), formatPercent(health.overallMentionRate)]).toEqual(['33.3%', '50.0%'])
})
