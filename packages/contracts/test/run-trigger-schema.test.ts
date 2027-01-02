import { describe, expect, it } from 'vitest'
import { runDtoSchema, runKindSchema, runTriggerRequestSchema } from '../src/run.js'

describe('runDtoSchema.queries', () => {
  it.each([
    ['populated', { trigger: 'probe', queries: ['alpha', 'beta'], measurementPlanVersionId: 'plan_version_1', measurementManifest: { schemaVersion: 1, executionIds: ['slot_1'] } }],
    ['null', { queries: null, measurementPlanVersionId: null, measurementManifest: null }],
    ['omitted', {}],
  ] as const)('keeps queries and target-run provenance %s, defaulting only an omitted trigger', (_description, provenance) => {
    const result = runDtoSchema.parse({
      id: 'run_1',
      projectId: 'proj_1',
      kind: 'answer-visibility',
      status: 'queued',
      ...provenance,
      createdAt: '2026-05-13T00:00:00.000Z',
    })
    expect(result).toEqual({
      id: 'run_1',
      projectId: 'proj_1',
      kind: 'answer-visibility',
      status: 'queued',
      trigger: 'manual',
      ...provenance,
      createdAt: '2026-05-13T00:00:00.000Z',
    })
  })

  it('rejects the removed cohort-only run kind', () => {
    expect(runKindSchema.safeParse('measurement-sweep').success).toBe(false)
  })
})

describe('runTriggerRequestSchema.queries', () => {
  it('accepts requests with no queries field (full-sweep default)', () => {
    expect(runTriggerRequestSchema.parse({}).queries).toBeUndefined()
  })

  it('rejects an empty queries array', () => {
    const result = runTriggerRequestSchema.safeParse({ queries: [] })
    expect(result.success).toBe(false)
  })

  it('rejects queries with empty strings', () => {
    const result = runTriggerRequestSchema.safeParse({ queries: [''] })
    expect(result.success).toBe(false)
  })

  it('rejects non-string queries entries', () => {
    const result = runTriggerRequestSchema.safeParse({ queries: [42] })
    expect(result.success).toBe(false)
  })

  it('allows queries to combine with location', () => {
    const result = runTriggerRequestSchema.parse({
      queries: ['alpha', 'beta'],
      location: 'michigan',
    })
    expect(result).toEqual({ queries: ['alpha', 'beta'], location: 'michigan' })
  })

  it('allows queries to combine with allLocations', () => {
    const result = runTriggerRequestSchema.parse({
      queries: ['alpha'],
      allLocations: true,
    })
    expect(result).toEqual({ queries: ['alpha'], allLocations: true })
  })
})

describe("runTriggerSchema: 'probe' as a first-class trigger", () => {
  it("runTriggerRequestSchema accepts trigger='probe' from API/CLI callers", () => {
    expect(runTriggerRequestSchema.parse({ trigger: 'probe' }).trigger).toBe('probe')
  })

  it("runTriggerRequestSchema still accepts trigger='manual' (no regression)", () => {
    expect(runTriggerRequestSchema.parse({ trigger: 'manual' }).trigger).toBe('manual')
  })

  it.each(['scheduled', 'config-apply', 'backfill', 'unknown'])('runTriggerRequestSchema rejects caller trigger %s', (trigger) => {
    const result = runTriggerRequestSchema.safeParse({ trigger })
    // Only manual/probe are operator-supplied; 'scheduled'/'config-apply'/'backfill' are server-set
    expect(result.success).toBe(false)
  })
})
