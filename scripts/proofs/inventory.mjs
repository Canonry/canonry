// Count every executable JS/TS body in product sources, including callbacks,
// generated code and methods. A registered decision is not a proof of its
// callers. Database and transport fragments are deliberately counted separately.
import { integerParamRules } from './integer-params.mjs'
import { cliNumberRules } from './cli-numbers.mjs'
import { amplitudeRules } from './amplitude.mjs'
import { landscapeRules } from './landscape.mjs'
import { planIdentitySites } from './plan-identity.mjs'
import { overviewPageSites } from './overview-pages.mjs'
import { trafficRollupSites } from './traffic-rollup.mjs'
import { cliRegistration } from '../../packages/canonry/test/helpers/cli-registration.ts'
import { cliMatchSites } from './cli-match.mjs'
import { routeParamSites } from './route-params.mjs'
import { unicodeSites } from './alias-unicode.mjs'
import { webKeySites } from './web-keys.mjs'
import { aliasSites } from './alias-conflict.mjs'
import { autoAliasSites } from './auto-alias.mjs'
import { gaGroupingSites } from './ga-grouping.mjs'
import { socialSites } from './social-identity.mjs'
import { repairSites } from './landing-repair.mjs'
import { ownershipModel } from './url-ownership.mjs'
import { queryModel } from './url-query.mjs'
import assert from 'node:assert/strict'
import { globSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import * as ts from 'typescript/ast'
import { API } from 'typescript/sync'
import { visibilityRules } from './aggregation.mjs'
import { cacheBindings } from './sdk-cache.mjs'
import { attributionRules } from './attribution.mjs'
import { modelEvidenceRules } from './model-evidence.mjs'
import { mismatchRules } from './model-mismatch.mjs'
import { errorSites } from './error-contract.mjs'
import { responseSites } from './error-response.mjs'
import { exitModel } from './cli-exits.mjs'
import { verifyClient } from './client.mjs'
import { extraContractRules } from './contracts-extra.mjs'
import { webErrorSites } from './web-errors.mjs'
import { webExtraRules } from './web-extra.mjs'
import { contentRules } from './content.mjs'
import { countSites } from './count-sites.mjs'
import { dashboardModeRules } from './dashboard-mode.mjs'
import { dictionaryRules } from './dictionary.mjs'
import { dispatchRules } from './dispatch.mjs'
import { scalarClaims } from './ecmascript.mjs'
import { healthRules } from './health.mjs'
import { lexicalSites } from './lexical.mjs'
import { resultSites } from './mcp-results.mjs'
import { verifyMcp } from './mcp.mjs'
import { mentionRules } from './mention.mjs'
import { movementRules } from './movement.mjs'
import { numberRules } from './numbers.mjs'
import { orderRules } from './order.mjs'
import { providerTotalsRules } from './provider-totals.mjs'
import { rivalRules } from './rivals.mjs'
import { rules } from './rules.mjs'
import { slotRules } from './slots.mjs'
import { rawStorage } from './stream-size.mjs'
import { webBindings } from './web-client.mjs'
import { transactionSites } from './transactions.mjs'
import { indexSites } from './index-sites.mjs'
import { sumSites } from './sum-sites.mjs'
import { transitionRules } from './transitions.mjs'
import { schemaProof } from './relations.mjs'
import { phpBodies } from './php.mjs'
import { wordpressWindowRules } from './wordpress-window.mjs'
import { wordpressClaims } from './wordpress.mjs'
import { translate } from './translate.mjs'

process.env.GOMAXPROCS ??= '2'
const registered = new Map()
function register(list, model) {
  for (const { file, name, derive } of list) {
    if (derive) continue
    const key = file + '#' + name
    registered.set(key, [...(registered.get(key) ?? []), model])
  }
}
register(rules, 'dafny')
const numeric = scalarClaims(await translate(rules), rules)
for (const { rule, model } of numeric) register([rule], model)
register(contentRules, 'content')
register(extraContractRules, 'coverage-rate')
register(webExtraRules, 'web-scope')
register(wordpressWindowRules, 'wordpress-window')
register(healthRules, 'history')
register(landscapeRules, 'landscape')
register(amplitudeRules, 'amplitude')
register([{ file: 'packages/contracts/src/compact-page.ts', name: 'fitCompactPage' }], 'portfolio-sizing')
register(cliNumberRules, 'cli-numbers')
register(integerParamRules, 'integer-params')
register(visibilityRules, 'history')
register(mentionRules, 'history')
register(movementRules, 'history')
register(providerTotalsRules, 'history')
register(rivalRules, 'history')
register(slotRules, 'slots')
register(dictionaryRules, 'dictionary')
register(dispatchRules, 'dispatch')
register(attributionRules, 'attribution')
register(modelEvidenceRules, 'model-evidence')
register(mismatchRules, 'model-mismatch')
register([rawStorage], 'stream-bytes')
register(transitionRules, 'history')
register(numberRules, 'binary64')
register(orderRules, 'order')
register(dashboardModeRules, 'dashboard')
register([{ file: 'packages/intelligence/src/provider-trends.ts', name: 'providerKey' }], 'model-key')
register([{ file: 'apps/web/src/contexts/account-context.tsx', name: 'accountStateForApiKey' }], 'jsx')
register([
  { file: 'apps/web/src/build-dashboard.ts', name: 'computeStreak' },
  { file: 'apps/web/src/build-dashboard.ts', name: 'computeVisibilityStreak' },
  { file: 'packages/contracts/src/models.ts', name: 'changedModels' },
  { file: 'packages/contracts/src/query-counts.ts', name: 'summarizeObservedQueryCounts' },
  { file: 'packages/contracts/src/query-counts.ts', name: 'summarizeObservedQueryCountsByClass' },
  { file: 'packages/intelligence/src/run-history.ts', name: 'buildRunHistory' },
  { file: 'packages/intelligence/src/persistent-gaps.ts', name: 'detectPersistentGaps' },
], 'history')

// Bind the extracted methods and anonymous handlers to the exact nodes in
// this checkout. An unrelated callback on the same line must stay unmarked.
const { clients, operations, callbacks } = verifyClient()
const bindings = new Map()
for (const [model, sites] of [
  ['plan-identity', planIdentitySites()], ['overview-pages', overviewPageSites()], ['traffic-rollup', trafficRollupSites()],
  ['cli-usage', cliRegistration().sites], ['cli-match', cliMatchSites()],
  ['route-params', routeParamSites()], ['web-keys', webKeySites()], ['alias-unicode', unicodeSites()],
  ['alias-conflict', aliasSites()], ['auto-alias', autoAliasSites()],
  ['ga-grouping', gaGroupingSites()], ['social-identity', socialSites()],
  ['landing-repair', repairSites()],
  ['url-query', queryModel().sites], ['url-ownership', ownershipModel().sites],
  ['sdk-cache', cacheBindings(operations)], ['schema', schemaProof().sites], ['client-inputs', callbacks],
  ['web-request', webBindings(operations)], ['transaction', transactionSites()],
  ['error-contract', errorSites()], ['http-error', responseSites()], ['cli-exit', exitModel().sites],
  ['mcp-result', resultSites()], ['web-error', webErrorSites()],
]) {
  for (const { file, start } of sites) {
    const key = file + '#' + start
    const models = bindings.get(key) ?? []
    assert.ok(!models.includes(model), 'Duplicate binding ' + model + ' ' + key)
    bindings.set(key, [...models, model])
  }
}
const comparisons = new Map(lexicalSites().map(({ file, start, keys }) => [file + '#' + start, keys]))
const folds = new Map()
for (const [model, sites] of [['sum', sumSites()], ['count', countSites()], ['index', indexSites()]]) {
  for (const { file, start, ...fields } of sites) {
    const key = file + '#' + start
    assert.ok(!folds.has(key), 'Duplicate fold in ' + file)
    folds.set(key, { model, ...fields })
  }
}
const handlers = new Map(Array.from(verifyMcp(clients), ([tool, { file, start }]) => [file + '#' + start, tool]))
function describe(tree, file) {
  const bodies = []
  function visit(node) {
    if (ts.isFunctionLikeDeclaration(node) && node.body) {
      const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1
      const declaration = ts.isFunctionDeclaration(node) && node.parent === tree
      const key = file + '#' + node.name?.text
      const models = declaration ? registered.get(key) ?? [] : []
      if (models.length) registered.delete(key)
      const handlerKey = file + '#' + node.getStart(tree)
      const binding = bindings.get(handlerKey)
      if (bindings.delete(handlerKey)) models.push(...binding)
      const tool = handlers.get(handlerKey)
      const ordering = comparisons.get(handlerKey)
      const fold = folds.get(handlerKey)
      if (fold) {
        folds.delete(handlerKey)
        models.push(fold.model)
      }
      if (ordering) {
        comparisons.delete(handlerKey)
        models.push('lexical-order')
      }
      const name = tool ?? node.name?.getText(tree) ?? (ts.isVariableDeclaration(node.parent) ? node.parent.name.getText(tree) : null)
      if (tool) {
        assert.ok(ts.isArrowFunction(node))
        handlers.delete(handlerKey)
        models.push('mcp-path')
      } else if (file === 'packages/canonry/src/client.ts' && ts.isMethodDeclaration(node)
        && node.parent.name?.text === 'ApiClient' && clients.get(name)?.line === line) {
        clients.delete(name)
        models.push('client-path')
      } else if (file === 'packages/api-client-generated/src/generated/sdk.gen.ts' && ts.isArrowFunction(node)
        && ts.isVariableDeclaration(node.parent) && node.parent.initializer === node && operations.delete(name)) {
        models.push('sdk-request')
      }
      bodies.push({ line, name, kind: ts.SyntaxKind[node.kind], models, ...(ordering ? { ordering } : {}), ...(fold ? { fold } : {}) })
    }
    node.forEachChild(visit)
  }
  visit(tree)
  return { file, bodies }
}

wordpressClaims()
const api = new API()
const files = []
const paths = globSync('{apps,packages}/*/{src,plugin,bin}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs,php}').sort()
try {
  for (const path of paths) {
    const file = path.split(sep).join('/')
    if (file.endsWith('.php')) {
      const php = phpBodies(file).map(({ line, name, kind, models }) => ({ line, name, kind, models }))
      files.push({ file, php })
      continue
    }
    const lease = api.createSourceFileFromFile(resolve(path))
    try {
      files.push(describe(lease.sourceFile, file))
    } finally {
      lease.dispose()
    }
  }
} finally {
  api.close()
}
assert.deepEqual([...registered.keys()], [], 'Missing registered function bodies')
assert.equal(clients.size + handlers.size + operations.size, 0, 'Missing registered dispatch bodies')
assert.equal(bindings.size, 0, 'Missing client or database bindings')
assert.equal(comparisons.size, 0, 'Missing registered sort callbacks')
assert.equal(folds.size, 0, 'Missing registered array folds')
const bodies = files.flatMap(file => file.bodies ?? [])
const php = files.flatMap(file => file.php ?? [])
const summary = {
  files: files.length,
  php: {
    files: files.filter(file => file.php).length,
    bodies: php.length,
    registered: php.filter(body => body.models.length).length,
    unregistered: php.filter(body => !body.models.length).length,
  },
  bodies: bodies.length,
  registered: bodies.filter(body => body.models.length).length,
  unregistered: bodies.filter(body => !body.models.length).length,
  derivedRules: rules.filter(rule => rule.derive).length,
  numericDomains: Object.fromEntries([...Map.groupBy(numeric, c => c.model)].map(([model, rows]) => [model, rows.length])),
}
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ summary, files }))
} else {
  console.log(summary)
  const groups = Map.groupBy(files, row => row.file.split('/').slice(0, 2).join('/'))
  console.table([...groups].map(([workspace, group]) => {
    const items = group.flatMap(file => file.bodies ?? [])
    const registered = items.filter(body => body.models.length).length
    const php = group.flatMap(file => file.php ?? [])
    return {
      workspace, files: group.length, registered, unregistered: items.length - registered,
      phpRegistered: php.filter(body => body.models.length).length,
      phpUnregistered: php.filter(body => !body.models.length).length,
    }
  }))
}
