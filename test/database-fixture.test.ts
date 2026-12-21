import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { openReader, readerFile } from '../packages/db/src/client.js'
import { createTestDatabase } from '../packages/db/test/fixture.js'
import { snapshotDatabase } from '../test-setup/migrated-database.js'

test('independent fixtures isolate commits while another reader and a restart see the same file', () => {
  const root = mkdtempSync(join(tmpdir(), 'canonry-isolation-'))
  const path = join(root, 'one.sqlite')
  const writer = createTestDatabase(path)
  const memory = createTestDatabase()
  const change = "INSERT INTO projects (id,name,display_name,canonical_domain,country,language,created_at,updated_at) VALUES ('p','test','Test','example.com','US','en','2026-01-01','2026-01-01')"
  const names = (db: typeof writer) => db.$client.prepare('SELECT name FROM projects').pluck().all()
  try {
    const initial = snapshotDatabase(writer.$client)
    expect(snapshotDatabase(memory.$client)).toBe(initial)
    writer.$client.exec(change)
    const reader = openReader(readerFile(writer)!)
    try {
      expect(names(reader)).toEqual(['test'])
      expect(names(memory)).toEqual([])
    } finally {
      reader.$client.close()
    }
    writer.$client.close()
    memory.$client.exec(change)
    const reopened = createTestDatabase(path)
    const other = createTestDatabase(join(root, 'two.sqlite'))
    const fresh = createTestDatabase()
    try {
      expect(names(reopened)).toEqual(['test'])
      expect(snapshotDatabase(other.$client)).toBe(initial)
      expect(snapshotDatabase(fresh.$client)).toBe(initial)
    } finally {
      for (const db of [fresh, other, reopened]) db.$client.close()
    }
  } finally {
    if (writer.$client.open) writer.$client.close()
    memory.$client.close()
    rmSync(root, { recursive: true, force: true })
  }
})
