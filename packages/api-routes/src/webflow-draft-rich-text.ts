import { hasPrivateWebflowUrlFields, providerError, redactKnownSecrets, validationError, type WebflowCreateDraft } from '@canonry/canonry-contracts'
import { escapeUTF8 } from 'entities'
import { DomUtils, parseDocument, Parser } from 'htmlparser2'
import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'

type HtmlNode = ReturnType<typeof parseDocument>['children'][number]
const elements = new Set('p h1 h2 h3 h4 h5 h6 ul ol li blockquote strong b em i sup sub code pre a img figure figcaption br hr wf-component wf-prop'.split(' '))
const voidElements = new Set(['img', 'br', 'hr'])
const blockWhitespaceEdges = new Set('p h1 h2 h3 h4 h5 h6 ul ol li blockquote pre figure figcaption br hr'.split(' '))
const maxNestingDepth = 128
const attributes: Readonly<Record<string, string[]>> = {
  a: ['href', 'target', 'rel', 'title'],
  img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
  ol: ['start'],
  figure: ['class', 'style', 'data-rt-type'],
  'wf-component': ['component-id', 'data-w-id', 'name'],
  'wf-prop': ['name', 'type', 'label'],
}
const layoutClasses = /^w-[\w-]+(?: w-[\w-]+)*$/
const layoutStyle = /^(?:(?:max-width|width):\s*\d+(?:\.\d+)?(?:px|%);?\s*)+$/

function permittedUrl(value: string, allowLink = false): boolean {
  if (!value || /[\\\p{Cc}]/u.test(value) || value.trimStart().startsWith('//')) return false
  const url = URL.parse(value, 'https://review.invalid')
  if (!url || !['https:', 'http:', ...(allowLink ? ['mailto:', 'tel:'] : [])].includes(url.protocol)) return false
  return !hasPrivateWebflowUrlFields(url)
}

export function convertWebflowDraftBody(body: WebflowCreateDraft['body']): string {
  const html = body.format === 'markdown' ? micromark(body.content, {
    allowDangerousHtml: true,
    allowDangerousProtocol: true,
    extensions: [gfm()],
    htmlExtensions: [gfmHtml()],
  }) : body.content
  const unsupported = new Set<string>()
  let seenAttributes = new Set<string>()
  const nesting = { depth: 0, exceedsLimit: false }
  const parser = new class extends Parser {
    override onclosetag(start: number, endIndex: number) {
      const depth = nesting.depth
      super.onclosetag(start, endIndex)
      if (nesting.depth === depth) unsupported.add('unmatched closing tag')
    }
  }({
    onopentagname: () => { seenAttributes = new Set() },
    onattribute: (name) => {
      if (seenAttributes.has(name)) unsupported.add('duplicate attribute ' + name)
      seenAttributes.add(name)
    },
    onopentag: (name, attrs, implied) => {
      nesting.depth += 1
      if (nesting.depth > maxNestingDepth) nesting.exceedsLimit = true
      if (!elements.has(name) || implied) unsupported.add(name)
      for (const [key, value] of Object.entries(attrs)) {
        if (!(attributes[name]?.includes(key) || (name === 'wf-component' && /^prop-[a-f0-9-]+$/.test(key)))
          || (key === 'class' && !layoutClasses.test(value))
          || (key === 'style' && !layoutStyle.test(value))
          || ((key === 'href' || key === 'src') && !permittedUrl(value, key === 'href'))) unsupported.add(name + '[' + key + ']')
      }
      if (name === 'wf-component' && !attrs['data-w-id']) unsupported.add('wf-component without a saved instance ID')
    },
    onclosetag: (name, implied) => {
      nesting.depth -= 1
      if (implied && !voidElements.has(name)) unsupported.add('unclosed ' + name)
    },
    onprocessinginstruction: (name) => { unsupported.add(name) },
    oncomment: () => { unsupported.add('HTML comment') },
  }, { recognizeSelfClosing: true })
  parser.end(html)
  if (nesting.exceedsLimit) throw validationError('Webflow Rich Text exceeds the supported nesting depth.', { maxNestingDepth })
  if (unsupported.size) throw validationError('The body contains elements or attributes that cannot round-trip to Webflow Rich Text.', {
    unsupported: [...unsupported].sort().slice(0, 64),
  })
  return html
}

