import { createHash } from 'node:crypto'
import type { WebflowPublicHtmlDto, WebflowPublicMetadata, WebflowPublicSchemaBlock, WebflowPublicSchemaEntity } from '@canonry/canonry-contracts'
import { defaultTreeAdapter as tree, parse, type DefaultTreeAdapterTypes } from 'parse5'

type HtmlNode = DefaultTreeAdapterTypes.Node
type Element = DefaultTreeAdapterTypes.Element
type HtmlSections = Pick<WebflowPublicHtmlDto, 'metadata' | 'headings' | 'content' | 'links' | 'images' | 'schema'>
type LocationEvidence = HtmlSections['headings'][number]['location']

const proseBlocks = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section', 'table', 'td', 'th', 'ul'])
const skippedText = new Set(['script', 'style', 'template', 'noscript', 'svg'])
const nonMainContent = new Set(['nav', 'header', 'footer', 'aside', 'form'])
const excerptLimit = 2000
const maxSchemaNodes = 5000
const maxSchemaDepth = 64

function attr(node: Element, name: string): string | null {
  return node.attrs.find(candidate => candidate.name === name && !candidate.prefix)?.value ?? null
}

function children(node: HtmlNode): readonly HtmlNode[] {
  return 'childNodes' in node ? node.childNodes : []
}

function* elements(root: HtmlNode): Generator<Element> {
  const pending = [root]
  while (pending.length > 0) {
    const node = pending.pop()!
    if (tree.isElementNode(node)) yield node
    const nested = children(node)
    for (let index = nested.length - 1; index >= 0; index--) pending.push(nested[index]!)
  }
}

function sourceLocation(node: HtmlNode, tag: string): LocationEvidence {
  const location = node.sourceCodeLocation
  if (!location) return null
  return { tag, offset: location.startOffset, line: location.startLine, column: location.startCol }
}

function compactText(text: string): string {
  return text.replace(/\s+/gu, ' ').trim()
}

function textOf(root: HtmlNode): string {
  const pending = [root]
  const parts: string[] = []
  while (pending.length > 0) {
    const node = pending.pop()!
    if (tree.isTextNode(node)) {
      parts.push(node.value)
      continue
    }
    if (node !== root && tree.isElementNode(node) && skippedText.has(node.tagName)) continue
    if (tree.isElementNode(node) && node.tagName === 'br') parts.push(' ')
    const nested = children(node)
    for (let index = nested.length - 1; index >= 0; index--) pending.push(nested[index]!)
  }
  return parts.join('')
}

function* prose(root: Element): Generator<{ text: string; location: LocationEvidence }> {
  type WalkEntry = { node: HtmlNode; end: boolean; parentTag: string }
  const stack: WalkEntry[] = [{ node: root, end: false, parentTag: root.tagName }]
  let parts: string[] = []
  let location: LocationEvidence = null
  while (stack.length > 0) {
    const { node, end, parentTag } = stack.pop()!
    if (tree.isTextNode(node)) {
      if (!location && node.value.trim()) location = sourceLocation(node, parentTag)
      parts.push(node.value)
      continue
    }
    if (!tree.isElementNode(node)) continue
    if (node !== root && (skippedText.has(node.tagName) || nonMainContent.has(node.tagName) || attr(node, 'hidden') !== null)) continue
    if (proseBlocks.has(node.tagName)) {
      const text = compactText(parts.join(''))
      for (let index = 0; index < text.length; index += excerptLimit) {
        yield { text: text.slice(index, index + excerptLimit), location }
      }
      parts = []
      location = null
      if (!end) stack.push({ node, end: true, parentTag })
    }
    if (!end) {
      for (let index = node.childNodes.length - 1; index >= 0; index--) {
        stack.push({ node: node.childNodes[index]!, end: false, parentTag: node.tagName })
      }
    }
  }
  const text = compactText(parts.join(''))
  for (let index = 0; index < text.length; index += excerptLimit) {
    yield { text: text.slice(index, index + excerptLimit), location }
  }
}

function urlOf(value: string | null, base: URL): URL | null {
  if (value === null) return null
  return URL.parse(value, base)
}

function httpUrl(url: URL | null): string | null {
  return url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url.href : null
}

function dimension(value: string | null): number | null {
  if (!value || !/^\d+$/u.test(value)) return null
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : null
}

