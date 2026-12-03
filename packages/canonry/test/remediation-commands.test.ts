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
const { usageShape } = await import('./helpers/cli-usage-shape.js')
const { ADVANCED_MEASUREMENT_OPERATIONS, runAdvancedMeasurementOperation } = await import('../src/commands/measurement-plan.js')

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
 * A command is found wherever a string names the binary, as `canonry` or as
 * its short alias `cnry`: inside backticks (`From the CLI: \`canonry gbp
 * connect <project>\``), inside double quotes (`Run "canonry gbp connect
 * <project>" first.`), or bare in the text, in parentheses (`(canonry run
 * <project>)`) or in a sentence (`Set it again with canonry schedule set …`).
 * A bare command ends where prose resumes: a comma, semicolon, dash or full
 * stop, the parenthesis around it, or the next command. A reader cannot tell
 * where one ends either when prose follows with no break, so the guard reads
 * the words that follow as the command's and a message must set the command
 * apart, in backticks. Mid-sentence, only a real command root (`canonry
 * schedule …`, not `canonry image`) starts one; a string that begins with the
 * binary is read as a command (a constant the message wraps in backticks
 * later). Comments are not read, and OpenAPI descriptions are left out: they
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

/** The CLI's binary, by its full name or its short alias: the package installs both. */
const BINARY = '(?:canonry|cnry)'
/** A command in backticks, and one in double quotes: each read whole by its own rule. */
const IN_BACKTICKS = new RegExp('`(' + BINARY + ' [^`]+)`', 'g')
const IN_QUOTES = new RegExp('"(' + BINARY + ' [^"]+)"', 'g')
/** Where a bare command starts: the binary as a word of its own, not `canonry-mcp`, `~/.canonry` or `@canonry/…`. */
// A command after an unclosed backtick or quote goes on in another string joined to this one, so this literal cannot show it whole.
const BARE_START = new RegExp('(?<![\\w./@$`"-])' + BINARY + ' (?=[a-z])', 'g')
/** A command starting at this space, alone or after a conjunction: `… <project> or canonry …`. */
const NEXT_COMMAND = new RegExp(String.raw`^\s+(?:(?:or|and|then)\s+)?${BINARY} [a-z<]`)
/** The first words of every registered command, so mid-sentence `canonry image` or `canonry is` is not read as one. */
const COMMAND_ROOTS = new Set(REGISTERED_CLI_COMMANDS.map(spec => spec.path[0]!))

/**
 * Where a bare command that starts at `start` ends: where prose resumes. A
 * quoted word (`'my project'`, `"<prompt>"`) is part of the command, and so
 * is usage syntax (`[--limit <n>]`, `(--a <x> | --b <y>)`); a parenthesis
 * that opens prose (` (the token it returns)`) or closes one opened before
 * the command ends it.
 */
function bareCommandEnd(text: string, start: number): number {
  let depth = 0
  let quote: string | null = null
  for (let index = start; index < text.length; index++) {
    const char = text[index]!
    const next = text[index + 1] ?? ''
    if (quote) {
      if (char === quote) quote = null
      continue
    }
    // A quote opens a quoted word only where a word starts; `project's` is prose.
    if ((char === '\'' || char === '"') && /[\s=]/.test(text[index - 1] ?? ' ')) {
      quote = char
      continue
    }
    if (char === '\n' || char === '`') return index
    if (char === '(') {
      if (/\s/.test(text[index - 1] ?? '') && !/[-<]/.test(next)) return index
      depth++
      continue
    }
    if (char === ')') {
      if (depth === 0) return index
      depth--
      continue
    }
    if ((char === ',' || char === ';') && /\s/.test(next)) return index
    if (char === '.' && (next === '' || /\s/.test(next))) return index
    if (char === ' ' && text.startsWith(' — ', index)) return index
    // `… <project> or canonry …`: the next command starts, and so does the one after a conjunction.
    if (/\s/.test(char) && NEXT_COMMAND.test(text.slice(index))) return index
  }
  return text.length
}

/** Commands written bare in the text, outside backticks and double quotes. */
function bareCommands(text: string): string[] {
  // A delimited command is read whole by its own rule; blank it so no part of it is read again.
  const rest = text.replace(IN_BACKTICKS, match => ' '.repeat(match.length)).replace(IN_QUOTES, match => ' '.repeat(match.length))
  const commands: string[] = []
  for (const match of rest.matchAll(BARE_START)) {
    const start = match.index!
    const root = /^\S+ ([^\s,;.)]+)/.exec(rest.slice(start))?.[1] ?? ''
    // A string that begins with the binary is a command; mid-sentence, only a real root starts one.
    if (start > 0 && !COMMAND_ROOTS.has(root)) continue
    const command = rest.slice(start, bareCommandEnd(rest, start)).trim()
    if (command.includes(' ')) commands.push(command)
  }
  return commands
}

function commandsInText(text: string): string[] {
  const commands = [
    ...[...text.matchAll(IN_BACKTICKS)].map(match => match[1]!),
    // Older messages quote the command instead: `Run "canonry gbp connect" first.`
    ...[...text.matchAll(IN_QUOTES)].map(match => match[1]!),
    ...bareCommands(text),
  ]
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
  if (words[0] !== 'canonry' && words[0] !== 'cnry') return 'does not start with canonry'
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

  it('reads bare commands, in parentheses or in a sentence, and the cnry alias', () => {
    // In parentheses, the closing parenthesis ends the command; in a sentence, a comma or full stop does.
    expect(commandsInText('Save a new key (canonry settings provider openai --api-key <key>) to retry.')).toEqual(['canonry settings provider openai --api-key <key>'])
    expect(commandsInText('Run canonry gbp sync demo, then wait.')).toEqual(['canonry gbp sync demo'])
    expect(commandsInText('Set it again with canonry schedule set demo --kind seo-sync.')).toEqual(['canonry schedule set demo --kind seo-sync'])
    expect(commandProblem('canonry schedule set demo --kind seo-sync')).toMatch(/needs one of --preset/)
    // A conjunction before the binary starts the next command.
    expect(commandsInText('Run canonry stop or canonry start.')).toEqual(['canonry stop', 'canonry start'])
    // The short alias is the same binary, and is checked the same way.
    expect(commandsInText('Record each WordPress gap with `cnry traffic declare-gap`.')).toEqual(['cnry traffic declare-gap'])
    expect(commandProblem('cnry traffic declare-gap')).toMatch(/needs 1 positional/)
    // Mid-sentence, prose that names the product is not a command.
    expect(commandsInText('The canonry image ships with Chrome.')).toEqual([])
    // A string that begins with the binary is a command another string wraps.
    expect(commandsInText('canonry doctor --project demo')).toEqual(['canonry doctor --project demo'])
    // Half of a command joined to another string is not read: the rest of it is in the other string.
    expect(commandsInText('After deploy, check `canonry doctor --project ')).toEqual([])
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
