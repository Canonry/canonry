import { createHash } from 'node:crypto'
import { normalizeHostname, validationError } from '@canonry/canonry-contracts'
import { WebflowApiError, type WebflowClient, type WebflowCollection, type WebflowItem, type WebflowPage, type WebflowSite } from '@canonry/canonry-integration-webflow'

export function webflowRevision(data: unknown): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('base64url')
}

export function webflowIdentity(projectId: string, siteId: string, kind: string, id: string, localeId?: string | null) {
  return webflowRevision([projectId, siteId, kind, id, localeId ?? null])
}

/** Bind the continuation to the authorized selection and source revision. Page size is tuning. */
export function webflowWindow<T>(rows: T[], binding: unknown, revision: string, cursor?: string, limit = 100) {
  const encode = (offset: number) => Buffer.from(JSON.stringify([
    offset, webflowRevision(['webflow-v1', binding, revision, offset]),
  ])).toString('base64url')
  let offset = 0
  if (cursor !== undefined) {
    try {
      const value: unknown = cursor.length <= 256 && JSON.parse(Buffer.from(cursor, 'base64url').toString())
      if (!Array.isArray(value) || typeof value[0] !== 'number' || !Number.isSafeInteger(value[0]) || value[0] <= 0 || value[0] >= rows.length
        || encode(value[0]) !== cursor) throw new Error()
      offset = value[0]
    } catch {
      throw validationError('Webflow cursor is invalid or the selected content changed. Restart this read without a cursor.')
    }
  }
  if (!Number.isSafeInteger(limit) || limit < 1) throw validationError('Use a positive Webflow page size.')
  const end = offset + limit
  const truncated = end < rows.length
  return { rows: rows.slice(offset, end), total: rows.length, truncated, nextCursor: truncated ? encode(end) : null }
}

export function webflowDomain(value: string) {
  if (!URL.canParse(value)) return normalizeHostname(value)
  const url = new URL(value)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return null
  return normalizeHostname(url.hostname)
}

export function webflowContext(site: WebflowSite, localeId?: string, host?: string) {
  const primary = site.locales?.primary
  const locales = [...(primary ? [primary] : []), ...site.locales?.secondary ?? []].map(locale => ({
    localeId: locale.id ?? null, cmsLocaleId: locale.cmsLocaleId ?? null, tag: locale.tag ?? null,
    subdirectory: locale.subdirectory ?? null, enabled: locale.enabled ?? null, primary: locale === primary,
  }))
  const matches = locales.filter(locale => localeId === undefined ? locale.primary
    : locale.localeId === localeId || locale.cmsLocaleId === localeId)
  if (localeId !== undefined && matches.length !== 1) throw validationError('Select one locale ID from this Webflow site.')
  const selected = matches.at(0)
  const hosts = new Set<string>()
  for (const domain of site.customDomains ?? []) {
    const candidate = domain.url && webflowDomain(domain.url)
    if (candidate?.includes('.')) hosts.add(candidate)
  }
  const staging = site.shortName && normalizeHostname(site.shortName)
  const requested = host === undefined ? null : normalizeHostname(host)
  if (host !== undefined && (!requested || (!hosts.has(requested) &&
    (!staging || staging.includes('.') || requested !== staging + '.webflow.io')))) {
    throw validationError('Use a hostname returned for this Webflow site.')
  }
  const resolved = requested ?? (hosts.size === 1 ? [...hosts][0]! : null)
  const hostState = resolved ? 'selected' as const : hosts.size > 1 ? 'ambiguous' as const : 'unavailable' as const
  return {
    // Pages, DOM and assets require the primary locale selector to be omitted. CMS uses its own ID.
    isSecondary: selected?.primary === false,
    secondaryLocaleId: selected?.primary ? undefined : selected?.localeId ?? undefined,
    host: resolved, hostState, locales, localeId: selected?.localeId ?? null, cmsLocaleId: selected?.cmsLocaleId ?? null,
    prefix: selected && !selected.primary ? selected.subdirectory ?? '' : '',
  }
}

type Context = ReturnType<typeof webflowContext>

export function webflowMatchesLocale(actual: string | null | undefined, selected: string | null, isSecondary: boolean) {
  if (actual == null || selected === null) return !isSecondary
  return actual === selected
}

interface WebflowAddress { url: string | null; urlState: 'candidate' | 'unresolved' | 'unpublished' | 'excluded' }

