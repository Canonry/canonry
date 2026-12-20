import { describe, it, expect } from 'vitest'
import { detectRegressions } from '../src/regressions.js'
import type { RunData } from '../src/types.js'

function makeRun(overrides: Partial<RunData> & Pick<RunData, 'snapshots'>): RunData {
  return {
    runId: 'run_default',
    projectId: 'proj_1',
    completedAt: '2026-04-01T00:00:00Z',
    ...overrides,
  }
}

describe('detectRegressions', () => {
  it('reports only measured losses by provider with the previous citation and both run IDs', () => {
    const query = 'roof repair'
    const prev = makeRun({
      runId: 'run_001',
      snapshots: [
        { query, provider: 'chatgpt', cited: true, citationUrl: 'https://example.com/roof' },
        { query, provider: 'gemini', cited: true },
        { query, provider: 'claude', cited: false },
        { query: 'roof coating', provider: 'chatgpt', cited: true },
        { query: 'roof coating', provider: 'gemini', cited: false },
        { query: 'removed query', provider: 'chatgpt', cited: true },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      snapshots: [
        { query, provider: 'chatgpt', cited: false },
        { query, provider: 'gemini', cited: false },
        { query, provider: 'claude', cited: true },
        { query: 'roof coating', provider: 'chatgpt', cited: true },
        { query: 'roof coating', provider: 'gemini', cited: false },
        { query: 'new query', provider: 'chatgpt', cited: false },
      ],
    })

    expect(detectRegressions(curr, prev)).toEqual([
      { query, provider: 'chatgpt', previousCitationUrl: 'https://example.com/roof', currentRunId: 'run_002', previousRunId: 'run_001' },
      { query, provider: 'gemini', previousCitationUrl: undefined, currentRunId: 'run_002', previousRunId: 'run_001' },
    ])
  })

  it('does not flag a regression when the previous and current runs are different locations', () => {
    // Multi-location fan-out: an answer-visibility sweep produces one run per
    // configured location. The intelligence service must compare each run
    // against the previous run *at the same location* — comparing Michigan
    // (cited) to Florida (not-cited) generates a phantom regression.
    // Defense-in-depth lives in the pure detector: if the service feeds
    // mismatched-location pairs, the detector bails out and produces nothing
    // rather than reporting false transitions.
    const prev = makeRun({
      runId: 'run_001',
      location: 'michigan',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: true },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      location: 'florida',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: false },
      ],
    })

    expect(detectRegressions(curr, prev)).toEqual([])
  })

  it('detects a regression when locations match across runs', () => {
    // Same-location chronology — the legitimate signal we want to preserve.
    const prev = makeRun({
      runId: 'run_001',
      location: 'michigan',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: true, location: 'michigan' },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      location: 'michigan',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: false, location: 'michigan' },
      ],
    })

    const result = detectRegressions(curr, prev)
    expect(result).toHaveLength(1)
    expect(result[0]!.query).toBe('roofers')
  })

  it('does not match a locationless snapshot against a labeled-location snapshot', () => {
    // A project that adds its first location starts a new chronology — old
    // locationless runs are not a baseline for the new labeled-location run.
    const prev = makeRun({
      runId: 'run_001',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: true },
      ],
    })
    const curr = makeRun({
      runId: 'run_002',
      location: 'michigan',
      snapshots: [
        { query: 'roofers', provider: 'gemini', cited: false, location: 'michigan' },
      ],
    })

    expect(detectRegressions(curr, prev)).toEqual([])
  })
})
