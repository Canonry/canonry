import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

// Use the same Drizzle version and dialect as the route, including bound values.
const require = createRequire(new URL('../../packages/api-routes/package.json', import.meta.url))
const { SQLiteSyncDialect, getTableConfig } = require('drizzle-orm/sqlite-core')
const { and } = require('drizzle-orm')
const dialect = new SQLiteSyncDialect()
export { getTableConfig }

export function query(predicate) {
  const { sql, params } = dialect.sqlToQuery(Array.isArray(predicate) ? and(...predicate) : predicate)
  return { sql: sql.trim(), params }
}

// WHERE conjunctions only. Match each complete term, including the table name,
// column, operator and every placeholder. Unexpected SQL must fail translation.
export function conjunction(predicate, term) {
  const { sql, params } = query(predicate)
  const body = sql.startsWith('(') && sql.endsWith(')') ? sql.slice(1, -1).trim() : sql
  const clauses = body.split(/\s+and\s+/iu).map(part => {
    const values = params.splice(0, part.split('?').length - 1)
    const expression = term(part, values)
    assert.ok(expression, 'Unhandled SQL predicate ' + part)
    return expression
  })
  assert.equal(params.length, 0, sql)
  return clauses.length > 1 ? '(and ' + clauses.join(' ') + ')' : clauses[0]
}
