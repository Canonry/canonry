import { isSensitiveDiagnosticQueryKey, redactKnownSecrets, validationError, type WebflowCreateDraft } from '@canonry/canonry-contracts'
import { escapeUTF8 } from 'entities'
import { DomUtils, parseDocument, Parser } from 'htmlparser2'
import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'

type HtmlNode = ReturnType<typeof parseDocument>['children'][number]
const elements = new Set('p h1 h2 h3 h4 h5 h6 ul ol li blockquote strong b em i sup sub code pre a img figure figcaption br hr wf-component wf-prop'.split(' '))
const voidElements = new Set(['img', 'br', 'hr'])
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
  if (!value || /[\\\p{Cc}]/u.test(value) || value.startsWith('//')) return false
  const url = URL.parse(value, 'https://review.invalid')
  if (!url || url.username || url.password || !['https:', 'http:', ...(allowLink ? ['mailto:', 'tel:'] : [])].includes(url.protocol)) return false
  return !Array.from(url.searchParams.keys()).some(key => isSensitiveDiagnosticQueryKey(key) || /^(?:x-amz-|x-goog-|sig(?:nature)?$)/i.test(key))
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
  const parser = new Parser({
    onopentagname: () => { seenAttributes = new Set() },
    onattribute: (name) => {
      if (seenAttributes.has(name)) unsupported.add('duplicate attribute ' + name)
      seenAttributes.add(name)
    },
    onopentag: (name, attrs, implied) => {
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
      if (implied && !voidElements.has(name)) unsupported.add('unclosed ' + name)
    },
    onprocessinginstruction: (name) => { unsupported.add(name) },
    oncomment: () => { unsupported.add('HTML comment') },
  }, { recognizeSelfClosing: true })
  parser.end(html)
  if (unsupported.size) throw validationError('The body contains elements or attributes that cannot round-trip to Webflow Rich Text.', {
    unsupported: [...unsupported].sort().slice(0, 64),
  })
  return html
}

function comparable(node: HtmlNode, preserve = false): unknown[] {
  if (DomUtils.isText(node)) {
    const text = preserve ? node.data : node.data.replace(/[\t\r\n\f ]+/g, ' ')
    return text === '' || (!preserve && !text.trim()) ? [] : [text]
  }
  if (!DomUtils.isTag(node)) return []
  return [[node.name, Object.entries(node.attribs).sort(([a], [b]) => a.localeCompare(b)), node.children.flatMap(
    child => comparable(child, preserve || node.name === 'pre'),
  )]]
}

export function equivalentWebflowRichText(expected: string, actual: unknown): boolean {
  if (typeof actual !== 'string') return false
  const normalized = (value: string) => JSON.stringify(parseDocument(value).children.flatMap(node => comparable(node)))
  return normalized(expected) === normalized(actual)
}

export function projectDraftRichText(html: string, token: string) {
  const headings: Array<{ level: number; text: string }> = []
  const links: Array<{ url: string; text: string }> = []
  const images: Array<{ url: string; alt: string | null }> = []
  const safeText = (value: string) => redactKnownSecrets(value, [token])
  function render(node: HtmlNode): string {
    if (DomUtils.isText(node)) return escapeUTF8(safeText(node.data))
    if (!DomUtils.isTag(node)) return ''
    if (node.name === 'script' || node.name === 'style' || node.name === 'iframe' || node.name === 'object' || node.name === 'embed') return ''
    if (node.name === 'img') {
      const { src, alt } = node.attribs
      if (src && permittedUrl(src) && !safeText(src).includes('[REDACTED]')) images.push({ url: src, alt: alt === undefined ? null : safeText(alt) })
      return alt === undefined ? '' : '<span>[Image: ' + escapeUTF8(safeText(alt)) + ']</span>'
    }
    const value = safeText(DomUtils.textContent(node))
    if (/^h[1-6]$/.test(node.name)) headings.push({ level: Number(node.name[1]), text: value })
    if (node.name === 'a') {
      const href = node.attribs.href
      if (href && permittedUrl(href, true) && !safeText(href).includes('[REDACTED]')) links.push({ url: href, text: value })
    }
    const children = node.children.map(render).join('')
    if (node.name === 'br' || node.name === 'hr') return '<' + node.name + '>'
    if (node.name === 'a') return '<u>' + children + '</u>'
    return elements.has(node.name) && !node.name.startsWith('wf-') ? '<' + node.name + '>' + children + '</' + node.name + '>' : children
  }
  const rendered = parseDocument(html).children.map(render).join('')
  return { rendered, headings, links, images }
}
