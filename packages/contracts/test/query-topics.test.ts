import { describe, expect, it } from 'vitest'
import {
  findConfigTopicProblems,
  isReservedQueryTopicName,
  normalizeQueryTopicDescription,
  normalizeQueryTopicName,
  projectConfigExportSchema,
  projectConfigSchema,
  queryTopicAssignmentsRequestSchema,
  queryTopicCreateRequestSchema,
  queryTopicNameKey,
  queryTopicUpdateRequestSchema,
  UNASSIGNED_TOPIC_NAME,
} from '../src/index.js'

describe('topic names', () => {
  it('stores a name trimmed with its spacing collapsed, and keys it without case or spacing', () => {
    expect(normalizeQueryTopicName('  Mental   health ')).toBe('Mental health')
    expect(queryTopicNameKey('MENTAL  health')).toBe(queryTopicNameKey(' mental health'))
    expect(queryTopicNameKey('Mental health')).not.toBe(queryTopicNameKey('Mental-health'))
  })

  it('reserves Unassigned in any case or spacing', () => {
    for (const name of ['Unassigned', ' unassigned ', 'UNASSIGNED']) expect(isReservedQueryTopicName(name)).toBe(true)
    expect(isReservedQueryTopicName('Unassigned queries')).toBe(false)
    expect(UNASSIGNED_TOPIC_NAME).toBe('Unassigned')
  })

  it('validates names on their stored spelling: not blank, at most 100 characters, not reserved', () => {
    expect(queryTopicCreateRequestSchema.safeParse({ name: 'Primary care' }).success).toBe(true)
    expect(queryTopicCreateRequestSchema.safeParse({ name: `  ${'x'.repeat(100)}  ` }).success).toBe(true)
    for (const name of ['', '   ', 'x'.repeat(101), 'unassigned']) {
      expect(queryTopicCreateRequestSchema.safeParse({ name }).success, JSON.stringify(name)).toBe(false)
    }
    expect(queryTopicCreateRequestSchema.safeParse({ name: 'A', description: 'd'.repeat(501) }).success).toBe(false)
  })

  it('stores a blank description as none', () => {
    expect(normalizeQueryTopicDescription('  Notes ')).toBe('Notes')
    expect(normalizeQueryTopicDescription('   ')).toBeNull()
    expect(normalizeQueryTopicDescription(null)).toBeNull()
    expect(normalizeQueryTopicDescription(undefined)).toBeNull()
  })
})

describe('topic request bodies', () => {
  it('needs at least one field to update', () => {
    expect(queryTopicUpdateRequestSchema.safeParse({}).success).toBe(false)
    expect(queryTopicUpdateRequestSchema.safeParse({ description: null }).success).toBe(true)
    expect(queryTopicUpdateRequestSchema.safeParse({ sortOrder: -1 }).success).toBe(false)
    expect(queryTopicUpdateRequestSchema.safeParse({ sortOrder: 1.5 }).success).toBe(false)
  })

  it('takes a topic or null, and at least one query', () => {
    expect(queryTopicAssignmentsRequestSchema.safeParse({ topic: null, queries: ['a'] }).success).toBe(true)
    expect(queryTopicAssignmentsRequestSchema.safeParse({ topic: 'A', queries: [] }).success).toBe(false)
    expect(queryTopicAssignmentsRequestSchema.safeParse({ queries: ['a'] }).success).toBe(false)
  })
})

