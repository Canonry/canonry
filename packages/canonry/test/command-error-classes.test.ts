import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * EVERY ERROR A COMMAND THROWS SAYS WHOSE MISTAKE IT IS.
 *
 * The CLI exits 1 for the caller's mistake and 2 for a failure worth retrying,
 * and an agent decides whether to retry from that. A plain `Error` says
 * neither, so the CLI reports it as `CLI_ERROR` with exit 2: a missing
 * `--source` read like an outage. Command code throws `usageError`, a
 * `CliError` with its own code, `systemError` for a real failure, or an
 * `AppError` from contracts, whose 4xx status exits 1 (`exitCodeFor`).
 *
 * A plain `Error` may be thrown only inside a `try` whose `catch` reclassifies
 * it, so it never reaches the reader. The same holds for a schema's `.parse`,
 * which throws a raw `ZodError` for input the caller supplied: command code
 * checks such input with `parseCliInput` (or `safeParse`), or parses inside a
 * `try` whose `catch` reclassifies. A `catch` reclassifies when every `throw`
 * in it is classified; rethrowing the caught error counts only where an
 * `instanceof CliError` (or `AppError`) check has narrowed it. One raw rethrow
 * on any branch lets the plain error through.
 *
 * Command code also leaves printing an error to `runCli` (`src/cli.ts`). A
 * command that printed its own error and set `process.exitCode` returned
 * normally, so `runCli` returned 0 and telemetry counted the failure as a
 * success; no command module calls `printCliError` or sets `process.exitCode`.
 *
 * A `catch` around a call to the API client may wrap what it caught in the
 * command's own code, but not in a fixed exit code: the client already said
 * whether the failure was the caller's (a 4xx refusal, exit 1) or worth a
 * retry (the server down or failing, exit 2). `cdp screenshot` wrapped both in
 * one exit-1 error, so an outage read as a refusal. A throw wraps the cause
 * when it uses the caught error, or a local computed from it such as
 * `describeError(err)`; such a wrap takes its `exitCode` from the cause
 * (`exitCodeFor(err)`), or sits in the `then` branch of an `if` that looked
 * at the cause, where the catch chose it for that cause alone.
 *
 * This reads every module under the command directories.
 */

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
const errorsModule = path.resolve(srcRoot, '../../contracts/src/errors.ts')
const COMMAND_DIRECTORIES = ['commands', 'cli-commands']
/**
 * Assertions about the command table itself, made while the module loads. One
 * failing is a bug in Canonry that every test run catches, never a reader's
 * mistake.
 */
const INVARIANT_FILES = new Set(['cli-commands/technical-aeo.ts'])
const CLASSIFIED_CLASSES = new Set(['CliError', 'AppError'])
/** `usageError`, `systemError`, and every contracts factory that returns an `AppError`. */
const CLASSIFIED_FACTORIES = new Set(['usageError', 'systemError', ...appErrorFactories()])
const SCHEMA_PARSE_METHODS = new Set(['parse', 'parseAsync'])
/** Names a command gives the API client, and the calls that return one. */
const CLIENT_NAMES = new Set(['client', 'apiClient'])
const CLIENT_FACTORIES = new Set(['getClient', 'createApiClient'])
/**
 * The modules that may set `process.exitCode`, each with why no command is
 * left to throw from.
 */
const EXIT_CODE_SETTERS = new Map([
  ['commands/demo.ts', 'the demo server outlives the command; a failed shutdown on Ctrl+C has nothing left to throw to'],
])

interface Finding {
  at: string
  /** True when a surrounding `try` in the same function reclassifies what it catches. */
  reclassified: boolean
}

interface ModuleFindings {
  plainThrows: Finding[]
  schemaParses: Finding[]
  /** Calls to `printCliError`, which only `runCli` makes. */
  localPrints: string[]
  /** Assignments to `process.exitCode`: a command that sets one and returns reads as a success. */
  localExitCodes: string[]
  /** Throws in a `catch` around an API client call that wrap the caught error, each with whether it keeps the cause's exit code. */
  clientCatchWraps: Array<{ at: string; keepsCause: boolean }>
}

function appErrorFactories(): string[] {
  const source = ts.createSourceFile(errorsModule, fs.readFileSync(errorsModule, 'utf8'), ts.ScriptTarget.Latest, true)
  return source.statements.flatMap(statement =>
    ts.isFunctionDeclaration(statement)
      && statement.name
      && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
      && statement.type?.getText(source) === 'AppError'
      ? [statement.name.text]
      : [])
}

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return full.endsWith('.ts') && !full.endsWith('.d.ts') ? [full] : []
  })
}

