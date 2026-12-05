import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { REGISTERED_CLI_COMMANDS } from '../src/cli-commands.js'
import { commandUsage } from '../src/cli-dispatch.js'
import { usageShape } from './helpers/cli-usage-shape.js'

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
 * action, is not a requirement. `if (!a && !b) throw …` requires one of the
 * two, which the usage line shows as `(--a <x> | --b <y>)`.
 *
 * What it cannot see: a requirement enforced by a schema (`safeParse`) or by
 * the API, a value checked after it is reassigned (a password read from either
 * of two options), or a function it cannot resolve by name. Those still need
 * review.
 */

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
const SPEC_DIRECTORY = path.join(srcRoot, 'cli-commands')
/** How many calls deep the analysis follows the command's values. */
const MAX_DEPTH = 4

type CliCommandSpec = (typeof REGISTERED_CLI_COMMANDS)[number]
type Fn = ts.FunctionDeclaration | ts.ArrowFunction | ts.FunctionExpression | ts.MethodDeclaration

/** One option (or one of several), or one positional, that a command refuses to run without. */
type Requirement = { options: string[] } | { positional: number }

interface Found {
  requirement: Requirement
  /** `file:line` of the refusal. */
  at: string
}

const parsed = new Map<string, ts.SourceFile | undefined>()
function sourceFile(file: string): ts.SourceFile | undefined {
  if (!parsed.has(file)) {
    parsed.set(file, fs.existsSync(file) ? ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true) : undefined)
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
          if (!ts.isIdentifier(element.name) || element.name.text !== name) continue
          const exported = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : name
          imported = { file: relativeModule(sf, specifier.text), name: exported }
        }
      }
    }
    ts.forEachChild(node, findDynamic)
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
  /** Variables and parameters that hold an option's value, as variable -> option. */
  values: Map<string, string>
  /** Objects whose properties hold options' values, as variable -> property -> option. */
  objects: Map<string, Map<string, string>>
  /** A generated command's own values, such as `action` in `.map(action => ({ path: ['x', action], … }))`. */
  bindings: ReadonlyMap<string, string>
}

/** Calls whose second argument names the option they read. */
const OPTION_READERS = new Set(['getString', 'getStringArray', 'getBoolean', 'parseIntegerOption', 'requireStringOption'])

/** The option an expression's value comes from, if it reads one unchanged. */
function optionOf(expr: ts.Expression, scope: Scope): string | undefined {
  const value = unwrap(expr)
  if (ts.isCallExpression(value)) {
    const callee = value.expression
    if (ts.isIdentifier(callee) && OPTION_READERS.has(callee.text)) {
      const key = value.arguments[1]
      return key && ts.isStringLiteral(key) ? key.text : undefined
    }
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'trim') return optionOf(callee.expression, scope)
    return undefined
  }
  if (ts.isIdentifier(value)) return scope.values.get(value.text)
  if (ts.isPropertyAccessExpression(value)) {
    if (value.name.text === 'length') return optionOf(value.expression, scope)
    const base = unwrap(value.expression)
    if (ts.isIdentifier(base)) return scope.objects.get(base.text)?.get(value.name.text)
  }
  return undefined
}

/** The options an object's properties hold: `{ appPassword: getString(input.values, 'app-password'), url }`. */
function objectOptions(expr: ts.Expression, scope: Scope): Map<string, string> {
  const value = unwrap(expr)
  if (ts.isIdentifier(value)) return new Map(scope.objects.get(value.text) ?? [])
  const options = new Map<string, string>()
  if (!ts.isObjectLiteralExpression(value)) return options
  for (const property of value.properties) {
    if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
      const option = optionOf(property.initializer, scope)
      if (option) options.set(property.name.text, option)
    } else if (ts.isShorthandPropertyAssignment(property)) {
      const option = scope.values.get(property.name.text)
      if (option) options.set(property.name.text, option)
    } else if (ts.isSpreadAssignment(property)) {
      for (const [key, option] of objectOptions(property.expression, scope)) options.set(key, option)
    }
  }
  return options
}

