// Extract actual function bodies, including private decisions in large .tsx files.
// Every name in a body is resolved from the production file, never from the registry.
// Anything that cannot be resolved or modelled must fail generation.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as ts from 'typescript/ast'
import { proofSources } from './sources.mjs'

const OPTIONS = new Set(['defaults', 'derive', 'id', 'output', 'strings', 'unique'])
// Contracts may use their parameters, the result and JavaScript built-ins. Never
// a production name: a contract that reads the implementation cannot catch it.
const WORDS = new Set([
  'outcome', 'true', 'false', 'null', 'undefined', 'typeof', 'instanceof', 'in', 'new', 'void',
  'Math', 'Number', 'String', 'Boolean', 'Array', 'Object', 'Set', 'Map', 'JSON', 'Infinity', 'NaN',
])

/** `rule()` entries name the function with its parameters: callers pass by position, contracts read by name. */
export function parseSignature(signature) {
  const [, name, list] = /^(\w+)\(([\w, ]*)\)$/.exec(signature) ?? []
  assert.ok(name, `Write ${signature} as name(parameter, parameter)`)
  return { name, parameters: list.split(',').map(parameter => parameter.trim()).filter(Boolean) }
}

// A contract may read another proved function: it is pinned to its own contract,
// so the reference is as good as a literal. Never itself, never in a cycle, and
// never a comparator, whose proof fixes only the sign of its answer.
function checkContract({ parameters, ensures, name, id = name }, callable, references) {
  assert.ok(Array.isArray(parameters), 'Name the parameters: name(parameter, parameter)')
  assert.ok(Array.isArray(ensures) && ensures.length > 0 && new Set(ensures).size === ensures.length, 'Needs a list of different postconditions')
  for (const postcondition of ensures) {
    // A quantifier binds its own variable: exists(s: string, s in scopes).
    const bound = new Set()
    const code = postcondition.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""')
      .replace(/\b(forall|exists)\(\s*(\w+)\s*:\s*\w+\s*,/g, (_, quantifier, variable) => {
        bound.add(variable)
        return quantifier + '('
      })
    for (const [, word] of code.matchAll(/(?<![.\w$])([a-z_$][\w$]*)/gi)) {
      if (word !== id && callable.has(word) && !parameters.includes(word)) {
        references.add(word)
        continue
      }
      const allowed = WORDS.has(word) || parameters.includes(word) || bound.has(word) || word === 'forall' || word === 'exists'
      assert.ok(allowed, `The contract uses ${word}, which is not a parameter. Write literal cutoffs and labels: ${postcondition}`)
    }
  }
}

/** Collect every top-level name, so a body can only use values found in its own file or imports. */
function topLevelNames(tree) {
  const names = new Map()
  for (const node of tree.statements) {
    if (ts.isVariableStatement(node)) {
      const constant = (node.declarationList.flags & ts.NodeFlags.Const) !== 0
      const exported = node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false
      for (const { name, initializer } of node.declarationList.declarations) {
        if (ts.isIdentifier(name)) names.set(name.text, constant ? { local: name.text, initializer, exported } : {})
        else for (const element of name.elements) if (element.name) names.set(element.name.getText(tree), {})
      }
    } else if (ts.isImportDeclaration(node)) {
      const { importClause, moduleSpecifier } = node
      if (importClause?.name) names.set(importClause.name.text, {})
      const imported = importClause?.namedBindings
      if (!imported) continue
      if (!ts.isNamedImports(imported)) names.set(imported.name.text, {})
      else for (const { name, propertyName } of imported.elements) names.set(name.text, { from: moduleSpecifier.text, imported: (propertyName ?? name).text })
    } else if (ts.isFunctionDeclaration(node) && node.name) {
      names.set(node.name.text, { fn: node.name.text })
    } else if (node.name && ts.isIdentifier(node.name) && !ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) {
      names.set(node.name.text, {})
    }
  }
  return names
}

const contractsIndex = () => resolve('packages/contracts/src/index.ts')

function importTarget(file, source) {
  if (source.local || source.fn) return resolve(file)
  if (source.from === '@canonry/canonry-contracts') return contractsIndex()
  assert.ok(source.from?.startsWith('.'), `${source.imported} must come from the same file, a relative import or @canonry/canonry-contracts`)
  return resolve(dirname(file), source.from).replace(/\.js$/, '.ts')
}

// A literal initializer is read from the tree, so an unexported constant still binds.
function literalInitializer(node) {
  if (!node) return undefined
  if (ts.isAsExpression(node) && node.type.getText() === 'const') return literalInitializer(node.expression)
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(node.operand)) return -Number(node.operand.text)
  if (ts.isArrayLiteralExpression(node)) {
    const values = node.elements.map(literalInitializer)
    return values.every(value => value !== undefined) ? values : undefined
  }
  if (ts.isNewExpression(node) && node.expression.getText() === 'Set' && node.arguments?.length === 1) {
    const values = literalInitializer(node.arguments[0])
    return Array.isArray(values) ? new Set(values) : undefined
  }
  return undefined
}

