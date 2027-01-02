import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript/ast'
import assert from 'node:assert/strict'
import { API } from 'typescript/sync'
import { REGISTERED_CLI_COMMANDS } from '../../src/cli-commands.js'
import { commandOptions, commandUsage, findCommandSpec } from '../../src/cli-dispatch.js'
import { usageForms } from './cli-usage-shape.js'

let api: API
function parseSourceFile(file: string): ts.SourceFile {
  const handle = api.createSourceFileFromFile(file)
  try { return handle.sourceFile } finally { handle.dispose() }
}

/**
 * A USAGE LINE SHOWS EVERY OPTION AND POSITIONAL THE COMMAND CANNOT RUN WITHOUT AS REQUIRED.
 *
 * Help, the catalog and refusals print the usage line, and an agent builds its
 * call from it: whatever sits in brackets it may leave out. If the command then
 * refuses because that option is missing, the reader learns the real contract
 * one failure later. The remediation guard reads the same lines to check the
 * commands that refusals name, so a bracketed requirement also lets a broken
 * next step through.
 *
 * This guard reads each command's source: its `run` function, the functions it
 * calls with the command's values (in its own file or the command module it
 * imports), and so on a few calls deep. A requirement is a refusal on every
 * path: `requireStringOption`, `requireProject`, `requirePositional`, or
 * `if (!value) throw …` before any branch that returns early. A refusal inside
 * a condition, such as one only with `--deploy` or only for one generated
 * action, is not a requirement. A refusal unless one of several options is
 * given requires one of them: `if (!a && !b) throw …`, or a check that every
 * value is missing, such as `Object.values({ a, b }).every(v => v === undefined)`,
 * where one value may stand for several options (`a || b ? {…} : undefined`).
 * The usage line shows exactly one of them as `(--a <x> | --b <y>)` and one or
 * more as `(--a <x> | --b <y>)...`. A usage line with several forms, one per
 * line, shows each requirement in every form, since a call follows one form.
 *
 * What it cannot see: a requirement enforced by a schema (`safeParse`) or by
 * the API, a value checked after it is reassigned (a password read from either
 * of two options), or a function it cannot resolve by name. Those still need
 * review.
 */

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src')
const SPEC_DIRECTORY = path.join(srcRoot, 'cli-commands')
/** How many calls deep the analysis follows the command's values. */
const MAX_DEPTH = 4

type CliCommandSpec = (typeof REGISTERED_CLI_COMMANDS)[number]
type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration

/** One option (or one of several), or one positional, that a command refuses to run without. */
type Requirement = { options: string[] } | { positional: number }

/** The options a value comes from: it has a value when one of them is given, and none when none is. */
type Options = readonly string[]

/** What an object's properties hold. */
interface ObjectOptions {
  /** Each property that holds options' values, as property -> options. */
  properties: Map<string, Options>
  /** Every property is one of them, so the object holds no value unless one of those options is given. */
  complete: boolean
}

interface Found {
  requirement: Requirement
  /** `file:line` of the refusal. */
  at: string
}

const parsed = new Map<string, ts.SourceFile | undefined>()
function sourceFile(file: string): ts.SourceFile | undefined {
  if (!parsed.has(file)) {
    parsed.set(file, fs.existsSync(file) ? parseSourceFile(file) : undefined)
  }
  return parsed.get(file)
}

function unwrap(expr: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isSatisfiesExpression(expr)
    || ts.isNonNullExpression(expr) || ts.isAwaitExpression(expr)
  ) expr = expr.expression
  return expr
}

