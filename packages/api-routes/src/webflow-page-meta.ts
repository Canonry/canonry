import {
  webflowMetaValuesSchema,
  redactKnownSecrets,
  type WebflowMetaConfiguration,
  type WebflowMetaDto,
  type WebflowMetaResult,
  type WebflowMetaUpdate,
} from '@canonry/canonry-contracts'
import { WebflowApiError, type WebflowClient, type WebflowPage, type WebflowPageSettings } from '@canonry/canonry-integration-webflow'
import { webflowContext, webflowUrl } from './webflow-evidence.js'
import { readWebflowPublicHtml } from './webflow-seo-html.js'

const fields = webflowMetaValuesSchema.keyof().options
type Field = typeof fields[number]
type Result = WebflowMetaResult
type Context = ReturnType<typeof webflowContext>
type Listing = Awaited<ReturnType<WebflowClient['listPages']>>
const reservedSlugs = new Set(['401', '404', 'password', 'search'])

interface EditInput {
  client: WebflowClient
  siteId: string
  token: string
  pages: WebflowMetaUpdate[]
  dryRun: boolean
  assertCurrent: () => void
  onWrite: (pageId: string) => void
}

function configuration(page: WebflowPage): WebflowMetaConfiguration {
  return {
    title: page.title ?? null, slug: page.slug ?? null,
    seoTitle: page.seo?.title ?? null, description: page.seo?.description ?? null,
    ogTitle: page.openGraph?.title ?? null, ogDescription: page.openGraph?.description ?? null,
    ogTitleCopied: page.openGraph?.titleCopied ?? null, ogDescriptionCopied: page.openGraph?.descriptionCopied ?? null,
    ogImageUrl: page.openGraph?.imageUrl ?? null, ogImageAssetId: page.openGraph?.imageAssetId ?? null,
    lastUpdated: page.lastUpdated ?? null,
  }
}

function patchFor(proposed: WebflowMetaConfiguration, changes: Field[]): WebflowPageSettings {
  const includes = (...names: Field[]) => names.some(name => changes.includes(name))
  return {
    ...(includes('title') ? { title: proposed.title ?? undefined } : {}),
    ...(includes('slug') ? { slug: proposed.slug ?? undefined } : {}),
    ...(includes('seoTitle', 'description') ? { seo: {
      title: proposed.seoTitle ?? undefined, description: proposed.description ?? undefined,
    } } : {}),
    ...(includes('ogTitle', 'ogDescription', 'ogTitleCopied', 'ogDescriptionCopied') ? { openGraph: {
      title: proposed.ogTitleCopied ? undefined : proposed.ogTitle ?? undefined,
      description: proposed.ogDescriptionCopied ? undefined : proposed.ogDescription ?? undefined,
      titleCopied: proposed.ogTitleCopied ?? undefined, descriptionCopied: proposed.ogDescriptionCopied ?? undefined,
    } } : {}),
  }
}

function differences(proposed: WebflowMetaConfiguration, after: WebflowMetaConfiguration): string[] {
  const comparable = [...fields, 'ogImageUrl', 'ogImageAssetId'] as const
  return comparable.filter(field => {
    if (field === 'ogTitle' && proposed.ogTitleCopied) return false
    if (field === 'ogDescription' && proposed.ogDescriptionCopied) return false
    if (['seoTitle', 'description', 'ogTitle', 'ogDescription'].includes(field)) {
      return (proposed[field] ?? '') !== (after[field] ?? '')
    }
    return proposed[field] !== after[field]
  })
}

function findings(target: WebflowPage, configured: WebflowMetaConfiguration, listing: Listing): Result['findings'] {
  const rows: Result['findings'] = []
  for (const field of ['seoTitle', 'description'] as const) {
    const value = configured[field]?.trim()
    if (!value) {
      rows.push({ code: field === 'seoTitle' ? 'missing-seo-title' : 'missing-description', peerPageIds: [] })
      continue
    }
    const peers = listing.rows.filter(row => row.id !== target.id && configuration(row)[field]?.trim() === value)
    if (peers.length) rows.push({
      code: field === 'seoTitle' ? 'duplicate-seo-title' : 'duplicate-description',
      peerPageIds: peers.slice(0, 20).map(row => row.id),
    })
  }
  return rows
}