describe('findConfigTopicProblems', () => {
  const tracked = ['best therapist near me', 'Anxiety treatment', 'urgent care open now']

  it('accepts topic queries that match tracked queries by case and surrounding whitespace', () => {
    expect(findConfigTopicProblems([
      { name: 'Mental health', queries: [' BEST THERAPIST NEAR ME', 'anxiety treatment'] },
      { name: 'Urgent', queries: ['urgent care open now'] },
      { name: 'Empty' },
    ], tracked)).toEqual([])
  })

  it('reports a query that is not tracked, a query under two topics and a repeated name, each with its path', () => {
    expect(findConfigTopicProblems([
      { name: 'Mental health', queries: ['best therapist near me', 'root canal', 'Best therapist near me'] },
      { name: 'MENTAL  HEALTH', queries: [] },
      { name: 'Urgent', queries: ['best therapist near me'] },
    ], tracked)).toEqual([
      { path: ['topics', 0, 'queries', 1], message: 'Topic "Mental health" lists "root canal", which is not one of the project\'s queries' },
      { path: ['topics', 1, 'name'], message: 'Topic "MENTAL  HEALTH" is listed twice (as "Mental health" too)' },
      { path: ['topics', 2, 'queries', 0], message: '"best therapist near me" is listed under two topics ("Mental health" and "Urgent"); a query belongs to at most one' },
    ])
  })

  it('reads a query repeated under one topic, in any case, as one query, as spec.queries does', () => {
    // A project can track "Root canal" and "root canal" at once (the queries
    // table is unique on the exact text); its export lists both under their
    // topic, and that list must apply.
    const caseVariants = ['Root canal', 'root canal', 'emergency dentist']
    expect(findConfigTopicProblems([
      { name: 'Restorative', queries: ['Root canal', 'root canal', 'ROOT CANAL ', 'root canal'] },
      { name: 'Urgent', queries: ['emergency dentist'] },
    ], caseVariants)).toEqual([])
    expect(findConfigTopicProblems([
      { name: 'Restorative', queries: ['Root canal'] },
      { name: 'Urgent', queries: ['root canal'] },
    ], caseVariants)).toEqual([
      { path: ['topics', 1, 'queries', 0], message: '"root canal" is listed under two topics ("Restorative" and "Urgent"); a query belongs to at most one' },
    ])
  })

  it('checks only the topics themselves when no query set is given', () => {
    expect(findConfigTopicProblems([{ name: 'A', queries: ['anything'] }])).toEqual([])
  })
})

describe('spec.topics in the project config', () => {
  const spec = (extra: Record<string, unknown>) => ({
    apiVersion: 'canonry/v1',
    kind: 'Project',
    metadata: { name: 'clinic' },
    spec: { displayName: 'Clinic', canonicalDomain: 'clinic.example', country: 'US', language: 'en', ...extra },
  })

  it('is optional, and a topic\'s queries default to none', () => {
    expect(projectConfigSchema.parse(spec({})).spec.topics).toBeUndefined()
    expect(projectConfigSchema.parse(spec({ topics: [{ name: 'A' }] })).spec.topics).toEqual([{ name: 'A', queries: [] }])
  })

  it('checks topic queries against spec.queries (or the legacy keywords) when the spec lists them', () => {
    const bad = projectConfigSchema.safeParse(spec({ queries: ['a'], topics: [{ name: 'T', queries: ['b'] }] }))
    expect(bad.success).toBe(false)
    expect(bad.error!.issues.map(issue => issue.path.join('.'))).toEqual(['spec.topics.0.queries.0'])
    expect(projectConfigSchema.safeParse(spec({ keywords: ['a'], topics: [{ name: 'T', queries: ['A'] }] })).success).toBe(true)
    // Without a query list the apply checks against the stored queries.
    expect(projectConfigSchema.safeParse(spec({ topics: [{ name: 'T', queries: ['b'] }] })).success).toBe(true)
  })

  it('accepts the same topics in the export form', () => {
    expect(projectConfigExportSchema.safeParse(spec({ ownedUrlPrefixes: [], queries: ['a'], topics: [{ name: 'T', queries: ['a'] }] })).success).toBe(true)
    expect(projectConfigExportSchema.safeParse(spec({ ownedUrlPrefixes: [], queries: ['a'], topics: [{ name: 'T' }, { name: 't' }] })).success).toBe(false)
  })
})