/** `new Error(…)` or `Error(…)`. */
function isPlainError(expr: ts.Expression): boolean {
  return (ts.isNewExpression(expr) || ts.isCallExpression(expr)) && ts.isIdentifier(expr.expression) && expr.expression.text === 'Error'
}

/** `fooSchema.parse(…)` or `schema.parseAsync(…)`: a schema check that throws a raw `ZodError`. */
function isSchemaParse(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  const { name, expression: receiver } = node.expression
  if (!SCHEMA_PARSE_METHODS.has(name.text)) return false
  const receiverName = ts.isIdentifier(receiver) ? receiver.text : ts.isPropertyAccessExpression(receiver) ? receiver.name.text : ''
  return /(?:^s|S)chema$/.test(receiverName)
}

/** Every `throw` in a node, leaving out nested functions, which throw to their own callers. */
function throwsIn(node: ts.Node, found: ts.ThrowStatement[] = []): ts.ThrowStatement[] {
  if (ts.isThrowStatement(node)) found.push(node)
  ts.forEachChild(node, (child) => {
    if (!ts.isFunctionLike(child)) throwsIn(child, found)
  })
  return found
}

/** `error instanceof CliError`, or a condition that holds only when one does. */
function narrowsToClassified(condition: ts.Expression, binding: string): boolean {
  if (ts.isParenthesizedExpression(condition)) return narrowsToClassified(condition.expression, binding)
  if (!ts.isBinaryExpression(condition)) return false
  switch (condition.operatorToken.kind) {
    case ts.SyntaxKind.AmpersandAmpersandToken:
      return narrowsToClassified(condition.left, binding) || narrowsToClassified(condition.right, binding)
    case ts.SyntaxKind.BarBarToken:
      return narrowsToClassified(condition.left, binding) && narrowsToClassified(condition.right, binding)
    case ts.SyntaxKind.InstanceOfKeyword:
      return ts.isIdentifier(condition.left) && condition.left.text === binding
        && ts.isIdentifier(condition.right) && CLASSIFIED_CLASSES.has(condition.right.text)
    default:
      return false
  }
}

/** Whether a rethrow of the caught error sits under an `if` that narrowed it to a classified error. */
function rethrowsClassified(statement: ts.ThrowStatement, binding: string): boolean {
  let child: ts.Node = statement
  for (let parent = statement.parent; parent && !ts.isCatchClause(parent); child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent) && parent.thenStatement === child && narrowsToClassified(parent.expression, binding)) return true
  }
  return false
}

function isClassifiedThrow(statement: ts.ThrowStatement, binding: string | undefined): boolean {
  const thrown = statement.expression
  if (ts.isNewExpression(thrown) && ts.isIdentifier(thrown.expression) && CLASSIFIED_CLASSES.has(thrown.expression.text)) return true
  if (ts.isCallExpression(thrown) && ts.isIdentifier(thrown.expression) && CLASSIFIED_FACTORIES.has(thrown.expression.text)) return true
  return binding !== undefined && ts.isIdentifier(thrown) && thrown.text === binding && rethrowsClassified(statement, binding)
}

/** A catch reclassifies when it throws, and every throw in it is classified. */
function catchReclassifies(clause: ts.CatchClause): boolean {
  const declaration = clause.variableDeclaration
  const binding = declaration && ts.isIdentifier(declaration.name) ? declaration.name.text : undefined
  const throws = throwsIn(clause.block)
  return throws.length > 0 && throws.every(statement => isClassifiedThrow(statement, binding))
}

/** Whether a `try` in the same function holds the node and its `catch` reclassifies. */
function reclassifiedByCatch(node: ts.Node): boolean {
  let child: ts.Node = node
  for (let parent = node.parent; parent && !ts.isFunctionLike(parent); child = parent, parent = parent.parent) {
    if (ts.isTryStatement(parent) && parent.tryBlock === child && parent.catchClause && catchReclassifies(parent.catchClause)) return true
  }
  return false
}

