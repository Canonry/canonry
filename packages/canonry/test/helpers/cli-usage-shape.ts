import type { CliCommandSpec } from '../../src/cli-dispatch.js'
import { commandOptions, commandUsage } from '../../src/cli-dispatch.js'

/**
 * What a usage line such as `canonry x <project> --id <id> [--limit N]`
 * declares: its positionals and the options a caller must pass. Brackets mark
 * what is optional; a parenthesized group such as `(--token <t> | --token-file <p>)`
 * requires one of its options, and `(--a <x> | --b)...` one or more of them.
 */
export interface UsageShape {
  required: number
  optional: number
  variadic: boolean
  requiredOptions: string[]
  /** Parenthesized alternatives such as `(--node-key <key>|--url <url>)`: one of each set is required (one or more, with `...` after the group). */
  oneOf: string[][]
}

/**
 * Read the positionals and required options from a usage line such as
 * `canonry x <project> --id <id> [--limit N]`: the command's own by default,
 * or another line written for the same command, such as one a refusal prints.
 * It reads one form. A usage with a form per line goes through `usageForms`:
 * read as one line, the second line's words counted as positionals and its
 * options as required in every form.
 */
export function usageShape(spec: CliCommandSpec, usage: string = commandUsage(spec)): UsageShape {
  if (usage.trim().includes('\n')) throw new Error(`usageShape reads one form; read each line of this usage with usageForms: ${usage}`)
  const options = commandOptions(spec)
  let rest = usage.trim().replace(/^(?:canonry|cnry)\s+/, '')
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
    // A quoted placeholder, such as `"<prompt>"`, is one positional like `<prompt>`.
    const word = rest.slice(index, end).replace(/^(["'])(.+)\1$/, '$2')
    index = end
    if (word.startsWith('--')) {
      const flag = word.slice(2).split('=')[0]!
      if (square === 0) shape.requiredOptions.push(flag)
      previous = takesValue(flag) ? 'option-with-value' : 'other'
      continue
    }
    if (previous === 'option-with-value') { previous = 'other'; continue }
    // `<domain>...` and `<domain...>` both repeat.
    if (word === '...' || word.endsWith('...') || word.endsWith('...>')) {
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

/** Split at each `separator` outside brackets, parentheses and placeholders. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (char === '[' || char === '(' || char === '<') depth++
    else if (char === ']' || char === ')' || char === '>') depth--
    else if (depth === 0 && text.startsWith(separator, index)) {
      parts.push(text.slice(start, index))
      start = index + separator.length
      index += separator.length - 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

/** A positional an option can stand in for: `<project|--all>` or `<project>|--all`. */
const POSITIONAL_OR_OPTION = /<([^<>|\s]+)\|(--[a-z][a-z0-9-]*)>|<([^<>|\s]+)>\|(--[a-z][a-z0-9-]*)/g

/**
 * The first positional an option stands in for, outside brackets and
 * parentheses: in `(--node-key <key>|--url <url>)` the `|` separates two
 * options of one choice, and splitting there broke the choice into two forms.
 */
function positionalOrOption(form: string): RegExpExecArray | undefined {
  POSITIONAL_OR_OPTION.lastIndex = 0
  for (let match = POSITIONAL_OR_OPTION.exec(form); match; match = POSITIONAL_OR_OPTION.exec(form)) {
    let depth = 0
    for (const char of form.slice(0, match.index)) {
      if (char === '[' || char === '(') depth++
      else if (char === ']' || char === ')') depth--
    }
    if (depth === 0) return match
  }
  return undefined
}

/**
 * Each form a usage line offers, read as a usage line of its own. A command
 * may show several: one per line (`canonry history <project> …` and
 * `canonry history --all …`), one per `|` between whole forms (`… --preview …
 * | --preview-token <token> …`, which keep the positionals before the first
 * option), and one for an option that stands in for a positional
 * (`<project|--all>`). A call is complete when it is complete for one form.
 */
export function usageForms(spec: CliCommandSpec, usage: string = commandUsage(spec)): UsageShape[] {
  const forms: string[] = []
  for (const line of usage.split('\n').map(part => part.trim()).filter(Boolean)) {
    let rest = line.replace(/^(?:canonry|cnry)\s+/, '')
    for (const segment of spec.path) rest = rest.replace(new RegExp(`^${segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*`), '')
    const [first, ...others] = splitTopLevel(rest, ' | ')
    const lead = /^(?:[^-[(\s]\S*\s+)*/.exec(first!)?.[0] ?? ''
    forms.push(first!, ...others.map(other => `${lead}${other.trim()}`))
  }
  const expanded = forms.flatMap(form => {
    const match = positionalOrOption(form)
    if (!match) return [form]
    const positional = `<${match[1] ?? match[3]}>`
    const option = match[2] ?? match[4]!
    return [form.replace(match[0], positional), form.replace(match[0], option)]
  })
  return expanded.map(form => usageShape(spec, `canonry ${spec.path.join(' ')} ${form}`))
}