function segment(value: string) {
  try {
    const decoded = decodeURIComponent(value)
    if (!decoded || decoded === '.' || decoded === '..' || /[\\/?#%\p{Cc}]/u.test(decoded)) return null
    return encodeURIComponent(decoded)
  } catch {
    return null
  }
}

function pageSegments(page: WebflowPage, pages: WebflowPage[]) {
  const seen = new Set<string>()
  const parts: string[] = []
  let current = page
  while (!seen.has(current.id)) {
    seen.add(current.id)
    if (current.publishedPath) {
      if (!/^\/(?!\/)/.test(current.publishedPath)) return null
      const path = current.publishedPath.slice(1).replace(/\/$/, '')
      return [...(path ? path.split('/') : []), ...parts]
    }
    if (current.collectionId || current.slug == null) return null
    parts.unshift(current.slug)
    if (!current.parentId) return parts
    const parent = pages.find(p => p.id === current.parentId && p.localeId === current.localeId)
    if (!parent || parent.draft || parent.archived || parent.isBranch || parent.shouldPublish === false) return null
    current = parent
  }
  return null
}

export function webflowUrl(context: Context, page: WebflowPage | undefined, pages: WebflowPage[], itemSlug?: string): WebflowAddress {
  const unresolved = { url: null, urlState: 'unresolved' } as const
  if (!page) return unresolved
  if (page.isBranch || page.archived || page.shouldPublish === false || Boolean(page.collectionId) !== (itemSlug !== undefined)
    || ['401', '404', 'password'].includes(page.slug ?? '')) return { url: null, urlState: 'excluded' }
  if (page.draft) return { url: null, urlState: 'unpublished' }
  if (!context.host) return unresolved
  const locale = context.locales.find(l => l.localeId === context.localeId)
  // Webflow also returns enabled=false for the default locale when localization is off.
  if (locale && !locale.primary && (locale.enabled === false || !context.prefix)) return unresolved
  const parts = pageSegments(page, pages)
  if (!parts) return unresolved
  if (context.prefix && parts[0] !== context.prefix) parts.unshift(context.prefix)
  if (itemSlug !== undefined) parts.push(itemSlug)
  const safeParts = parts.map(segment)
  if (safeParts.includes(null)) return unresolved
  return { url: 'https://' + context.host + '/' + safeParts.join('/'), urlState: 'candidate' }
}

interface ReferenceEvidence {
  path: string[]
  collectionId: string
  itemId: string
  coverage: 'complete' | 'truncated' | 'cycle' | 'scope' | 'unavailable'
  name: string | null
  slug: string | null
}

/** Follow only schema-backed edges to collections already verified as members of this site. */
export async function readWebflowReferences(
  client: WebflowClient, collections: WebflowCollection[], collection: WebflowCollection, item: WebflowItem, source: 'staged' | 'live',
  context?: Pick<Context, 'cmsLocaleId' | 'isSecondary'>,
): Promise<ReferenceEvidence[]> {
  const allowed = new Map(collections.map(c => [c.id, c]))
  const seen = new Set([JSON.stringify([collection.id, item.id])])
  const cache = new Map<string, WebflowItem>()
  const rows: ReferenceEvidence[] = []
  const locale = context?.cmsLocaleId ?? item.cmsLocaleId ?? null
  const isSecondary = context?.isSecondary ?? locale !== null
  const read = source === 'live' ? client.getLiveItem : client.getItem
  async function visit(schema: WebflowCollection, record: WebflowItem, path: string[]) {
    for (const field of schema.fields) {
      if (!field.slug || !['Reference', 'MultiReference'].includes(field.type)) continue
      const target = field.validations?.collectionId ?? field.metadata?.collectionId
      const value = record.fieldData[field.slug]
      if (typeof target !== 'string' || !target) continue
      const values: unknown[] = Array.isArray(value) ? value : [value]
      for (const [index, id] of values.entries()) {
        if (typeof id !== 'string' || !id) continue
        if (rows.length >= 24) {
          rows[rows.length - 1]!.coverage = 'truncated'
          return
        }
        const row: ReferenceEvidence = { path: [...path, field.slug, String(index)], collectionId: target,
          itemId: id, coverage: 'unavailable', name: null, slug: null }
        rows.push(row)
        const next = allowed.get(target)
        if (!next) continue
        const key = JSON.stringify([target, id])
        if (seen.has(key)) {
          row.coverage = 'cycle'
          continue
        }
        if (path.length >= 4) {
          row.coverage = 'truncated'
          continue
        }
        try {
          const related = cache.get(key) ?? await read(target, id, locale ?? undefined)
          if (related.id !== id || !webflowMatchesLocale(related.cmsLocaleId, locale, isSecondary)) continue
          cache.set(key, related)
          row.name = related.fieldData.name
          row.slug = related.fieldData.slug
          row.coverage = 'complete'
          seen.add(key)
          await visit(next, related, row.path)
          seen.delete(key)
        } catch (error) {
          if (!(error instanceof WebflowApiError) || error.kind === 'rate_limited') throw error
          row.coverage = error.kind === 'scope' ? 'scope' : 'unavailable'
        }
      }
    }
  }
  await visit(collection, item, [])
  return rows
}