/** A call on the API client: `client.x(…)`, `deps.client.x(…)` or `getClient().x(…)`. */
function isClientCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false
  const receiver = node.expression.expression
  if (ts.isIdentifier(receiver)) return CLIENT_NAMES.has(receiver.text)
  if (ts.isPropertyAccessExpression(receiver)) return CLIENT_NAMES.has(receiver.name.text)
  return ts.isCallExpression(receiver) && ts.isIdentifier(receiver.expression) && CLIENT_FACTORIES.has(receiver.expression.text)
}

/** Whether a node holds a call on the API client, callbacks included: an awaited one rejects into the same `try`. */
function callsClient(node: ts.Node): boolean {
  return isClientCall(node) || (ts.forEachChild(node, child => callsClient(child) || undefined) ?? false)
}

/** Whether a node mentions any of the names. */
function mentionsAny(node: ts.Node, names: ReadonlySet<string>): boolean {
  return (ts.isIdentifier(node) && names.has(node.text)) || (ts.forEachChild(node, child => mentionsAny(child, names) || undefined) ?? false)
}

/** The caught error's name and every local in the catch computed from it, such as `const msg = describeError(err)`. */
function causeNames(clause: ts.CatchClause): Set<string> {
  const names = new Set<string>()
  const declaration = clause.variableDeclaration
  if (declaration && ts.isIdentifier(declaration.name)) names.add(declaration.name.text)
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && mentionsAny(node.initializer, names)) names.add(node.name.text)
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit)
  }
  visit(clause.block)
  return names
}

/** `new CliError(…)`, `new AppError(…)`, `usageError(…)`, `systemError(…)` or a contracts factory. */
function isClassifiedConstruction(thrown: ts.Expression): boolean {
  if (ts.isNewExpression(thrown)) return ts.isIdentifier(thrown.expression) && CLASSIFIED_CLASSES.has(thrown.expression.text)
  return ts.isCallExpression(thrown) && ts.isIdentifier(thrown.expression) && CLASSIFIED_FACTORIES.has(thrown.expression.text)
}

/** Whether a throw sits in the `then` branch of an `if` that looked at the cause. */
function chosenForCause(statement: ts.ThrowStatement, names: ReadonlySet<string>): boolean {
  let child: ts.Node = statement
  for (let parent = statement.parent; parent && !ts.isCatchClause(parent); child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent) && parent.thenStatement === child && mentionsAny(parent.expression, names)) return true
  }
  return false
}

/**
 * Whether a wrap keeps the cause's exit code: it was chosen for that cause, or
 * it is a `CliError` whose `exitCode` is read from the cause. A factory, or a
 * `CliError` with a fixed (or the default) exit code, says the same thing for
 * every cause.
 */
function keepsCauseExitCode(statement: ts.ThrowStatement, names: ReadonlySet<string>): boolean {
  if (chosenForCause(statement, names)) return true
  const thrown = statement.expression
  if (!ts.isNewExpression(thrown)) return false
  const [options] = thrown.arguments ?? []
  if (!options || !ts.isObjectLiteralExpression(options)) return false
  return options.properties.some(property =>
    ts.isPropertyAssignment(property)
      && ts.isIdentifier(property.name)
      && property.name.text === 'exitCode'
      && mentionsAny(property.initializer, names))
}