function location(sf: ts.SourceFile, node: ts.Node): string {
  return `${path.relative(srcRoot, sf.fileName)}:${sf.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
}

const functionsByFile = new Map<ts.SourceFile, Map<string, Fn>>()
/** A module's top-level functions: declarations and `const f = (…) => …`. */
function moduleFunctions(sf: ts.SourceFile): Map<string, Fn> {
  let functions = functionsByFile.get(sf)
  if (functions) return functions
  functions = new Map()
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name) functions.set(statement.name.text, statement)
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      const init = declaration.initializer && unwrap(declaration.initializer)
      if (ts.isIdentifier(declaration.name) && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
        functions.set(declaration.name.text, init)
      }
    }
  }
  functionsByFile.set(sf, functions)
  return functions
}

function relativeModule(sf: ts.SourceFile, specifier: string): string {
  return path.resolve(path.dirname(sf.fileName), specifier.replace(/\.js$/, '.ts'))
}

/** A function called by name: the module's own, a relative import, or `const { f } = await import('./x.js')` inside `within`. */
function resolveFunction(sf: ts.SourceFile, within: ts.Node, name: string): { fn: Fn; sf: ts.SourceFile } | undefined {
  const local = moduleFunctions(sf).get(name)
  if (local) return { fn: local, sf }
  let imported: { file: string; name: string } | undefined
  for (const statement of sf.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
    if (!statement.moduleSpecifier.text.startsWith('.')) continue
    const bindings = statement.importClause?.namedBindings
    if (!bindings || !ts.isNamedImports(bindings)) continue
    for (const element of bindings.elements) {
      if (element.name.text === name) imported = { file: relativeModule(sf, statement.moduleSpecifier.text), name: (element.propertyName ?? element.name).text }
    }
  }
  const findDynamic = (node: ts.Node): void => {
    if (imported) return
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isObjectBindingPattern(node.name)) {
      const init = unwrap(node.initializer)
      const specifier = ts.isCallExpression(init) && init.expression.kind === ts.SyntaxKind.ImportKeyword ? init.arguments[0] : undefined
      if (specifier && ts.isStringLiteral(specifier) && specifier.text.startsWith('.')) {
        for (const element of node.name.elements) {
          if (!element.name || !ts.isIdentifier(element.name) || element.name.text !== name) continue
          const exported = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : name
          imported = { file: relativeModule(sf, specifier.text), name: exported }
        }
      }
    }
    node.forEachChild(findDynamic)
  }
  findDynamic(within)
  if (!imported) return undefined
  const target = sourceFile(imported.file)
  const fn = target ? moduleFunctions(target).get(imported.name) : undefined
  return fn && target ? { fn, sf: target } : undefined
}

interface Scope {
  sf: ts.SourceFile
  /** The `CliCommandInput` parameter: in `run`, and in the functions it is handed to. */
  input?: string
  /** Variables and parameters that hold options' values, as variable -> options. */
  values: Map<string, Options>
  /** Objects whose properties hold options' values. */
  objects: Map<string, ObjectOptions>
  /** A generated command's own values, such as `action` in `.map(action => ({ path: ['x', action], … }))`. */
  bindings: ReadonlyMap<string, string>
}

/** Calls whose second argument names the option they read. */
const OPTION_READERS = new Set(['getString', 'getStringArray', 'getBoolean', 'parseIntegerOption', 'requireStringOption'])

/** `undefined`, `null`, `0`, `''` or `[]`: what a value is when its option was not given. */
function isEmptyLiteral(expr: ts.Expression): boolean {
  const value = unwrap(expr)
  return value.kind === ts.SyntaxKind.NullKeyword
    || (ts.isIdentifier(value) && value.text === 'undefined')
    || (ts.isNumericLiteral(value) && value.text === '0')
    || (ts.isStringLiteral(value) && value.text === '')
    || (ts.isArrayLiteralExpression(value) && value.elements.length === 0)
}

/** Methods whose result has a value exactly when the value they are called on has one: `x.trim()`, `x?.map(…).filter(…)`. */
const VALUE_PRESERVING_METHODS = new Set(['trim', 'map', 'filter'])

/** The options an expression's value comes from: one option it reads unchanged, or several when one of them is enough. */
function optionsOf(expr: ts.Expression, scope: Scope): Options | undefined {
  const value = unwrap(expr)
  if (ts.isCallExpression(value)) {
    const callee = value.expression
    if (ts.isIdentifier(callee) && OPTION_READERS.has(callee.text)) {
      const key = value.arguments[1]
      return key && ts.isStringLiteral(key) ? [key.text] : undefined
    }
    if (ts.isPropertyAccessExpression(callee) && VALUE_PRESERVING_METHODS.has(callee.name.text)) return optionsOf(callee.expression, scope)
    return undefined
  }
  if (ts.isIdentifier(value)) return scope.values.get(value.text)
  if (ts.isPropertyAccessExpression(value)) {
    if (value.name.text === 'length') return optionsOf(value.expression, scope)
    const base = unwrap(value.expression)
    if (ts.isIdentifier(base)) return scope.objects.get(base.text)?.properties.get(value.name.text)
    return undefined
  }
  // `x ?? []` has no value exactly when `x` has none.
  if (ts.isBinaryExpression(value) && value.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    return isEmptyLiteral(value.right) ? optionsOf(value.left, scope) : undefined
  }
  // `a || b ? {…} : undefined` has a value when `a` or `b` is given; `a ? all : b` when either is.
  if (ts.isConditionalExpression(value)) {
    const given = givenBy(value.condition, scope)
    if (!given || isEmptyLiteral(value.whenTrue)) return undefined
    if (isEmptyLiteral(value.whenFalse)) return given
    const otherwise = optionsOf(value.whenFalse, scope)
    return otherwise ? [...given, ...otherwise] : undefined
  }
  return undefined
}

/** The options a condition tests for: true when one of them is given, false when none is (`a || b != null`). */
function givenBy(condition: ts.Expression, scope: Scope): Options | undefined {
  const value = unwrap(condition)
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken) {
    const operand = unwrap(value.operand)
    const doubled = ts.isPrefixUnaryExpression(operand) && operand.operator === ts.SyntaxKind.ExclamationToken
    return doubled ? optionsOf(operand.operand, scope) : undefined
  }
  if (ts.isBinaryExpression(value)) {
    const operator = value.operatorToken.kind
    if (operator === ts.SyntaxKind.BarBarToken) {
      const left = givenBy(value.left, scope)
      const right = givenBy(value.right, scope)
      return left && right ? [...left, ...right] : undefined
    }
    if (operator === ts.SyntaxKind.ExclamationEqualsToken || operator === ts.SyntaxKind.ExclamationEqualsEqualsToken) {
      return isEmptyLiteral(value.right) ? optionsOf(value.left, scope) : undefined
    }
    return undefined
  }
  return optionsOf(value, scope)
}

/** The options an object's properties hold: `{ appPassword: getString(input.values, 'app-password'), url }`. */
function objectOptions(expr: ts.Expression, scope: Scope): ObjectOptions {
  const value = unwrap(expr)
  if (ts.isIdentifier(value)) {
    const known = scope.objects.get(value.text)
    return { properties: new Map(known?.properties ?? []), complete: known?.complete ?? false }
  }
  const result: ObjectOptions = { properties: new Map(), complete: ts.isObjectLiteralExpression(value) }
  if (!ts.isObjectLiteralExpression(value)) return result
  for (const property of value.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = objectOptions(property.expression, scope)
      for (const [key, options] of spread.properties) result.properties.set(key, options)
      if (!spread.complete) result.complete = false
      continue
    }
    let options: Options | undefined
    if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
      options = optionsOf(property.initializer, scope)
    } else if (ts.isShorthandPropertyAssignment(property) && ts.isIdentifier(property.name)) {
      options = scope.values.get(property.name.text)
    }
    if (options && property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) result.properties.set(property.name.text, options)
    else result.complete = false
  }
  return result
}

/** Bind destructured names, `{ a, b: c }`, to the options the object's properties hold. Defaulted names hold no requirement. */
function bindPattern(pattern: ts.ObjectBindingPattern, properties: ReadonlyMap<string, Options>, scope: Scope): void {
  for (const element of pattern.elements) {
    if (element.initializer || !element.name || !ts.isIdentifier(element.name)) continue
    const key = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : element.name.text
    const options = properties.get(key)
    if (options) scope.values.set(element.name.text, options)
  }
}

/** A condition that depends only on a generated command's own values, such as `action === 'new'`. */
function constantCondition(expr: ts.Expression, bindings: ReadonlyMap<string, string>): boolean | undefined {
  const value = unwrap(expr)
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken) {
    const operand = constantCondition(value.operand, bindings)
    return operand === undefined ? undefined : !operand
  }
  if (!ts.isBinaryExpression(value)) return undefined
  const operator = value.operatorToken.kind
  if (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.AmpersandAmpersandToken) {
    const left = constantCondition(value.left, bindings)
    const right = constantCondition(value.right, bindings)
    if (operator === ts.SyntaxKind.BarBarToken) return left === true || right === true ? true : left === false && right === false ? false : undefined
    return left === false || right === false ? false : left === true && right === true ? true : undefined
  }
  if (operator !== ts.SyntaxKind.EqualsEqualsEqualsToken && operator !== ts.SyntaxKind.ExclamationEqualsEqualsToken) return undefined
  const side = (node: ts.Expression) => ts.isIdentifier(node) ? bindings.get(node.text) : ts.isStringLiteral(node) ? node.text : undefined
  const left = side(value.left)
  const right = side(value.right)
  if (left === undefined || right === undefined) return undefined
  return operator === ts.SyntaxKind.EqualsEqualsEqualsToken ? left === right : left !== right
}

/** `v === undefined`, `v == null` or `!v`: true when the value named `name` is missing. */
function isMissing(expr: ts.Expression, name: string): boolean {
  const value = unwrap(expr)
  const isName = (node: ts.Expression) => {
    const operand = unwrap(node)
    return ts.isIdentifier(operand) && operand.text === name
  }
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken) return isName(value.operand)
  if (!ts.isBinaryExpression(value)) return false
  const operator = value.operatorToken.kind
  if (operator !== ts.SyntaxKind.EqualsEqualsEqualsToken && operator !== ts.SyntaxKind.EqualsEqualsToken) return false
  const right = unwrap(value.right)
  return isName(value.left) && (right.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(right) && right.text === 'undefined'))
}

/**
 * The options a check that every value is missing stands for, such as
 * `Object.values({ a, b }).every(v => v === undefined)` or `[a, b].every(v => !v)`:
 * it is true only when none of them is given.
 */
function noneGiven(call: ts.CallExpression, scope: Scope): Options | undefined {
  const callee = call.expression
  if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'every') return undefined
  const predicate = call.arguments[0] && unwrap(call.arguments[0])
  if (!predicate || !(ts.isArrowFunction(predicate) || ts.isFunctionExpression(predicate))) return undefined
  const parameter = predicate.parameters[0]
  if (!parameter || !ts.isIdentifier(parameter.name)) return undefined
  const body = ts.isBlock(predicate.body)
    ? predicate.body.statements.length === 1 && ts.isReturnStatement(predicate.body.statements[0]!) ? predicate.body.statements[0].expression : undefined
    : predicate.body
  if (!body || !isMissing(body, parameter.name.text)) return undefined
  const subject = unwrap(callee.expression)
  let parts: (Options | undefined)[] = []
  if (ts.isArrayLiteralExpression(subject)) parts = subject.elements.map(element => optionsOf(element, scope))
  else if (ts.isCallExpression(subject) && ts.isPropertyAccessExpression(subject.expression) && subject.arguments[0]
    && ts.isIdentifier(subject.expression.expression) && subject.expression.expression.text === 'Object' && subject.expression.name.text === 'values') {
    const object = objectOptions(subject.arguments[0], scope)
    if (!object.complete) return undefined
    parts = [...object.properties.values()]
  }
  if (parts.length === 0 || parts.some(options => options === undefined)) return undefined
  return parts.flatMap(options => options!)
}

/** What `if (condition) throw …` refuses without: each entry is one option, or several of which one is enough. */
function refusedWithout(condition: ts.Expression, scope: Scope): string[][] {
  const value = unwrap(condition)
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken) {
    const options = optionsOf(value.operand, scope)
    return options ? [[...options]] : []
  }
  if (ts.isCallExpression(value)) {
    const options = noneGiven(value, scope)
    return options ? [[...options]] : []
  }
  if (!ts.isBinaryExpression(value)) return []
  const operator = value.operatorToken.kind
  if (operator === ts.SyntaxKind.BarBarToken) return [...refusedWithout(value.left, scope), ...refusedWithout(value.right, scope)]
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
    // `!a && !b` refuses only when both are missing: one of them is enough.
    const left = refusedWithout(value.left, scope)
    const right = refusedWithout(value.right, scope)
    return left.length === 1 && right.length === 1 ? [[...left[0]!, ...right[0]!]] : []
  }
  if (operator === ts.SyntaxKind.EqualsEqualsEqualsToken || operator === ts.SyntaxKind.EqualsEqualsToken) {
    const options = isEmptyLiteral(value.right) ? optionsOf(value.left, scope) : undefined
    return options ? [[...options]] : []
  }
  return []
}

function throwsAtOnce(statement: ts.Statement): boolean {
  return ts.isThrowStatement(statement) || (ts.isBlock(statement) && statement.statements.some(ts.isThrowStatement))
}

function containsReturn(node: ts.Node): boolean {
  if (ts.isReturnStatement(node)) return true
  if (ts.isFunctionLike(node)) return false
  return node.forEachChild(containsReturn) ?? false
}

/** Record what `fn` refuses to run without, on every path, into `found`. */
function analyze(fn: Fn, scope: Scope, found: Found[], depth: number): void {
  if (!fn.body || depth > MAX_DEPTH) return
  const { sf } = scope
  // Once a statement may have returned, what follows does not run on every path.
  let returned = false
  const isInput = (arg: ts.Expression | undefined) => {
    const value = arg && unwrap(arg)
    return scope.input !== undefined && !!value && ts.isIdentifier(value) && value.text === scope.input
  }
  const record = (requirement: Requirement, node: ts.Node, branch: boolean) => {
    if (!branch && !returned) found.push({ requirement, at: location(sf, node) })
  }

  const visit = (node: ts.Node, branch: boolean): void => {
    // A callback runs later, or not at all.
    if (ts.isFunctionLike(node)) return node.forEachChild(child => visit(child, true))
    if (ts.isIfStatement(node)) {
      visit(node.expression, branch)
      const known = constantCondition(node.expression, scope.bindings)
      if (known === undefined && throwsAtOnce(node.thenStatement) && !node.elseStatement) {
        for (const options of refusedWithout(node.expression, scope)) record({ options }, node, branch)
      }
      if (known !== false) visit(node.thenStatement, known === true ? branch : true)
      if (node.elseStatement && known !== true) visit(node.elseStatement, known === false ? branch : true)
      if (!branch && ((known !== false && containsReturn(node.thenStatement)) || (known !== true && node.elseStatement && containsReturn(node.elseStatement)))) returned = true
      return
    }
    if (ts.isConditionalExpression(node)) {
      visit(node.condition, branch)
      const known = constantCondition(node.condition, scope.bindings)
      if (known !== false) visit(node.whenTrue, known === true ? branch : true)
      if (known !== true) visit(node.whenFalse, known === false ? branch : true)
      return
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
      visit(node.left, branch)
      visit(node.right, true)
      return
    }
    // A reassigned variable holds what it was assigned on that path, so it
    // holds the options it was declared from only when both are known: a
    // password read from `--app-password` or else from a file is not.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      visit(node.right, branch)
      const target = unwrap(node.left)
      if (!ts.isIdentifier(target)) return visit(node.left, branch)
      const before = scope.values.get(target.text)
      const assigned = node.operatorToken.kind === ts.SyntaxKind.EqualsToken ? optionsOf(node.right, scope) : undefined
      scope.objects.delete(target.text)
      if (assigned && !branch) scope.values.set(target.text, assigned)
      else if (assigned && before) scope.values.set(target.text, [...before, ...assigned])
      else scope.values.delete(target.text)
      return
    }
    if (ts.isSwitchStatement(node) || ts.isIterationStatement(node, false) || ts.isCatchClause(node)) {
      return node.forEachChild(child => visit(child, true))
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      visit(node.initializer, branch)
      if (ts.isIdentifier(node.name)) {
        const options = optionsOf(node.initializer, scope)
        if (options) scope.values.set(node.name.text, options)
        const object = objectOptions(node.initializer, scope)
        if (object.properties.size > 0) scope.objects.set(node.name.text, object)
      } else if (ts.isObjectBindingPattern(node.name)) {
        bindPattern(node.name, objectOptions(node.initializer, scope).properties, scope)
      }
      return
    }
    if (ts.isCallExpression(node)) {
      node.forEachChild(child => visit(child, branch))
      const callee = unwrap(node.expression)
      if (!ts.isIdentifier(callee)) return
      const [first, second] = node.arguments
      if (callee.text === 'requireStringOption' && isInput(first)) {
        if (second && ts.isStringLiteral(second)) record({ options: [second.text] }, node, branch)
      } else if (callee.text === 'requireProject' && isInput(first)) {
        record({ positional: 0 }, node, branch)
      } else if (callee.text === 'requirePositional' && isInput(first)) {
        if (second && ts.isNumericLiteral(second)) record({ positional: Number(second.text) }, node, branch)
      } else if (!branch && !returned) {
        const target = resolveFunction(sf, fn, callee.text)
        if (target) analyze(target.fn, calleeScope(target, node.arguments, scope), found, depth + 1)
      }
      return
    }
    node.forEachChild(child => visit(child, branch))
  }

  if (ts.isBlock(fn.body)) for (const statement of fn.body.statements) visit(statement, false)
  else visit(fn.body, false)
}

/** The scope a called function starts with: which of its parameters hold the caller's input, options and option objects. */
function calleeScope(target: { fn: Fn; sf: ts.SourceFile }, args: readonly ts.Expression[], caller: Scope): Scope {
  const scope: Scope = { sf: target.sf, values: new Map(), objects: new Map(), bindings: caller.bindings }
  target.fn.parameters.forEach((parameter, index) => {
    const arg = args[index]
    if (!arg || parameter.initializer) return
    const value = unwrap(arg)
    const object = objectOptions(value, caller)
    if (ts.isObjectBindingPattern(parameter.name)) return bindPattern(parameter.name, object.properties, scope)
    if (!ts.isIdentifier(parameter.name)) return
    const name = parameter.name.text
    if (caller.input !== undefined && ts.isIdentifier(value) && value.text === caller.input) scope.input = name
    const options = optionsOf(value, caller)
    if (options) scope.values.set(name, options)
    if (object.properties.size > 0) scope.objects.set(name, object)
  })
  return scope
}

interface SpecSource {
  /** The spec's `path`: a literal segment, or a generated value with the values it takes. */
  pattern: (string | { name: string; values: readonly string[] })[]
  run: Fn
  sf: ts.SourceFile
}

/** The string values of `['a', 'b'] as const`, directly or through a top-level constant. */
function stringArray(expr: ts.Expression, sf: ts.SourceFile): string[] | undefined {
  let value = unwrap(expr)
  if (ts.isIdentifier(value)) {
    const name = value.text
    const declaration = sf.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
      .find(candidate => ts.isIdentifier(candidate.name) && candidate.name.text === name)
    if (!declaration?.initializer) return undefined
    value = unwrap(declaration.initializer)
  }
  if (!ts.isArrayLiteralExpression(value) || !value.elements.every(ts.isStringLiteral)) return undefined
  return value.elements.map(element => (element as ts.StringLiteral).text)
}

/** For a spec object made in `[…].map(action => ({ … }))`, the values `action` takes. */
function generatedValues(spec: ts.ObjectLiteralExpression, name: string, sf: ts.SourceFile): readonly string[] | undefined {
  let node: ts.Node = spec
  while (ts.isParenthesizedExpression(node.parent) || ts.isSatisfiesExpression(node.parent) || ts.isAsExpression(node.parent)) node = node.parent
  const arrow = node.parent
  if (!ts.isArrowFunction(arrow) || arrow.body !== node) return undefined
  const parameter = arrow.parameters[0]
  if (!parameter || !ts.isIdentifier(parameter.name) || parameter.name.text !== name) return undefined
  const call = arrow.parent
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'map') return undefined
  return stringArray(call.expression.expression, sf)
}

function specSources(): SpecSource[] {
  const found: SpecSource[] = []
  for (const entry of fs.readdirSync(SPEC_DIRECTORY).filter(name => name.endsWith('.ts')).sort()) {
    const sf = sourceFile(path.join(SPEC_DIRECTORY, entry))!
    const visit = (node: ts.Node): void => {
      node.forEachChild(visit)
      if (!ts.isObjectLiteralExpression(node)) return
      const property = (key: string) => node.properties.find(candidate =>
        !ts.isSpreadAssignment(candidate) && ts.isIdentifier(candidate.name) && candidate.name.text === key)
      const pathProperty = property('path')
      const runProperty = property('run')
      if (!pathProperty || !runProperty || !ts.isPropertyAssignment(pathProperty)) return
      const segments = unwrap(pathProperty.initializer)
      if (!ts.isArrayLiteralExpression(segments)) return
      const pattern: SpecSource['pattern'] = []
      for (const segment of segments.elements) {
        if (ts.isStringLiteral(segment)) pattern.push(segment.text)
        else if (ts.isIdentifier(segment)) {
          const values = generatedValues(node, segment.text, sf)
          if (!values) return
          pattern.push({ name: segment.text, values })
        } else return
      }
      let run: Fn | undefined
      if (ts.isMethodDeclaration(runProperty)) run = runProperty
      else if (ts.isPropertyAssignment(runProperty)) {
        const init = unwrap(runProperty.initializer)
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) run = init
        else if (ts.isIdentifier(init)) run = resolveFunction(sf, sf, init.text)?.fn
      }
      if (run) found.push({ pattern, run, sf })
    }
    visit(sf)
  }
  return found
}

interface Analysis {
  spec: CliCommandSpec
  found: Found[]
  source: SpecSource
}

function analyzeSpecs(): { analyses: Analysis[]; unmatched: string[] } {
  const sources = specSources()
  const analyses: Analysis[] = []
  const unmatched: string[] = []
  for (const spec of REGISTERED_CLI_COMMANDS) {
    // A deprecated alias runs its canonical command's implementation.
    const target = spec.deprecatedAliasOf ?? spec.path
    const matches = sources.flatMap(source => {
      if (source.pattern.length !== target.length) return []
      const bindings = new Map<string, string>()
      for (const [index, segment] of source.pattern.entries()) {
        if (typeof segment === 'string') {
          if (segment !== target[index]) return []
        } else {
          if (!segment.values.includes(target[index]!)) return []
          bindings.set(segment.name, target[index]!)
        }
      }
      return [{ source, bindings }]
    })
    if (matches.length !== 1) {
      unmatched.push(`${spec.path.join(' ')}: ${matches.length} spec objects`)
      continue
    }
    const [{ source, bindings }] = matches as [typeof matches[number]]
    const parameter = source.run.parameters[0]
    const scope: Scope = {
      sf: source.sf,
      input: parameter && ts.isIdentifier(parameter.name) ? parameter.name.text : undefined,
      values: new Map(),
      objects: new Map(),
      bindings,
    }
    const found: Found[] = []
    analyze(source.run, scope, found, 0)
    analyses.push({ spec, found, source })
  }
  return { analyses, unmatched }
}

/**
 * Whether the usage line requires what the command does, in every form it
 * offers: a call follows one form, so a requirement one form leaves out is
 * one a caller can miss. A group of alternatives declares a choice when each
 * of them satisfies the command: `(--a | --b)` for a command that takes `--a`
 * or `--b`, not `(--a | --c)`.
 */
function declares(spec: CliCommandSpec, requirement: Requirement): boolean {
  return usageForms(spec).every(shape => {
    if ('positional' in requirement) return requirement.positional < shape.required
    const { options } = requirement
    if (options.length === 1) return shape.requiredOptions.includes(options[0]!)
    return options.some(option => shape.requiredOptions.includes(option))
      || shape.oneOf.some(group => group.every(option => options.includes(option)))
  })
}

function describeRequirement(requirement: Requirement): string {
  if ('positional' in requirement) return `positional ${requirement.positional + 1}`
  return [...requirement.options].sort().map(option => `--${option}`).join(' or ')
}

// Match the declared option to the actual shape that Node supplies to
// each reader. A repeatable string is an array, even for a single flag.
const READS = new Map([
  ['getString', 'string'], ['getStringArray', 'string[]'], ['getBoolean', 'boolean'],
  ['requireStringOption', 'string'], ['parseIntegerOption', 'string'], ['parsePageOption', 'string'],
])

function checkReaders({ spec, source }: Analysis): number {
  const { run, sf } = source
  const parameter = run.parameters[0]?.name
  if (!parameter || !ts.isIdentifier(parameter)) return 0
  const options = commandOptions(spec)
  let checked = 0
  const inputName = parameter.text
  const carriers = new Set([inputName + '.values'])
  if (run.body && ts.isBlock(run.body)) {
    for (const step of run.body.statements) {
      if (!ts.isVariableStatement(step) || !(step.declarationList.flags & ts.NodeFlags.Const)) continue
      for (const decl of step.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.initializer && carriers.has(unwrap(decl.initializer).getText())) {
          carriers.add(decl.name.text)
        }
      }
    }
  }
  function visit(node: ts.Node): void {
    node.forEachChild(visit)
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return
    const helper = node.expression.text
    const type = READS.get(helper)
    if (!type) return
    const [arg, key] = node.arguments
    if (!arg || !key || !ts.isStringLiteral(key)) return
    const receiver = unwrap(arg).getText()
    assert.ok(helper.startsWith('get') ? carriers.has(receiver) : receiver === inputName, location(sf, node) + ' unsupported option input ' + receiver)
    const imported = sf.statements.some(stmt => {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)
        || stmt.moduleSpecifier.text !== '../cli-command-helpers.js') return false
      const imports = stmt.importClause?.namedBindings
      return imports && ts.isNamedImports(imports) && imports.elements.some(item =>
        !item.isTypeOnly && !item.propertyName && item.name.text === helper)
    })
    assert.ok(imported, location(sf, node) + ' ' + helper)
    assert.ok(Object.hasOwn(options, key.text), location(sf, node) + ' --' + key.text)
    const option = options[key.text]
    const shape = option && option.type + (option.multiple ? '[]' : '')
    assert.equal(shape, type, location(sf, node) + ' ' + spec.path.join(' ') + ' --' + key.text + ' must supply ' + type)
    checked++
  }
  visit(run.body!)
  return checked
}

// Guard the recognizer itself against quietly losing a source pattern.
function checkRecognizer(analyses: Analysis[]): void {
  const requirements = new Map(analyses.map(({ spec, found }) => [
    spec.path.join('.'), new Set(found.map(entry => describeRequirement(entry.requirement))),
  ]))
  const oneOf = (...options: string[]) => describeRequirement({ options })
  const required = (id: string, value: string) => assert.equal(requirements.get(id)?.has(value), true, id + ' ' + value)
  const conditional = (id: string, value: string) => assert.equal(requirements.get(id)?.has(value), false, id + ' ' + value)
  // In `run`, through an `if (!value) throw` and through a generated action.
  required('traffic.connect.wordpress', '--url')
  required('agent.conversations.show', '--id')
  required('query.preview', 'positional 2')
  // In the command module: an option object, a variable copied from it, and a helper there.
  required('ga.connect', '--property-id')
  required('wordpress.connect', oneOf('app-password', 'app-password-env', 'app-password-stdin'))
  required('ads.campaign.create', '--input')
  // One of three options.
  required('bing.connect', oneOf('api-key', 'use-saved-key', 'sign-in'))
  // One of several, through a check that every value is missing, where one
  // value stands for several options (`--max-concurrent` or the other quota
  // limits), and through `(list?.length ?? 0) === 0`.
  required('settings.provider', oneOf(
    'api-key', 'base-url', 'model', 'max-concurrent', 'max-per-minute', 'max-per-day',
    'reset-model', 'remove-key', 'reset-limits', 'reset-quota', 'reset-base-url',
  ))
  required('measurement-plan.assignments.preview', oneOf('all-properties', 'group', 'target-key'))
  required('measurement-plan.assignments.preview', '--query-id')
  // Not a requirement: only for some actions, or only with another flag.
  conditional('agent.conversations.list', '--id')
  conditional('query.workspace', 'positional 2')
  conditional('traffic.connect.cloudflare', '--zone-id')
}

export function cliRegistration(parser?: API) {
  api = parser ?? new API()
  try {
    const { analyses, unmatched } = analyzeSpecs()
    assert.deepEqual(unmatched, [])
    checkRecognizer(analyses)
    assert.equal(analyses.length, REGISTERED_CLI_COMMANDS.length)
    const sites = new Map<string, { file: string; start: number }>()
    let checked = 0
    for (const record of analyses) {
      const { spec, source, found } = record
      assert.ok(spec.usage.trim(), 'Empty usage for ' + spec.path.join(' '))
      assert.equal(findCommandSpec(spec.path, REGISTERED_CLI_COMMANDS), spec, 'Unreachable ' + spec.path.join(' '))
      const count = checkReaders(record)
      checked += count
      if (count || found.length) {
        const file = path.relative(process.cwd(), source.sf.fileName).split(path.sep).join('/')
        const start = source.run.getStart()
        sites.set(file + '#' + start, { file, start })
      }
    }
    const problems = analyses.flatMap(({ spec, found }) => found
      .filter(entry => !declares(spec, entry.requirement))
      .map(entry => `${spec.path.join(' ')}: refuses without ${describeRequirement(entry.requirement)} (${entry.at}), but the usage line does not require it: ${commandUsage(spec)}`))
    assert.deepEqual([...new Set(problems)], [])
    return { sites: [...sites.values()], checked, commands: analyses.length }
  } finally {
    parsed.clear()
    functionsByFile.clear()
    if (!parser) api.close()
  }
}
