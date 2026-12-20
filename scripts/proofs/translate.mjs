// Extract actual function bodies, including private decisions in large .tsx files.
// A change to an unsupported input, constant or implementation must fail generation.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ts from 'typescript/ast'
import { API } from 'typescript/sync'

function constantValue(value) {
  if (Array.isArray(value)) return '[' + value.map(constantValue).join(', ') + ']'
  if (value instanceof Set) return 'new Set(' + constantValue([...value]) + ')'
  assert.ok(typeof value === 'string' || Number.isSafeInteger(value), 'Unsupported constant')
  return JSON.stringify(value)
}

// A rule may supply the value of an exported constant or schema. Require
// identity with the binding in the production module. Do not silently keep
// proving a stale value when an import is renamed, replaced or shadowed.
async function confirmBinding(tree, file, key, expected) {
  const source = pathToFileURL(resolve(file))
  const imports = tree.statements.filter(ts.isImportDeclaration)
    .flatMap(statement => [...(statement.importClause?.namedBindings?.elements ?? [])]
      .filter(item => item.name.text === key)
      .map(item => ({ statement, item })))
  const locals = tree.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .filter(item => item.name.text === key)
  assert.equal(imports.length + locals.length, 1, file + '#' + key)
  let url = source
  let original = key
  if (imports.length) {
    const [{ statement, item }] = imports
    assert.ok(!statement.importClause.isTypeOnly && !item.isTypeOnly, key)
    const specifier = statement.moduleSpecifier.text
    assert.ok(specifier.startsWith('.') || specifier === '@canonry/canonry-contracts', specifier)
    url = specifier.startsWith('.') ? new URL(specifier, source) : pathToFileURL(createRequire(source).resolve(specifier))
    original = item.propertyName?.text ?? key
  } else {
    assert.ok(locals[0].parent.flags & ts.NodeFlags.Const, key)
  }
  const exports = await import(url.href)
  assert.ok(Object.hasOwn(exports, original) && Object.is(exports[original], expected), 'Stale binding ' + file + '#' + key)
}

