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
 * A plain `Error` may be thrown only inside a `try` whose `catch` throws one of
 * those, so it never reaches the reader. The same holds for a schema's
 * `.parse`, which throws a raw `ZodError` for input the caller supplied:
 * command code checks such input with `parseCliInput` (or `safeParse`), or
 * parses inside such a `try`.
 *
 * This reads every module under the command directories.
 */

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src')
const COMMAND_DIRECTORIES = ['commands', 'cli-commands']
/**
 * Assertions about the command table itself, made while the module loads. One
 * failing is a bug in Canonry that every test run catches, never a reader's
 * mistake.
 */
const INVARIANT_FILES = new Set(['cli-commands/technical-aeo.ts'])
const CLASSIFIED_FACTORIES = new Set(['usageError', 'systemError'])
const SCHEMA_PARSE_METHODS = new Set(['parse', 'parseAsync'])

interface Finding {
  at: string
  /** True when a surrounding `try` in the same function rethrows a classified error. */
  reclassified: boolean
}

interface ModuleFindings {
  plainThrows: Finding[]
  schemaParses: Finding[]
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

/** `throw new CliError(…)`, `throw usageError(…)` or `throw systemError(…)` anywhere in the node. */
function throwsClassified(node: ts.Node): boolean {
  if (ts.isThrowStatement(node)) {
    const thrown = node.expression
    if (ts.isNewExpression(thrown) && ts.isIdentifier(thrown.expression) && thrown.expression.text === 'CliError') return true
    if (ts.isCallExpression(thrown) && ts.isIdentifier(thrown.expression) && CLASSIFIED_FACTORIES.has(thrown.expression.text)) return true
  }
  return ts.forEachChild(node, throwsClassified) ?? false
}

/** Whether a `try` in the same function holds the node and its `catch` rethrows a classified error. */
function reclassifiedByCatch(node: ts.Node): boolean {
  let child: ts.Node = node
  for (let parent = node.parent; parent && !ts.isFunctionLike(parent); child = parent, parent = parent.parent) {
    if (ts.isTryStatement(parent) && parent.tryBlock === child && parent.catchClause && throwsClassified(parent.catchClause)) return true
  }
  return false
}

/** The plain `Error` throws and schema `.parse` calls in one module, each with whether a catch reclassifies it. */
function findingsIn(fileName: string, text: string): ModuleFindings {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const found: ModuleFindings = { plainThrows: [], schemaParses: [] }
  const finding = (node: ts.Node): Finding => ({
    at: `${fileName}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
    reclassified: reclassifiedByCatch(node),
  })
  const visit = (node: ts.Node): void => {
    if (ts.isThrowStatement(node) && isPlainError(node.expression)) found.plainThrows.push(finding(node))
    if (isSchemaParse(node)) found.schemaParses.push(finding(node))
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

function commandFindings(): ModuleFindings {
  const found: ModuleFindings = { plainThrows: [], schemaParses: [] }
  for (const directory of COMMAND_DIRECTORIES) {
    for (const file of sourceFiles(path.join(srcRoot, directory))) {
      const relative = path.relative(srcRoot, file)
      if (INVARIANT_FILES.has(relative)) continue
      const module = findingsIn(relative, fs.readFileSync(file, 'utf8'))
      found.plainThrows.push(...module.plainThrows)
      found.schemaParses.push(...module.schemaParses)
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
})

describe('what the scan counts as reclassified', () => {
  const parses = (text: string) => findingsIn('snippet.ts', text).schemaParses.map(entry => entry.reclassified)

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
