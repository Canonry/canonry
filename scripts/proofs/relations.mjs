// Finite proof over every declared SQLite table and complete foreign-key
// tuple. The migration parity test binds these declarations to the actual
// installed keys. The graph proves existence of a project ancestor for each
// non-null project_id, not equality across unrelated single-column links.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as ts from 'typescript/ast'
import * as schema from '../../packages/db/src/index.ts'
import { getTableConfig } from './query.mjs'
import { proofSources } from './sources.mjs'
import { name } from './syntax.mjs'

const require = createRequire(new URL('../../packages/db/package.json', import.meta.url))
const { is, getTableName } = require('drizzle-orm')
const { SQLiteTable } = require('drizzle-orm/sqlite-core')

function owned(table, columns) {
  assert.ok(columns.length, table.name)
  const keys = columns.map(c => {
    assert.equal(getTableName(c.table), table.name)
    assert.ok(table.columns.some(column => column.name === c.name), table.name + '.' + c.name)
    return c.name
  })
  assert.equal(new Set(keys).size, keys.length, 'Repeated key field in ' + table.name)
  return keys
}

function identities(table, indexes) {
  const primary = table.columns.filter(c => c.primary)
  const keys = [
    ...(primary.length ? [primary] : []),
    ...table.primaryKeys.map(key => key.columns),
    ...table.uniqueConstraints.map(key => key.columns),
    ...table.columns.filter(c => c.isUnique).map(c => [c]),
  ]
  for (const { config } of table.indexes) {
    const key = config.name.toLowerCase()
    assert.ok(!indexes.has(key), 'Duplicate SQLite index ' + key)
    indexes.add(key)
    // Expressions and partial indexes cannot establish a global identity.
    const columns = config.columns.filter(column => column.name)
    if (columns.length) owned(table, columns)
    if (columns.length === config.columns.length && config.unique && !config.where) keys.push(columns)
  }
  const total = keys.filter(key => key.every(c => c.notNull))
  assert.ok(total.length, 'No total identity for ' + table.name)
  return total.map(key => owned(table, key))
}

function relationships(tables) {
  const indexes = new Set()
  const keys = new Map(Array.from(tables, ([id, table]) => [id, identities(table, indexes)]))
  // Project deletion detaches history and account attribution on these links.
  const retained = new Set(['audit_log', 'seo_jobs', 'google_connections', 'bing_connections'])
  const links = new Map()
  let foreignKeys = 0
  for (const table of tables.values()) {
    const edges = new Set()
    links.set(table.name, edges)
    for (const fk of table.foreignKeys) {
      foreignKeys++
      const { columns, foreignTable, foreignColumns } = fk.reference()
      const parent = tables.get(getTableName(foreignTable))
      assert.ok(parent, 'Unregistered parent of ' + table.name)
      const source = owned(table, columns)
      const dest = owned(parent, foreignColumns)
      assert.equal(source.length, dest.length)
      assert.ok(keys.get(parent.name).some(key => key.length === dest.length && key.every(c => dest.includes(c))),
        'Non-unique foreign key target ' + table.name + ' -> ' + parent.name + '(' + dest + ')')
      for (const [i, column] of columns.entries()) {
        const label = table.name + '.' + column.name
        assert.equal(column.getSQLType(), foreignColumns[i].getSQLType(), label)
        if (fk.onDelete === 'set null' || fk.onUpdate === 'set null') assert.ok(!column.notNull, label)
        if (dest[i] === 'project_id') assert.equal(column.name, 'project_id', label)
      }
      if (parent.name === 'projects') {
        const creator = ['google_connections', 'bing_connections'].includes(table.name)
        assert.deepEqual(source, [creator ? 'created_by_project_id' : 'project_id'])
        assert.deepEqual(dest, ['id'])
        assert.equal(fk.onDelete, retained.delete(table.name) ? 'set null' : 'cascade', table.name)
      }
      const scope = source.indexOf('project_id')
      if (scope < 0) continue
      assert.equal(dest[scope], parent.name === 'projects' ? 'id' : 'project_id', table.name)
      // A nullable sibling in a composite FK can defeat the entire constraint.
      if (columns.every((c, i) => i === scope || c.notNull)) edges.add(parent.name)
    }
  }
  assert.deepEqual([...retained], [], 'Missing links for retained project history')
  // Least fixed point, so a cycle with no path to projects never suffices.
  const reached = new Set(['projects'])
  let size
  do {
    size = reached.size
    for (const [child, parents] of links) if ([...parents].some(p => reached.has(p))) reached.add(child)
  } while (reached.size !== size)
  const unbound = [...tables.values()].filter(t =>
    t.columns.some(c => c.name === 'project_id') && !reached.has(t.name))
  // Operator logs use a correlation label that may survive project deletion.
  assert.deepEqual(unbound.map(t => t.name), ['runtime_logs'], 'Unbound project identifiers')
  return { tables: tables.size, indexes: indexes.size, foreignKeys, scoped: reached.size - 1 }
}

