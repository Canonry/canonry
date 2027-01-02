import { mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { createClient, openReader, readerFile } from '../src/client.js'

test('a report can read committed data but cannot write or reopen a replacement database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'canonry-report-reader-'))
  const file = join(dir, 'evidence.sqlite')
  try {
    const writer = createClient(file)
    const identity = readerFile(writer)!
    writer.$client.exec('CREATE TABLE evidence (answer TEXT); INSERT INTO evidence VALUES (\'first\')')
    const reader = openReader(identity)
    try {
      const rows = () => reader.$client.prepare('SELECT answer FROM evidence ORDER BY rowid').pluck().all()
      reader.$client.transaction(() => {
        expect(rows()).toEqual(['first'])
        writer.$client.exec("INSERT INTO evidence VALUES ('next')")
        expect(rows()).toEqual(['first'])
      })()
      expect(rows()).toEqual(['first', 'next'])
      expect(reader.$client.readonly).toBe(true)
      expect(() => reader.$client.exec("INSERT INTO evidence VALUES ('next')")).toThrow(
        expect.objectContaining({ code: 'SQLITE_READONLY' }),
      )
    } finally {
      reader.$client.close()
      writer.$client.close()
    }
    renameSync(file, join(dir, 'old.sqlite'))
    createClient(file).$client.close()
    expect(() => openReader(identity)).toThrow('Database file changed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
