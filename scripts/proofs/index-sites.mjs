// Each independent declaration assigns a source column to a particular
// destination in a particular owner. Keep the projection proof local: a map
// keeps the last row at each key. Callers that need a sum or a tie-break
// must establish uniqueness or aggregation before creating it.
import assert from 'node:assert/strict'
import * as ts from 'typescript/ast'
import { declarations, name } from './syntax.mjs'
import { destination, ownerOf, parameters, populationPath } from './sum-sites.mjs'
import { indexes } from './index-contracts.mjs'
import { proofSources } from './sources.mjs'

function field(expr, item) {
  assert.ok(ts.isPropertyAccessExpression(expr) && !expr.questionDotToken)
  assert.equal(name(expr.expression), item)
  return name(expr.name)
}

function unwrap(node) {
  while (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) node = node.expression
  return node
}

function binding(node) {
  let suffix = ''
  if (ts.isPropertyAccessExpression(node.parent) && !node.parent.questionDotToken && node.parent.name.text === 'size') {
    suffix = ':size'
    node = node.parent
  } else if (ts.isSpreadElement(node.parent) && ts.isArrayLiteralExpression(node.parent.parent)
    && node.parent.parent.elements.length === 1) {
    suffix = ':list'
    node = node.parent.parent
  }
  // A later spread or computed field can overwrite an object entry.
  // An unbindable target cannot satisfy any registered obligation below.
  for (let p = node.parent; ts.isPropertyAssignment(p); p = p.parent.parent) {
    const fields = p.parent.properties
    const later = fields.slice(fields.indexOf(p) + 1)
    if (later.some(f => !f.name || ts.isComputedPropertyName(f.name) || f.name.text === p.name.text)) return
  }
  const target = destination(node)
  if (target) return target + suffix
}

function project(tree, node) {
  const constructor = name(node.expression)
  assert.ok(!declarations(tree).has(constructor))
  assert.equal(node.arguments?.length, 1)
  const [call] = node.arguments
  assert.ok(ts.isCallExpression(call) && !call.questionDotToken)
  const access = call.expression
  assert.ok(ts.isPropertyAccessExpression(access) && !access.questionDotToken && name(access.name) === 'map')
  assert.equal(call.arguments.length, 1)
  const [callback] = call.arguments
  const [item] = parameters(callback, 1).map(name)
  const body = unwrap(callback.body)
  const source = populationPath(access.expression)
  const start = callback.getStart(tree)
  if (constructor === 'Set') return { start, source, key: field(body, item) }
  assert.equal(constructor, 'Map')
  assert.ok(ts.isArrayLiteralExpression(body) && body.elements.length === 2)
  const [key, value] = body.elements
  const projected = ts.isIdentifier(value) && name(value) === item ? '*' : field(value, item)
  return { start, source, key: field(key, item), value: projected }
}

function candidates(tree, owners) {
  const nodes = new Map()
  function visit(node) {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && ['Set', 'Map'].includes(node.expression.text)) {
      const owner = ownerOf(node)
      if (owners.has(owner)) {
        const target = binding(node)
        if (target) {
          const id = owner + '#' + target
          nodes.set(id, [...(nodes.get(id) ?? []), node])
        }
      }
    }
    node.forEachChild(visit)
  }
  visit(tree)
  return nodes
}

export function indexSites() {
  const sites = []
  const files = Object.entries(indexes).map(([file, rules]) => ({ file, rules }))
  for (const { tree, rule: { file, rules } } of proofSources(files)) {
    const nodes = candidates(tree, new Set(rules.map(([owner]) => owner)))
    for (const [owner, target, source, key, value] of rules) {
      const id = owner + '#' + target
      const choices = nodes.get(id)
      assert.equal(choices?.length, 1, 'Missing or ambiguous index ' + file + '#' + id)
      nodes.delete(id)
      const actual = project(tree, choices[0])
      assert.deepEqual([actual.source, actual.key, actual.value], [source, key, value], file + '#' + id)
      sites.push({ file, owner, target, ...actual })
    }
  }
  return sites
}
