import { expect, it } from 'vitest'
import { combineCitationStates, isCitationStateMeasured, readCitationState } from '../src/citation-measurement.js'
import { PROVIDER_NAMES, ProviderNames } from '../src/provider.js'
import { retrievalStatusSchema, RetrievalStatuses } from '../src/retrieval.js'
import { citationStateSchema, CitationStates, type CitationState } from '../src/run.js'

const hit = CitationStates.cited
const miss = CitationStates['not-cited']
const unknown = CitationStates['not-measured']

it('measures only source evidence, including legacy rows and providers added after the sweep', () => {
  for (const provider of [...PROVIDER_NAMES, 'future-engine']) {
    for (const retrievalStatus of [...retrievalStatusSchema.options, null, undefined]) {
      // Pre-#871 Local extracted domains from prose. A source link from
      // any other provider is conclusive even with no retrieval metadata.
      const local = provider === ProviderNames.local
      const evidence: Record<CitationState, CitationState> = {
        [hit]: local ? unknown : hit,
        [miss]: local || retrievalStatus === RetrievalStatuses['not-applicable'] ? unknown : miss,
        [unknown]: unknown,
      }
      for (const citationState of citationStateSchema.options) {
        const row = { provider, retrievalStatus, citationState }
        const state = readCitationState(row)
        expect([state, isCitationStateMeasured(state)], JSON.stringify(row))
          .toEqual([evidence[citationState], evidence[citationState] !== unknown])
      }
    }
  }
})

it('combines answers by strongest evidence regardless of position or repetition', () => {
  const priority = [hit, miss, unknown]
  let histories: CitationState[][] = [[]]
  for (let size = 0; size <= 3; size++) {
    for (const states of histories) {
      const strongest = priority.find(state => states.includes(state))
      expect(combineCitationStates(states), JSON.stringify(states)).toBe(strongest ?? null)
    }
    histories = histories.flatMap(states => priority.map(next => [...states, next]))
  }
})
