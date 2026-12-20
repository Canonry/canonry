import { describe, it, expect } from 'vitest'
import { detectGains } from '../src/gains.js'
import type { RunData } from '../src/types.js'

function makeRun(overrides: Partial<RunData> & Pick<RunData, 'snapshots'>): RunData {
  return {
    runId: 'run_default',
    projectId: 'proj_1',
    completedAt: '2026-04-01T00:00:00Z',
    ...overrides,
  }
}

describe('detectGains', () => {
  it('reports only newly cited pairs with a measured baseline and their current evidence', () => {
    const query = 'roof coating'
    const prev = makeRun({
      runId: 'run_001',
      snapshots: [
        { query, provider: 'chatgpt', cited: false },
        { query, provider: 'gemini', cited: false },
        { query, provider: 'claude', cited: true },
        { query: 'roof repair', provider: 'chatgpt', cited: true },
        { query: 'roof repair', provider: 'gemini', cited: false },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      snapshots: [
        { query, provider: 'chatgpt', cited: true, citationUrl: 'https://a.com/coating', snippet: 'Great coating...' },
        { query, provider: 'gemini', cited: true },
        { query, provider: 'claude', cited: true },
        { query: 'roof repair', provider: 'chatgpt', cited: false },
        { query: 'roof repair', provider: 'gemini', cited: false },
        { query: 'new roof', provider: 'chatgpt', cited: true },
      ],
    })

    expect(detectGains(curr, prev)).toEqual([
      { query, provider: 'chatgpt', citationUrl: 'https://a.com/coating', snippet: 'Great coating...', runId: 'run_002' },
      { query, provider: 'gemini', citationUrl: undefined, snippet: undefined, runId: 'run_002' },
    ])
  })

  it('does not flag a gain when the previous and current runs are different locations', () => {
    // Symmetric to the regression case: Florida (not cited) followed by
    // Michigan (cited) is not a "gain" — those are two different chronologies.
    // Defense-in-depth in the detector: bail when run-level location differs.
    const prev = makeRun({
      runId: 'run_001',
      location: 'florida',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: false },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      location: 'michigan',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: true },
      ],
    })

    expect(detectGains(curr, prev)).toEqual([])
  })

  it('detects a gain when locations match across runs', () => {
    const prev = makeRun({
      runId: 'run_001',
      location: 'michigan',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: false, location: 'michigan' },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      location: 'michigan',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: true, location: 'michigan' },
      ],
    })

    expect(detectGains(curr, prev)).toHaveLength(1)
  })
})
