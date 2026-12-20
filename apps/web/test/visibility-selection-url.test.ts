import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseVisibilitySelection, patchVisibilitySelection } from '../src/lib/measurement-view-url.js'
import { rootRoute } from '../src/router/routes.js'

describe('shared visibility selection URL', () => {
  it('preserves the legacy group bookmark without widening it', () => {
    expect(parseVisibilitySelection({ scope: 'group:metro-alpha', class: 'branded' }))
      .toEqual({ measurementScope: 'group', measurementScopeKey: 'metro-alpha', queryClass: 'branded' })
  })

  it('changes scope without losing the measurement filters, workspace or independent drawer run', () => {
    const scope = fc.constantFrom('market', 'group', 'property', 'project')
    fc.assert(fc.property(scope, fc.integer({ min: 1, max: 1_000 }), (measurementScope, revision) => {
      const filters = {
        measurementProvider: 'gemini', measurementModel: 'frozen-model', measurementLocation: '__none__',
        measurementFrom: '2026-08-01', measurementTo: '2026-08-31', measurementRevision: String(revision),
        queryClass: 'branded', runId: 'drawer-run', measurementRunId: 'measured-run', queryWorkspace: 'tracked',
      }
      const previous = { ...filters, measurementScopeKey: 'old', measurementQueryKey: 'query-1' }
      const next = patchVisibilitySelection(previous, { measurementScope, measurementScopeKey: 'new' })
      expect(next).toMatchObject({ ...filters, measurementQueryKey: undefined })
      expect(next.measurementScopeKey).toBe(measurementScope === 'project' ? undefined : 'new')
      expect(parseVisibilitySelection(next)).toStrictEqual({
        measurementScope, ...(measurementScope === 'project' ? {} : { measurementScopeKey: 'new' }),
        provider: 'gemini', model: 'frozen-model', location: '__none__', revision,
        queryClass: 'branded', from: '2026-08-01', to: '2026-08-31', measurementRunId: 'measured-run',
      })
    }), { seed: 958, numRuns: 12, examples: [['market', 1], ['group', 2], ['property', 4], ['project', 5]] })
  })

  it('does not fabricate a valid scope from a missing scope key', () => {
    expect(parseVisibilitySelection({ measurementScope: 'market', queryClass: 'unknown' }))
      .toEqual({ measurementScope: 'project', queryClass: 'unknown' })
  })

  it('round trips an exact answer context independently of report and drawer filters', () => {
    const answer = { queryKey: 'query-1', queryClass: 'branded', provider: 'gemini', model: null, location: null, runId: 'run-2', revision: 2 }
    const search = { queryClass: 'all', measurementProvider: 'openai', measurementQueryKey: 'query-1', measurementAnswer: JSON.stringify(answer), runId: 'drawer' }
    expect(parseVisibilitySelection(search)).toMatchObject({ queryClass: 'all', provider: 'openai', queryKey: 'query-1', answer })
    expect(patchVisibilitySelection(search, { measurementQueryKey: undefined })).toMatchObject({ queryClass: 'all', measurementProvider: 'openai', measurementAnswer: undefined, runId: 'drawer' })
    expect(patchVisibilitySelection(search, { measurementFrom: '2026-09-01T00:00:00.000Z' })).toMatchObject({ measurementQueryKey: undefined, measurementAnswer: undefined, runId: 'drawer' })
    const validateSearch = rootRoute.options.validateSearch
    expect(typeof validateSearch).toBe('function')
    if (typeof validateSearch !== 'function') throw new Error('Expected route search validator')
    expect(parseVisibilitySelection(validateSearch(search))).toMatchObject({ queryClass: 'all', provider: 'openai', queryKey: 'query-1', answer })
  })

  it('retains an exact answer context when class normalization supplies it, while an ordinary class change clears it', () => {
    const answer = { queryKey: 'query-1', queryClass: 'branded', provider: 'gemini', model: null, location: null, runId: 'run-2', revision: 2 }
    const search = { queryClass: 'all', measurementQueryKey: 'query-1', measurementAnswer: JSON.stringify(answer) }
    expect(patchVisibilitySelection(search, {
      queryClass: 'branded', measurementQueryKey: 'query-1', measurementAnswer: JSON.stringify(answer),
    })).toMatchObject({ queryClass: 'branded', measurementQueryKey: 'query-1', measurementAnswer: JSON.stringify(answer) })
    expect(patchVisibilitySelection(search, { queryClass: 'non-brand' })).toMatchObject({
      queryClass: 'non-brand', measurementQueryKey: undefined, measurementAnswer: undefined,
    })
  })

  it('keeps a query bookmark but drops malformed, inconsistent or unsafe answer identities', () => {
    const queryKey = 'query-1'
    const fallback = { measurementScope: 'project', queryClass: 'all', queryKey }
    const read = (measurementAnswer: string) => parseVisibilitySelection({ measurementQueryKey: queryKey, measurementAnswer })
    for (const raw of ['{', 'null', '[]', '{"queryKey":"other"}']) expect(read(raw)).toEqual(fallback)
    const valid = { queryKey, queryClass: 'non-brand', provider: 'gemini', model: null, location: null, runId: 'run-2', revision: 2 }
    expect(read(JSON.stringify(valid))).toEqual({ ...fallback, answer: valid })
    const brokenIdentity = fc.oneof(
      fc.string().map(suffix => ({ queryKey: `other-${suffix}` })),
      fc.nat().map(n => ({ revision: -n })),
      fc.nat().map(n => ({ revision: n + 0.5 })),
      fc.integer().map(n => ({ revision: String(n) })),
      fc.integer().map(n => ({ model: n })),
      fc.constantFrom({ provider: '' }, { provider: '  ' }, { location: {} }, { queryClass: 'all' }, { runId: [] }),
    )
    fc.assert(fc.property(brokenIdentity, patch => {
      expect(read(JSON.stringify({ ...valid, ...patch }))).toEqual(fallback)
    }), {
      seed: 174, numRuns: 32,
      examples: [[{ queryKey: 'other' }], [{ queryClass: 'all' }], [{ provider: '' }], [{ model: 42 }],
        [{ location: {} }], [{ runId: [] }], [{ revision: 0 }], [{ revision: '2' }], [{ revision: 1.5 }], [{ revision: Number.MAX_SAFE_INTEGER + 1 }]],
    })
  })
})