/** Bind destructured names, `{ a, b: c }`, to the options the object's properties hold. Defaulted names hold no requirement. */
function bindPattern(pattern: ts.ObjectBindingPattern, properties: Map<string, string>, scope: Scope): void {
  for (const element of pattern.elements) {
    if (element.initializer || !ts.isIdentifier(element.name)) continue
    const key = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : element.name.text
    const option = properties.get(key)
    if (option) scope.values.set(element.name.text, option)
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

/** What `if (condition) throw …` refuses without: each entry is one option, or several of which one is enough. */
function refusedWithout(condition: ts.Expression, scope: Scope): string[][] {
  const value = unwrap(condition)
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.ExclamationToken) {
    const option = optionOf(value.operand, scope)
    return option ? [[option]] : []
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
    const right = unwrap(value.right)
    const empty = right.kind === ts.SyntaxKind.NullKeyword
      || (ts.isIdentifier(right) && right.text === 'undefined')
      || (ts.isNumericLiteral(right) && right.text === '0')
    const option = empty ? optionOf(value.left, scope) : undefined
    return option ? [[option]] : []
  }
  return []
}

function throwsAtOnce(statement: ts.Statement): boolean {
  return ts.isThrowStatement(statement) || (ts.isBlock(statement) && statement.statements.some(ts.isThrowStatement))
}

function containsReturn(node: ts.Node): boolean {
  if (ts.isReturnStatement(node)) return true
  if (ts.isFunctionLike(node)) return false
  return ts.forEachChild(node, containsReturn) ?? false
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
    if (ts.isFunctionLike(node)) return ts.forEachChild(node, child => visit(child, true))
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
    if (ts.isSwitchStatement(node) || ts.isIterationStatement(node, false) || ts.isCatchClause(node)) {
      return ts.forEachChild(node, child => visit(child, true))
    }
    if (ts.isVariableDeclaration(node) && node.initializer) {
      visit(node.initializer, branch)
      if (ts.isIdentifier(node.name)) {
        const option = optionOf(node.initializer, scope)
        if (option) scope.values.set(node.name.text, option)
        const properties = objectOptions(node.initializer, scope)
        if (properties.size > 0) scope.objects.set(node.name.text, properties)
      } else if (ts.isObjectBindingPattern(node.name)) {
        bindPattern(node.name, objectOptions(node.initializer, scope), scope)
      }
      return
    }
    if (ts.isCallExpression(node)) {
      ts.forEachChild(node, child => visit(child, branch))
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
    ts.forEachChild(node, child => visit(child, branch))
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
    const properties = objectOptions(value, caller)
    if (ts.isObjectBindingPattern(parameter.name)) return bindPattern(parameter.name, properties, scope)
    if (!ts.isIdentifier(parameter.name)) return
    const name = parameter.name.text
    if (caller.input !== undefined && ts.isIdentifier(value) && value.text === caller.input) scope.input = name
    const option = optionOf(value, caller)
    if (option) scope.values.set(name, option)
    if (properties.size > 0) scope.objects.set(name, properties)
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
      ts.forEachChild(node, visit)
      if (!ts.isObjectLiteralExpression(node)) return
      const property = (key: string) => node.properties.find(candidate => candidate.name && ts.isIdentifier(candidate.name) && candidate.name.text === key)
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
    analyses.push({ spec, found })
  }
  return { analyses, unmatched }
}

function declares(spec: CliCommandSpec, requirement: Requirement): boolean {
  const shape = usageShape(spec)
  if ('positional' in requirement) return requirement.positional < shape.required
  const { options } = requirement
  if (options.length === 1) return shape.requiredOptions.includes(options[0]!)
  return options.some(option => shape.requiredOptions.includes(option))
    || shape.oneOf.some(group => options.every(option => group.includes(option)))
}

function describeRequirement(requirement: Requirement): string {
  if ('positional' in requirement) return `positional ${requirement.positional + 1}`
  return requirement.options.map(option => `--${option}`).join(' or ')
}

const { analyses, unmatched } = analyzeSpecs()
const requirementsOf = (id: string) => {
  const analysis = analyses.find(candidate => candidate.spec.path.join('.') === id)
  if (!analysis) throw new Error(`no analysis for ${id}`)
  return analysis.found.map(entry => describeRequirement(entry.requirement))
}

describe('CLI usage lines show what each command requires', () => {
  it('finds the source of every registered command', () => {
    expect(unmatched).toEqual([])
    expect(analyses).toHaveLength(REGISTERED_CLI_COMMANDS.length)
  })

  it('sees requirements at each depth it claims to follow', () => {
    // In `run`, through an `if (!value) throw` and through a generated action.
    expect(requirementsOf('traffic.connect.wordpress')).toContain('--url')
    expect(requirementsOf('agent.conversations.show')).toContain('--id')
    expect(requirementsOf('query.preview')).toContain('positional 2')
    // In the command module: an option object, a variable copied from it, and a helper there.
    expect(requirementsOf('ga.connect')).toContain('--property-id')
    expect(requirementsOf('wordpress.connect')).toContain('--app-password')
    expect(requirementsOf('ads.campaign.create')).toContain('--input')
    // One of two options.
    expect(requirementsOf('bing.connect')).toContain('--api-key or --use-saved-key')
    // Not a requirement: only for some actions, or only with another flag.
    expect(requirementsOf('agent.conversations.list')).not.toContain('--id')
    expect(requirementsOf('query.workspace')).not.toContain('positional 2')
    expect(requirementsOf('traffic.connect.cloudflare')).not.toContain('--zone-id')
  })

  it('shows every requirement as required in the usage line', () => {
    const problems = analyses.flatMap(({ spec, found }) => found
      .filter(entry => !declares(spec, entry.requirement))
      .map(entry => `${spec.path.join(' ')}: refuses without ${describeRequirement(entry.requirement)} (${entry.at}), but the usage line does not require it: ${commandUsage(spec)}`))
    expect([...new Set(problems)]).toEqual([])
  })
})
