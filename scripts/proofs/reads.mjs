import assert from 'node:assert/strict'
import { runs, siteAuditSnapshots, siteCrawlSnapshots, backlinkDomains } from '../../packages/db/src/schema.ts'
import { backlinkCrawlerExclusionClause } from '../../packages/api-routes/src/backlinks-filter.ts'
import { notProbeRun } from '../../packages/api-routes/src/helpers.ts'
import { notScopedRun } from '../../packages/api-routes/src/run-scope.ts'
import { surfaceableSiteAuditFilters, visibleCrawlFilters } from '../../packages/api-routes/src/technical-aeo.ts'
import { conjunction } from './query.mjs'

function literal(value) {
  assert.match(value, /^[a-z.-]+$/)
  return '"' + value + '"'
}

function runFilters(predicate, table) {
  return conjunction(predicate, (term, values) => {
    if (term === '"runs"."trigger" <> ?') return `(distinct trigger ${literal(values[0])})`
    if (term === '"runs"."queries" is null') return 'queriesNull'
    if (term === '"runs"."measurement_scope" is null') return 'scopeNull'
    if (!table) return
    if (term === '"runs"."kind" = ?') return `(= kind ${literal(values[0])})`
    if (term === '"runs"."status" in (' + values.map(() => '?').join(', ') + ')') {
      return '(or ' + values.map(s => `(= state ${literal(s)})`).join(' ') + ')'
    }
    if (term === '"runs"."project_id" = ?' || term === `"${table}"."project_id" = ?`) {
      assert.deepEqual(values, ['@project'])
      return term.startsWith('"runs"') ? '(= run project)' : '(= snapshot project)'
    }
  })
}

function audit(name, table, query) {
  return {
    name, variables: { run: 'String', snapshot: 'String', project: 'String', kind: 'String', state: 'String', trigger: 'String' },
    actual: runFilters(query('@project'), table),
    expected: '(and (= project snapshot) (= snapshot run) (not (= trigger "probe")) (= kind "site-audit") (or (= state "partial") (= state "completed")))',
  }
}

// SQLite LIKE (ASCII case-insensitive by default) and NOCASE equality both
// operate on the same ASCII-folded host. A suffix needs a real dot boundary.
function backlinks() {
  const excluded = [
    'google.com', 'googleusercontent.com', 'translate.goog', 'bing.com', 'yandex.com',
    'yandex.ru', 'baidu.com', 'duckduckgo.com', 'archive.org',
  ]
  const actual = conjunction(backlinkCrawlerExclusionClause(), (term, [value]) => {
    if (term === '"backlink_domains"."linking_domain" COLLATE NOCASE <> ?') return `(distinct host ${literal(value)})`
    if (term === '"backlink_domains"."linking_domain" not like ?') {
      assert.ok(value.startsWith('%'))
      return `(not (str.suffixof ${literal(value.slice(1))} host))`
    }
  })
  const patterns = excluded.map(host => `(or (= host "${host}") (str.suffixof ".${host}" host))`)
  return { name: 'editorial backlinks', variables: { host: 'String' }, actual, expected: '(not (or ' + patterns.join(' ') + '))' }
}

export function readClaims() {
  const text = [runs.trigger, runs.projectId, runs.kind, runs.status,
    siteAuditSnapshots.projectId, siteCrawlSnapshots.projectId, backlinkDomains.linkingDomain]
  assert.ok(text.every(column => column.notNull && column.dataType === 'string'))
  return [
    {
      name: 'exclude probes', variables: { trigger: 'String' },
      actual: runFilters(notProbeRun()), expected: '(not (= trigger "probe"))',
    }, {
      name: 'whole sweeps', variables: { scopeNull: 'Bool', queriesNull: 'Bool' },
      actual: runFilters(notScopedRun()), expected: '(not (or (not queriesNull) (not scopeNull)))',
    },
    audit('surfaceable audit', 'site_audit_snapshots', surfaceableSiteAuditFilters),
    audit('visible crawl', 'site_crawl_snapshots', visibleCrawlFilters),
    backlinks(),
  ]
}
