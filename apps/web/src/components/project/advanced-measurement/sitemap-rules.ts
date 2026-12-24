import { hostOf, type MeasurementDiscoveryFolder } from '@canonry/canonry-contracts'

import type { SitemapImportInput } from './service.js'
import type { SetupImportDraft } from './setup-model.js'

/** The host of a typed domain or web address, or null when it has none. */
export function normalizedHost(value: string): string | null {
  const candidate = value.trim()
  // The server reads hosts with this parser, so what it would refuse is refused here.
  if (hostOf(candidate) === null) return null
  try {
    return new URL(candidate.includes('://') ? candidate : `https://${candidate}`).hostname.toLocaleLowerCase()
  } catch {
    return null
  }
}

export function normalizedSitemapUrl(value: string): string {
  const candidate = value.trim()
  if (!candidate) throw new Error('Add a sitemap URL.')
  let parsed: URL
  try {
    parsed = new URL(candidate.includes('://') ? candidate : `https://${candidate}`)
  } catch {
    throw new Error('Sitemap URL must be a valid web address.')
  }
  if (parsed.pathname === '' || parsed.pathname === '/') parsed.pathname = '/sitemap.xml'
  return parsed.toString()
}

function pathTemplateFor(examplePropertyUrl: string, propertyPathPattern: string): string {
  const supplied = propertyPathPattern.trim()
  if (supplied) {
    const value = supplied.startsWith('/') ? supplied : `/${supplied}`
    const segments = value.split('/').slice(1)
    const placeholders = segments.filter(segment => segment === '*' || segment === '{slug}')
    if (placeholders.length !== 1 || segments.some(segment => segment.includes('*') && segment !== '*')) {
      throw new Error('Property URL pattern must contain exactly one * or {slug} segment.')
    }
    return `/${segments.map(segment => segment === '*' ? '{slug}' : segment).join('/')}`
  }

  const example = examplePropertyUrl.trim()
  if (!example) throw new Error('Add one example Property page so Canonry can identify the matching URLs.')
  try {
    const segments = new URL(example).pathname.split('/').filter(Boolean)
    if (segments.length === 0) throw new Error()
    segments[segments.length - 1] = '{slug}'
    return `/${segments.join('/')}`
  } catch {
    throw new Error('Example Property page must be a valid web address.')
  }
}

/** A plain word leaves out every page whose last part contains it. A * at one end ties it to the other end. */
function skippedPagePatterns(value: string): NonNullable<SitemapImportInput['rule']['excludedSlugPatterns']> {
  const patterns: NonNullable<SitemapImportInput['rule']['excludedSlugPatterns']> = []
  const seen = new Set<string>()
  for (const entry of value.split(/[\n,]+/)) {
    const candidate = entry.trim().split('/').filter(Boolean).at(-1)
    if (!candidate) continue
    const beginsWithWildcard = candidate.startsWith('*')
    const endsWithWildcard = candidate.endsWith('*')
    const text = candidate.slice(beginsWithWildcard ? 1 : 0, endsWithWildcard ? -1 : undefined).trim()
    if (!text) throw new Error('Pages to skip must name some text besides *.')
    const kind = beginsWithWildcard === endsWithWildcard ? 'contains' as const : beginsWithWildcard ? 'suffix' as const : 'prefix' as const
    const key = `${kind}:${text}`
    if (seen.has(key)) continue
    seen.add(key)
    patterns.push({ kind, value: text })
  }
  return patterns
}

function skippedPages(draft: SetupImportDraft): Pick<SitemapImportInput['rule'], 'excludedSlugPatterns'> {
  const excludedSlugPatterns = skippedPagePatterns(draft.skippedPages)
  return excludedSlugPatterns.length > 0 ? { excludedSlugPatterns } : {}
}

/** The import of one ticked folder. The server takes one folder at a time. */
export function folderImportInput(draft: SetupImportDraft, { host, pathTemplate }: MeasurementDiscoveryFolder): SitemapImportInput {
  return { sitemapUrl: normalizedSitemapUrl(draft.sitemapUrl), rule: { primary: { host, pathTemplate }, ...skippedPages(draft) } }
}

/** The import of a typed pattern or example page. Throws what is missing, in the operator's words. */
export function sitemapImportInput(draft: SetupImportDraft): SitemapImportInput {
  const sitemapUrl = normalizedSitemapUrl(draft.sitemapUrl)
  const exampleHost = draft.examplePropertyUrl.trim() ? normalizedHost(draft.examplePropertyUrl) : null
  const host = normalizedHost(draft.preferredHost) ?? exampleHost ?? normalizedHost(sitemapUrl)
  if (!host) throw new Error('Add a valid sitemap or Property page URL.')

  const additionalHost = normalizedHost(draft.additionalHost)
  const hasAdditionalHost = draft.additionalHost.trim().length > 0
  const hasAdditionalPath = draft.additionalPathPattern.trim().length > 0
  if (hasAdditionalHost !== hasAdditionalPath || (hasAdditionalHost && !additionalHost)) {
    throw new Error('Add both an additional domain and its Property URL pattern.')
  }

  return {
    sitemapUrl,
    rule: {
      primary: { host, pathTemplate: pathTemplateFor(draft.examplePropertyUrl, draft.propertyPathPattern) },
      ...(additionalHost ? { aliases: [{ host: additionalHost, pathTemplate: pathTemplateFor('', draft.additionalPathPattern) }] } : {}),
      ...skippedPages(draft),
    },
  }
}
