// Search Console has two paths to the same query totals. Capture the SQL
// after Drizzle has compiled and bound both paths, before SQLite runs it.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import * as ts from 'typescript/ast'
import { readGscReportBreakdown } from '../../packages/api-routes/src/gsc-ai-performance.ts'
import {
  readGscDailyTotals, readGscQueryDailyRows, readGscQueryDailyFallbackRows, readGscQueryTotalsPage, readGscReportDays,
} from '../../packages/api-routes/src/gsc-totals.ts'
import { gscDailyTotals, gscQueryDailyTotals, gscReportBreakdowns, gscReportDays, gscSearchData } from '../../packages/db/src/schema.ts'
import { getTableConfig } from './query.mjs'
import { proofSources } from './sources.mjs'
import { call, declaration, method, name } from './syntax.mjs'

const require = createRequire(new URL('../../packages/api-routes/package.json', import.meta.url))
const { drizzle } = require('drizzle-orm/better-sqlite3')

function statements(read, from = '@from', to = '@to') {
  const trace = []
  const db = drizzle({
    prepare(sql) {
      const record = params => trace.push({ sql: sql.trim().replace(/\s+/g, ' '), params })
      return {
        raw() { return this },
        all(...params) { record(params); return [] },
        // Drive the no-results branch as well. Its COUNT must have exactly
        // the same source selection and grouping, even past the last page.
        get(...params) { record(params); return { total: 0 } },
      }
    },
  })
  read(db, '@project', from, to, 17, 43)
  return trace
}

const columnNames = { projectId: 'project_id', searchType: 'search_type' }

function schema(table, expectedName, key, extra = ['position', 'query']) {
  const { name, indexes, primaryKeys } = getTableConfig(table)
  assert.equal(name, expectedName)
  for (const field of ['projectId', 'date', 'clicks', 'impressions', ...extra]) {
    const column = table[field]
    assert.equal(column.name, columnNames[field] ?? field)
    assert.ok(column.notNull)
    assert.equal(column.columnType, field === 'clicks' || field === 'impressions' ? 'SQLiteInteger' : 'SQLiteText')
  }
  if (key) {
    const unique = indexes.filter(({ config }) => config.unique && !config.where).map(({ config }) => config)
    assert.ok([...unique, ...primaryKeys].some(({ columns }) =>
      columns.length === key.length && columns.every((c, i) => c === table[key[i]])))
  }
}

function claim(label, variables, actual, expected) {
  return { name: 'GSC ' + label, variables, actual, expected }
}

function match(pattern, text) {
  const parts = pattern.exec(text)
  assert.ok(parts, 'Unsupported GSC SQL: ' + text)
  return parts.slice(1)
}

function split(sql, separator) {
  const parts = sql.split(separator)
  assert.equal(parts.length, 2, 'Expected one SQL boundary ' + separator)
  return parts
}

// Dates are their ranks in SQLite BINARY order. Only equality and order
// matter. An empty legacy query is not an impression-bearing named query.
const scope = {
  project: 'String', owner: 'String', day: 'Int', startDay: 'Int', endDay: 'Int',
  term: 'String', impressions: 'Int',
}
const inWindow = '(and (= project owner) (not (or (< day startDay) (> day endDay))))'
const eligible = `(and ${inWindow} (distinct term "") (>= impressions 1))`
const columns = { project_id: 'owner', date: 'day', query: 'term', impressions: 'impressions' }
// One table holds every saved report, so a read must also name the report it wants.
const reportScope = { ...scope, wantedScope: 'String', savedScope: 'String', wantedType: 'String', savedType: 'String' }
const breakdownScope = { ...reportScope, wantedDimension: 'String', savedDimension: 'String' }
const reportColumns = { ...columns, scope: 'savedScope', search_type: 'savedType', dimension: 'savedDimension' }
const ofReport = `(and ${inWindow} (= wantedScope savedScope) (= wantedType savedType))`
const placeholders = {
  '@from': 'startDay', '@to': 'endDay', '@project': 'project',
  '@scope': 'wantedScope', '@type': 'wantedType', '@dimension': 'wantedDimension',
}
const operators = { '=': '=', '<>': 'distinct', '>': '>', '<': '<', '>=': '>=', '<=': '<=' }

