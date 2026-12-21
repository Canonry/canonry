import { readFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { compile } from 'tailwindcss'

const stylesPath = resolve(import.meta.dirname, '../src/styles.css')
const tailwindRoot = resolve(import.meta.dirname, '../node_modules/tailwindcss')

async function loadTailwindStylesheet(id: string) {
  if (['./geist.css', './tokens.css', './report-polish.css', './check-breakdown.css', './competitors.css'].includes(id)) {
    const path = resolve(dirname(stylesPath), id)
    return { path, base: dirname(path), content: await readFile(path, 'utf8') }
  }
  if (id !== 'tailwindcss' && !id.startsWith('tailwindcss/')) {
    throw new Error(`Unexpected stylesheet import: ${id}`)
  }

  const filename = id === 'tailwindcss'
    ? 'index.css'
    : `${id.slice('tailwindcss/'.length)}.css`
  const path = resolve(tailwindRoot, filename)
  return {
    path,
    base: dirname(path),
    content: await readFile(path, 'utf8'),
  }
}

export async function compileAppStyles(candidates: string[]) {
  const compiler = await compile(await readFile(stylesPath, 'utf8'), {
    from: stylesPath,
    base: dirname(stylesPath),
    loadStylesheet: loadTailwindStylesheet,
  })

  return compiler.build(candidates)
}

/** Bounded parser for compiled component rules, including selector lists and at-rule context. */
export type CompiledRule = { selector: string; context: string[]; declarations: [string, string][] }
export function parseCompiledCss(input: string): CompiledRule[] {
  const css = input.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: CompiledRule[] = []
  const normalize = (value: string) => value.trim().replace(/\s+/g, ' ')
  function scan(start: number, end: number, context: string[], selector?: string) {
    let token = start, quote = '', parentheses = 0
    const declarations: [string, string][] = []
    for (let index = start; index < end; index++) {
      const character = css[index]!
      if (quote) { if (character === quote && css[index - 1] !== '\\') quote = ''; continue }
      if (character === '"' || character === "'") { quote = character; continue }
      if (character === '(') parentheses++
      if (character === ')') parentheses--
      if (parentheses !== 0) continue
      if (character === ';') {
        const text = css.slice(token, index).trim(), colon = text.indexOf(':')
        if (selector && colon > 0) declarations.push([text.slice(0, colon).trim(), normalize(text.slice(colon + 1))])
        token = index + 1
      } else if (character === '{') {
        const prelude = normalize(css.slice(token, index))
        let depth = 1, close = index + 1, nestedQuote = ''
        for (; close < end && depth; close++) {
          const char = css[close]!
          if (nestedQuote) { if (char === nestedQuote && css[close - 1] !== '\\') nestedQuote = ''; continue }
          if (char === '"' || char === "'") nestedQuote = char
          else if (char === '{') depth++
          else if (char === '}') depth--
        }
        if (depth !== 0) throw new Error(`Unclosed compiled CSS rule: ${prelude}`)
        if (prelude.startsWith('@')) scan(index + 1, close - 1, [...context, prelude], selector)
        else scan(index + 1, close - 1, context, prelude)
        index = close - 1; token = close
      }
    }
    if (selector && declarations.length) {
      rules.push({ selector, context, declarations })
    }
  }
  scan(0, css.length, [])
  return rules
}
function matchingRules(rules: CompiledRule[], selector: string, context?: string) {
  return rules.filter(rule => rule.selector.split(',').map(value => value.trim()).includes(selector)
    && (context === undefined ? !rule.context.some(value => value.startsWith('@media') || value.startsWith('@container')) : rule.context.includes(context)))
}
export function compiledDeclarations(rules: CompiledRule[], selector: string, context?: string): Record<string, string> {
  const matches = matchingRules(rules, selector, context)
  if (!matches.length) throw new Error(`Missing compiled CSS rule: ${selector} in ${context ?? 'base'}`)
  return Object.fromEntries(matches.flatMap(rule => rule.declarations))
}
