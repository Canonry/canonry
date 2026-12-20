// Extract actual function bodies, including private decisions in large .tsx files.
// Every name in a body is resolved from the production file, never from the registry.
// Anything that cannot be resolved or modelled must fail generation.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ts from 'typescript/ast'
import { API } from 'typescript/sync'

const OPTIONS = new Set(['defaults', 'id', 'output', 'strings', 'unique'])
const WORDS = new Set(['outcome', 'true', 'false', 'null', 'undefined'])

/** `rule()` entries name the function with its parameters: callers pass by position, contracts read by name. */
export function parseSignature(signature) {
  const [, name, list] = /^(\w+)\(([\w, ]*)\)$/.exec(signature) ?? []
  assert.ok(name, `Write ${signature} as name(parameter, parameter)`)
  return { name, parameters: list.split(',').map(parameter => parameter.trim()).filter(Boolean) }
}

function checkContract({ parameters, ensures }) {
  assert.ok(Array.isArray(ensures) && ensures.length > 0 && new Set(ensures).size === ensures.length, 'Needs a list of different postconditions')
  for (const postcondition of ensures) {
    const code = postcondition.replace(/"[^"]*"|'[^']*'/g, '""')
    for (const [, word] of code.matchAll(/(?<![.\w])([A-Za-z_]\w*)/g)) {
      assert.ok(WORDS.has(word) || parameters.includes(word), `The contract uses ${word}, which is not a parameter. Write literal cutoffs and labels: ${postcondition}`)
    }
  }
}

/** Collect every top-level name, so a body can only use values found in its own file or imports. */
function topLevelNames(tree) {
  const names = new Map()
  for (const node of tree.statements) {
    if (ts.isVariableStatement(node)) {
      const constant = (node.declarationList.flags & ts.NodeFlags.Const) !== 0
      for (const { name, initializer } of node.declarationList.declarations) {
        if (ts.isIdentifier(name)) names.set(name.text, constant ? { local: name.text, initializer } : {})
        else for (const element of name.elements) if (element.name) names.set(element.name.getText(tree), {})
      }
    } else if (ts.isImportDeclaration(node)) {
      const { importClause, moduleSpecifier } = node
      if (importClause?.name) names.set(importClause.name.text, {})
      const imported = importClause?.namedBindings
      if (!imported) continue
      if (!ts.isNamedImports(imported)) names.set(imported.name.text, {})
      else for (const { name, propertyName } of imported.elements) names.set(name.text, { from: moduleSpecifier.text, imported: (propertyName ?? name).text })
    } else if (node.name && ts.isIdentifier(node.name) && !ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) {
      names.set(node.name.text, {})
    }
  }
  return names
}

async function resolveValue(file, name, source) {
  if (source.initializer && (ts.isNumericLiteral(source.initializer) || ts.isStringLiteral(source.initializer))) {
    return ts.isNumericLiteral(source.initializer) ? Number(source.initializer.text) : source.initializer.text
  }
  assert.ok(source.from || source.local, `${name} is not a constant. Calls to other functions are not supported`)
  const contracts = resolve('packages/contracts/src/index.ts')
  const target = source.local ? resolve(file)
    : source.from === '@canonry/canonry-contracts' ? contracts
      : resolve(dirname(file), source.from).replace(/\.js$/, '.ts')
  // Changes to these files trigger the proofs in prove-changed.mjs. A value from anywhere else would not.
  assert.ok(target === resolve(file) || target.startsWith(dirname(contracts)), `${name} must come from the same file or @canonry/canonry-contracts`)
  const value = (await import(pathToFileURL(target).href))[source.imported ?? source.local]
  assert.ok(value !== undefined && typeof value !== 'function', `${name} is not an exported constant. Calls to other functions are not supported`)
  return value
}

function literal(name, value) {
  assert.ok(typeof value === 'string' || Number.isSafeInteger(value), `${name} is not a string or whole number`)
  return JSON.stringify(value)
}

