// Parse the shipped PHP without executing WordPress. Matching syntax trees
// keeps comments and formatting out of the proof. Holes ($__name) bind the
// real operands, not a reimplementation of their computations.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import Engine from 'php-parser'

const parser = new Engine({ ast: { withPositions: true } })
const parsed = new Map()

export function phpBodies(file) {
  if (parsed.has(file)) return parsed.get(file)
  const bodies = []
  function visit(node, owner) {
    if (!node || typeof node !== 'object') return
    if (node.kind === 'class') owner = node
    if (['method', 'function', 'closure', 'arrowfunc'].includes(node.kind) && node.body) {
      const name = node.name?.name ?? null
      bodies.push({
        file, line: node.loc.start.line, kind: node.kind,
        name: node.kind === 'method' ? owner.name.name + '::' + name : name,
        owner, node, models: [],
      })
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'loc') visit(child, owner)
  }
  visit(parser.parseCode(readFileSync(file, 'utf8'), file))
  parsed.set(file, bodies)
  return bodies
}

export function phpMethod(unit, name, parameters) {
  const file = 'packages/wordpress-traffic-logger-plugin/plugin/includes/class-' + unit + '.php'
  const matches = phpBodies(file).filter(row => row.name === name)
  assert.equal(matches.length, 1, name)
  const method = matches[0]
  const { node, owner } = method
  assert.ok(node.isStatic && !node.byref && !node.isAbstract && !node.attrGroups.length)
  assert.deepEqual(node.arguments.map(arg => arg.name.name), parameters)
  assert.ok(node.arguments.every(arg => !arg.byref && !arg.variadic && !arg.value))
  const constants = new Map()
  for (const declaration of owner.body.filter(n => n.kind === 'classconstant')) {
    for (const { name, value } of declaration.constants) {
      assert.ok(!constants.has(name.name))
      constants.set(name.name, value)
    }
  }
  method.models = ['wordpress']
  return { body: node.body.children, constants }
}

function bind(pattern, actual, holes) {
  if (!pattern || typeof pattern !== 'object') {
    assert.equal(actual, pattern)
    return
  }
  if (pattern.kind === 'variable' && pattern.name.startsWith('__')) {
    assert.ok(actual?.kind)
    const key = pattern.name.slice(2)
    assert.ok(!Object.hasOwn(holes, key), key)
    holes[key] = actual
    return
  }
  const keys = obj => Object.keys(obj).filter(k => !['loc', 'raw', 'parenthesizedExpression'].includes(k))
  assert.deepEqual(keys(actual), keys(pattern), 'Unsupported PHP structure at line ' + actual.loc?.start.line)
  for (const key of keys(pattern)) bind(pattern[key], actual[key], holes)
}

export function matchPhp(nodes, template) {
  const holes = {}
  try {
    bind(parser.parseEval(template).children, nodes, holes)
  } catch (error) {
    throw new Error('Unsupported PHP at line ' + nodes[0]?.loc.start.line + ' for ' + template, { cause: error })
  }
  return holes
}
