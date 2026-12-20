import fc from 'fast-check'
import { expect, it, test } from 'vitest'

import {
  carryVisibilitySearch,
  DEFAULT_MEASUREMENT_VIEW,
  measurementViewSearch,
  parseMeasurementViewSearch,
  parseVisibilitySelection,
  patchVisibilitySelection,
  shouldResetMeasurementView,
} from '../src/lib/measurement-view-url.js'

test('carrying the visibility selection to another project route drops only one-shot triggers', () => {
  const selection = { measurementScope: 'property', measurementScopeKey: 'harbor-house', measurementMarketKey: 'north', queryClass: 'branded', runId: 'drawer-run' }
  expect(carryVisibilitySearch({
    ...selection, onboarding: 'site-health', manageQueries: true, siteHealthRunId: 'audit-1', siteScan: 'skip', setupProject: 'citypoint',
  })).toEqual({
    ...selection, onboarding: undefined, manageQueries: undefined, siteHealthRunId: undefined, siteScan: undefined, setupProject: undefined,
  })
})

test('keeps group keys intact and omits only default fields when sharing a view', () => {
  expect(DEFAULT_MEASUREMENT_VIEW).toEqual({ scope: 'all', queryClass: 'all' })
  expect(parseMeasurementViewSearch({})).toEqual(DEFAULT_MEASUREMENT_VIEW)
  const group = fc.option(fc.string({ minLength: 1, maxLength: 64 }))
  const classes = fc.constantFrom('all' as const, 'branded' as const, 'non-brand' as const)
  fc.assert(fc.property(group, classes, (key, queryClass) => {
    const view = key === null ? { scope: 'all' as const, queryClass } : { scope: 'group' as const, groupKey: key, queryClass }
    const search = measurementViewSearch(view)
    expect(search).toStrictEqual({
      scope: key === null ? undefined : `group:${key}`,
      class: queryClass === 'all' ? undefined : queryClass,
    })
    expect(parseMeasurementViewSearch(search)).toStrictEqual(view)
  }), {
    seed: 1127, numRuns: 32,
    examples: [[null, 'all'], [null, 'branded'], ['north:west', 'all'], ['north', 'non-brand'], ['south', 'branded']],
  })
})

test('a malformed scope degrades to all properties rather than throwing', () => {
  // These arrive from hand-edited links and months-old bookmarks. Each must
  // land on the default; none may throw.
  for (const scope of ['', 'group:', 'group', 'nonsense', 'all', 'GROUP:north']) {
    expect(parseMeasurementViewSearch({ scope }).scope).toBe('all')
  }
})

test('a malformed class degrades to the default, which is never pooled with branded', () => {
  for (const cls of ['', 'BRANDED', 'nonbrand', 'both']) {
    expect(parseMeasurementViewSearch({ class: cls }).queryClass).toBe('all')
  }
})

test('only a confirmed switch of project or revision resets a bookmarked selection', () => {
  fc.assert(fc.property(fc.nat(100_000), fc.integer({ min: 1, max: 100_000 }), (id, revision) => {
    const initial = `project-${id}:${revision}`
    // Loading and reloading both pass through an unknown plan identity.
    expect(shouldResetMeasurementView(null, null)).toBe(false)
    expect(shouldResetMeasurementView(null, initial)).toBe(false)
    expect(shouldResetMeasurementView(initial, null)).toBe(false)
    expect(shouldResetMeasurementView(initial, initial)).toBe(false)
    expect(shouldResetMeasurementView(initial, `project-${id}:${revision + 1}`)).toBe(true)
    expect(shouldResetMeasurementView(initial, `project-${id + 1}:${revision}`)).toBe(true)
  }), { seed: 449, numRuns: 8 })
})

test('the shared visibility workspace opens all query types for clean and malformed URLs', () => {
  for (const search of [{}, { queryClass: '' }, { queryClass: 'invalid' }, { class: 'invalid' }]) {
    expect(parseVisibilitySelection(search)).toEqual({ measurementScope: 'project', queryClass: 'all' })
  }
})

test('explicit query types survive navigation and reload without losing unrelated URL state', () => {
  for (const queryClass of ['all', 'branded', 'non-brand', 'unknown'] as const) {
    expect(parseVisibilitySelection({ queryClass }).queryClass).toBe(queryClass)
    expect(parseVisibilitySelection({ class: queryClass }).queryClass).toBe(queryClass)
    const next = patchVisibilitySelection({ class: 'branded', runId: 'drawer-run', measurementProvider: 'gemini' }, { queryClass })
    expect(parseVisibilitySelection(next)).toEqual({ measurementScope: 'project', queryClass, provider: 'gemini' })
    expect(next.runId).toBe('drawer-run')
  }
})


it('retains an exact market across property filters and clears it on a fresh scope selection', () => {
  const initial = { measurementScope: 'group', measurementScopeKey: 'north', measurementMarketKey: 'market-north', measurementProvider: 'gemini', queryClass: 'non-brand', measurementQueryKey: 'answer-question' }
  const property = patchVisibilitySelection(initial, { measurementScope: 'property', measurementScopeKey: 'shared', measurementMarketKey: initial.measurementMarketKey })
  expect(parseVisibilitySelection(property)).toMatchObject({ measurementScope: 'property', measurementScopeKey: 'shared', marketKey: initial.measurementMarketKey })
  expect(property.measurementQueryKey).toBeUndefined()
  expect(parseVisibilitySelection(patchVisibilitySelection(property, { measurementProvider: 'openai' })).marketKey).toBe(initial.measurementMarketKey)
  expect(parseVisibilitySelection(patchVisibilitySelection(property, { measurementScope: 'property', measurementScopeKey: 'shared' })).marketKey).toBeUndefined()
  expect(parseVisibilitySelection(patchVisibilitySelection(property, { measurementScope: 'project' })).marketKey).toBeUndefined()
  expect(patchVisibilitySelection(initial, { measurementMarketKey: 'market-south' }).measurementQueryKey).toBeUndefined()
})
