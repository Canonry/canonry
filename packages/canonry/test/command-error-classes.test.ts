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
 * those, so it never reaches the reader. This reads every `throw` in the
 * command modules and the command table.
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

interface PlainThrow {
  at: string
  /** True when a surrounding `try` in the same function rethrows a classified error. */
  reclassified: boolean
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

/** `throw new CliError(…)`, `throw usageError(…)` or `throw systemError(…)` anywhere in the node. */
function throwsClassified(node: ts.Node): boolean {
  if (ts.isThrowStatement(node)) {
    const thrown = node.expression
    if (ts.isNewExpression(thrown) && ts.isIdentifier(thrown.expression) && thrown.expression.text === 'CliError') return true
    if (ts.isCallExpression(thrown) && ts.isIdentifier(thrown.expression) && CLASSIFIED_FACTORIES.has(thrown.expression.text)) return true
  }
  return ts.forEachChild(node, throwsClassified) ?? false
}

/** Whether a `try` in the same function holds the throw and its `catch` rethrows a classified error. */
function reclassifiedByCatch(node: ts.Node): boolean {
  let child: ts.Node = node
  for (let parent = node.parent; parent && !ts.isFunctionLike(parent); child = parent, parent = parent.parent) {
    if (ts.isTryStatement(parent) && parent.tryBlock === child && parent.catchClause && throwsClassified(parent.catchClause)) return true
  }
  return false
}

function plainThrows(): PlainThrow[] {
  const found: PlainThrow[] = []
  for (const directory of COMMAND_DIRECTORIES) {
    for (const file of sourceFiles(path.join(srcRoot, directory))) {
      const relative = path.relative(srcRoot, file)
      if (INVARIANT_FILES.has(relative)) continue
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node): void => {
        if (ts.isThrowStatement(node) && isPlainError(node.expression)) {
          const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
          found.push({ at: `${relative}:${line}`, reclassified: reclassifiedByCatch(node) })
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  }
  return found
}

describe('errors thrown by commands', () => {
  const found = plainThrows()

  it('sees the plain errors that a catch reclassifies', () => {
    // A scan that stopped matching would pass the check below on nothing.
    const reclassified = found.filter(entry => entry.reclassified).map(entry => entry.at.replace(/:\d+$/, ''))
    expect(reclassified).toEqual(expect.arrayContaining(['commands/traffic.ts', 'commands/mcp.ts']))
  })

  it('never lets a plain Error reach the reader', () => {
    expect(found.filter(entry => !entry.reclassified).map(entry => entry.at)).toEqual([])
  })
})
