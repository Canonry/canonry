// The invalidation oracle uses HTTP path segments, independent of the
// generated operation ids and their overlapping camel-case prefixes.
// Exercise the actual dashboard predicates at the TanStack boundary.
// The finite check covers the GET catalog and the project/profile states
// below. Subscription, cache hashing and refetch timing remain runtime tests.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import * as keys from '../../packages/api-client-generated/src/react-query.ts'
import {
  PROJECT_QUERY_DOMAINS, invalidateProjectQueryDomain, invalidateQueryTrackingPublication,
} from '../../apps/web/src/queries/query-invalidation.ts'
import { document } from './document.mjs'
import { proofSources } from './sources.mjs'
import { name } from './syntax.mjs'

const web = 'apps/web/src/'
const invalidation = web + 'queries/query-invalidation.ts'
const domains = {
  project: '', google: 'google', gsc: 'google/gsc', bing: 'bing', ga: 'ga',
  gbp: 'gbp', ads: 'ads', googleAds: 'google-ads', gtm: 'gtm',
  conversionTracking: 'conversion-tracking', traffic: 'traffic', discovery: 'discover',
  researchRuns: 'research/runs', visibilityReport: 'visibility-report',
  queryTracking: 'query-tracking', technicalAeo: 'agent-readiness', seo: 'seo',
  trends: 'trends', sitemaps: 'sitemaps', runs: 'runs', runAdmission: 'run-admission',
  runPreview: 'run-preview',
}

function predicate(action, ...args) {
  // Capture exactly one invocation and require the caller to receive its result.
  const result = Promise.resolve()
  let match
  const returned = action({ invalidateQueries(filters) {
    assert.equal(match, undefined)
    assert.deepEqual(Object.keys(filters), ['predicate'])
    match = filters.predicate
    return result
  } }, ...args)
  assert.equal(returned, result)
  assert.equal(typeof match, 'function')
  return match
}

function verifyInvalidations() {
  const projectName = 'alpha / east'
  const profileId = 'profile'
  const reads = []
  const project = '/api/v1/projects/{name}'
  for (const [url, { get }] of Object.entries(document.paths)) {
    if (!get || get.responses[200]?.content?.['text/event-stream']) continue
    const resource = url === project ? '' : url.startsWith(project + '/') ? url.slice(project.length + 1) : undefined
    const key = keys[get.operationId + 'QueryKey']
    assert.equal(typeof key, 'function', url)
    for (const owner of [projectName, 'other', undefined]) {
      for (const profile of [profileId, 'other', undefined]) {
        const queryKey = key({
          baseUrl: '/canonry', path: owner === undefined ? undefined : { name: owner },
          query: profile === undefined ? undefined : { profileId: profile },
        })
        reads.push({ url, resource, owner, profile, queryKey })
      }
    }
  }
  const check = (label, match, expected) => {
    let hits = 0
    for (const read of reads) {
      const yes = expected(read)
      if (yes) hits++
      if (match({ queryKey: read.queryKey }) !== yes) {
        assert.fail(label + ' should ' + (yes ? 'include ' : 'exclude ') + read.url + ' ' + JSON.stringify(read.queryKey))
      }
    }
    assert.ok(hits > 0, label)
    for (const queryKey of [[], ['projects', projectName], ['sentiment', projectName]]) {
      assert.equal(match({ queryKey }), false, label)
    }
  }
  assert.deepEqual(new Set(Object.keys(PROJECT_QUERY_DOMAINS)), new Set(Object.keys(domains)))
  for (const [domain, root] of Object.entries(domains)) {
    for (const scope of [undefined, { projectName }, { projectName, profileId }]) {
      check(domain, predicate(invalidateProjectQueryDomain, domain, scope), ({ resource, owner, profile }) =>
        (resource === root || (root !== '' && resource?.startsWith(root + '/') === true))
        && (!scope || (owner === projectName && (!scope.profileId || profile === profileId))))
    }
  }
  check('publication', predicate(invalidateQueryTrackingPublication, projectName), ({ resource, owner }) =>
    owner === projectName && (['', 'queries', 'query-tracking', 'visibility-report'].includes(resource)
      || resource?.startsWith('measurement-') === true))
}

// Bind the two checked actions and only the actual predicates supplied to
// invalidateQueries. Other callbacks in the same file are separate decisions.
function invalidationSites() {
  const sites = []
  const pending = new Set([invalidateProjectQueryDomain.name, invalidateQueryTrackingPublication.name])
  for (const { tree } of proofSources([{ file: invalidation }])) {
    for (const fn of tree.statements) {
      if (!ts.isFunctionDeclaration(fn) || !pending.delete(fn.name?.text)) continue
      const result = fn.body.statements.at(-1)
      assert.ok(ts.isReturnStatement(result) && ts.isCallExpression(result.expression))
      const invoke = result.expression
      assert.ok(ts.isPropertyAccessExpression(invoke.expression) && name(invoke.expression.name) === 'invalidateQueries')
      const [options] = invoke.arguments
      assert.ok(ts.isObjectLiteralExpression(options) && options.properties.length === 1)
      const [field] = options.properties
      assert.ok(ts.isPropertyAssignment(field) && name(field.name) === 'predicate' && ts.isArrowFunction(field.initializer))
      for (const node of [fn, field.initializer]) sites.push({ file: invalidation, start: node.getStart(tree) })
    }
  }
  assert.equal(pending.size, 0)
  return sites
}

export function webKeySites() {
  verifyInvalidations()
  return invalidationSites()
}
