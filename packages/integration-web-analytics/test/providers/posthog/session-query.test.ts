import { execFileSync } from 'node:child_process'
import { beforeAll, describe, expect, it } from 'vitest'
import { AI_SOURCE_FRAGMENTS } from '../../../src/index.js'
import { parseSessionReport, sessionQuery } from '../../../src/providers/posthog/report.js'

// Run the actual saved SQL against ClickHouse locally. See docs/testing.md.
const python = process.env.CANONRY_CHDB_PYTHON
const execute = String.raw`
import json, sys
from chdb import session
db = session.Session()
db.query("SET output_format_json_quote_64bit_integers=0")
db.query("""CREATE TABLE sessions (
  "$start_timestamp" DateTime, "$entry_current_url" Nullable(String),
  "$entry_referring_domain" Nullable(String), "$entry_utm_source" Nullable(String),
  "$pageview_count" UInt64
) ENGINE=Memory""")
db.query("""INSERT INTO sessions VALUES
  (now(), 'https://site.test', 'chatgpt.com', NULL, 1),
  (now(), 'https://site.test?next=/offers&tag=blue', 'chatgpt.com', NULL, 1),
  (now(), 'https://site.test#section/part', 'chatgpt.com', NULL, 1),
  (now(), 'https://site.test#section/part?tag=blue', 'chatgpt.com', NULL, 1),
  (now(), 'https://site.test/?ref=foo', 'chatgpt.com', 'perplexity', 3),
  (now(), 'https://site.test?utm_source=chatgpt', '$direct', ' chatgpt ', 1),
  (now(), 'https://site.test/docs?next=/offers', 'chatgpt.com', NULL, 1),
  (now(), concat('https://site.test/docs/foo', unhex('5C'), 'bar'), 'chatgpt.com', NULL, 1),
  (now(), 'https://site.test/u/person%40example.com', 'chatgpt.com', NULL, 1),
  (now(), 'https://other.test/u/123456', 'chatgpt.com', NULL, 1),
  (now(), 'https://site.test/archive/202612', 'chatgpt.com', NULL, 1),
  (now(), NULL, 'chatgpt.com', NULL, 1),
  (now(), 'https://site.test/', NULL, NULL, 1),
  (now(), 'https://site.test/', 'chatgpt.com', NULL, 0),
  (toDateTime(today() + 1), 'https://site.test/next-day', 'chatgpt.com', NULL, 1)
""")
print(json.dumps([json.loads(str(db.query(q, 'JSONCompact'))) for q in json.load(sys.stdin)]))
`

interface Output {
  meta: { name: string; type: string }[]
  data: [string, string, string, string, string, number][]
}

describe.runIf(python)('PostHog session SQL in ClickHouse', () => {
  let full: Output
  let scoped: Output
  let omitted: Output
  beforeAll(() => {
    const queries = [sessionQuery(AI_SOURCE_FRAGMENTS), sessionQuery(AI_SOURCE_FRAGMENTS, 'site.test'),
      sessionQuery(AI_SOURCE_FRAGMENTS, undefined, true)]
    const output = execFileSync(python!, ['-c', execute], { input: JSON.stringify(queries), encoding: 'utf8' })
    const reports = JSON.parse(output) as [Output, Output, Output]
    full = reports[0]
    scoped = reports[1]
    omitted = reports[2]
  }, 30_000)

  it('keeps homepages together and never returns query or fragment paths', () => {
    const day = full.data[0]![0]
    const pages = full.data.filter(row => row[0] === day && row[4])
    expect(pages).toEqual([
      [day, 'referrer', 'chatgpt.com', 'site.test', '/', 5],
      [day, 'referrer', 'chatgpt.com', 'site.test', '/docs', 1],
      [day, 'utm', 'chatgpt', 'site.test', '/', 1],
    ])
    expect(full.meta.find(column => column.name === 'source')?.type).toBe('String')
  })

  it('collapses suppressed pages across hosts, preserving totals and the parser contract', () => {
    const day = full.data[0]![0]
    expect(full.data).toContainEqual([day, 'referrer', 'chatgpt.com', '', '', 5])
    for (const [output, count] of [[full, 13], [scoped, 11], [omitted, 13]] as const) {
      const report = parseSessionReport({
        name: 'fixture', endpoint_version: 1, columns: output.meta.map(column => column.name), results: output.data, hasMore: false,
      }, 'fixture', { startDate: day, endDate: day }, output === omitted)
      expect(report.dailyTotals).toEqual([{ date: day, count }])
      expect(report.rows.reduce((sum, row) => sum + row.count, 0)).toBe(count - 1)
    }
    expect(omitted.data.every(row => !row[3] && !row[4])).toBe(true)
  })

  it('covers the next project date across UTC midnight before clamping to the requested window', () => {
    const last = full.data.at(-1)!
    expect(last[0]).not.toBe(full.data[0]![0])
    expect(last.slice(1)).toEqual(['referrer', 'chatgpt.com', 'site.test', '/next-day', 1])
  })
})
