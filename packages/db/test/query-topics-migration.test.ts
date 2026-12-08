import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS, projects, queries, queryTopicMembers, queryTopics, type DatabaseClient } from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

// v230 adds query topics: `query_topics` and `query_topic_members`. Existing
// projects start with none, so every query reads as Unassigned, and no
// existing table changes shape.

const TOPICS_VERSION = 230
const NOW = '2026-12-01T00:00:00.000Z'

function tempDb(versions = MIGRATION_VERSIONS): DatabaseClient {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-query-topics-migration-'))
  const db = createClient(path.join(tmpDir, 'test.db'))
  onTestFinished(() => {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  migrate(db, versions)
  return db
}

const tableNames = (db: DatabaseClient): string[] =>
  (db.all(sql.raw(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'query_topic%' ORDER BY name`)) as Array<{ name: string }>).map(row => row.name)

function addTopic(db: DatabaseClient, id: string, projectId: string, name: string, nameKey = name.toLowerCase()) {
  db.insert(queryTopics).values({ id, projectId, name, nameKey, createdAt: NOW, updatedAt: NOW }).run()
}

describe('query topics (v230)', () => {
  it('is registered under its name', () => {
    expect(MIGRATION_VERSIONS.find(mv => mv.version === TOPICS_VERSION)?.name).toBe('query-topics')
  })

  it('upgrades a database from before it, keeping its projects and queries as they were', () => {
    const db = tempDb(MIGRATION_VERSIONS.filter(mv => mv.version < TOPICS_VERSION))
    expect(tableNames(db)).toEqual([])
    insertLegacyProject(db, { id: 'legacy-project', createdAt: NOW })
    insertLegacyRow(db, 'queries', { id: 'legacy-query', project_id: 'legacy-project', query: 'best therapist near me', created_at: NOW })

    migrate(db)

    expect(tableNames(db)).toEqual(['query_topic_members', 'query_topics'])
    expect(db.select().from(queryTopics).all()).toEqual([])
    expect(db.select({ id: queries.id, query: queries.query }).from(queries).all()).toEqual([{ id: 'legacy-query', query: 'best therapist near me' }])
    // Running the version again changes nothing.
    for (const statement of MIGRATION_VERSIONS.find(mv => mv.version === TOPICS_VERSION)!.statements) db.run(sql.raw(statement))
    expect(tableNames(db)).toEqual(['query_topic_members', 'query_topics'])
  })

  it('keeps names unique per project by key, and one topic per query', () => {
    const db = tempDb()
    insertLegacyProject(db, { id: 'p1', createdAt: NOW })
    insertLegacyProject(db, { id: 'p2', name: 'second', createdAt: NOW })
    addTopic(db, 't1', 'p1', 'Mental health')
    // The same name in another project is fine.
    addTopic(db, 't2', 'p2', 'Mental health')
    expect(() => addTopic(db, 't3', 'p1', 'MENTAL HEALTH', 'mental health')).toThrow(/UNIQUE/)

    addTopic(db, 't4', 'p1', 'Primary care')
    db.insert(queryTopicMembers).values({ projectId: 'p1', queryKey: 'best therapist near me', topicId: 't1', createdAt: NOW }).run()
    expect(() => db.insert(queryTopicMembers).values({ projectId: 'p1', queryKey: 'best therapist near me', topicId: 't4', createdAt: NOW }).run()).toThrow(/UNIQUE|PRIMARY/)
  })

  it('refuses a member that points at another project\'s topic', () => {
    const db = tempDb()
    insertLegacyProject(db, { id: 'p1', createdAt: NOW })
    insertLegacyProject(db, { id: 'p2', name: 'second', createdAt: NOW })
    addTopic(db, 't1', 'p1', 'Mental health')
    // The topic and the member must belong to one project.
    expect(() => db.insert(queryTopicMembers).values({ projectId: 'p2', queryKey: 'best therapist near me', topicId: 't1', createdAt: NOW }).run())
      .toThrow(/FOREIGN KEY/)
    expect(db.select().from(queryTopicMembers).all()).toEqual([])
    db.insert(queryTopicMembers).values({ projectId: 'p1', queryKey: 'best therapist near me', topicId: 't1', createdAt: NOW }).run()
    expect(db.select({ projectId: queryTopicMembers.projectId, topicId: queryTopicMembers.topicId }).from(queryTopicMembers).all())
      .toEqual([{ projectId: 'p1', topicId: 't1' }])
  })

  it('deletes a topic\'s members with it, and a project\'s topics and members with the project', () => {
    const db = tempDb()
    insertLegacyProject(db, { id: 'p1', createdAt: NOW })
    addTopic(db, 't1', 'p1', 'Mental health')
    addTopic(db, 't2', 'p1', 'Primary care')
    db.insert(queryTopicMembers).values({ projectId: 'p1', queryKey: 'a', topicId: 't1', createdAt: NOW }).run()
    db.insert(queryTopicMembers).values({ projectId: 'p1', queryKey: 'b', topicId: 't2', createdAt: NOW }).run()

    db.delete(queryTopics).where(eq(queryTopics.id, 't1')).run()
    expect(db.select({ queryKey: queryTopicMembers.queryKey }).from(queryTopicMembers).all()).toEqual([{ queryKey: 'b' }])

    db.delete(projects).where(eq(projects.id, 'p1')).run()
    expect(db.select().from(queryTopics).all()).toEqual([])
    expect(db.select().from(queryTopicMembers).all()).toEqual([])
  })
})
