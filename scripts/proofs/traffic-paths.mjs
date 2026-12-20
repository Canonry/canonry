import assert from 'node:assert/strict'
import { TRAFFIC_EVENT_TABLES, trafficEventPathPredicate } from '../../packages/api-routes/src/traffic-events-read.ts'
import { getTableConfig, query } from './query.mjs'

// Check the emitted SQL and its parameter relationships before generalizing
// the normalized page key and stored path to arbitrary Unicode strings.
export function trafficPathClaims() {
  const sources = Object.values(TRAFFIC_EVENT_TABLES)
  assert.ok(sources.length > 0)
  for (const { kind, path, table } of sources) {
    const column = kind.endsWith('-referral') ? 'landing_path_normalized' : 'path_normalized'
    const ref = `"${getTableConfig(table).name}"."${column}"`
    assert.ok(path.notNull && path.dataType === 'string')
    const root = query(trafficEventPathPredicate(path, '/'))
    assert.equal(root.sql, `substr(${ref}, 1, 1) = '/'`)
    assert.deepEqual(root.params, [])

    const key = '/🚲products%_'
    const child = query(trafficEventPathPredicate(path, key + '/'))
    assert.equal(child.sql, `(${ref} = ? or substr(${ref}, 1, length(?)) = ?)`)
    assert.deepEqual(child.params, [key, key + '/', key + '/'])
    assert.deepEqual(query(trafficEventPathPredicate(path, key)), child)
  }
  // Proving the prefix law for *any* prefix includes the specific bound
  // page + '/' above. The equality disjunct admits the page itself.
  return [
    {
      name: 'traffic root path', variables: { stored: 'String' },
      actual: '(= (str.substr stored 0 1) "/")',
      expected: '(str.prefixof "/" stored)',
    }, {
      name: 'literal traffic descendants', variables: { stored: 'String', prefix: 'String' },
      actual: '(= (str.substr stored 0 (str.len prefix)) prefix)',
      expected: '(str.prefixof prefix stored)',
    },
  ]
}
