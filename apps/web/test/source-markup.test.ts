import { readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { escapeRegExp } from '@canonry/canonry-contracts'
import * as ts from 'typescript/ast'
import { beforeAll, expect, test } from 'vitest'
import { useSourceParser as createSourceParser } from '../../../test-setup/typescript.js'
import { compileAppStyles } from './compiled-app-css.js'

const parseSourceFile = createSourceParser()
const sourceRoot = resolve(import.meta.dirname, '../src')

// Every component is parsed once. Rendered tests reach only the tabs they open.
interface Element { file: string; tag: string; classes: Set<string> }
const elements: Element[] = []
const classNames = new Set<string>()
/** The class list of every page's frame. */
const pageFrames: string[] = []

/** Whole class tokens an expression can produce. A token cut by `${}` is unknown, so it is left out. */
function collect(expression: ts.Expression, into: Set<string>): void {
  const addText = (text: string, startsWhole: boolean, endsWhole: boolean) => {
    for (const match of text.matchAll(/\S+/g)) {
      const end = match.index + match[0].length
      if ((match.index > 0 || startsWhole) && (end < text.length || endsWhole)) into.add(match[0])
    }
  }
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) {
    addText(expression.text, true, true)
  } else if (ts.isTemplateExpression(expression)) {
    addText(expression.head.text, true, false)
    expression.templateSpans.forEach((span, index) => {
      const before = index === 0 ? expression.head.text : expression.templateSpans[index - 1]!.literal.text
      if (!/\S$/.test(before) && !/^\S/.test(span.literal.text)) collect(span.expression, into)
      addText(span.literal.text, false, index === expression.templateSpans.length - 1)
    })
  } else if (ts.isConditionalExpression(expression)) {
    collect(expression.whenTrue, into)
    collect(expression.whenFalse, into)
  } else if (ts.isArrayLiteralExpression(expression)) {
    for (const element of expression.elements) if (!ts.isSpreadElement(element)) collect(element, into)
  } else if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)
    || ts.isNonNullExpression(expression) || ts.isSatisfiesExpression(expression)) {
    collect(expression.expression, into)
  } else if (ts.isBinaryExpression(expression)) {
    const { kind } = expression.operatorToken
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken
      || kind === ts.SyntaxKind.QuestionQuestionToken) collect(expression.right, into)
  } else if (ts.isCallExpression(expression)) {
    for (const argument of expression.arguments) collect(argument, into)
  }
}

function read(file: string, source: ts.SourceFile): void {
  const visit = (node: ts.Node): void => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const classes = new Set<string>()
      for (const property of node.attributes.properties) {
        if (!ts.isJsxAttribute(property) || property.name.getText(source) !== 'className' || !property.initializer) continue
        if (ts.isStringLiteral(property.initializer)) collect(property.initializer, classes)
        else if (ts.isJsxExpression(property.initializer) && property.initializer.expression) collect(property.initializer.expression, classes)
      }
      for (const token of classes) classNames.add(token)
      elements.push({ file, tag: node.tagName.getText(source), classes })
    } else if (ts.isPropertyAssignment(node) && node.name.getText(source) === 'className') {
      collect(node.initializer, classNames)
    } else if (ts.isStringLiteral(node) && /(?<!\S)page-room(?!\S)/.test(node.text)) {
      pageFrames.push(node.text)
    }
    node.forEachChild(visit)
  }
  visit(source)
}

beforeAll(() => {
  for (const entry of readdirSync(sourceRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.[jt]sx?$/.test(entry.name)) continue
    const path = join(entry.parentPath, entry.name)
    read(relative(sourceRoot, path), parseSourceFile(path))
  }
})

test('every class a component names has a compiled style', async () => {
  const names = [...classNames].filter(token => !/^(?:group|peer)(?:\/|$)/.test(token)).sort()
  expect(names.length).toBeGreaterThan(1000)
  const css = await compileAppStyles(names)
  const missing = names.filter(token => {
    const escaped = token.replace(/(^-?\d)|[^\w-]/g, (character, leadingDigit?: string) => (
      leadingDigit ? `\\${character.codePointAt(0)!.toString(16)} ` : `\\${character}`
    ))
    return !new RegExp(`\\.${escapeRegExp(escaped)}(?=$|[\\s,.:#>+~{}\\[\\]])`).test(css)
  })
  expect(missing).toEqual([])
})

test('screen-reader tables hide in a wrapper, and project tabs leave the h1 to the page', () => {
  const tables = elements.filter(({ tag, classes }) => tag === 'table' || classes.has('table') || classes.has('inline-table'))
  expect(tables.length).toBeGreaterThan(10)
  // A table is never narrower than its content, so `sr-only` on it widens the page instead of hiding it.
  const hidden = tables.filter(({ classes }) => [...classes].some(token => token.split(':').at(-1) === 'sr-only'))
  expect(hidden.map(({ file }) => file)).toEqual([])
  const headings = elements.filter(({ tag }) => tag === 'h1').map(({ file }) => file)
  expect(headings).toContain('pages/ProjectPage.tsx')
  expect(headings.filter(file => file.startsWith('components/project/'))).toEqual([])
})

// `page-shell` holds the margin that every page shares, and padding on the frame inside it comes on top.
// On a phone, Overview stood 32px from the edge and every other page 16px.
test('no page adds padding to the margin all pages share', () => {
  expect(pageFrames.length).toBeGreaterThan(10)
  expect(pageFrames.filter(classes => classes.split(/\s+/).some(token => /^p[xytrblse]?-/.test(token.split(':').at(-1)!)))).toEqual([])
})
