import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { ZodError } from 'zod'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// The Advanced Measurement operations are probed by running each with no
// input file, so the client they would call answers every method with `{}`.
vi.mock('../src/client.js', () => ({
  createApiClient: () => new Proxy({}, { get: () => async () => ({}) }),
}))

const { REGISTERED_CLI_COMMANDS } = await import('../src/cli-commands.js')
const { commandOptions, commandUsage } = await import('../src/cli-dispatch.js')
const { ADVANCED_MEASUREMENT_OPERATIONS, runAdvancedMeasurementOperation } = await import('../src/commands/measurement-plan.js')
type CliCommandSpec = (typeof REGISTERED_CLI_COMMANDS)[number]

/**
 * EVERY `canonry …` COMMAND A REFUSAL OR REMEDIATION NAMES MUST RUN AS WRITTEN.
 *
 * Errors and doctor checks end with a next step, and an agent runs that step
 * verbatim. A command that no longer exists, misses a required argument, or
 * passes an option the command does not take sends the reader to a second
 * refusal. This guard reads every string literal in the packages that write
 * those messages, finds each command in it, and checks the command against
 * the CLI catalog: the command exists, every required positional and option
 * is present, and every option is one the command accepts. Placeholders such
 * as `<project>` stand for a value and pass.
 *
 * A command is found three ways: inside backticks anywhere in a string
 * (`From the CLI: \`canonry gbp connect <project>\``), inside double quotes
 * (`Run "canonry gbp connect <project>" first.`), or as a whole string that
 * is a command (a constant the message wraps in backticks later).
 * Comments are not read, and OpenAPI descriptions are left out: they
 * document an endpoint rather than tell a reader what to run next.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SCANNED_ROOTS = ['packages/contracts/src', 'packages/api-routes/src']
const UNSCANNED_FILES = new Set([
  'packages/api-routes/src/openapi.ts',
  'packages/api-routes/src/openapi-schemas.ts',
])
/**
 * Commands whose name is computed at run time, so no string holds it whole.
 * Each entry is a file whose dynamic command was checked by hand.
 */
const DYNAMIC_COMMAND_FILES = new Set([
  // `canonry ${syncCommand(prefix)} <project>`: syncCommand maps each API host table to its own sync command.
  'packages/api-routes/src/doctor/checks/api-hosts.ts',
])

interface FoundCommand {
  file: string
  line: number
  command: string
}

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(full))
    else if (full.endsWith('.ts') && !full.endsWith('.d.ts')) out.push(full)
  }
  return out
}

/** The text of a string literal, with each `${…}` of a template replaced by `<value>`. */
function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map(span => `<value>${span.literal.text}`).join('')
  return null
}