async function publicMetadata(context: Context, page: WebflowPage, listing: Listing): Promise<Result['publicMetadata']> {
  const resolved = webflowUrl(context, page, listing.rows)
  if (!resolved.url || !context.host || !page.publishedPath) return null
  const observed = await readWebflowPublicHtml({ url: resolved.url, allowedHosts: [context.host] })
  return {
    source: 'server-html', state: observed.transport.state, status: observed.transport.status,
    url: observed.transport.finalUrl, observedAt: observed.transport.observedAt,
    declarations: observed.metadata.filter(row => ['title', 'description', 'open-graph'].includes(row.kind)).slice(0, 30)
      .map(row => ({ kind: row.kind, name: row.name, value: row.value })),
  }
}

function rowResult(page: string): Result {
  return {
    page, pageId: null, localeId: null, locale: null, status: 'failed', ignoredFields: [], changedFields: [],
    mismatchedFields: [], findings: [], before: null, proposed: null, after: null, publicMetadata: null,
    publication: 'not_requested', message: null,
  }
}

function failure(row: Result, status: Result['status'], message: string): Result {
  return { ...row, status, message }
}

// Only asynchronous provider failures are handled per page. Losing the active
// project connection aborts the batch and prevents dispatching further writes.
export async function editWebflowPageMetadata(input: EditInput): Promise<WebflowMetaDto> {
  const { client, siteId, token, pages, dryRun, assertCurrent, onWrite } = input
  const secrets = [token, encodeURIComponent(token)]
  const site = await client.getSite()
  if (site.id.toLowerCase() !== siteId.toLowerCase()) throw new WebflowApiError('upstream')
  const listings = new Map<string, Listing>()
  const touched = new Set<string>()
  const rows: Result[] = []
  for (const edit of pages) {
    assertCurrent()
    const row = rowResult(redactKnownSecrets(edit.page, secrets))
    const candidate = JSON.stringify(edit)
    if (redactKnownSecrets(candidate, secrets) !== candidate) {
      rows.push(failure(row, 'refused', 'A metadata edit cannot contain the site credential.'))
      continue
    }
    const { page: selector, localeId, host, body, expectedLastUpdated, ...patch } = edit
    if (body !== undefined) {
      rows.push(failure(row, 'refused', 'Static page body updates through the Data API are limited to secondary locales. Edit primary-locale copy in the Designer. This command handles metadata.'))
      continue
    }
    let context: Context
    try {
      context = webflowContext(site, localeId, host)
    } catch {
      rows.push(failure(row, 'refused', 'Choose a locale and public hostname discovered for this Webflow site.'))
      continue
    }
    const secondary = context.secondaryLocaleId
    row.localeId = context.localeId
    row.locale = secondary ? 'secondary' : 'primary'
    try {
      const key = secondary ?? ''
      let listing = listings.get(key)
      if (!listing) {
        listing = await client.listPages({ localeId: secondary, cap: 2000 })
        listings.set(key, listing)
      }
      const exact = listing.rows.find(page => page.id === selector)
      const matches = exact ? [exact] : listing.rows.filter(page => page.slug === selector)
      if (matches.length > 1 || (!exact && listing.truncated)) {
        rows.push(failure(row, 'conflict', 'The slug cannot be resolved uniquely. Use the page ID.'))
        continue
      }
      const member = matches.at(0)
      if (!member) {
        rows.push(failure(row, 'not_found', 'The page was not found on this connected Webflow site.'))
        continue
      }
      const selection = JSON.stringify([member.id, key])
      if (touched.has(selection)) {
        rows.push(failure(row, 'conflict', 'The batch already targets this page and locale. Combine its edits in one row.'))
        continue
      }
      touched.add(selection)
      const checkPage = (value: WebflowPage): WebflowPage => {
        const actualLocale = value.localeId ?? null
        const matchesLocale = actualLocale === context.localeId
          || (!context.isSecondary && (actualLocale === null || context.localeId === null))
        if (value.id !== member.id || (value.siteId && value.siteId.toLowerCase() !== siteId.toLowerCase())
          || !matchesLocale) throw new WebflowApiError('upstream')
        return value
      }
      const target = checkPage(await client.getPage(member.id, secondary))
      row.pageId = target.id
      const before = configuration(target)
      row.before = before
      if (expectedLastUpdated && Date.parse(expectedLastUpdated) !== Date.parse(before.lastUpdated ?? '')) {
        rows.push(failure(row, 'conflict', 'The page configuration changed after it was reviewed. Preview it again.'))
        continue
      }
      if (patch.slug !== undefined && (target.publishedPath === '/' || target.collectionId || member.collectionId
        || !target.slug || (!target.parentId && reservedSlugs.has(target.slug))
        || (secondary && target.publishedPath?.replace(/\/$/, '') === '/' + context.prefix))) {
        row.ignoredFields.push('slug')
        delete patch.slug
      }
      if (patch.ogTitle !== undefined && patch.ogTitleCopied === undefined) patch.ogTitleCopied = false
      if (patch.ogDescription !== undefined && patch.ogDescriptionCopied === undefined) patch.ogDescriptionCopied = false
      if ((patch.ogTitle !== undefined && patch.ogTitleCopied) || (patch.ogDescription !== undefined && patch.ogDescriptionCopied)) {
        rows.push(failure(row, 'conflict', 'Choose an explicit Open Graph override or its copy flag for the same field.'))
        continue
      }
      const proposed = { ...before, ...patch }
      row.proposed = proposed
      row.changedFields = fields.filter(field => proposed[field] !== before[field])
      row.findings = findings(target, before, listing)
      if (dryRun || row.changedFields.length === 0) row.publicMetadata = await publicMetadata(context, target, listing)
      if (row.changedFields.length === 0) {
        rows.push({ ...row, status: row.ignoredFields.length ? 'ignored' : 'unchanged' })
        continue
      }
      if (dryRun) {
        rows.push({ ...row, status: 'preview' })
        continue
      }

      const settings = patchFor(proposed, row.changedFields)
      const encodedSettings = JSON.stringify(settings)
      if (redactKnownSecrets(encodedSettings, secrets) !== encodedSettings) {
        rows.push(failure(row, 'refused', 'The configured fields contain the site credential.'))
        continue
      }
      assertCurrent()
      const updated = await client.updatePageSettings(target.id, settings, secondary)
      row.publication = 'may_require_designer_publish'
      checkPage(updated)
      onWrite(target.id)
      const after = configuration(checkPage(await client.getPage(target.id, secondary)))
      row.after = after
      row.publicMetadata = await publicMetadata(context, target, listing)
      row.mismatchedFields = differences(proposed, after)
      if (row.mismatchedFields.length === 0) rows.push({ ...row, status: 'updated' })
      else rows.push(failure(row, 'unverified', 'Webflow read-back did not verify the expected configuration.'))
    } catch (error) {
      if (!(error instanceof WebflowApiError)) throw error
      const status = row.publication !== 'not_requested' || error.kind === 'unknown_outcome' ? 'unverified'
        : error.kind === 'scope' ? 'scope' : error.kind === 'not_found' ? 'not_found'
          : error.kind === 'conflict' ? 'conflict' : error.kind === 'validation' || error.kind === 'auth' ? 'refused' : 'failed'
      rows.push(failure(row, status, error.message))
    }
  }
  assertCurrent()
  return { dryRun, rows }
}