function stringList(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

function pointerField(value: string): string {
  return value.replaceAll('~', '~0').replaceAll('/', '~1')
}

// Hash article facts to compare revisions without storing arbitrary embedded JSON.
function factHashes(record: Record<string, unknown>, spend: (size: number) => void) {
  const fields = ['@id', '@type', 'url', 'mainEntityOfPage', 'headline', 'name', 'image', 'author', 'datePublished', 'dateModified', 'description', 'publisher', 'text']
  const facts = new Map<string, unknown>()
  for (const field of fields) {
    if (Object.hasOwn(record, field)) facts.set(field, record[field])
  }
  const answer = record['acceptedAnswer']
  if (answer && typeof answer === 'object' && Object.hasOwn(answer, 'text')
    && !Object.hasOwn(answer, '@type') && !Object.hasOwn(answer, '@id')) {
    facts.set('acceptedAnswer.text', (answer as Record<string, unknown>)['text'])
  }
  const hashes: Record<string, string> = {}
  for (const [field, fact] of facts) {
    const value = JSON.stringify(fact, (_key, current: unknown) => {
      spend(typeof current === 'string' ? current.length + 1 : 1)
      if (current && typeof current === 'object' && !Array.isArray(current)) {
        const entries = Object.entries(current)
        spend(entries.length)
        for (const [key] of entries) spend(key.length)
        return Object.fromEntries(entries.sort(([a], [b]) => a.localeCompare(b)))
      }
      return current
    })
    hashes[field] = createHash('sha256').update(value).digest('hex')
  }
  return hashes
}

export function schemaEntities(parsed: object): Pick<WebflowPublicSchemaBlock, 'entities' | 'state' | 'error'> {
  type Work = { value: unknown; pointer: string; depth: number; parent?: WebflowPublicSchemaEntity }
  const pending: Work[] = [{ value: parsed, pointer: '', depth: 0 }]
  const entities: WebflowPublicSchemaEntity[] = []
  let visited = 0
  let truncated = false
  let factBudget = 512 * 1024
  const spend = (size: number) => {
    factBudget -= size
    if (factBudget < 0) throw new RangeError('Schema fact limit')
  }
  while (pending.length > 0) {
    const { value, pointer, depth, parent } = pending.pop()!
    if (++visited > maxSchemaNodes) {
      truncated = true
      break
    }
    if (depth > maxSchemaDepth) {
      truncated = true
      continue
    }
    if (!value || typeof value !== 'object') continue
    if (Array.isArray(value)) {
      // Keep room for earlier authored entries. Bound the work list even
      // when one small block encodes thousands of empty objects.
      const take = Math.min(value.length, maxSchemaNodes - visited)
      if (take < value.length) truncated = true
      for (let index = take - 1; index >= 0; index--) {
        const child: unknown = value[index]
        if (child && typeof child === 'object') pending.push({ value: child, pointer: `${pointer}/${index}`, depth: depth + 1, parent })
      }
      continue
    }
    const record = value as Record<string, unknown>
    const entityId = typeof record['@id'] === 'string' ? record['@id'] : null
    const types = stringList(record['@type'])
    if (entityId !== null && parent) parent.references.push({ pointer, entityId })
    let owner = parent
    if (types.length > 0 || (entityId !== null && (!parent || Object.keys(record).some(key => key !== '@id')))) {
      try {
        owner = { pointer, entityId, types, references: [], factHashes: factHashes(record, spend) }
      } catch {
        return { entities, state: 'truncated', error: 'Schema facts exceed the supported depth or size.' }
      }
      entities.push(owner)
    }
    for (const [key, child] of Object.entries(record).reverse()) {
      if (key === '@context' || key === '@id' || key === '@type') continue
      pending.push({ value: child, pointer: `${pointer}/${pointerField(key)}`, depth: depth + 1, parent: key === '@graph' ? undefined : owner })
    }
  }
  return { entities, state: truncated ? 'truncated' : 'valid', error: null }
}

function extractJsonLd(node: Element): Pick<WebflowPublicSchemaBlock, 'entities' | 'state' | 'error'> {
  if (!node.sourceCodeLocation?.endTag) return { entities: [], state: 'truncated', error: null }
  let value: unknown
  try {
    value = JSON.parse(textOf(node))
  } catch {
    return { entities: [], state: 'invalid', error: 'Malformed JSON' }
  }
  if (!value || typeof value !== 'object') return { entities: [], state: 'invalid', error: 'Expected a JSON object or array' }
  return schemaEntities(value)
}

export function emptyWebflowHtmlSections(): HtmlSections {
  return { metadata: [], headings: [], content: [], links: [], images: [], schema: [] }
}

export function extractWebflowHtml(html: string, finalUrl: URL, allowedHosts: ReadonlySet<string>, contentHash: string, xRobots: string | null): HtmlSections {
  const document = parse(html, { sourceCodeLocationInfo: true })
  const sections = emptyWebflowHtmlSections()
  let base = finalUrl
  let body: Element | undefined
  let main: Element | undefined
  let article: Element | undefined
  for (const node of elements(document)) {
    if (node.tagName === 'base' && attr(node, 'href') !== null) {
      const resolved = httpUrl(urlOf(attr(node, 'href'), finalUrl))
      if (resolved) base = new URL(resolved)
      break
    }
  }

  // Identity includes the exact HTML revision. The field and location
  // distinguish repeated declarations and identical links in one response.
  function evidence(kind: string, location: LocationEvidence, suffix = '') {
    const id = createHash('sha256').update(JSON.stringify([finalUrl.href, contentHash, kind, location?.offset ?? null, suffix])).digest('hex').slice(0, 24)
    return { id, location }
  }
  function addMeta(node: Element | null, kind: WebflowPublicMetadata['kind'], name: string | null, value: string | null, resolvedUrl: string | null = null) {
    const location = node ? sourceLocation(node, node.tagName) : null
    sections.metadata.push({ ...evidence(kind, location, name ?? ''), kind, name, value, resolvedUrl })
  }

  if (xRobots !== null) addMeta(null, 'x-robots-tag', 'x-robots-tag', xRobots)
  for (const node of elements(document)) {
    const tag = node.tagName
    const location = sourceLocation(node, tag)
    if (tag === 'body') body = node
    if (tag === 'main' && !main) main = node
    if (tag === 'article' && !article) article = node
    if (tag === 'html' && attr(node, 'lang') !== null) addMeta(node, 'language', 'lang', attr(node, 'lang'))
    if (tag === 'title' && node.parentNode && tree.isElementNode(node.parentNode) && node.parentNode.tagName === 'head') addMeta(node, 'title', null, compactText(textOf(node)))
    if (tag === 'meta') {
      const name = (attr(node, 'name') ?? attr(node, 'property'))?.toLowerCase()
      const value = attr(node, 'content')
      if (name === 'description') addMeta(node, 'description', name, value)
      if (name?.startsWith('og:')) addMeta(node, 'open-graph', name, value)
      if (name?.startsWith('twitter:')) addMeta(node, 'social', name, value)
      if (name === 'robots' || name?.endsWith('bot') || name === 'slurp') addMeta(node, 'robots', name, value)
    }
    if (tag === 'link') {
      const rel = (attr(node, 'rel') ?? '').toLowerCase().split(/\s+/u)
      const href = attr(node, 'href')
      const resolved = href?.trim() ? httpUrl(urlOf(href, base)) : null
      const hreflang = attr(node, 'hreflang')
      if (rel.includes('canonical')) addMeta(node, 'canonical', null, href, resolved)
      if (rel.includes('alternate') && hreflang !== null) addMeta(node, 'hreflang', hreflang, href, resolved)
    }
    if (/^h[1-6]$/u.test(tag)) {
      sections.headings.push({ ...evidence('heading', location), level: Number(tag.slice(1)), text: compactText(textOf(node)).slice(0, excerptLimit) })
    }
    if (tag === 'a' || tag === 'area') {
      const authoredUrl = attr(node, 'href')
      if (authoredUrl !== null) {
        const resolved = urlOf(authoredUrl, base)
        const resolvedUrl = httpUrl(resolved)
        const kind = resolvedUrl && resolved
          ? allowedHosts.has(resolved.hostname) ? 'internal' : 'external'
          : resolved && !['https:', 'http:'].includes(resolved.protocol) ? 'non-http' : 'unresolved'
        sections.links.push({
          ...evidence('link', location), authoredUrl, resolvedUrl,
          text: (compactText(textOf(node)) || attr(node, 'alt') || '').slice(0, excerptLimit),
          rel: (attr(node, 'rel') ?? '').split(/\s+/u).filter(Boolean), kind,
        })
      }
    }
    if (tag === 'img') {
      const authoredSrc = attr(node, 'src')
      const alt = attr(node, 'alt')
      sections.images.push({
        ...evidence('image', location), authoredSrc, resolvedSrc: authoredSrc?.trim() ? httpUrl(urlOf(authoredSrc, base)) : null,
        alt, hasAlt: alt !== null, width: dimension(attr(node, 'width')), height: dimension(attr(node, 'height')),
      })
    }
    if (tag === 'script' && attr(node, 'type')?.trim().toLowerCase() === 'application/ld+json') {
      sections.schema.push({ ...evidence('json-ld', location), ...extractJsonLd(node) })
    }
  }

  const contentRoot = main ?? article ?? body
  if (contentRoot) {
    for (const entry of prose(contentRoot)) {
      sections.content.push({ ...evidence('text', entry.location, String(sections.content.length)), ...entry })
    }
  }
  return sections
}
