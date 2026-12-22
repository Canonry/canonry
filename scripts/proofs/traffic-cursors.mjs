import assert from 'node:assert/strict'
import { TRAFFIC_EVENT_TABLES, trafficEventCursorPredicate, trafficEventOrder } from '../../packages/api-routes/src/traffic-events-read.ts'
import { getTableConfig, query } from './query.mjs'

// The SQL order is lexicographic, descending in every column. Each comparison
// is abstracted to an arbitrary signed integer. Only its sign is observable.
// The schema must make all cells non-null and the tuple unique per project.
function columns(source) {
  const { name, primaryKeys } = getTableConfig(source.table)
  assert.equal(primaryKeys.length, 1, name)
  const key = primaryKeys[0].columns
  assert.ok(key.every(column => column.notNull), name)
  const fields = [source.tsHour, ...source.keys]
  assert.equal(source.tsHour.name, 'ts_hour')
  assert.deepEqual(fields.map(c => c.name).sort(), key.map(c => c.name).filter(k => k !== 'project_id').sort())
  source.keyFields.forEach((field, i) => assert.equal(source.table[field], source.keys[i]))
  assert.equal(source.keyFields.length, source.keys.length)
  const names = fields.map(column => `"${name}"."${column.name}"`)
  const order = trafficEventOrder(source).map(query)
  assert.deepEqual(order.map(o => o.sql), names.map(n => n + ' desc'))
  assert.ok(order.every(o => !o.params.length))
  return names
}

// Decode a scalar boundary or a whole SQLite tuple, including parameter order.
function comparison(source, cursor, names, signs) {
  const { sql, params } = query(trafficEventCursorPredicate(source, cursor))
  if (sql === names[0] + ' < ?' || sql === names[0] + ' <= ?') {
    assert.deepEqual(params, [cursor.tsHour])
    return sql.endsWith('<= ?') ? '(<= hour 0)' : '(< hour 0)'
  }
  const tuple = '(' + names.join(', ') + ')'
  assert.equal(sql, tuple + ' < (' + names.map(() => '?').join(', ') + ')')
  assert.deepEqual(params, [cursor.tsHour, ...cursor.keys])
  // In a SQLite row-value comparison the first unequal field wins.
  return signs.reduceRight((rest, s) => `(ite (= ${s} 0) ${rest} (< ${s} 0))`, 'false')
}

export function trafficCursorClaims() {
  const kinds = ['crawler', 'ai-user-fetch', 'ai-referral', 'social-referral']
  assert.deepEqual(Object.keys(TRAFFIC_EVENT_TABLES).sort(), kinds.toSorted())
  const sources = kinds.map((kind, rank) => {
    const source = TRAFFIC_EVENT_TABLES[kind]
    assert.equal(source.rank, rank)
    assert.equal(source.kind, kind)
    return source
  })
  return sources.flatMap(source => {
    const names = columns(source)
    const keys = source.keys.map((_, i) => 'key' + i)
    const signs = ['hour', ...keys]
    // The merge order uses ascending table rank for equal hours. Inside one
    // table a row is later iff its first differing key sorts below the cursor.
    const later = keys.map((key, i) => {
      const tied = keys.slice(0, i).map(k => `(= ${k} 0)`)
      return '(and ' + [...tied, `(< ${key} 0)`].join(' ') + ')'
    })
    return sources.map(boundary => {
      const cursor = { rank: boundary.rank, tsHour: 'hour', keys: boundary.keys.map((_, i) => i + 1) }
      const atHour = source === boundary ? '(or ' + later.join(' ') + ')' : String(source.rank > boundary.rank)
      return {
        name: source.kind + ' after ' + boundary.kind,
        variables: Object.fromEntries(signs.map(key => [key, 'Int'])),
        actual: comparison(source, cursor, names, signs),
        expected: `(or (< hour 0) (and (= hour 0) ${atHour}))`,
      }
    })
  })
}
