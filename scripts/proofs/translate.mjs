// Extract actual function bodies, including private decisions in large .tsx files.
// A change to an unsupported input, constant or implementation must fail generation.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import * as ts from 'typescript/ast'
import { API } from 'typescript/sync'

function constantValue(value) {
  assert.ok(typeof value === 'string' || Number.isSafeInteger(value), 'Unsupported constant')
  return JSON.stringify(value)
}

// Bind only whole AST nodes. Never change a partial identifier, string or comment.
function bind(body, tree, bindings) {
  const edits = []
  const values = new Map(Object.entries(bindings))
  function visit(node) {
    if (ts.isIdentifier(node) && values.has(node.text)) {
      const value = values.get(node.text)
      const parent = node.parent
      if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
        edits.push([parent, value[parent.name.text]])
      } else if (ts.isElementAccessExpression(parent) && parent.expression === node && ts.isStringLiteral(parent.argumentExpression)) {
        edits.push([parent, value[parent.argumentExpression.text]])
      } else {
        edits.push([node, value])
      }
    } else node.forEachChild(visit)
  }
  visit(body)
  let text = body.getText(tree)
  const offset = body.getStart(tree)
  for (const [node, value] of edits.reverse()) {
    text = text.slice(0, node.getStart(tree) - offset) + constantValue(value) + text.slice(node.end - offset)
  }
  return text
}

function outputInterface(tree, name, strings) {
  const declarations = tree.statements.filter(node => ts.isInterfaceDeclaration(node) && node.name.text === name)
  assert.equal(declarations.length, 1, name)
  const [iface] = declarations
  assert.ok(!iface.typeParameters && !iface.heritageClauses, name)
  const fields = iface.members.map(member => {
    assert.ok(ts.isPropertySignatureDeclaration(member) && ts.isIdentifier(member.name) && member.type && !member.questionToken, name)
    const type = member.type.getText(tree)
    const scalar = strings.includes(type) ? 'string' : type
    assert.ok(['number', 'string', 'boolean'].includes(scalar), 'Unsupported output field ' + type)
    return '  ' + member.name.text + ': ' + scalar
  })
  return ['interface ' + name + ' {', ...fields, '}'].join('\n')
}

function extract(tree, { name, id = name, ensures, output, constants = [], bindings = {}, strings = [], defaults = {}, derive }) {
  assert.ok(ensures.length > 0 && new Set(ensures).size === ensures.length, name)
  const specs = ensures.map(rule => '  //@ ensures ' + rule.replace(/\boutcome\b/g, '\\result'))
  if (derive) {
    const source = derive(tree)
    const [signature, ...body] = source.split('\n')
    assert.ok(signature.startsWith('function ' + id + '(') && signature.endsWith(' {') && !source.includes('//@'), id)
    return [signature, '  //@ verify', ...specs, ...body].join('\n')
  }
  const matches = tree.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  assert.equal(matches.length, 1, name)
  const [fn] = matches
  assert.ok(fn.body && fn.type && !fn.asteriskToken && !fn.typeParameters, name)
  const declarations = []
  const values = { ...bindings }
  for (const key of constants) {
    const decl = tree.statements.filter(node => ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Const))
      .flatMap(statement => [...statement.declarationList.declarations])
      .find(variable => variable.name.getText(tree) === key)
    assert.ok(decl?.initializer && (ts.isNumericLiteral(decl.initializer) || ts.isStringLiteral(decl.initializer)), key)
    values[key] = ts.isNumericLiteral(decl.initializer) ? Number(decl.initializer.text) : decl.initializer.text
  }

  const parameters = fn.parameters.map(param => {
    assert.ok(ts.isIdentifier(param.name) && param.type && !param.dotDotDotToken, name)
    const field = param.name.text
    assert.notEqual(field, 'outcome', name)
    // Prove the resolved argument for every value. Check the initializer's
    // identity here and exercise omitted JS arguments at the public caller.
    assert.equal(param.initializer?.getText(tree), defaults[field], name)
    let type = param.type.getText(tree)
    if (ts.isTypeLiteralNode(param.type)) {
      const label = id + 'Input'
      declarations.push(`interface ${label} ${type}`)
      type = label
    } else if (strings.includes(type) || (ts.isUnionTypeNode(param.type) && param.type.types.every(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)))) {
      type = 'string'
    } else if (ts.isArrayTypeNode(param.type) && strings.includes(param.type.elementType.getText(tree))) {
      type = 'string[]'
    } else if (ts.isUnionTypeNode(param.type)) {
      type = param.type.types.map(t => strings.includes(t.getText(tree)) ? 'string' : t.getText(tree)).join(' | ')
    } else if (ts.isTypeReferenceNode(param.type) && type !== 'ReadonlyMap<string, number>') {
      const iface = tree.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === type)
      assert.ok(iface, 'Unsupported input ' + type)
      declarations.push(iface.getText(tree))
    }
    return field + ': ' + type + (param.questionToken ? ' | undefined' : '')
  })
  // Primitive returns pass through. Widen string aliases and require a complete
  // output specification, including the fallback. TypeScript checks the callers.
  const type = fn.type.getText(tree)
  const result = output ?? (['number', 'boolean'].includes(type) ? type : 'string')
  if (output && /^[A-Z]/.test(output)) {
    assert.equal(type, output, id)
    declarations.push(outputInterface(tree, output, strings))
  }
  const body = bind(fn.body, tree, values)
  assert.ok(!body.includes('//@') && !declarations.join('').includes('//@'), id)
  return [...declarations, `function ${id}(${parameters.join(', ')}): ${result} {`, '  //@ verify', ...specs, body.slice(1)].join('\n')
}

export function translate(rules) {
  const api = new API()
  try {
    return rules.map(rule => {
      const lease = api.createSourceFileFromFile(resolve(rule.file))
      try {
        return extract(lease.sourceFile, rule)
      } catch (cause) {
        throw new Error(`Cannot extract ${rule.file}#${rule.name}`, { cause })
      } finally {
        lease.dispose()
      }
    }).join('\n\n')
  } finally {
    api.close()
  }
}