async function resolveValue(file, name, source) {
  const literal = literalInitializer(source.initializer)
  if (literal !== undefined) return literal
  assert.ok(source.from || source.local, `${name} is not a constant. Calls to other functions are not supported unless that function is proved too`)
  const target = importTarget(file, source)
  // Changes to these files trigger the proofs in prove-changed.mjs.
  assert.ok(existsSync(target), `${name} comes from ${target}, which does not exist`)
  const value = (await import(pathToFileURL(target).href))[source.imported ?? source.local]
  assert.ok(value !== undefined && typeof value !== 'function', `${name} is not an exported constant. Calls to other functions are not supported unless that function is proved too`)
  return value
}

function literal(name, value) {
  if (Array.isArray(value)) return '[' + value.map(item => literal(name, item)).join(', ') + ']'
  if (value instanceof Set) return 'new Set(' + literal(name, [...value]) + ')'
  assert.ok(typeof value === 'string' || Number.isSafeInteger(value), `${name} is not a string, whole number, list or set`)
  return JSON.stringify(value)
}

// A body may call another proved function, but only the same production function:
// the program defines it under that name, so a same-named helper elsewhere cannot stand in.
async function provedCall(file, name, source, proved) {
  const rule = proved.get(name)
  if (!rule) return false
  const target = importTarget(file, source)
  if (resolve(rule.file) === target) return true
  const [actual, expected] = await Promise.all([target, resolve(rule.file)].map(async path => (await import(pathToFileURL(path).href))[path === target ? source.imported ?? name : name]))
  return actual !== undefined && Object.is(actual, expected)
}