function predicate(sql, prefix, params, fields = columns) {
  const terms = sql.split(/ (?:and|AND) /).map(part => {
    assert.ok(part.startsWith(prefix), part)
    const [key, op, value] = match(/^([a-z_]+) (<>|>=|<=|[=><]) (\?|''|0|l\.date|l\.query)$/, part.slice(prefix.length))
    const rhs = value === '?' ? placeholders[params.shift()]
      : { "''": '""', '0': '0', 'l.date': 'day', 'l.query': 'term' }[value]
    assert.ok(rhs && fields[key], part)
    return `(${operators[op]} ${fields[key]} ${rhs})`
  })
  return '(and ' + terms.join(' ') + ')'
}

// Check the unpaged readers too. Their fallback folds page rows into
// (date,query) before merging. The paged path drops shadowed rows first.
function daily(read, table, projection, tail, expected, variables = scope, fields = columns) {
  const trace = statements(read)
  assert.equal(trace.length, 1)
  const [{ sql, params }] = trace
  const [selection, source, where, suffix] = match(/^select (.+) from "([a-z_]+)" where \(([^()]+)\)(.*)$/, sql)
  assert.equal(source, table)
  assert.equal(selection, projection)
  assert.equal(suffix, tail)
  const clause = where.replace(/"([a-z_]+)"\."([a-z_]+)"/g, '$1.$2')
  const actual = predicate(clause, table + '.', params, fields)
  assert.equal(params.length, 0)
  return claim(table + ' daily window', variables, actual, expected)
}

// A page of rows and the count of all of them must select the same source rows.
function breakdown() {
  const table = 'gsc_report_breakdowns'
  const trace = statements((db, project, from, to, limit, offset) =>
    readGscReportBreakdown(db, project, { scope: '@scope', type: '@type', limit, offset }, '@dimension', from, to))
  assert.equal(trace.length, 2)
  const [rows, count] = trace.map(({ sql, params }) => ({ sql: sql.replace(/"([a-z_]+)"\."([a-z_]+)"/g, '$1.$2'), params }))
  const [where, group] = match(/^select "value", .+ from "gsc_report_breakdowns" where \(([^()]+)\) group by ([a-z_.]+) order by .+ limit \? offset \?$/, rows.sql)
  assert.equal(group, table + '.value')
  assert.equal(count.sql, `select COUNT(DISTINCT "value") from "${table}" where (${where})`)
  assert.deepEqual(rows.params, [...count.params, 17, 43])
  const actual = predicate(where, table + '.', count.params, reportColumns)
  assert.equal(count.params.length, 0)
  return claim(table + ' rows', breakdownScope, actual, `(and ${ofReport} (= wantedDimension savedDimension))`)
}

function pageSql() {
  let page
  for (const [start, end] of [['@from', '@to'], [null, '@to'], ['@from', null], [null, null]]) {
    const trace = statements(readGscQueryTotalsPage, start, end)
    assert.equal(trace.length, 2)
    const [rows, count] = trace
    const bounds = ['@project', start ?? '', end ?? '9999-12-31']
    assert.deepEqual(count.params, [...bounds, ...bounds, '@project'])
    assert.deepEqual(rows.params, [...count.params, 17, 43])
    const [ctes] = match(/^(.*) SELECT query, clicks, impressions, CASE WHEN /, rows.sql)
    assert.equal(count.sql, ctes + ' SELECT COUNT(*) AS total FROM per_query')
    if (page) assert.equal(rows.sql, page.sql)
    else page = { sql: rows.sql, params: count.params }
  }
  return page
}