// Replace only whole AST nodes. Never change a partial identifier, string or comment.
async function bindBody(file, fn, tree) {
  const names = topLevelNames(tree)
  const parameters = new Set(fn.parameters.map(parameter => parameter.name.text))
  const uses = []
  function visit(node) {
    // A cast can hide a null comparison, which JavaScript and the prover answer differently.
    assert.ok(!ts.isAsExpression(node) && !ts.isNonNullExpression(node), `Type casts are not supported: ${node.getText(tree)}`)
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      assert.ok(!names.has(node.name.text) && !parameters.has(node.name.text), `${node.name.text} is declared twice`)
    }
    const { parent } = node
    const isField = ts.isPropertyAccessExpression(parent) && parent.name === node
    if (ts.isIdentifier(node) && !isField && !parameters.has(node.text) && names.has(node.text)) uses.push(node)
    else node.forEachChild(visit)
  }
  fn.body.forEachChild(visit)

  let text = fn.body.getText(tree)
  const offset = fn.body.getStart(tree)
  for (const node of uses.reverse()) {
    const { parent, text: name } = node
    const value = await resolveValue(file, name, names.get(name))
    let target = node
    let bound = value
    if (ts.isPropertyAccessExpression(parent)) [target, bound] = [parent, value[parent.name.text]]
    else if (ts.isElementAccessExpression(parent) && parent.expression === node && ts.isStringLiteral(parent.argumentExpression)) {
      [target, bound] = [parent, value[parent.argumentExpression.text]]
    }
    text = text.slice(0, target.getStart(tree) - offset) + literal(target.getText(tree), bound) + text.slice(target.end - offset)
  }
  return text
}

function parameterType(type, { id, strings, tree, declarations }) {
  const text = type.getText(tree)
  if (strings.includes(text)) return 'string'
  if (ts.isTypeLiteralNode(type)) {
    declarations.push(`interface ${id}Input ${text}`)
    return id + 'Input'
  }
  if (ts.isUnionTypeNode(type)) {
    const members = type.types.map(member => parameterType(member, { id, strings, tree, declarations }))
    return [...new Set(members)].join(' | ')
  }
  if (ts.isLiteralTypeNode(type)) return ts.isStringLiteral(type.literal) ? 'string' : text
  if (ts.isTypeReferenceNode(type)) {
    const found = tree.statements.find(node => ts.isInterfaceDeclaration(node) && node.name.text === text)
    assert.ok(found, `Unsupported parameter type ${text}. If it is a union of strings, list it in \`strings\``)
    declarations.push(found.getText(tree))
  }
  return text
}

async function extract(tree, { file, name, id = name, parameters, ensures, output, strings = [], defaults = {} }) {
  const matches = tree.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  assert.equal(matches.length, 1, `Expected one top-level \`function ${name}\`. Arrow functions and methods are not supported`)
  const [fn] = matches
  assert.ok(fn.body && fn.type && !fn.asteriskToken && !fn.typeParameters, 'Needs an explicit return type and no generics')
  assert.ok(fn.parameters.every(param => ts.isIdentifier(param.name) && param.type && !param.dotDotDotToken), 'Destructured and rest parameters are not supported')
  const actual = fn.parameters.map(param => param.name.text)
  assert.deepEqual(actual, parameters, `The parameters are now (${actual.join(', ')}). Check every caller, then update the entry`)
  assert.ok(!actual.includes('outcome'), 'A parameter cannot be called outcome')

  const declarations = []
  const inputs = fn.parameters.map(param => {
    const field = param.name.text
    // Prove the resolved argument for every value. Check the initializer's
    // identity here and exercise omitted JS arguments at the public caller.
    assert.equal(param.initializer?.getText(tree), defaults[field], `List the default of ${field} in \`defaults\``)
    const type = parameterType(param.type, { id, strings, tree, declarations })
    return field + ': ' + type + (param.questionToken ? ' | undefined' : '')
  })
  // Primitive returns pass through. Widen string aliases and require a complete
  // output specification, including the fallback. TypeScript checks the callers.
  const type = fn.type.getText(tree)
  const result = output ?? (['number', 'boolean'].includes(type) ? type : 'string')
  const body = await bindBody(file, fn, tree)
  assert.ok(!body.includes('//@') && !declarations.join('').includes('//@'), '`//@` comments are not supported')
  const specs = ensures.map(postcondition => '  //@ ensures ' + postcondition.replace(/\boutcome\b/g, '\\result'))
  return [...declarations, `function ${id}(${inputs.join(', ')}): ${result} {`, '  //@ verify', ...specs, body.slice(1)].join('\n')
}

export async function translate(rules) {
  const api = new API()
  const functions = []
  try {
    for (const rule of rules) {
      let lease
      try {
        assert.ok(existsSync(rule.file), 'The file was moved or deleted. Update the entry')
        const unknown = Object.keys(rule).filter(key => !['file', 'name', 'parameters', 'ensures'].includes(key) && !OPTIONS.has(key))
        assert.deepEqual(unknown, [], `Unknown option ${unknown.join(', ')}`)
        checkContract(rule)
        lease = api.createSourceFileFromFile(resolve(rule.file))
        functions.push(await extract(lease.sourceFile, rule))
      } catch (cause) {
        throw new Error(`${rule.file}#${rule.name}: ${cause.message}.`, { cause })
      } finally {
        lease?.dispose()
      }
    }
    return functions.join('\n\n')
  } finally {
    api.close()
  }
}