// Replace only whole AST nodes. Never change a partial identifier, string or comment.
async function bindBody(file, fn, tree, proved) {
  const names = topLevelNames(tree)
  const parameters = new Set(fn.parameters.map(parameter => parameter.name.text))
  const uses = []
  // Only a cast that cannot hide null or undefined is allowed: \`as const\`, or a
  // cast of a constant or of a parameter whose declared type has neither.
  function safeCast(node) {
    if (node.type.getText(tree) === 'const') return true
    let inner = node.expression
    while (ts.isParenthesizedExpression(inner)) inner = inner.expression
    if (!ts.isIdentifier(inner)) return false
    const parameter = fn.parameters.find(param => param.name.text === inner.text)
    if (parameter) return !parameter.questionToken && !/\b(?:null|undefined)\b/.test(parameter.type.getText(tree))
    return names.get(inner.text)?.initializer !== undefined || names.get(inner.text)?.from !== undefined
  }
  function visit(node) {
    // Types are erased: a name in a type is not a value use.
    if (ts.isTypeNode(node)) return
    // A cast can hide a null comparison, which JavaScript and the prover answer differently.
    assert.ok(!ts.isNonNullExpression(node), `Non-null assertions are not supported: ${node.getText(tree)}`)
    assert.ok(!ts.isAsExpression(node) || safeCast(node), `Type casts are not supported: ${node.getText(tree)}`)
    // The prover reads \`x in list\` as membership; JavaScript reads it as a property-key test.
    assert.ok(!(ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InKeyword),
      `uses \`in\`, which tests property keys in JavaScript, not membership: ${node.getText(tree)}. Use .includes() or .has()`)
    if ((ts.isVariableDeclaration(node) || ts.isParameterDeclaration(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name)) {
      assert.ok(!names.has(node.name.text) && (node.parent === fn || !parameters.has(node.name.text)), `${node.name.text} is declared twice`)
    }
    const { parent } = node
    const isField = (ts.isPropertyAccessExpression(parent) && parent.name === node)
      || ((ts.isPropertyAssignment(parent) || ts.isPropertySignatureDeclaration(parent) || ts.isMethodDeclaration(parent)) && parent.name === node)
    if (ts.isIdentifier(node) && !isField && !parameters.has(node.text) && names.has(node.text)) uses.push(node)
    else node.forEachChild(visit)
  }
  fn.body.forEachChild(visit)

  let text = fn.body.getText(tree)
  const offset = fn.body.getStart(tree)
  for (const node of uses.reverse()) {
    const { parent, text: name } = node
    const source = names.get(name)
    if (ts.isCallExpression(parent) && parent.expression === node && (source.fn || source.from)) {
      assert.ok(await provedCall(file, name, source, proved), `${name} is not a constant. Calls to other functions are not supported unless that function is proved too`)
      continue
    }
    const value = await resolveValue(file, name, source)
    let target = node
    let bound = value
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node && !(Array.isArray(value) || value instanceof Set)) [target, bound] = [parent, value[parent.name.text]]
    else if (ts.isElementAccessExpression(parent) && parent.expression === node && ts.isStringLiteral(parent.argumentExpression)) {
      [target, bound] = [parent, value[parent.argumentExpression.text]]
    }
    let replacement = literal(target.getText(tree), bound)
    if (ts.isShorthandPropertyAssignment(parent)) replacement = name + ': ' + replacement
    text = text.slice(0, target.getStart(tree) - offset) + replacement + text.slice(target.end - offset)
  }
  return text
}

function outputInterface(tree, name, strings) {
  const declarations = tree.statements.filter(node => ts.isInterfaceDeclaration(node) && node.name.text === name)
  assert.equal(declarations.length, 1, `Expected one interface ${name} in the same file`)
  const [iface] = declarations
  assert.ok(!iface.typeParameters && !iface.heritageClauses, `${name} cannot extend or take type parameters`)
  const fields = iface.members.map(member => {
    assert.ok(ts.isPropertySignatureDeclaration(member) && ts.isIdentifier(member.name) && member.type && !member.postfixToken, `${name} needs plain required fields`)
    const type = member.type.getText(tree)
    const scalar = strings.includes(type) ? 'string' : type
    assert.ok(['number', 'string', 'boolean'].includes(scalar), `Unsupported output field ${type}. If it is a union of strings, list it in \`strings\``)
    return '  ' + member.name.text + ': ' + scalar
  })
  return ['interface ' + name + ' {', ...fields, '}'].join('\n')
}

// Read flat Zod records (or a Pick of their scalar fields) from the schema named by
// the local z.infer alias, resolved from production like any other value.
async function schemaFields(file, tree, type) {
  const alias = tree.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === type)
  const key = alias?.type.getText(tree).match(/^z\.infer<typeof (\w+)>$/)?.[1]
  const source = key && topLevelNames(tree).get(key)
  assert.ok(source, `Unsupported parameter type ${type}. If it is a union of strings, list it in \`strings\``)
  const target = importTarget(file, source)
  const schema = (await import(pathToFileURL(target).href))[source.imported ?? source.local]
  assert.ok(schema?.type === 'object', `${key} is not an exported Zod object`)
  return schema.shape
}

function fieldType(field) {
  if (field.type === 'optional') return fieldType(field.unwrap()) + ' | undefined'
  if (field.type === 'nullable') return fieldType(field.unwrap()) + ' | null'
  if (field.type === 'enum' && field.options.every(value => typeof value === 'string')) return 'string'
  assert.ok(['string', 'number', 'boolean'].includes(field.type), 'Unsupported schema field ' + field.type)
  return field.type
}

