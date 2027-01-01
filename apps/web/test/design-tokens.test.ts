import { readFileSync } from 'node:fs'
import { escapeRegExp } from '@canonry/canonry-contracts'
import { buttonVariants } from '../src/components/ui/button.js'
import { compileAppStyles, compiledDeclarations, parseCompiledCss } from './compiled-app-css.js'
import { expect, test } from 'vitest'

const actions = (['default', 'destructive'] as const).map(variant => ({
  variant, classes: buttonVariants({ variant }).split(/\s+/),
}))
const css = await compileAppStyles(actions.flatMap(action => action.classes))
const rules = parseCompiledCss(css)

test('moves the demo agent instructions into Explore on small screens', () => {
  const mobile = '@media (max-width: 639px)'
  expect(compiledDeclarations(rules, '.demo-banner-panel-agent').display).toBe('none')
  expect(compiledDeclarations(rules, '.demo-banner-agent', mobile).display).toBe('none')
  expect(compiledDeclarations(rules, '.demo-banner-panel-agent', mobile).display).toBe('block')
})

test('menus stay opaque, and motion, contrast and font choices reach the compiled styles', () => {
  // Without its own surface, the menu shows the report text behind it.
  expect(compiledDeclarations(rules, '.visibility-scope-menu')).toMatchObject({ position: 'absolute', 'background-color': 'var(--color-bg)' })
  expect(compiledDeclarations(rules, 'html', '@media (prefers-reduced-motion: reduce)')['scroll-behavior']).toBe('auto')
  for (const selector of ['.sentiment-bar-segment', '.sentiment-legend-swatch']) {
    expect(compiledDeclarations(rules, selector, '@media (forced-colors: active)')['forced-color-adjust']).toBe('none')
  }
  const main = readFileSync(new URL('../src/main.tsx', import.meta.url), 'utf8')
  for (const family of ['geist', 'geist-mono']) expect(main).toContain(`import '@fontsource-variable/${family}/wght.css'`)
})

// On a phone a query's title is a block, where a height is exact: a title of three lines ran into the answer below it.
test('the breakdown gives a height only to the headings at the top of its tables', () => {
  const tall = rules.filter(rule => rule.selector.includes('.report-breakdown') && rule.declarations.some(([property, value]) => property === 'height' && value !== 'auto'))
  expect(tall.map(rule => rule.selector)).toEqual(['.report-breakdown .evidence-table thead th'])
})

test('chart colors name a theme token and fall back to its dark value', () => {
  const tokens = compiledDeclarations(rules, ':root')
  const source = readFileSync(new URL('../src/components/shared/ChartPrimitives.tsx', import.meta.url), 'utf8')
  const bridges = [...source.matchAll(/var\((--chart-[\w-]+),((?:[^()]|\([^()]*\))+)\)/g)]
  expect(bridges.length).toBeGreaterThan(15)
  // A misspelled token silently draws its fallback in every theme.
  for (const [, name, fallback] of bridges) expect(tokens[name!], name).toBe(fallback!.trim())
})

// Return the body of the compiled rule whose selector list contains `selector`.
// Matches `selector` only as a standalone member of a selector prelude, so it
// handles comma-grouped selectors (`.a, .b { … }`) and never matches a prefix
// of a longer class (`.answer-highlight` inside `.answer-highlight-brand`).
function ruleFor(css: string, selector: string) {
  const anchor = new RegExp(`(?<![\\w-])${escapeRegExp(selector)}(?=[\\s,{:>~+])`)
  const match = anchor.exec(css)
  if (!match) {
    throw new Error(`Could not find compiled rule for ${selector}`)
  }

  const openBrace = css.indexOf('{', match.index)
  let depth = 0

  for (let index = openBrace; index < css.length; index += 1) {
    const char = css[index]
    if (char === '{') {
      depth += 1
    } else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        return css.slice(openBrace + 1, index)
      }
    }
  }

  throw new Error(`Compiled rule for ${selector} was not closed`)
}

function ownRule(css: string, selector: string) {
  const start = new RegExp(`\\n\\s*${escapeRegExp(selector)} \\{`).exec(css)?.index
  if (start === undefined) throw new Error(`Could not find compiled rule for ${selector}`)
  return ruleFor(css.slice(start), selector)
}

