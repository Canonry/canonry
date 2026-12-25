// Check the comparison at each call site, including inline predicates in
// callbacks. Parsing, normalization and selection of the operands precede
// these decisions. Do not attribute a callback's property to its caller.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'
import { binary, declaration, declarations, imported, name } from './syntax.mjs'

const urls = 'contracts/src/url-normalize'
const rules = [
  [urls, 'hostMatchesDomain', 'candidateHost', 'domainHost'],
  [urls, 'isSitemapOwnedByProperty', 'sitemap.hostname', 'domain'],
  [urls, 'findOwnedUrlPrefix', 'key', 'normalized', 'page'],
  ['contracts/src/measurement-plan', 'ownedBy', 'host', 'root'],
  ['contracts/src/measurement-plan', 'hasPathPrefix', 'actual', 'expected', 'root'],
  ['contracts/src/competitor-auto-aliases', 'createAutoAliasAccumulator', 'host', 'domainHost'],
  ['contracts/src/cited-social', 'socialPlatformOfHost', 'host', 'domain'],
  ['contracts/src/journeys', 'SEARCH_ENGINES', 'h', "'startpage.com'"],
  ['contracts/src/journeys', 'SEARCH_ENGINES', 'h', "'qwant.com'"],
  ['contracts/src/journeys', 'socialName', 'host', 'h'],
  ['api-routes/src/measurement-discovery', 'isOwnedHost', 'host', 'ownedHost'],
  ['api-routes/src/measurement-draft-compile', 'isOwnedHost', 'host', 'owned'],
  ['api-routes/src/measurement-report', 'ownedBy', 'host', 'root'],
  ['api-routes/src/measurement-report', 'routeClaim', 'sourcePath', 'matcherPath', 'root'],
  ['api-routes/src/ga-measurement-analysis', 'matchesPathPrefix', 'pathname', 'prefix', 'page'],
  ['api-routes/src/traffic-pages', 'pageWithin', 'key', 'page', 'page'],
  ['api-routes/src/notifications/destinations', 'hostIs', 'host', 'domain'],
  ['integration-traffic/src/journey', 'onDomain', 'host', 'domain'],
  ['integration-dataforseo/src/normalize', 'hostBelongsTo', 'host', 'value', 'seo'],
  ['canonry/src/demo/aero-preview', 'loadFacts', 'domain', 'competitor.domain'],
].map(([file, owner, key, scope, kind = 'host']) => ({ file: 'packages/' + file + '.ts', owner, key, scope, kind }))

function literal(text) {
  assert.match(text, /^[a-z./:~-]*$/)
  return JSON.stringify(text)
}

function expression(node, vars) {
  const read = n => expression(n, vars)
  if (ts.isParenthesizedExpression(node)) return read(node.expression)
  if (ts.isStringLiteral(node)) return literal(node.text)
  const text = node.getText()
  if (Object.hasOwn(vars, text)) return vars[text]
  if (ts.isTemplateExpression(node)) {
    assert.equal(node.templateSpans.length, 1)
    const [span] = node.templateSpans
    return '(' + literal(node.head.text) + ' + ' + read(span.expression) + ' + ' + literal(span.literal.text) + ')'
  }
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.getText() === '+') return '(' + read(node.left) + ' + ' + read(node.right) + ')'
    return binary(node, read)
  }
  if (ts.isConditionalExpression(node)) return '(if ' + read(node.condition) + ' then ' + read(node.whenTrue) + ' else ' + read(node.whenFalse) + ')'
  if (ts.isCallExpression(node) && !node.questionDotToken && ts.isPropertyAccessExpression(node.expression)
    && !node.expression.questionDotToken && node.arguments.length === 1) {
    const arg = read(node.arguments[0])
    const self = read(node.expression.expression)
    if (name(node.expression.name) === 'startsWith') return '(' + arg + ' <= ' + self + ')'
    if (name(node.expression.name) === 'endsWith') return 'EndsInPart(' + self + ', ' + arg + ')'
  }
  assert.fail('Unsupported URL predicate ' + text)
}

// An otherwise-correct comparison inside a broader disjunction would
// prove too little. Require the complete returned predicate or mode arm.
function requireDecision(node, owner) {
  const guard = {
    findOwnedUrlPrefix: "normalized.includes('/')",
    isSitemapOwnedByProperty: 'domain !== null',
    createAutoAliasAccumulator: 'domainHost !== null',
  }[owner]
  if (guard) {
    assert.ok(ts.isParenthesizedExpression(node.parent))
    const conjunction = node.parent.parent
    assert.ok(ts.isBinaryExpression(conjunction) && conjunction.operatorToken.getText() === '&&'
      && conjunction.right === node.parent && conjunction.left.getText() === guard)
    node = conjunction
  }
  if (owner === 'routeClaim') {
    const branch = node.parent
    assert.ok(ts.isConditionalExpression(branch) && branch.whenFalse === node)
    assert.equal(branch.condition.getText(), "url.mode === 'exact'")
    assert.equal(branch.whenTrue.getText(), 'sourcePath === matcherPath')
    assert.ok(ts.isVariableDeclaration(branch.parent) && name(branch.parent.name) === 'matches')
    return
  }
  if (ts.isArrowFunction(node.parent)) {
    assert.ok(node.parent.body === node)
    return
  }
  assert.ok(ts.isReturnStatement(node.parent) && node.parent.expression === node, owner)
  const block = node.parent.parent
  assert.ok(ts.isBlock(block) && block.statements.at(-1) === node.parent, owner)
}