function exceedsDepth(nodes: HtmlNode[], depth = 0): boolean {
  return nodes.some(node => DomUtils.isTag(node)
    && (depth >= maxNestingDepth || exceedsDepth(node.children, depth + 1)))
}

function isBlockEdge(node: HtmlNode | undefined): boolean {
  return node !== undefined && DomUtils.isTag(node) && blockWhitespaceEdges.has(node.name)
}

function comparable(nodes: HtmlNode[], preserve = false, trimEdges = true): unknown[] {
  const significant = nodes.filter(node => DomUtils.isText(node) || DomUtils.isTag(node))
  return significant.flatMap((node, index): unknown[] => {
    if (DomUtils.isText(node)) {
      if (preserve) return [node.data]
      let text = node.data.replace(/[\t\r\n\f ]+/g, ' ')
      if (text.startsWith(' ') && ((index === 0 && trimEdges) || isBlockEdge(significant[index - 1]))) text = text.slice(1)
      if (text.endsWith(' ') && ((index === significant.length - 1 && trimEdges) || isBlockEdge(significant[index + 1]))) text = text.slice(0, -1)
      return text ? [text] : []
    }
    if (!DomUtils.isTag(node)) return []
    return [[node.name, Object.entries(node.attribs).sort(([a], [b]) => a.localeCompare(b)),
      comparable(node.children, preserve || node.name === 'pre', isBlockEdge(node)),
    ]]
  })
}

export function equivalentWebflowRichText(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false
  const before = parseDocument(expected).children
  const after = parseDocument(actual).children
  if (exceedsDepth(before) || exceedsDepth(after)) return false
  return JSON.stringify(comparable(before)) === JSON.stringify(comparable(after))
}

export function projectDraftRichText(html: string, token: string) {
  const headings: Array<{ level: number; text: string }> = []
  const links: Array<{ url: string; text: string }> = []
  const images: Array<{ url: string; alt: string | null }> = []
  const secrets = [token, encodeURIComponent(token)]
  const safeText = (value: string) => redactKnownSecrets(value, secrets)
  function render(node: HtmlNode): string {
    if (DomUtils.isText(node)) return escapeUTF8(safeText(node.data))
    if (!DomUtils.isTag(node)) return ''
    if (node.name === 'script' || node.name === 'style' || node.name === 'iframe' || node.name === 'object' || node.name === 'embed') return ''
    if (node.name === 'img') {
      const { src } = node.attribs
      const alt = Object.hasOwn(node.attribs, 'alt') ? node.attribs.alt : null
      if (src && permittedUrl(src) && !safeText(src).includes('[REDACTED]')) images.push({ url: src, alt: alt === null ? null : safeText(alt) })
      return alt === null ? '' : '<span>[Image: ' + escapeUTF8(safeText(alt)) + ']</span>'
    }
    if (/^h[1-6]$/.test(node.name)) headings.push({ level: Number(node.name[1]), text: safeText(DomUtils.textContent(node)) })
    if (node.name === 'a') {
      const href = node.attribs.href
      if (href && permittedUrl(href, true) && !safeText(href).includes('[REDACTED]')) links.push({ url: href, text: safeText(DomUtils.textContent(node)) })
    }
    const children = node.children.map(render).join('')
    if (node.name === 'br' || node.name === 'hr') return '<' + node.name + '>'
    if (node.name === 'a') return '<u>' + children + '</u>'
    return elements.has(node.name) && !node.name.startsWith('wf-') ? '<' + node.name + '>' + children + '</' + node.name + '>' : children
  }
  const nodes = parseDocument(html).children
  if (exceedsDepth(nodes)) throw providerError('The saved Webflow Rich Text exceeds the supported nesting depth.', { maxNestingDepth })
  const rendered = nodes.map(render).join('')
  return { rendered, headings, links, images }
}