test('setup fields focus with an edge stronger than their resting and hover borders in both themes', () => {
  const dark = computedTokens(compiledDeclarations(rules, ':root'))
  const light = computedTokens({ ...compiledDeclarations(rules, "[data-theme='light']"), ...compiledDeclarations(rules, '[data-theme]') }, dark)
  const tokenOf = (value: string | undefined) => {
    const name = value?.match(/^var\((--[\w-]+)\)$/)?.[1]
    if (!name) throw new Error(`Expected one color token, got ${value}`)
    return name
  }
  for (const field of ['.setup-input', '.setup-textarea']) {
    const focus = compiledDeclarations(rules, `${field}:focus-visible`)
    const edge = {
      rest: tokenOf(compiledDeclarations(rules, field)['border-color']),
      hover: tokenOf(/&:hover \{\s*@media \(hover: hover\) \{\s*border-color: ([^;]+);/.exec(ownRule(css, field))?.[1]),
      focus: tokenOf(focus['border-color']),
    }
    // The ring continues the focus border, so the focused edge is at least 2px of one color.
    expect(tokenOf(focus['--tw-ring-color'])).toBe(edge.focus)
    expect(Number(/calc\(([\d.]+)px \+ var\(--tw-ring-offset-width\)\)/.exec(focus['--tw-ring-shadow'] ?? '')?.[1])).toBeGreaterThanOrEqual(1)
    for (const [theme, tokens] of [['dark', dark], ['light', light]] as const) {
      const againstPage = (token: string) => contrast(tokens[token]!, tokens['--color-bg']!)
      expect(againstPage(edge.focus), `${theme} ${field}: focus beyond hover`).toBeGreaterThan(againstPage(edge.hover))
      expect(againstPage(edge.hover), `${theme} ${field}: hover beyond rest`).toBeGreaterThan(againstPage(edge.rest))
      expect(contrast(tokens[edge.focus]!, tokens[edge.rest]!), `${theme} ${field}: focus against rest`).toBeGreaterThanOrEqual(3)
    }
    // Forced colors drop the ring; a transparent outline takes the system focus color there.
    expect(compiledDeclarations(rules, `${field}:focus-visible`, '@media (forced-colors: active)')).toMatchObject({ outline: '2px solid transparent', 'outline-offset': '2px' })
  }
})

// CSS custom properties resolve at their defining element. Resolve each scope
// before inheriting it; flattening the raw declarations would miss stale aliases
// when an embedded theme differs from its host.
function computedTokens(local: Record<string, string>, inherited: Record<string, string> = {}) {
  const computed: Record<string, string> = { ...inherited }
  const resolving = new Set<string>()
  function resolveToken(name: string): string {
    if (!Object.hasOwn(local, name)) return inherited[name] ?? ''
    if (resolving.has(name)) throw new Error(`Circular CSS token: ${name}`)
    resolving.add(name)
    const value = local[name]!.replace(/var\((--[\w-]+)\)/g, (_match, dependency: string) => resolveToken(dependency))
    resolving.delete(name)
    return value
  }
  for (const name of Object.keys(local).filter(name => name.startsWith('--'))) computed[name] = resolveToken(name)
  return computed
}

function colorChannels(color: string): number[] {
  let rgb: number[]
  const hsl = color.match(/^hsl\(([\d.]+) ([\d.]+)% ([\d.]+)%\)$/)
  if (hsl) {
    const hue = Number(hsl[1]) / 30, saturation = Number(hsl[2]) / 100, lightness = Number(hsl[3]) / 100
    const amplitude = saturation * Math.min(lightness, 1 - lightness)
    rgb = [0, 8, 4].map(offset => {
      const channel = (offset + hue) % 12
      return lightness - amplitude * Math.max(-1, Math.min(channel - 3, 9 - channel, 1))
    })
  } else if (/^#[\da-f]{6}$/i.test(color)) {
    rgb = [1, 3, 5].map(offset => Number.parseInt(color.slice(offset, offset + 2), 16) / 255)
  } else if (/^rgb\((?:[\d.]+ ){2}[\d.]+\)$/.test(color)) {
    rgb = color.slice(4, -1).split(' ').map(value => Number(value) / 255)
  } else {
    throw new Error(`Unsupported contrast color: ${color}`)
  }
  return rgb
}

function colorLuminance(color: string, background?: string): number {
  const mix = color.match(/^color-mix\(in oklab, (.+) ([\d.]+)%, transparent\)$/)
  let rgb: number[]
  if (mix && background) {
    // Mixing one color with transparent preserves its channels and changes
    // alpha. Composite it over the actual toast canvas before measuring text.
    const alpha = Number(mix[2]) / 100
    const canvas = colorChannels(background)
    rgb = colorChannels(mix[1]!).map((channel, index) => channel * alpha + canvas[index]! * (1 - alpha))
  } else {
    rgb = colorChannels(color)
  }
  const linear = rgb.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

function contrast(foreground: string, background: string): number {
  const values = [colorLuminance(foreground, background), colorLuminance(background)].sort((left, right) => right - left)
  return (values[0]! + 0.05) / (values[1]! + 0.05)
}

test('text and actions retain readable contrast across nested themes', () => {
  // Supported color-mix declarations override their fallback in modern browsers.
  // The bounded parser retains that context but does not evaluate its cascade.
  const supportedDetailColor = rules
    .filter(rule => rule.selector === '.toast-detail' && rule.context.includes('@supports (color: color-mix(in lab, red, red))'))
    .flatMap(rule => rule.declarations)
    .filter(([property]) => property === 'color').at(-1)?.[1]
  const detailColor = supportedDetailColor ?? compiledDeclarations(rules, '.toast-detail').color!
  const root = computedTokens(compiledDeclarations(rules, ':root'))
  const boundary = compiledDeclarations(rules, '[data-theme]')
  const scope = (theme: 'light' | 'dark', parent: Record<string, string>) => computedTokens({
    ...compiledDeclarations(rules, `[data-theme='${theme}']`), ...boundary,
  }, parent)
  const light = scope('light', root), dark = scope('dark', light)
  for (const [name, tokens] of [['dark', dark], ['light', light]] as const) {
    for (const foreground of ['text-primary', 'text-secondary', 'text-faint', 'positive-400', 'caution-400', 'negative-400', 'info-400']) {
      expect(contrast(tokens[`--color-${foreground}`]!, tokens['--color-bg']!), `${name}: ${foreground}`).toBeGreaterThanOrEqual(4.5)
    }
    for (const tone of ['positive', 'caution', 'negative', 'neutral']) {
      expect(contrast(tokens[`--color-${tone}-text`]!, tokens[`--color-${tone}-bg-soft`]!), `${name}: ${tone} notice`).toBeGreaterThanOrEqual(4.5)
      const toast = compiledDeclarations(rules, `.toast-card-${tone}`)
      const resolveColor = (value: string) => value.replace(/var\((--[\w-]+)\)/g, (_match, token: string) => tokens[token]!)
      const inherited = resolveColor(toast.color!)
      const detail = resolveColor(detailColor).replace(/currentcolor/gi, inherited)
      expect(contrast(detail, resolveColor(toast['background-color']!)), `${name}: ${tone} toast detail`).toBeGreaterThanOrEqual(4.5)
    }
    for (const action of actions) {
      const background = (prefix: string) => {
        const candidate = action.classes.find(value => value.startsWith(prefix))!
        const selector = `.${candidate.replace(/([^\w-])/g, '\\$1')}`
        const declaration = ruleFor(css, selector).match(/background-color: ([^;]+);/)?.[1]
        if (!declaration) throw new Error(`Missing ${action.variant} ${prefix} background`)
        return declaration.replace(/var\((--[\w-]+)\)/g, (_match, token: string) => tokens[token]!)
      }
      const base = background('bg-'), hover = background('hover:bg-')
      const foreground = tokens[action.variant === 'default' ? '--color-on-inverse' : '--color-on-emphasis']!
      expect(hover, `${name}: ${action.variant} hover is visible`).not.toBe(base)
      for (const color of [base, hover]) {
        expect(contrast(foreground, color), `${name}: ${action.variant} action`).toBeGreaterThanOrEqual(4.5)
      }
    }
  }
})