// Derive the bound expressions behind LIMIT and OFFSET. The HTTP handler
// supplies integers. Math.floor is the identity here. Extremely large and
// fractional inputs to the JS reader remain a runtime concern.
function pagination(tree) {
  const candidates = tree.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === 'readGscQueryTotalsPage')
  assert.equal(candidates.length, 1)
  const [fn] = candidates
  const [db, project, start, end, limit, offset] = fn.parameters.map(p => name(p.name))
  const [[from, lower], [to, upper], [bound, clamp], size, skip, [cte, query], [, fetch]] =
    fn.body.statements.slice(0, 7).map(declaration)
  function endpoint(node, input, fallback) {
    assert.ok(ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
    assert.equal(name(node.left), input)
    assert.ok(ts.isStringLiteral(node.right) && node.right.text === fallback)
  }
  endpoint(lower, start, '')
  endpoint(upper, end, '9999-12-31')
  function bindings(node) {
    assert.ok(ts.isTaggedTemplateExpression(node) && name(node.tag) === 'sql' && ts.isTemplateExpression(node.template))
    return node.template.templateSpans.map(span => name(span.expression))
  }
  assert.deepEqual(bindings(query), [project, from, to, project, from, to, project])
  const [page] = method(fetch, db, 'all', 1)
  const pageBindings = bindings(page)
  const [source, count, first] = pageBindings
  assert.equal(source, cte)
  assert.equal(pageBindings.length, 3)

  assert.ok(ts.isArrowFunction(clamp) && !clamp.modifiers?.length && clamp.parameters.length === 2)
  const [n, floor] = clamp.parameters.map(p => name(p.name))
  const inputs = new Map([[limit, 'requested'], [offset, 'skipped']])
  function lowerBound(node, variables) {
    if (ts.isIdentifier(node)) {
      assert.ok(variables.has(node.text))
      return variables.get(node.text)
    }
    if (ts.isNumericLiteral(node)) {
      assert.ok(Number.isSafeInteger(Number(node.text)))
      return String(Number(node.text))
    }
    if (ts.isPropertyAccessExpression(node) && !node.questionDotToken && name(node.expression) === 'Number') {
      assert.equal(name(node.name), 'MAX_SAFE_INTEGER')
      return String(Number.MAX_SAFE_INTEGER)
    }
    assert.ok(ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression))
    const op = name(node.expression.name)
    assert.ok(['floor', 'min', 'max'].includes(op))
    const [a, b] = method(node, 'Math', op, op === 'floor' ? 1 : 2).map(arg => lowerBound(arg, variables))
    return op === 'floor' ? a : `(ite (${op === 'min' ? '<' : '>'} ${a} ${b}) ${a} ${b})`
  }
  const output = new Map([size, skip].map(([key, node]) => {
    const [value, minimum] = call(node, bound, 2).map(arg => lowerBound(arg, inputs))
    return [key, lowerBound(clamp.body, new Map([[n, value], [floor, minimum]]))]
  }))
  assert.ok(output.has(count) && output.has(first))
  // SQLite skips the offset, then takes up to the limit. Independently,
  // the requested slice starts at max(0, offset), always permits its first
  // row, and is empty if all rows lie before that start.
  const domain = '(and (<= 0 idx) (< idx 9007199254740991))'
  return claim('query page membership', { idx: 'Int', requested: 'Int', skipped: 'Int' },
    `(let ((size ${output.get(count)}) (start ${output.get(first)}))
      (and (<= 1 size) (<= size 9007199254740991) (<= 0 start) (<= start 9007199254740991)
        (=> ${domain} (and (<= start idx) (< (- idx start) size)))))`,
    `(let ((begin (ite (< skipped 0) 0 skipped)))
      (=> ${domain} (and (>= idx skipped) (or (= idx begin) (< idx (+ begin requested))))))`)
}

// The correlated EXISTS ranges over the entire accurate table. Equivalence
// for each arbitrary witness implies equivalence of existence over any store.
// "covered" below is that existence, not the existence of any accurate row
// for the query on some other date or in some other project.
function selection(claims, accurate, legacy, params) {
  const [where, negation, correlated] = match(/^(.+) AND (NOT )?EXISTS \( SELECT 1 FROM gsc_query_daily_totals a WHERE (.+) \)$/, legacy)
  const witness = { project_id: 'otherProject', date: 'otherDay', query: 'otherTerm' }
  const a = predicate(accurate, '', params)
  const l = predicate(where, 'l.', params)
  const hit = predicate(correlated, 'a.', params, witness)
  const pages = `(and ${l} ${negation ? '(not covered)' : 'covered'})`
  assert.equal(params.length, 0)
  claims.push(
    claim('accurate query days', scope, a, inWindow),
    claim('backfill witness', { ...scope, otherProject: 'String', otherDay: 'Int', otherTerm: 'String' }, hit,
      '(and (= project otherProject) (= day otherDay) (= term otherTerm))'),
    claim('legacy query days', { ...scope, covered: 'Bool' }, pages, `(and ${eligible} (not covered))`),
  )
  return { accurate: a, pages }
}