async function parameterTypes(fn, { file, id, strings, tree }) {
  const declarations = []
  async function recordType(node, label) {
    let source = node.getText(tree)
    const offset = node.getStart(tree)
    const references = []
    node.forEachChild(function find(child) {
      if (ts.isTypeReferenceNode(child)) references.push(child)
      else child.forEachChild(find)
    })
    for (const child of references.reverse()) {
      source = source.slice(0, child.getStart(tree) - offset) + await inputType(child, label) + source.slice(child.end - offset)
    }
    return source
  }
  async function inputType(node, label) {
    const type = node.getText(tree)
    if (strings.includes(type)) return 'string'
    if (ts.isTypeLiteralNode(node)) {
      declarations.push(`interface ${label} ${await recordType(node, label + 'Field')}`)
      return label
    }
    if (ts.isUnionTypeNode(node)) {
      const members = []
      for (const member of node.types) members.push(await inputType(member, label))
      return [...new Set(members)].join(' | ')
    }
    if (ts.isLiteralTypeNode(node)) return ts.isStringLiteral(node.literal) ? 'string' : type
    if (ts.isTypeOperatorNode(node) && node.operator === ts.SyntaxKind.ReadonlyKeyword && ts.isArrayTypeNode(node.type)) return inputType(node.type, label)
    if (ts.isArrayTypeNode(node) && strings.includes(node.elementType.getText(tree))) return 'string[]'
    if (!ts.isTypeReferenceNode(node) || type === 'ReadonlyMap<string, number>') return type
    const iface = tree.statements.find(item => ts.isInterfaceDeclaration(item) && item.name.text === type)
    if (iface) {
      declarations.push(await recordType(iface, type + 'Field'))
      return type
    }
    const pick = node.typeName.getText(tree) === 'Pick' && node.typeArguments?.length === 2
    const shape = await schemaFields(file, tree, pick ? node.typeArguments[0].getText(tree) : type)
    const fields = pick ? node.typeArguments[1].getText(tree).split(' | ').map(key => {
      assert.match(key, /^'\w+'$/)
      return key.slice(1, -1)
    }) : Object.keys(shape)
    declarations.push(['interface ' + label + ' {', ...fields.map(key => '  ' + key + ': ' + fieldType(shape[key])), '}'].join('\n'))
    return label
  }
  const inputs = []
  for (const param of fn.parameters) {
    const label = id + 'Input' + (fn.parameters.length > 1 ? param.name.text : '')
    inputs.push(param.name.text + ': ' + await inputType(param.type, label) + (param.questionToken ? ' | undefined' : ''))
  }
  return { inputs, declarations }
}

function pinParameters(actual, parameters) {
  assert.deepEqual(actual, parameters, `The parameters are now (${actual.join(', ')}). Check every caller, then update the entry`)
  assert.ok(!actual.includes('outcome'), 'A parameter cannot be called outcome')
}