// Bind only whole AST nodes. Never change a partial identifier, string or comment.
function bind(body, tree, bindings, used) {
  const edits = []
  const values = new Map(Object.entries(bindings))
  function visit(node) {
    if (ts.isIdentifier(node) && values.has(node.text)) {
      assert.ok(node.parent.name !== node, 'Shadowed binding ' + node.text)
      used.add(node.text)
      const value = values.get(node.text)
      const parent = node.parent
      if (Array.isArray(value) || value instanceof Set) {
        edits.push([node, value])
      } else if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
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

// Read flat Zod records (or a Pick of their scalar fields) directly from the
// schema named by the local z.infer alias. Widen enum values to all strings.
function schemaFields(tree, type, schemas) {
  const alias = tree.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === type)
  const key = alias?.type.getText(tree).match(/^z\.infer<typeof (\w+)>$/)?.[1]
  assert.ok(key && schemas[key]?.type === 'object', 'Unsupported input ' + type)
  return schemas[key].shape
}

function fieldType(field) {
  if (field.type === 'optional') return fieldType(field.unwrap()) + ' | undefined'
  if (field.type === 'nullable') return fieldType(field.unwrap()) + ' | null'
  if (field.type === 'enum' && field.options.every(value => typeof value === 'string')) return 'string'
  assert.ok(['string', 'number', 'boolean'].includes(field.type), 'Unsupported schema field ' + field.type)
  return field.type
}

async function extract(tree, { file, name, id = name, ensures, output, constants = [], bindings = {}, strings = [], schemas = {}, defaults = {}, derive }) {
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
  assert.ok(!fn.modifiers?.some(m => m.kind === ts.SyntaxKind.AsyncKeyword), 'Async decision ' + id)
  const declarations = []
  const values = { ...bindings }
  for (const key of constants) {
    const matches = tree.statements.filter(node => ts.isVariableStatement(node) && (node.declarationList.flags & ts.NodeFlags.Const))
      .flatMap(statement => [...statement.declarationList.declarations])
      .filter(variable => variable.name.getText(tree) === key)
    assert.equal(matches.length, 1, key)
    const [decl] = matches
    function literal(node) {
      if (node && ts.isArrayLiteralExpression(node)) return node.elements.map(literal)
      assert.ok(node && (ts.isNumericLiteral(node) || ts.isStringLiteral(node)), key)
      return ts.isNumericLiteral(node) ? Number(node.text) : node.text
    }
    values[key] = literal(decl?.initializer)
  }

  const parameters = fn.parameters.map(param => {
    assert.ok(ts.isIdentifier(param.name) && param.type && !param.dotDotDotToken, name)
    const field = param.name.text
    assert.notEqual(field, 'outcome', name)
    assert.ok(!Object.hasOwn(values, field), 'Shadowed parameter ' + field)
    // Prove the resolved argument for every value. Check the initializer's
    // identity here and exercise omitted JS arguments at the public caller.
    assert.equal(param.initializer?.getText(tree), defaults[field], name)
    function recordType(node) {
      let source = node.getText(tree)
      function widen(child) {
        if (ts.isTypeReferenceNode(child)) {
          const offset = node.getStart(tree)
          source = source.slice(0, child.getStart(tree) - offset) + inputType(child) + source.slice(child.end - offset)
        } else {
          const children = []
          child.forEachChild(item => { children.push(item) })
          children.reverse().forEach(widen)
        }
      }
      widen(node)
      return source
    }
    function inputType(node) {
      const type = node.getText(tree)
      const label = id + 'Input' + param.name.text
      if (ts.isTypeLiteralNode(node)) {
        declarations.push(`interface ${label} ${recordType(node)}`)
        return label
      }
      if (strings.includes(type) || (ts.isUnionTypeNode(node) && node.types.every(t => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal)))) return 'string'
      if (ts.isUnionTypeNode(node)) return node.types.map(inputType).join(' | ')
      if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword && ts.isArrayTypeNode(node.type)) return inputType(node.type)
      if (ts.isArrayTypeNode(node) && strings.includes(node.elementType.getText(tree))) return 'string[]'
      if (!ts.isTypeReferenceNode(node) || type === 'ReadonlyMap<string, number>') return type
      const iface = tree.statements.find(item => ts.isInterfaceDeclaration(item) && item.name.text === type)
      if (iface) {
        declarations.push(recordType(iface))
        return type
      }
      const pick = node.typeName.getText(tree) === 'Pick' && node.typeArguments?.length === 2
      const shape = schemaFields(tree, pick ? node.typeArguments[0].getText(tree) : type, schemas)
      const fields = pick ? node.typeArguments[1].getText(tree).split(' | ').map(key => {
        assert.match(key, /^'\w+'$/)
        return key.slice(1, -1)
      }) : Object.keys(shape)
      const parts = fields.map(key => '  ' + key + ': ' + fieldType(shape[key]))
      declarations.push(['interface ' + label + ' {', ...parts, '}'].join('\n'))
      return label
    }
    return field + ': ' + inputType(param.type) + (param.questionToken ? ' | undefined' : '')
  })
  // Primitive returns pass through. Widen string aliases and require a complete
  // output specification, including the fallback. TypeScript checks the callers.
  const type = fn.type.getText(tree)
  const result = output ?? (['number', 'boolean'].includes(type) ? type : 'string')
  if (output && /^[A-Z]/.test(output)) {
    assert.equal(type, output, id)
    declarations.push(outputInterface(tree, output, strings))
  }
  const used = new Set()
  const body = bind(fn.body, tree, values, used)
  for (const key of used) {
    if (Object.hasOwn(bindings, key)) await confirmBinding(tree, file, key, bindings[key])
  }
  for (const [key, schema] of Object.entries(schemas)) await confirmBinding(tree, file, key, schema)
  assert.ok(!body.includes('//@') && !declarations.join('').includes('//@'), id)
  return [...new Set(declarations), `function ${id}(${parameters.join(', ')}): ${result} {`, '  //@ verify', ...specs, body.slice(1)].join('\n')
}

export async function translate(rules) {
  const api = new API()
  try {
    const program = []
    for (const rule of rules) {
      const lease = api.createSourceFileFromFile(resolve(rule.file))
      try {
        program.push(await extract(lease.sourceFile, rule))
      } catch (cause) {
        throw new Error(`Cannot extract ${rule.file}#${rule.name}`, { cause })
      } finally {
        lease.dispose()
      }
    }
    return program.join('\n\n')
  } finally {
    api.close()
  }
}