// A SUM over UNION ALL is determined by each input row's contribution.
// COUNT(DISTINCT date) contributes once, when that date is first seen in
// this query's group. The unique index and anti-join make the two sources'
// date sets disjoint. Check multiplication operands, not REAL rounding.
function aggregation(claims, selected, grouped, accurate, legacy, weight) {
  const [aWeight, day, aFlag] = match(/^query, clicks, impressions, position \* (clicks|impressions) AS weighted_position, position, (\d+) AS days, (\d+) AS accurate$/, accurate)
  const [lClicks, lImpressions, lWeight, zero, distinct, lFlag] = match(/^query, SUM\(([a-z_]+)\), SUM\(([a-z_]+)\), SUM\(([a-z_]+)\), (\d+), COUNT\((DISTINCT )?date\), (\d+)$/, legacy)
  const fields = ['clicks', 'impressions', 'weighted_position', 'position', 'days']
  // The legacy arm emits a single constant per query. Only zero may be
  // distributed over the individual rows in that group.
  assert.equal(zero, '0')
  const selections = grouped.split(', ')
  assert.equal(selections.length, fields.length + 2)
  const base = { clicks: 'clicks', impressions: 'impressions', weighted_position: `(* rankValue ${weight})` }
  const google = { ...base, weighted_position: `(* rankValue ${aWeight})`, position: 'rankValue', days: day }
  const pages = {
    clicks: base[lClicks], impressions: base[lImpressions], weighted_position: base[lWeight],
    position: zero, days: distinct ? '(ite seen 0 1)' : '1',
  }
  const variables = { ...scope, clicks: 'Int', rankValue: 'Int', seen: 'Bool', direct: 'Bool', covered: 'Bool' }
  const admitted = `(or (and direct ${inWindow}) (and (not direct) (not covered) ${eligible}))`
  const contribution = {
    clicks: 'clicks', impressions: 'impressions', weighted_position: '(* impressions rankValue)',
    position: '(ite direct rankValue 0)', days: '(ite (or direct (not seen)) 1 0)',
  }
  for (const [index, field] of fields.entries()) {
    const [column, alias] = match(/^SUM\(([a-z_]+)\) AS ([a-z_]+)$/, selections[index])
    assert.equal(alias, field.includes('position') ? field + '_sum' : field)
    assert.ok(fields.includes(column) && google[column] && pages[column])
    claims.push(claim('query contribution to ' + field, variables,
      `(ite direct (ite ${selected.accurate} ${google[column]} 0) (ite ${selected.pages} ${pages[column]} 0))`,
      `(ite ${admitted} ${contribution[field]} 0)`))
  }
  // MIN/MAX over repeated equal flags are idempotent. Only the presence
  // of each source matters, irrespective of row counts or input order.
  function flag(sql, name) {
    const [op, alias] = match(/^(MIN|MAX)\(accurate\) AS ([a-z_]+)$/, sql)
    assert.equal(alias, name)
    const both = `(ite (${op === 'MAX' ? '>' : '<'} ${aFlag} ${lFlag}) ${aFlag} ${lFlag})`
    return `(ite google (ite pages ${both} ${aFlag}) ${lFlag})`
  }
  return { saw_accurate: flag(selections[5], 'saw_accurate'), all_accurate: flag(selections[6], 'all_accurate') }
}

function result(claims, flags, position, source, order) {
  const [op, num, den, altNum, altDen] = match(/^impressions (>|>=|=) 0 THEN (\w+) \* 1\.0 \/ (\w+) ELSE (\w+) \* 1\.0 \/ (\w+)$/, position)
  const vars = { impressions: 'Int', days: 'Int', weighted_position_sum: 'Int', position_sum: 'Int' }
  for (const field of [num, den, altNum, altDen]) assert.ok(Object.hasOwn(vars, field))
  const test = `(${op} impressions 0)`
  claims.push(
    claim('position numerator', vars, `(ite ${test} ${num} ${altNum})`, '(ite (<= impressions 0) position_sum weighted_position_sum)'),
    claim('position denominator', vars, `(ite ${test} ${den} ${altDen})`, '(ite (<= impressions 0) days impressions)'),
  )
  const [branches, otherwise] = match(/^(.+) ELSE '([a-z-]+)'$/, source)
  const label = branches.split(' WHEN ').reduceRight((rest, branch) => {
    const [condition, tag] = match(/^(.+) THEN '([a-z-]+)'$/, branch)
    const terms = condition.split(' AND ').map(term => {
      const [field, n] = match(/^(saw_accurate|all_accurate) = (\d+)$/, term)
      return `(= ${flags[field]} ${n})`
    })
    return `(ite (and ${terms.join(' ')}) "${tag}" ${rest})`
  }, '"' + otherwise + '"')
  claims.push(claim('source of nonempty groups', { google: 'Bool', pages: 'Bool' },
    `(ite (or google pages) ${label} "")`,
    '(ite pages (ite google "mixed" "page-summed") (ite google "google" ""))'))

  // Each difference is a comparison result, including the BINARY query
  // comparison. The final key is unique because of GROUP BY query.
  const before = order.split(', ').reduceRight((rest, part) => {
    const [field, direction] = match(/^(clicks|impressions|query) (ASC|DESC)$/, part)
    return `(ite (= ${field} 0) ${rest} (${direction === 'ASC' ? '<' : '>'} ${field} 0))`
  }, 'false')
  claims.push(claim('query page ordering', { clicks: 'Int', impressions: 'Int', query: 'Int' }, before,
    '(or (> clicks 0) (and (= clicks 0) (> impressions 0)) (and (= clicks 0) (= impressions 0) (< query 0)))'))
}

