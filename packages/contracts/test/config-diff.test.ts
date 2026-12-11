import { describe, expect, it } from 'vitest'
import { applyPreviewDtoSchema, diffProjectConfigState, projectConfigStateSchema, type ProjectConfigState } from '../src/config-diff.js'

const state = (overrides: Partial<ProjectConfigState> = {}): ProjectConfigState => ({
  project: { id: 'project-1', name: 'example' },
  configRevision: 1,
  fields: { displayName: 'Example' },
  queries: [],
  competitors: [],
  topics: [],
  schedule: null,
  notifications: [],
  managed: { queries: true, competitors: true, topics: false, schedule: true, notifications: true },
  detachedSnapshotCount: 0,
  ...overrides,
})

describe('diffProjectConfigState', () => {
  it('reports no changes for equal state', () => {
    const before = state()
    expect(diffProjectConfigState(before, before)).toMatchObject({ action: 'none', changed: false, fields: {} })
  })

  it('reports created fields and child resources', () => {
    const result = diffProjectConfigState(null, state({
      project: { id: 'new-project', name: 'created' },
      configRevision: 1,
      fields: { displayName: 'Created' },
      queries: [{ id: 'q1', text: 'new query' }],
      competitors: [{ id: 'c1', domain: 'new.example', aliases: [] }],
    }))
    expect(result).toMatchObject({
      action: 'create',
      project: { id: null, name: 'created' },
      changed: true,
      queries: { added: ['new query'], removed: [] },
      competitors: { added: ['new.example'], removed: [] },
    })
  })

  it('treats query casing and surrounding whitespace as unchanged', () => {
    const result = diffProjectConfigState(
      state({ queries: [{ id: 'q1', text: 'How To Repair Roofs' }] }),
      state({ queries: [{ id: 'q2', text: '  how to repair roofs  ' }] }),
    )
    expect(result.queries).toMatchObject({ added: [], removed: [], unchangedCount: 1 })
  })

  it('deduplicates query identity while retaining exact additions and removals', () => {
    const before = state({ queries: [{ id: 'a', text: 'Unchanged' }, { id: 'b', text: 'Removed' }] })
    const after = state({ queries: [{ id: 'c', text: ' unchanged ' }, { id: 'd', text: 'UNCHANGED' }, { id: 'e', text: 'Added' }], detachedSnapshotCount: 2 })
    expect(diffProjectConfigState(before, after).queries).toEqual({ managed: true, added: ['Added'], removed: ['Removed'], merged: [], respelled: [], unchangedCount: 1, snapshotsDetached: 2 })
  })

  // Two stored spellings of one query are two rows; apply keeps the earliest
  // and merges the other into it, so the preview must say so instead of
  // reporting no change.
  it('shows a stored case variant that apply merges, and a kept query it respells', () => {
    const before = state({ queries: [{ id: 'q1', text: 'Root canal' }, { id: 'q2', text: 'root canal' }, { id: 'q3', text: 'Crowns' }] })
    const keepsSpelling = diffProjectConfigState(before, state({ queries: [{ id: 'q1', text: 'Root canal' }, { id: 'q3', text: 'Crowns' }] }))
    expect(keepsSpelling.queries).toEqual({
      managed: true, added: [], removed: [], merged: [{ query: 'root canal', into: 'Root canal' }], respelled: [], unchangedCount: 2, snapshotsDetached: 0,
    })
    expect(keepsSpelling).toMatchObject({ action: 'update', changed: true })

    const respells = diffProjectConfigState(before, state({ queries: [{ id: 'q1', text: 'root canal' }, { id: 'q3', text: 'crowns' }] }))
    expect(respells.queries).toEqual({
      managed: true,
      added: [],
      removed: [],
      // The kept row is named by its stored spelling, never by the spelling it takes.
      merged: [{ query: 'root canal', into: 'Root canal' }],
      respelled: [{ from: 'Root canal', to: 'root canal' }, { from: 'Crowns', to: 'crowns' }],
      unchangedCount: 2,
      snapshotsDetached: 0,
    })
    // A dropped spelling whose query is gone entirely is a removal, not a merge.
    const removes = diffProjectConfigState(before, state({ queries: [{ id: 'q3', text: 'Crowns' }] }))
    expect(removes.queries).toMatchObject({ removed: ['Root canal', 'root canal'], merged: [], respelled: [] })
  })

  it('keeps field and schedule values contract typed and accepts lifecycle effects and dropped aliases', () => {
    const before = state({ fields: { displayName: 'Example' } })
    const after = state({
      fields: { displayName: 'Changed', providers: ['gemini'] },
      schedule: { cron: '0 9 * * *', timezone: 'UTC', providers: ['gemini'], enabled: true },
    })
    const result = diffProjectConfigState(before, after, {
      droppedAliases: [{ domain: 'old.example', alias: 'Old Brand', reason: 'other-competitor' }],
      effects: ['competitor-rescore', 'schedule-reload'],
    })
    expect(projectConfigStateSchema.parse(after)).toEqual(after)
    expect(applyPreviewDtoSchema.parse(result)).toEqual(result)
    expect(result.fields).toMatchObject({ displayName: { before: 'Example', after: 'Changed' } })
    expect(result.competitors.droppedAliases).toEqual([{ domain: 'old.example', alias: 'Old Brand', reason: 'other-competitor' }])
    expect(result.effects).toEqual(['competitor-rescore', 'schedule-reload'])
  })

  it('reads a query\'s topic by normalized text and reports each move once, in a preview that parses', () => {
    const queries = [{ id: 'q1', text: 'Emergency dentist' }, { id: 'q2', text: ' emergency dentist ' }, { id: 'q3', text: 'implants' }]
    const topic = (id: string, name: string, topicQueries: string[]) => ({ id, name, description: null, sortOrder: 0, queries: topicQueries })
    const before = state({ queries, topics: [topic('t1', 'Urgent', ['EMERGENCY DENTIST'])] })
    const after = state({
      queries,
      managed: { queries: true, competitors: true, topics: true, schedule: true, notifications: true },
      topics: [topic('t2', 'Restorative', ['Emergency dentist', ' emergency dentist ', 'implants'])],
    })
    const result = diffProjectConfigState(before, after)
    expect(result.topics).toEqual({
      managed: true,
      added: ['Restorative'],
      removed: ['Urgent'],
      changed: [],
      assignments: [
        { query: 'Emergency dentist', from: 'Urgent', to: 'Restorative' },
        { query: 'implants', from: null, to: 'Restorative' },
      ],
    })
    expect(result.changed).toBe(true)
    expect(applyPreviewDtoSchema.parse(result)).toEqual(result)
  })
})