function commandsInText(text: string): string[] {
  const commands = [
    ...[...text.matchAll(/`(canonry [^`]+)`/g)].map(match => match[1]!),
    // Older messages quote the command instead: `Run "canonry gbp connect" first.`
    ...[...text.matchAll(/"(canonry [^"]+)"/g)].map(match => match[1]!),
  ]
  if (commands.length === 0 && /^canonry [a-z]/.test(text)) commands.push(text)
  // `canonry stop && canonry start` names two commands.
  return commands.flatMap(command => command.split(/\s*(?:&&|;|\|\|)\s*/)).map(command => command.trim()).filter(Boolean)
}

function findCommands(): FoundCommand[] {
  const found: FoundCommand[] = []
  for (const root of SCANNED_ROOTS) {
    for (const file of sourceFiles(path.join(repoRoot, root))) {
      const relative = path.relative(repoRoot, file)
      if (UNSCANNED_FILES.has(relative)) continue
      const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true)
      const visit = (node: ts.Node): void => {
        const text = literalText(node)
        if (text !== null) {
          for (const command of commandsInText(text)) {
            found.push({ file: relative, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, command })
          }
          if (ts.isTemplateExpression(node)) node.templateSpans.forEach(span => visit(span.expression))
          return
        }
        ts.forEachChild(node, visit)
      }
      visit(source)
    }
  }
  return found
}

/** Split a command like a shell: quotes group words, and a `<placeholder>` is one word. */
function shellWords(command: string): string[] {
  const words: string[] = []
  let current = ''
  let quote: string | null = null
  let inWord = false
  for (const char of command) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '\'' || char === '"') {
      quote = char
      inWord = true
      continue
    }
    if (/\s/.test(char)) {
      if (inWord) words.push(current)
      current = ''
      inWord = false
      continue
    }
    current += char
    inWord = true
  }
  if (inWord) words.push(current)
  return words
}

interface UsageShape {
  required: number
  optional: number
  variadic: boolean
  requiredOptions: string[]
  /** Parenthesized alternatives such as `(--node-key <key>|--url <url>)`: one of each set is required. */
  oneOf: string[][]
}

/** Read the positionals and required options from a usage line such as `canonry x <project> --id <id> [--limit N]`. */
function usageShape(spec: CliCommandSpec): UsageShape {
  const options = commandOptions(spec)
  let rest = commandUsage(spec).trim().replace(/^canonry\s+/, '')
  for (const segment of spec.path) rest = rest.replace(new RegExp(`^${segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`), '')
  const shape: UsageShape = { required: 0, optional: 0, variadic: false, requiredOptions: [], oneOf: [] }
  let square = 0
  let index = 0
  let previous: 'option-with-value' | 'positional' | 'other' = 'other'
  const takesValue = (flag: string) => options[flag]?.type === 'string'
  while (index < rest.length) {
    const char = rest[index]!
    if (/\s/.test(char)) { index++; continue }
    if (char === '[') { square++; index++; continue }
    if (char === ']') { square--; index++; continue }
    if (char === '(') {
      const close = rest.indexOf(')', index)
      const group = rest.slice(index + 1, close < 0 ? rest.length : close)
      const alternatives = group.split('|').map(part => part.trim())
      if (square === 0 && alternatives.length > 1 && alternatives.every(part => part.startsWith('--'))) {
        shape.oneOf.push(alternatives.map(part => part.split(/\s+/)[0]!.slice(2)))
      }
      index = close < 0 ? rest.length : close + 1
      previous = 'other'
      continue
    }
    let end = index
    while (end < rest.length && !/[\s[\]()]/.test(rest[end]!)) end++
    const word = rest.slice(index, end)
    index = end
    if (word.startsWith('--')) {
      const flag = word.slice(2).split('=')[0]!
      if (square === 0) shape.requiredOptions.push(flag)
      previous = takesValue(flag) ? 'option-with-value' : 'other'
      continue
    }
    if (previous === 'option-with-value') { previous = 'other'; continue }
    if (word === '...' || word.endsWith('...')) {
      if (previous === 'positional' || word !== '...') shape.variadic = true
      if (word === '...') continue
    }
    if (word.startsWith('<') || word === '-' || /^[a-z][a-z0-9-]*$/.test(word)) {
      if (square === 0) shape.required++
      else shape.optional++
      previous = 'positional'
      continue
    }
    previous = 'other'
  }
  return shape
}

const SPECS = [...REGISTERED_CLI_COMMANDS].sort((left, right) => right.path.length - left.path.length)

/**
 * `measurement-plan advanced <project> <operation> [<json|->]` reads an input
 * file whose need depends on the operation, which its usage line cannot say.
 * Each operation is run once with no file: one whose input check refuses that
 * needs the file in every command that names it.
 */
async function advancedOperationsNeedingInput(): Promise<Set<string>> {
  const needing = new Set<string>()
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
  try {
    for (const operation of ADVANCED_MEASUREMENT_OPERATIONS) {
      try {
        await runAdvancedMeasurementOperation('project', operation, undefined, 'json')
      } catch (error) {
        if (!(error instanceof ZodError)) throw error
        needing.add(operation)
      }
    }
  } finally {
    log.mockRestore()
    write.mockRestore()
  }
  return needing
}

let ADVANCED_INPUT_REQUIRED = new Set<string>()

/** Why a command would not run as written, or null when it would. */
function commandProblem(command: string): string | null {
  const words = shellWords(command)
  if (words[0] !== 'canonry') return 'does not start with canonry'
  const args = words.slice(1)
  const spec = SPECS.find(candidate => candidate.path.every((segment, index) => args[index] === segment))
  if (!spec) return `no command "${args.filter(arg => !arg.startsWith('-')).slice(0, 3).join(' ')}"`
  const options = commandOptions(spec)
  const given = args.slice(spec.path.length)
  const positionals: string[] = []
  const flags = new Set<string>()
  for (let index = 0; index < given.length; index++) {
    const word = given[index]!
    if (!word.startsWith('--')) {
      positionals.push(word)
      continue
    }
    const [flag, inline] = word.slice(2).split(/=(.*)/s)
    const option = options[flag!]
    if (!option) return `${spec.path.join(' ')} takes no --${flag}`
    flags.add(flag!)
    if (option.type === 'string' && inline === undefined) {
      const value = given[index + 1]
      if (value === undefined || value.startsWith('--')) return `--${flag} needs a value`
      index++
    }
  }
  const shape = usageShape(spec)
  if (positionals.length < shape.required) {
    return `${spec.path.join(' ')} needs ${shape.required} positional ${shape.required === 1 ? 'argument' : 'arguments'} (usage: ${commandUsage(spec)}), got ${positionals.length}`
  }
  if (!shape.variadic && positionals.length > shape.required + shape.optional) {
    return `${spec.path.join(' ')} takes at most ${shape.required + shape.optional} positional arguments (usage: ${commandUsage(spec)}), got ${positionals.length}`
  }
  const missing = shape.requiredOptions.filter(flag => !flags.has(flag))
  if (missing.length > 0) return `${spec.path.join(' ')} needs ${missing.map(flag => `--${flag}`).join(', ')} (usage: ${commandUsage(spec)})`
  const unmet = shape.oneOf.find(alternatives => !alternatives.some(flag => flags.has(flag)))
  if (unmet) return `${spec.path.join(' ')} needs one of ${unmet.map(flag => `--${flag}`).join(', ')}`
  if (spec.path.join(' ') === 'measurement-plan advanced' && ADVANCED_INPUT_REQUIRED.has(positionals[1]!) && positionals.length < 3) {
    return `measurement-plan advanced ${positionals[1]} needs its input file (<json|->)`
  }
  return null
}

describe('commands named in refusals and remediations', () => {
  const found = findCommands()

  beforeAll(async () => {
    ADVANCED_INPUT_REQUIRED = await advancedOperationsNeedingInput()
  })

  it('finds the commands it is meant to check', () => {
    // A scan that silently stops matching would pass every check below.
    expect(found.length).toBeGreaterThan(100)
    expect(found.some(entry => entry.command.startsWith('canonry seo profile set '))).toBe(true)
    expect(found.some(entry => entry.command.startsWith('canonry settings google '))).toBe(true)
  })

  it('every command exists and is complete as written', () => {
    const problems: string[] = []
    for (const entry of found) {
      const head = shellWords(entry.command)[1] ?? ''
      if (head.startsWith('<')) {
        if (!DYNAMIC_COMMAND_FILES.has(entry.file)) problems.push(`${entry.file}:${entry.line} \`${entry.command}\`: the command name is computed; check it by hand and list the file in DYNAMIC_COMMAND_FILES`)
        continue
      }
      const problem = commandProblem(entry.command)
      if (problem) problems.push(`${entry.file}:${entry.line} \`${entry.command}\`: ${problem}`)
    }
    expect(problems).toEqual([])
  })

  it('reads commands in double quotes as well as backticks', () => {
    expect(commandsInText('No GBP connection. Run "canonry gbp connect" first, or `canonry gbp accounts <project>`.'))
      .toEqual(['canonry gbp accounts <project>', 'canonry gbp connect'])
    // The quoted form is checked like any other: this one names no project.
    expect(commandProblem('canonry gbp connect')).toMatch(/needs 1 positional/)
  })

  it('knows which Advanced operations need an input file', () => {
    expect([...ADVANCED_INPUT_REQUIRED]).toEqual(expect.arrayContaining(['query-preview', 'query-commit', 'draft-action']))
    expect(ADVANCED_INPUT_REQUIRED.has('query-workspace')).toBe(false)
    expect(ADVANCED_INPUT_REQUIRED.has('draft')).toBe(false)
  })

  it('catches the mistakes it exists for', () => {
    expect(commandProblem('canonry gbp connect <project>')).toBeNull()
    expect(commandProblem('canonry measurement-plan advanced <project> query-preview')).toMatch(/needs its input file/)
    expect(commandProblem('canonry measurement-plan advanced <project> query-preview <change.json>')).toBeNull()
    expect(commandProblem('canonry measurement-plan advanced <project> query-workspace')).toBeNull()
    expect(commandProblem('canonry gbp connect')).toMatch(/needs 1 positional/)
    expect(commandProblem('canonry gbp conect <project>')).toMatch(/no command/)
    expect(commandProblem('canonry gbp connect <project> --typo x')).toMatch(/takes no --typo/)
    expect(commandProblem('canonry settings google --client-id <id>')).toMatch(/needs --client-secret/)
    expect(commandProblem("canonry seo run cancel 'my project' <run-id>")).toBeNull()
  })
})