function comparison(tree, rule) {
  const { key, scope, owner, kind } = rule
  assert.equal(declarations(tree).get(owner), 1, owner)
  const top = tree.statements.find(stmt => (ts.isFunctionDeclaration(stmt) && stmt.name.text === owner)
    || (ts.isVariableStatement(stmt) && stmt.declarationList.declarations[0].name.text === owner))
  assert.ok(top)
  const matches = []
  function visit(n, site) {
    if (ts.isFunctionLikeDeclaration(n)) site = n
    if (ts.isBinaryExpression(n) && n.left.getText() === key && n.right.getText() === scope
      && ts.isBinaryExpression(n.parent) && n.parent.operatorToken.getText() === '||') {
      const predicate = kind === 'root' ? n.parent.parent : n.parent
      assert.ok(ts.isBinaryExpression(predicate) && predicate.operatorToken.getText() === '||')
      requireDecision(predicate, owner)
      const vars = { [key]: 'k', [scope]: 'd' }
      if (kind === 'seo') {
        imported(tree, '@canonry/canonry-contracts', 'SeoTargetKinds')
        vars['target.kind === SeoTargetKinds.domain'] = 'whole'
        vars['target.includeSubdomains'] = 'subdomains'
      }
      const actual = expression(predicate, vars)
      const d = ts.isStringLiteral(n.right) ? literal(n.right.text) : 'd'
      const child = kind === 'root' || kind === 'page' ? 'PathChild(k, d)' : 'LabelSuffix(k, ' + d + ')'
      const guard = kind === 'seo' ? 'whole && subdomains && ' : ''
      const expected = (kind === 'root' ? 'd == "/" || ' : '') + 'k == ' + d + ' || (' + guard + child + ')'
      matches.push({ start: site.getStart(), contract: 'ensures ' + actual + ' <==> (' + expected + ')' })
    }
    n.forEachChild(child => visit(child, site))
  }
  visit(top)
  assert.equal(matches.length, 1, owner + ' / ' + scope)
  return matches[0]
}

// The two sitemap comparisons have distinct operands. Numeric properties
// require a resolved, nonempty project host. A URL property's prefix may
// already end in a slash. URL parsing and origin checks precede this step.
function sitemap(tree) {
  const fn = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name.text === 'isSitemapOwnedByProperty')
  const statements = fn.body.statements
  assert.equal(statements.length, 6)
  const numeric = statements[4]
  assert.ok(ts.isIfStatement(numeric) && !numeric.elseStatement)
  assert.equal(numeric.expression.getText(), String.raw`/^\d+$/.test(propertyId)`)
  const [host, owner] = numeric.thenStatement.statements
  assert.equal(numeric.thenStatement.statements.length, 2)
  const [id, lookup] = declaration(host)
  assert.equal(lookup.getText(), 'hostOf(canonicalDomain)')
  assert.equal(declarations(tree).get('hostOf'), 1)
  assert.ok(ts.isReturnStatement(owner))
  const byHost = expression(owner.expression, {
    ['!!' + id]: '(project.Resolved? && project.host != "")',
    [id]: 'project', 'hostOf(sitemap.hostname)': 'source',
  })

  const properties = statements[5].tryBlock.statements
  assert.equal(properties.length, 5)
  const [prefix, value] = declaration(properties[3])
  const paths = { 'sitemap.pathname': 'k', 'property.pathname': 'd' }
  assert.ok(ts.isReturnStatement(properties[4]))
  const byPath = expression(properties[4].expression, { ...paths, [prefix]: expression(value, paths) })
  return { byHost, byPath }
}

export const ownershipLemmas = ['DomainBoundary', 'PageBoundary', 'OwnershipPredicates', 'SitemapAuthority']
export function ownershipModel() {
  const sites = []
  const contracts = new Set()
  let authority
  for (const { rule, tree } of proofSources(rules)) {
    const { start, contract } = comparison(tree, rule)
    if (rule.owner === 'isSitemapOwnedByProperty') authority = sitemap(tree)
    sites.push({ file: rule.file, start })
    contracts.add(contract)
  }
  const proof = readFileSync(new URL('./url-ownership.dfy', import.meta.url), 'utf8')
    .replace('@CONTRACTS@', [...contracts].join('\n  '))
    .replace('@NUMERIC@', authority.byHost).replace('@PATH@', authority.byPath)
  return { sites, proof }
}