async function extract(tree, rule, proved) {
  const { file, name, id = name, parameters, ensures, output, strings = [], defaults = {}, derive } = rule
  const specs = ensures.map(postcondition => '  //@ ensures ' + postcondition.replace(/\boutcome\b/g, '\\result'))
  if (derive) {
    // A derived model is generated from the production tree, such as a SQL predicate.
    const source = derive(tree)
    const [signature, ...body] = source.split('\n')
    assert.ok(signature.startsWith('function ' + id + '(') && signature.endsWith(' {') && !source.includes('//@'), `${id}: the derived model needs a plain function header`)
    pinParameters([...signature.slice(signature.indexOf('(') + 1).matchAll(/(?:^|, )(\w+): /g)].map(([, parameter]) => parameter), parameters)
    return [signature, '  //@ verify', ...specs, ...body].join('\n')
  }
  const matches = tree.statements.filter(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
  assert.equal(matches.length, 1, `Expected one top-level \`function ${name}\`. Arrow functions and methods are not supported`)
  const [fn] = matches
  assert.ok(fn.body && fn.type && !fn.asteriskToken && !fn.typeParameters, 'Needs an explicit return type and no generics')
  assert.ok(!fn.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.AsyncKeyword), 'Async functions are not supported')
  assert.ok(fn.parameters.every(param => ts.isIdentifier(param.name) && param.type && !param.dotDotDotToken), 'Destructured and rest parameters are not supported')
  pinParameters(fn.parameters.map(param => param.name.text), parameters)
  for (const param of fn.parameters) {
    // Prove the resolved argument for every value. Check the initializer's
    // identity here and exercise omitted JS arguments at the public caller.
    assert.equal(param.initializer?.getText(tree), defaults[param.name.text], `List the default of ${param.name.text} in \`defaults\``)
  }
  const { inputs, declarations } = await parameterTypes(fn, { file, id, strings, tree })
  // Primitive returns pass through. Widen string aliases and require a complete
  // output specification, including the fallback. TypeScript checks the callers.
  const type = fn.type.getText(tree)
  // A sign-only contract is safe only for a comparator, where any number with the right sign sorts the same.
  assert.ok(rule.unique === undefined || (type === 'number' && fn.parameters.length === 2),
    "unique: 'sign' is only for a sort comparator of two values that returns a number")
  const result = output ?? (['number', 'boolean'].includes(type) ? type : 'string')
  if (output && /^[A-Z]/.test(output)) {
    assert.equal(type, output, `${id} returns ${type}, not ${output}`)
    declarations.push(outputInterface(tree, output, strings))
  }
  const body = await bindBody(file, fn, tree, proved)
  assert.ok(!body.includes('//@') && !declarations.join('').includes('//@'), '`//@` comments are not supported')
  return [...new Set(declarations), `function ${id}(${inputs.join(', ')}): ${result} {`, '  //@ verify', ...specs, body.slice(1)].join('\n')
}

/** Translate every rule. Throws one error listing every rule that could not be translated. */
export async function translate(rules) {
  const failures = []
  const valid = []
  const callable = new Set(rules.filter(rule => rule.unique === undefined).map(rule => rule.id ?? rule.name))
  const graph = new Map()
  for (const rule of rules) {
    try {
      assert.ok(existsSync(rule.file), 'The file was moved or deleted. Update the entry')
      const unknown = Object.keys(rule).filter(key => !['file', 'name', 'parameters', 'ensures'].includes(key) && !OPTIONS.has(key))
      assert.deepEqual(unknown, [], `Unknown option ${unknown.join(', ')}`)
      const references = new Set()
      checkContract(rule, callable, references)
      graph.set(rule.id ?? rule.name, references)
      valid.push(rule)
    } catch (cause) {
      failures.push(`${rule.file}#${rule.name}: ${cause.message}.`)
    }
  }
  // Contracts that read each other in a circle are pinned to nothing.
  const finished = new Set()
  function walk(id, path) {
    if (finished.has(id)) return
    assert.ok(!path.includes(id), `The contracts of ${[...path.slice(path.indexOf(id)), id].join(' -> ')} read each other in a circle. Write one of them as literals`)
    for (const next of graph.get(id) ?? []) walk(next, [...path, id])
    finished.add(id)
  }
  for (const rule of valid) {
    try {
      walk(rule.id ?? rule.name, [])
    } catch (cause) {
      failures.push(`${rule.file}#${rule.name}: ${cause.message}.`)
      break
    }
  }
  // A call may reach another proved function only when the program defines it under its own name.
  const proved = new Map(rules.filter(rule => (rule.id ?? rule.name) === rule.name && !rule.derive).map(rule => [rule.name, rule]))
  const functions = []
  for (const { tree, rule } of proofSources(valid)) {
    try {
      functions.push(await extract(tree, rule, proved))
    } catch (cause) {
      failures.push(`${rule.file}#${rule.name}: ${cause.message}.`)
    }
  }
  if (failures.length) throw Object.assign(new Error(failures.join('\n')), { failures })
  return functions.join('\n\n')
}