export function apiWindowClaims() {
  schema(gscDailyTotals, 'gsc_daily_totals', ['projectId', 'date'], ['position'])
  schema(gscReportDays, 'gsc_report_days', ['projectId', 'scope', 'searchType', 'date'], ['scope', 'searchType'])
  schema(gscReportBreakdowns, 'gsc_report_breakdowns', ['projectId', 'scope', 'searchType', 'dimension', 'date', 'value'], ['scope', 'searchType', 'dimension', 'value'])
  schema(gscQueryDailyTotals, 'gsc_query_daily_totals', ['projectId', 'date', 'query'])
  schema(gscSearchData, 'gsc_search_data')
  const claims = [
    daily(readGscDailyTotals, 'gsc_daily_totals', '"date", "clicks", "impressions", "position"', ' order by "gsc_daily_totals"."date" asc', inWindow),
    daily((db, project, from, to) => readGscReportDays(db, project, { scope: '@scope', type: '@type' }, from, to), 'gsc_report_days',
      '"project_id", "scope", "search_type", "date", "clicks", "impressions", "position", "aggregation", "created_at"',
      ' order by "gsc_report_days"."date" asc', ofReport, reportScope, reportColumns),
    breakdown(),
    daily(readGscQueryDailyRows, 'gsc_query_daily_totals', '"date", "query", "clicks", "impressions", "position"', '', inWindow),
    daily(readGscQueryDailyFallbackRows, 'gsc_search_data',
      '"date", "query", COALESCE(SUM("clicks"), 0), COALESCE(SUM("impressions"), 0), COALESCE(SUM(CAST("position" AS REAL) * "impressions") * 1.0 / NULLIF(SUM("impressions"), 0), 0)',
      ' group by "gsc_search_data"."date", "gsc_search_data"."query"', eligible),
  ]
  const { sql, params } = pageSql()
  for (const { tree } of proofSources([{ file: 'packages/api-routes/src/gsc-totals.ts' }])) claims.push(pagination(tree))
  const [accurateCte, remaining] = split(sql, ' ), legacy AS ( SELECT ')
  const [legacyCte, totals] = split(remaining, ' ), per_query AS ( SELECT query, ')
  const [accurate] = match(/^WITH accurate AS \( SELECT query, clicks, impressions, COALESCE\(CAST\(position AS REAL\), 0\) AS position FROM gsc_query_daily_totals WHERE (.+)$/, accurateCte)
  const [weight, legacy] = match(/^l\.query, l\.date, l\.clicks, l\.impressions, CAST\(l\.position AS REAL\) \* l\.(impressions|clicks) AS weighted_position FROM gsc_search_data l WHERE (.+)$/, legacyCte)
  const selected = selection(claims, accurate, legacy, params)
  const [grouped, union] = split(totals, ' FROM ( SELECT ')
  const [google, fallback] = split(union, ' FROM accurate UNION ALL SELECT ')
  const [pages, report] = split(fallback, ' FROM legacy GROUP BY query ) GROUP BY query ) SELECT query, clicks, impressions, ')
  const flags = aggregation(claims, selected, grouped, google, pages, weight)
  const [position, source, order] = match(/^CASE WHEN (.+?) END AS position, days, CASE WHEN (.+?) END AS source, COUNT\(\*\) OVER \(\) AS total_matching FROM per_query ORDER BY (.+) LIMIT \? OFFSET \?$/, report)
  result(claims, flags, position, source, order)
  return claims
}
