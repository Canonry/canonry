import type { CliCommandSpec } from '../../src/cli-dispatch.js'
import { commandOptions, commandUsage } from '../../src/cli-dispatch.js'

/**
 * What a usage line such as `canonry x <project> --id <id> [--limit N]`
 * declares: its positionals and the options a caller must pass. Brackets mark
 * what is optional; a parenthesized group such as `(--token <t> | --token-file <p>)`
 * requires one of its options.
 */
export interface UsageShape {
  required: number
  optional: number
  variadic: boolean
  requiredOptions: string[]
  /** Parenthesized alternatives such as `(--node-key <key>|--url <url>)`: one of each set is required. */
  oneOf: string[][]
}

/** Read the positionals and required options from a usage line such as `canonry x <project> --id <id> [--limit N]`. */
export function usageShape(spec: CliCommandSpec): UsageShape {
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