// Associate only callbacks which generated the model. Extra-config callbacks
// are registered for their constraints and indexes, not arbitrary SQL checks.
export function schemaProof() {
  const tables = new Map()
  const exported = new Set(Object.values(schema).filter(item => is(item, SQLiteTable)))
  const sites = new Map()
  const files = ['schema', 'seo-schema', 'webflow-snapshot-schema'].map(unit => ({ file: 'packages/db/src/' + unit + '.ts' }))
  for (const { tree, rule: { file } } of proofSources(files)) {
    const declarations = tree.statements.filter(ts.isVariableStatement).flatMap(s => [...s.declarationList.declarations])
    const site = fn => {
      assert.ok(ts.isArrowFunction(fn) && !fn.modifiers && !fn.asteriskToken)
      const start = fn.getStart(tree)
      sites.set(file + '#' + start, { file, start })
    }
    for (const decl of declarations) {
      const call = decl.initializer
      if (!call || !ts.isCallExpression(call) || !ts.isIdentifier(call.expression) || name(call.expression) !== 'sqliteTable') continue
      const table = schema[name(decl.name)]
      assert.ok(exported.delete(table), name(decl.name))
      const config = getTableConfig(table)
      const [id, fields, extra] = call.arguments
      assert.ok(ts.isStringLiteral(id) && id.text === config.name && !tables.has(config.name))
      tables.set(config.name, config)
      if (extra) {
        site(extra)
        assert.ok(ts.isArrayLiteralExpression(extra.body))
        assert.equal(extra.body.elements.length, config.indexes.length + config.checks.length
          + config.primaryKeys.length + config.uniqueConstraints.length
          + config.foreignKeys.filter(fk => fk.reference().columns.length > 1).length, config.name)
      }
      let columns = fields
      if (ts.isCallExpression(fields)) {
        assert.equal(name(fields.expression), 'scheduleColumns')
        const factory = declarations.find(d => d.name.text === 'scheduleColumns').initializer
        site(factory)
        columns = factory.body.expression
      }
      assert.ok(ts.isObjectLiteralExpression(columns))
      const singles = config.foreignKeys.filter(fk => fk.reference().columns.length === 1)
      let found = 0
      for (const field of columns.properties) {
        assert.ok(ts.isPropertyAssignment(field))
        const ref = field.initializer
        if (!ts.isCallExpression(ref) || !ts.isPropertyAccessExpression(ref.expression)
            || name(ref.expression.name) !== 'references') continue
        const target = ref.arguments[0]
        site(target)
        assert.equal(target.parameters.length, 0)
        assert.ok(ts.isPropertyAccessExpression(target.body) && !target.body.questionDotToken)
        const from = table[name(field.name)]
        const to = schema[name(target.body.expression)][name(target.body.name)]
        const matching = singles.filter(fk => {
          const edge = fk.reference()
          return edge.columns[0] === from && edge.foreignColumns[0] === to
        })
        assert.equal(matching.length, 1, config.name + '.' + from.name)
        found++
      }
      assert.equal(found, singles.length, config.name)
    }
  }
  assert.equal(exported.size, 0, 'Unmodeled exported SQLite tables')
  return { sites: [...sites.values()], ...relationships(tables) }
}