/** The plain `Error` throws and schema `.parse` calls in one module, each with whether a catch reclassifies it. */
function findingsIn(fileName: string, text: string): ModuleFindings {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const found: ModuleFindings = { plainThrows: [], schemaParses: [], localPrints: [], localExitCodes: [], clientCatchWraps: [] }
  const at = (node: ts.Node): string => `${fileName}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`
  const finding = (node: ts.Node): Finding => ({ at: at(node), reclassified: reclassifiedByCatch(node) })
  const visit = (node: ts.Node): void => {
    if (ts.isThrowStatement(node) && isPlainError(node.expression)) found.plainThrows.push(finding(node))
    if (isSchemaParse(node)) found.schemaParses.push(finding(node))
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'printCliError') found.localPrints.push(at(node))
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && isProcessExitCode(node.left)) found.localExitCodes.push(at(node))
    if (ts.isTryStatement(node) && node.catchClause && callsClient(node.tryBlock)) {
      const names = causeNames(node.catchClause)
      for (const statement of throwsIn(node.catchClause.block)) {
        // A rethrow keeps the cause as it is, and a refusal that never uses the cause is its own.
        if (!isClassifiedConstruction(statement.expression) || !mentionsAny(statement.expression, names)) continue
        found.clientCatchWraps.push({ at: at(statement), keepsCause: keepsCauseExitCode(statement, names) })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** `process.exitCode`. */
function isProcessExitCode(node: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(node)
    && node.name.text === 'exitCode'
    && ts.isIdentifier(node.expression)
    && node.expression.text === 'process'
}

function commandFindings(): ModuleFindings {
  const found: ModuleFindings = { plainThrows: [], schemaParses: [], localPrints: [], localExitCodes: [], clientCatchWraps: [] }
  for (const directory of COMMAND_DIRECTORIES) {
    for (const file of sourceFiles(path.join(srcRoot, directory))) {
      const relative = path.relative(srcRoot, file)
      if (INVARIANT_FILES.has(relative)) continue
      const module = findingsIn(relative, fs.readFileSync(file, 'utf8'))
      found.plainThrows.push(...module.plainThrows)
      found.schemaParses.push(...module.schemaParses)
      found.localPrints.push(...module.localPrints)
      found.localExitCodes.push(...module.localExitCodes)
      found.clientCatchWraps.push(...module.clientCatchWraps)
    }
  }
  return found
}

const unreclassified = (findings: Finding[]): string[] => findings.filter(entry => !entry.reclassified).map(entry => entry.at)

describe('errors thrown by commands', () => {
  const found = commandFindings()

  it('sees the plain errors and schema parses that a catch reclassifies', () => {
    // A scan that stopped matching would pass the checks below on nothing.
    const files = (findings: Finding[]) => findings.filter(entry => entry.reclassified).map(entry => entry.at.replace(/:\d+$/, ''))
    expect(files(found.plainThrows)).toEqual(expect.arrayContaining(['commands/traffic.ts', 'commands/mcp.ts']))
    expect(files(found.schemaParses)).toEqual(expect.arrayContaining(['commands/ads.ts', 'commands/google-marketing.ts', 'cli-commands/agent.ts']))
  })

  it('never lets a plain Error reach the reader', () => {
    expect(unreclassified(found.plainThrows)).toEqual([])
  })

  it('never lets a schema refusal reach the reader as a raw ZodError', () => {
    expect(unreclassified(found.schemaParses)).toEqual([])
  })

  it('leaves printing an error to the CLI, so its exit code and telemetry see the failure', () => {
    expect(found.localPrints).toEqual([])
  })

  it('leaves the exit code to the CLI: a command throws, never sets process.exitCode and returns', () => {
    const file = (at: string) => at.replace(/:\d+$/, '')
    // The scan still sees the one allowed setter, so an empty result below means something.
    expect(found.localExitCodes.map(file)).toEqual(expect.arrayContaining([...EXIT_CODE_SETTERS.keys()]))
    expect(found.localExitCodes.filter(at => !EXIT_CODE_SETTERS.has(file(at)))).toEqual([])
  })

  it('keeps the exit code the API client gave a failure when a command wraps it in its own code', () => {
    const file = (at: string) => at.replace(/:\d+$/, '')
    // The scan still sees the wraps it should, so an empty result below means something.
    expect(found.clientCatchWraps.map(entry => file(entry.at))).toEqual(expect.arrayContaining(['commands/cdp.ts', 'commands/history.ts']))
    expect(found.clientCatchWraps.filter(entry => !entry.keepsCause).map(entry => entry.at)).toEqual([])
  })
})

describe('what the scan counts as reclassified', () => {
  const plain = (text: string) => findingsIn('snippet.ts', text).plainThrows.map(entry => entry.reclassified)
  const parses = (text: string) => findingsIn('snippet.ts', text).schemaParses.map(entry => entry.reclassified)

  it('takes a catch whose every throw is classified', () => {
    expect(plain(`function f() {
      try { throw new Error('x') } catch (error) {
        if (error instanceof CliError) throw error
        throw usageError('Error: bad input')
      }
    }`)).toEqual([true])
    expect(plain(`function f() {
      try { throw new Error('x') } catch (error) { throw validationError(describeError(error)) }
    }`)).toEqual([true])
  })

  it('refuses a catch that classifies on one branch and rethrows raw on another', () => {
    expect(plain(`function f() {
      try { throw new Error('x') } catch (error) {
        if (error instanceof SyntaxError) throw new CliError({ code: 'X', message: 'x' })
        throw error
      }
    }`)).toEqual([false])
    expect(plain(`function f() {
      try { throw new Error('x') } catch (error) {
        if (error instanceof CliError || error instanceof TypeError) throw error
        throw usageError('Error: bad input')
      }
    }`)).toEqual([false])
  })

  it('counts no throw inside a nested function, which throws to its own caller', () => {
    expect(plain(`function f() {
      try { throw new Error('x') } catch (error) {
        const refuse = () => { throw usageError('Error: bad input') }
        log(error, refuse)
      }
    }`)).toEqual([false])
  })

  it('finds a command that prints its own error', () => {
    expect(findingsIn('snippet.ts', `async function f() {
      try { await run() } catch (error) { printCliError(error, 'json'); process.exitCode = 1 }
    }`).localPrints).toEqual(['snippet.ts:2'])
  })

  it('finds a command that sets process.exitCode, as agent ask did after a failed turn', () => {
    expect(findingsIn('snippet.ts', `async function f() {
      for await (const event of stream()) render(event)
      if (sawStreamError) process.exitCode = EXIT_SYSTEM_ERROR
      const exitCode = 2
      other.exitCode = 1
    }`).localExitCodes).toEqual(['snippet.ts:3'])
  })

  it('finds a wrap around an API client call that fixes the exit code, as cdp screenshot did', () => {
    const wraps = (text: string) => findingsIn('snippet.ts', text).clientCatchWraps.map(entry => entry.keepsCause)
    // Ignores the cause: the default exit code, a fixed one, a factory, or the else branch of a check.
    expect(wraps(`async function f(client: ApiClient) {
      try { await client.cdpScreenshot(query) } catch (err) {
        throw new CliError({ code: 'CDP_SCREENSHOT_FAILED', message: describeError(err) })
      }
    }`)).toEqual([false])
    expect(wraps(`async function f(deps: Deps) {
      try { await deps.client.trigger(name) } catch (err) {
        throw new CliError({ code: 'X', message: describeError(err), exitCode: EXIT_USER_ERROR })
      }
    }`)).toEqual([false])
    expect(wraps(`async function f() {
      try { await Promise.all(names.map(name => getClient().trigger(name))) } catch (err) {
        const msg = describeError(err)
        throw usageError(\`Error: \${msg}\`)
      }
    }`)).toEqual([false])
    expect(wraps(`async function f(client: ApiClient) {
      try { await client.cdpStatus() } catch (err) {
        const msg = describeError(err)
        if (msg.includes('501')) print('not configured')
        else throw new CliError({ code: 'CDP_STATUS_FAILED', message: msg })
      }
    }`)).toEqual([false])
    // Keeps it: the exit code is read from the cause, or the wrap was chosen for one cause.
    expect(wraps(`async function f(client: ApiClient) {
      try { await client.cdpScreenshot(query) } catch (err) {
        throw new CliError({ code: 'CDP_SCREENSHOT_FAILED', message: describeError(err), exitCode: exitCodeFor(err) })
      }
    }`)).toEqual([true])
    expect(wraps(`async function f(client: ApiClient) {
      try { await client.previewApply(config) } catch (err) {
        if (isEndpointMissing(err)) throw new CliError({ code: 'APPLY_PREVIEW_UNSUPPORTED', message: describeError(err) })
        errors.push(describeError(err))
      }
    }`)).toEqual([true])
    // Not a wrap: a rethrow keeps the cause, and a refusal that never uses it is its own.
    expect(wraps(`async function f(client: ApiClient) {
      try { await client.patchProject(name, patch) } catch (error) {
        if (!(error instanceof CliError)) throw error
        const latest = await client.getProject(name)
        if (latest.configRevision !== revision) throw new CliError({ code: 'PROJECT_REVISION_CONFLICT', message: 'changed' })
      }
    }`)).toEqual([])
    // Not around the client: reading a file the caller named is the caller's to fix.
    expect(wraps(`function f(file: string) {
      try { return fs.readFileSync(file, 'utf8') } catch (err) { throw new CliError({ code: 'FILE_READ_ERROR', message: describeError(err) }) }
    }`)).toEqual([])
  })

  it('finds a schema parse outside a reclassifying try, and not one inside', () => {
    expect(parses(`function f(input: unknown) {
      fooSchema.parse(input)
      contracts.barSchema.parseAsync(input)
      try { schema.parse(input) } catch (error) { throw new CliError({ code: 'X', message: describeError(error) }) }
      JSON.parse('{}')
      fooSchema.safeParse(input)
    }`)).toEqual([false, false, true])
  })
})
