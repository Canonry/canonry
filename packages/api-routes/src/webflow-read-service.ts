import { webflowAltState, webflowCmsImageValueSchema } from '@canonry/canonry-contracts'
import {
  compareText,
  mapWithConcurrency,
  notFound,
  providerError,
  validationError,
  type WebflowAssetRow,
  type WebflowAssetsDto,
  type WebflowAssetsQuery,
  type WebflowCollectionRow,
  type WebflowCollectionMapping,
  type WebflowCollectionsDto,
  type WebflowCollectionsQuery,
  type WebflowInventoryDto,
  type WebflowInventoryQuery,
  type WebflowInventoryUrlRow,
  type WebflowItemDetailDto,
  type WebflowItemDetailQuery,
  type WebflowItemDetailRow,
  type WebflowItemRow,
  type WebflowItemsDto,
  type WebflowItemsQuery,
  type WebflowPageDetailDto,
  type WebflowPageDetailQuery,
  type WebflowPageNodeDto,
  type WebflowPageRow,
  type WebflowPagesDto,
  type WebflowPagesQuery,
  type WebflowReadMetadata,
  type WebflowReadWarning,
} from '@canonry/canonry-contracts'
import {
  readPageComponents,
  WebflowApiError,
  type WebflowClient,
  type WebflowCollection,
  type WebflowCollectionSummary,
  type WebflowItem,
  type WebflowList,
  type WebflowPage,
  type WebflowPageContentNode,
} from '@canonry/canonry-integration-webflow'
import { readWebflowReferences, webflowContext, webflowIdentity, webflowMatchesLocale, webflowRevision, webflowUrl, webflowWindow } from './webflow-evidence.js'

const MAX_COLLECTIONS = 50
const MAX_LOCALES = 10
const COLLECTION_CONCURRENCY = 4
const REFERENCE_SLUG = 'canonry-reference'

type Context = ReturnType<typeof webflowContext>
type ScopeQuery = { host?: string; localeId?: string }
type ListedQuery = ScopeQuery & { cursor?: string; limit?: number; id?: string; url?: string }
type ItemSource = WebflowItemRow['source']
type ItemVersion =
  | { state: 'available'; item: WebflowItem }
  | { state: 'missing' | 'unavailable' | 'unpublished'; item: null; missingScope?: boolean }

function contributesToWarning(error: unknown): error is WebflowApiError {
  return error instanceof WebflowApiError && ['scope', 'not_found', 'conflict', 'upstream'].includes(error.kind)
}

function warnProvider(warnings: WebflowReadWarning[], resource: string, error: WebflowApiError) {
  const scope = error.kind === 'scope'
  warnings.push({
    code: scope ? 'missingScope' : 'unavailable',
    resource,
    detail: scope ? 'The Webflow token lacks permission to read this resource.' : error.message,
  })
}

async function listProviderRows<T>(
  read: () => Promise<WebflowList<T>>, resource: string, warnings: WebflowReadWarning[],
): Promise<T[]> {
  try {
    const result = await read()
    if (result.truncated) warnings.push({
      code: 'incompleteSource', resource, detail: 'The provider result exceeded the read limit.',
    })
    return result.rows
  } catch (error) {
    if (!contributesToWarning(error)) throw error
    warnProvider(warnings, resource, error)
    return []
  }
}

function limitMembership<T>(rows: T[], limit: number, resource: string, warnings: WebflowReadWarning[]): T[] {
  if (rows.length > limit) warnings.push({
    code: 'incompleteSource', resource, detail: 'The read reached its resource limit. Select a specific resource to continue.',
  })
  return rows.slice(0, limit)
}

function sortRows<T extends { identity: string }>(rows: T[]): T[] {
  return rows.sort((left, right) => compareText(left.identity, right.identity))
}

function byLookup<T extends { id: string; identity: string; url?: string | null }>(rows: T[], query: ListedQuery): T[] {
  const url = query.url === undefined ? undefined : new URL(query.url).href
  return rows.filter((row) => (query.id === undefined || row.id === query.id || row.identity === query.id)
    && (url === undefined || row.url === url))
}

function evidenceImageUrl(value: string | undefined) {
  const url = value ? URL.parse(value) : null
  if (url?.protocol !== 'https:' || url.username || url.password || url.port || url.hash) return null
  // Preserve public CDN resizing instructions without returning signed or opaque download parameters.
  for (const [name, dimension] of url.searchParams) {
    if (!/^(?:width|height|w|h)$/u.test(name) || !/^[1-9]\d{0,4}$/u.test(dimension)) return null
  }
  return url.href
}

function publicItemFields(item: WebflowItem, collection: WebflowCollection | null) {
  const mediaFields = new Set(collection?.fields.filter(field => ['Image', 'MultiImage', 'File'].includes(field.type))
    .map(field => field.slug))
  function project(value: unknown, media: boolean): unknown {
    if (typeof value === 'string') return media ? evidenceImageUrl(value) : value
    if (!value || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(entry => project(entry, media))
    // Collection metadata may be unavailable. Even then, never echo an opaque file URL.
    if ('url' in value && typeof value.url === 'string') return { ...value, url: evidenceImageUrl(value.url) ?? undefined }
    return value
  }
  return Object.fromEntries(Object.entries(item.fieldData).map(([key, value]) => [key, project(value, mediaFields.has(key))]))
}

function describeNode(node: WebflowPageContentNode): WebflowPageNodeDto {
  if (node.type !== 'text' || !node.text.html) return node
  const headingLevels = [...node.text.html.matchAll(/<h([1-6])(?=[\s>])/gi)].map((match) => Number(match[1]))
  return { ...node, headingLevels }
}

function itemMatchesState(item: WebflowItemRow, state: WebflowItemsQuery['state']): boolean {
  switch (state) {
    case 'draft': return item.source === 'staged' && item.isDraft === true && !item.isArchived
    case 'published': return item.source === 'live' && !item.isArchived
    case 'changed': return item.source === 'staged' && item.changedSincePublish
    case 'archived': return item.isArchived === true
    case undefined: return true
  }
}

export async function createWebflowReadService(
  project: { id: string; name: string },
  siteId: string,
  client: WebflowClient,
  options: { collectionMapping?: WebflowCollectionMapping } = {},
) {
  const site = await client.getSite()
  if (site.id.toLowerCase() !== siteId.toLowerCase()) throw providerError('Webflow returned a different site ID')
  const observedAt = new Date().toISOString()
  function referenceSlug(collection: WebflowCollection | undefined | null): string | undefined {
    const mapping = options.collectionMapping
    const confirmed = collection && mapping?.collectionId === collection.id ? mapping.fields.reference : undefined
    return collection?.fields.find(field => field.type === 'PlainText' && (confirmed
      ? field.id === confirmed.id && field.slug === confirmed.slug : field.slug === REFERENCE_SLUG))?.slug ?? undefined
  }
  function referenceValue(collection: WebflowCollection | undefined, item: WebflowItem): string | null {
    const slug = referenceSlug(collection)
    const value = slug ? item.fieldData[slug] : undefined
    return typeof value === 'string' ? value : null
  }
  const identity = (kind: string, id: string, locale?: string | null) => webflowIdentity(project.id, siteId, kind, id, locale)
  const upstreamIncomplete = (warnings: WebflowReadWarning[]) => warnings.some(({ code }) => code === 'incompleteSource')
  const selectContext = (query: ScopeQuery) => webflowContext(site, query.localeId, query.host)

  function metadata(context: Context, warnings: WebflowReadWarning[], revision: string | null, available: boolean): WebflowReadMetadata {
    return {
      projectName: project.name, siteId, source: 'webflow-data-api', observedAt,
      localeId: context.localeId, cmsLocaleId: context.cmsLocaleId, host: context.host, hostState: context.hostState,
      revision, coverage: warnings.length ? (available ? 'partial' : 'unavailable') : 'complete', warnings,
    }
  }

  function paged<T>(rows: T[], query: ListedQuery, context: Context, warnings: WebflowReadWarning[], resource: string) {
    const { cursor, limit, ...selection } = query
    const revision = webflowRevision([rows, warnings])
    const page = webflowWindow(rows, [project.id, siteId, resource, context.localeId, context.cmsLocaleId, context.host, selection],
      revision, cursor, limit)
    return { ...page, ...metadata(context, warnings, revision, page.total > 0), truncated: page.truncated || upstreamIncomplete(warnings) }
  }

  function pageRow(page: WebflowPage, pages: WebflowPage[], context: Context): WebflowPageRow {
    const address = webflowUrl(context, page, pages)
    const localeId = page.localeId ?? context.localeId
    const published = site.lastPublished && (page.publishedPath != null || page.shouldPublish === true)
      && !page.draft && !page.archived && !page.isBranch && page.shouldPublish !== false
    return {
      id: page.id, identity: identity('page', page.id, localeId),
      title: page.title ?? null, slug: page.slug ?? null, parentId: page.parentId ?? null, collectionId: page.collectionId ?? null,
      localeId, lastUpdated: page.lastUpdated ?? null, draft: page.draft ?? null, archived: page.archived ?? null,
      isBranch: page.isBranch ?? null, isCollectionTemplate: Boolean(page.collectionId),
      shouldPublish: page.shouldPublish ?? null, publishedPath: page.publishedPath ?? null,
      publication: published ? 'reported_published'
        : page.draft || page.shouldPublish === false || site.lastPublished === null ? 'reported_unpublished' : 'unknown',
      seo: { title: page.seo?.title ?? null, description: page.seo?.description ?? null },
      openGraph: { title: page.openGraph?.title ?? null, description: page.openGraph?.description ?? null },
      ...(site.lastPublished === null && address.urlState === 'candidate'
        ? { url: null, urlState: 'unpublished' as const } : address),
    }
  }

  function collectionRow(summary: WebflowCollectionSummary, detail: WebflowCollection | null): WebflowCollectionRow {
    return {
      id: summary.id, identity: identity('collection', summary.id),
      displayName: summary.displayName, singularName: summary.singularName,
      slug: summary.slug ?? null, lastUpdated: detail?.lastUpdated ?? summary.lastUpdated ?? null,
      fields: detail?.fields.map((field) => ({
        id: field.id, type: field.type, slug: field.slug ?? null, displayName: field.displayName,
        required: field.isRequired, isEditable: field.isEditable ?? null,
        metadata: field.metadata ?? null, validations: field.validations ?? null,
      })) ?? null,
    }
  }

  function itemRow(item: WebflowItem, collectionId: string, source: ItemSource, context: Context,
    pages: WebflowPage[], detail?: WebflowCollection): WebflowItemRow {
    const template = pages.filter(page => page.collectionId === collectionId && !page.isBranch
      && (context.localeId === null || page.localeId == null || page.localeId === context.localeId))
    const matchingTemplate = template.length === 1 ? template[0] : undefined
    const changedSincePublish = item.lastPublished !== null && Date.parse(item.lastUpdated) > Date.parse(item.lastPublished)
    const address = item.isArchived
      ? { url: null, urlState: 'excluded' as const }
      : source === 'staged' && (item.isDraft || item.lastPublished === null || changedSincePublish)
        ? { url: null, urlState: 'unpublished' as const }
        : webflowUrl(context, matchingTemplate, pages, item.fieldData.slug)
    const cmsLocaleId = item.cmsLocaleId ?? context.cmsLocaleId
    return {
      id: item.id, identity: identity(`cms:${collectionId}`, item.id, cmsLocaleId),
      collectionId, cmsLocaleId, source, reference: referenceValue(detail, item),
      name: item.fieldData.name, slug: item.fieldData.slug, isDraft: item.isDraft ?? null, isArchived: item.isArchived ?? null,
      lastUpdated: item.lastUpdated, lastPublished: item.lastPublished,
      changedSincePublish,
      ...address,
    }
  }

  function requireLocaleId(context: Context, id: string | null, resource: string, warnings: WebflowReadWarning[]) {
    if (!context.isSecondary || id !== null) return true
    warnings.push({ code: 'unavailable', resource, detail: 'Webflow did not return the required ID for the selected locale.' })
    return false
  }

  async function loadPages(context: Context, warnings: WebflowReadWarning[]) {
    if (!requireLocaleId(context, context.localeId, 'pages', warnings)) return []
    const pages = await listProviderRows(() => client.listPages({ localeId: context.secondaryLocaleId }), 'pages', warnings)
    const selected = pages.filter(page => webflowMatchesLocale(page.localeId, context.localeId, context.isSecondary)
      && (page.siteId == null || page.siteId.toLowerCase() === siteId.toLowerCase()))
    if (selected.length !== pages.length) warnings.push({
      code: 'incompleteSource', resource: 'pages', detail: 'Webflow returned pages outside the selected site or locale.',
    })
    return selected
  }

  function selectCollections(rows: WebflowCollectionSummary[], warnings: WebflowReadWarning[], collection?: string) {
    if (collection === undefined) return rows
    const matching = rows.filter((row) => row.id === collection || row.slug === collection || identity('collection', row.id) === collection)
    if (matching.length > 1) throw validationError('More than one collection matches. Use the Webflow collection ID.')
    if (matching.length === 0 && warnings.length === 0) throw notFound('Webflow collection', collection)
    return matching
  }

  async function loadCollections(warnings: WebflowReadWarning[], collection?: string) {
    return selectCollections(await listProviderRows(() => client.listCollections(), 'collections', warnings), warnings, collection)
  }

  async function loadCollection(summary: WebflowCollectionSummary, warnings: WebflowReadWarning[]) {
    try {
      const detail = await client.getCollection(summary.id)
      if (detail.id !== summary.id) throw new WebflowApiError('upstream')
      return detail
    } catch (error) {
      if (!contributesToWarning(error)) throw error
      warnProvider(warnings, `collection:${summary.id}`, error)
      return null
    }
  }

  async function loadItemRows(query: WebflowItemsQuery, context: Context, warnings: WebflowReadWarning[],
    pages: WebflowPage[], supplied?: WebflowCollectionSummary[]) {
    if (!requireLocaleId(context, context.cmsLocaleId, 'items', warnings)) return []
    const collections = limitMembership(supplied ?? await loadCollections(warnings, query.collection), MAX_COLLECTIONS, 'collections', warnings)
    const source = query.source ?? (query.state === 'published' ? 'live' : query.state ? 'staged' : 'both')
    const sources: ItemSource[] = source === 'both' ? ['staged', 'live'] : [source]
    const result = await mapWithConcurrency(collections, COLLECTION_CONCURRENCY, async (collection) => {
      const localWarnings: WebflowReadWarning[] = []
      const detail = supplied === undefined ? await loadCollection(collection, localWarnings) : null
      if (query.reference !== undefined && !referenceSlug(detail)) {
        localWarnings.push({ code: 'unmappedReference', resource: `collection:${collection.id}`, detail: 'No recognized plain-text Canonry reference field is available.' })
      }
      const rows: WebflowItemRow[] = []
      for (const state of sources) {
        const list = state === 'staged' ? client.listItems : client.listLiveItems
        const entries = await listProviderRows(() => list(collection.id, { cmsLocaleId: context.cmsLocaleId ?? undefined }),
          `${state}-items:${collection.id}`, localWarnings)
        const selected = entries.filter(item => webflowMatchesLocale(item.cmsLocaleId, context.cmsLocaleId, context.isSecondary))
        if (selected.length !== entries.length) localWarnings.push({
          code: 'incompleteSource', resource: `${state}-items:${collection.id}`,
          detail: 'Webflow returned items outside the selected locale.',
        })
        rows.push(...selected.map(item => itemRow(item, collection.id, state, context, pages, detail ?? undefined)))
      }
      return { rows, localWarnings }
    })
    warnings.push(...result.flatMap(({ localWarnings }) => localWarnings))
    const matched = result.flatMap(({ rows }) => rows).filter(row =>
      itemMatchesState(row, query.state) && (query.reference === undefined || row.reference === query.reference))
    const identitiesByReference = new Map<string, Set<string>>()
    for (const row of matched) {
      if (!row.reference) continue
      const key = JSON.stringify([row.collectionId, row.cmsLocaleId, row.reference])
      const identities = identitiesByReference.get(key) ?? new Set<string>()
      identities.add(row.identity)
      identitiesByReference.set(key, identities)
    }
    if ([...identitiesByReference.values()].some(identities => identities.size > 1)) {
      warnings.push({ code: 'duplicateReference', resource: 'items', detail: 'More than one item carries the same collection and locale reference.' })
    }
    return sortRows(byLookup(matched, query))
  }

  async function loadAssetRows(context: Context, warnings: WebflowReadWarning[]): Promise<WebflowAssetRow[]> {
    if (!requireLocaleId(context, context.localeId, 'assets', warnings)) return []
    const records = await listProviderRows(() => client.listAssets({ localeId: context.secondaryLocaleId }), 'assets', warnings)
    const selected = records.filter(asset => asset.siteId == null || asset.siteId.toLowerCase() === siteId.toLowerCase())
    if (selected.length !== records.length) warnings.push({
      code: 'incompleteSource', resource: 'assets', detail: 'Webflow returned assets outside the selected site.',
    })
    return sortRows(selected.map(asset => ({
      id: asset.id, identity: identity('asset', asset.id, context.localeId), fileName: asset.originalFileName,
      hostedUrl: evidenceImageUrl(asset.hostedUrl) ?? '', altText: asset.altText ?? null,
      size: asset.size ?? null, uploadedAt: asset.createdOn ?? null,
      libraryAltState: webflowAltState(asset.altText),
      ...(asset.contentType ? { format: asset.contentType.split('/').at(-1) ?? null } : {}),
      ...(asset.width != null ? { width: asset.width } : {}),
      ...(asset.height != null ? { height: asset.height } : {}),
      ...(asset.variants ? { variants: asset.variants.flatMap(variant => {
        const hostedUrl = evidenceImageUrl(variant.hostedUrl)
        return hostedUrl ? [{ hostedUrl, format: variant.format ?? null, width: variant.width ?? null, height: variant.height ?? null }] : []
      }) } : {}),
    })))
  }

  async function itemVersion(source: ItemSource, collectionId: string, itemId: string, context: Context): Promise<ItemVersion> {
    try {
      const read = source === 'live' ? client.getLiveItem : client.getItem
      let resolvedId = itemId
      if (itemId.length === 43) {
        const list = source === 'live' ? client.listLiveItems : client.listItems
        const result = await list(collectionId, { cmsLocaleId: context.cmsLocaleId ?? undefined })
        const match = result.rows.find(item =>
          webflowMatchesLocale(item.cmsLocaleId, context.cmsLocaleId, context.isSecondary)
          && identity(`cms:${collectionId}`, item.id, item.cmsLocaleId ?? context.cmsLocaleId) === itemId)
        if (!match) return { state: result.truncated ? 'unavailable' : 'missing', item: null }
        resolvedId = match.id
      }
      const item = await read(collectionId, resolvedId, context.cmsLocaleId ?? undefined)
      if (item.id !== resolvedId || !webflowMatchesLocale(item.cmsLocaleId, context.cmsLocaleId, context.isSecondary)) {
        return { state: 'unavailable', item: null }
      }
      return { state: 'available', item }
    } catch (error) {
      if (!contributesToWarning(error)) throw error
      const state = error.kind === 'not_found' ? 'missing' : source === 'live' && error.kind === 'conflict' ? 'unpublished' : 'unavailable'
      return { state, item: null, missingScope: error.kind === 'scope' }
    }
  }

  async function searchForItem(query: WebflowItemDetailQuery, itemId: string, context: Context, warnings: WebflowReadWarning[]) {
    const requested = query.source ?? 'both'
    if (!requireLocaleId(context, context.cmsLocaleId, 'items', warnings)) {
      throw validationError('Webflow did not return a CMS ID for the selected locale.')
    }
    const catalog = await loadCollections(warnings)
    const candidates = limitMembership(selectCollections(catalog, warnings, query.collection), MAX_COLLECTIONS, 'collections', warnings)
    const probe = await mapWithConcurrency(candidates, COLLECTION_CONCURRENCY, async summary => {
      const [staged, live] = await Promise.all([
        requested === 'live' ? undefined : itemVersion('staged', summary.id, itemId, context),
        requested === 'staged' ? undefined : itemVersion('live', summary.id, itemId, context),
      ])
      return { summary, staged, live }
    })
    const matches = probe.filter(({ staged, live }) => staged?.item || live?.item)
    if (matches.length > 1) throw validationError('Select the collection for this Webflow item ID.')
    const match = matches.at(0) ?? (query.collection && probe.length === 1 ? probe.at(0) : undefined)
    const denied = (version?: ItemVersion) => version?.state === 'unavailable' && version.missingScope === true
    if (!match) {
      if (warnings.some(warning => warning.code === 'missingScope') || probe.some(row => denied(row.staged) || denied(row.live))) {
        throw new WebflowApiError('scope')
      }
      throw notFound('Webflow item', itemId)
    }
    for (const source of ['staged', 'live'] as const) {
      if (denied(match[source])) warnProvider(warnings, source, new WebflowApiError('scope'))
    }
    return { ...match, catalog }
  }

  async function publishedUrls(query: WebflowInventoryQuery, context: Context, warnings: WebflowReadWarning[]) {
    const collectionCatalog = await loadCollections(warnings, query.collection)
    const contexts = query.localeId !== undefined || context.locales.length < 2
      ? [context]
      : limitMembership(context.locales.filter(locale => (locale.primary || locale.enabled !== false) && (locale.localeId || locale.cmsLocaleId)),
        MAX_LOCALES, 'locales', warnings).map(locale => webflowContext(site, locale.localeId ?? locale.cmsLocaleId ?? undefined, query.host))
    const windows = await mapWithConcurrency(contexts, 2, async locale => {
      const localWarnings: WebflowReadWarning[] = []
      const pages = await loadPages(locale, localWarnings)
      const publishedPages = query.collection === undefined
        ? pages.map(page => pageRow(page, pages, locale)).filter(row => row.publication === 'reported_published')
        : []
      const staticUrls: WebflowInventoryUrlRow[] = publishedPages.flatMap(row => {
        if (row.urlState !== 'candidate' || row.url === null) return []
        return [{
          id: row.id, identity: row.identity, url: row.url, urlState: 'candidate', title: row.title,
          localeId: row.localeId, cmsLocaleId: null, collectionId: null, kind: 'page',
          publication: 'reported_published', lastPublished: site.lastPublished ?? null,
        }]
      })
      const items = await loadItemRows({ source: 'live', state: 'published' }, locale, localWarnings, pages, collectionCatalog)
      const cmsUrls: WebflowInventoryUrlRow[] = items.flatMap(row => {
        if (row.url === null || row.urlState !== 'candidate') return []
        return [{
          id: row.id, identity: row.identity, url: row.url, urlState: 'candidate', title: row.name, kind: 'cms',
          localeId: locale.localeId, cmsLocaleId: row.cmsLocaleId, collectionId: row.collectionId,
          publication: 'live_api', lastPublished: row.lastPublished,
        }]
      })
      if (locale.host && (publishedPages.some(row => row.urlState === 'unresolved') || items.some(row => row.urlState === 'unresolved'))) localWarnings.push({
        code: 'incompleteSource', resource: 'urls', detail: 'Some published Webflow content has no resolvable public path.',
      })
      return { rows: [...staticUrls, ...cmsUrls], localWarnings }
    })
    warnings.push(...windows.flatMap(window => window.localWarnings))
    return sortRows(byLookup(windows.flatMap(window => window.rows), query))
  }

  async function readPages(query: WebflowPagesQuery): Promise<WebflowPagesDto> {
    const context = selectContext(query)
    const warnings: WebflowReadWarning[] = []
    const pages = await loadPages(context, warnings)
    return paged(sortRows(byLookup(pages.map(page => pageRow(page, pages, context)), query)), query, context, warnings, 'pages')
  }

  async function readCollections(query: WebflowCollectionsQuery): Promise<WebflowCollectionsDto> {
    const context = selectContext({})
    const warnings: WebflowReadWarning[] = []
    const summaries = await loadCollections(warnings, query.collection)
    const window = paged(sortRows(summaries.map(summary => collectionRow(summary, null))), query, context, warnings, 'collections')
    const byId = new Map(summaries.map(summary => [summary.id, summary]))
    const collected = await mapWithConcurrency(window.rows, COLLECTION_CONCURRENCY, async row => {
      const detail = await loadCollection(byId.get(row.id)!, warnings)
      return detail ? collectionRow(detail, detail) : row
    })
    return { ...window, ...metadata(context, warnings, window.revision, collected.length > 0), rows: collected }
  }

  async function readItems(query: WebflowItemsQuery): Promise<WebflowItemsDto> {
    const context = selectContext(query)
    const warnings: WebflowReadWarning[] = []
    const pages = await loadPages(context, warnings)
    const rows = await loadItemRows(query, context, warnings, pages)
    return paged(rows, query, context, warnings, 'items')
  }

  async function readAssets(query: WebflowAssetsQuery): Promise<WebflowAssetsDto> {
    const context = selectContext(query)
    const warnings: WebflowReadWarning[] = []
    const rows = await loadAssetRows(context, warnings)
    return paged(byLookup(rows, query), query, context, warnings, 'assets')
  }

  return {
    readPages,
    readCollections,
    readItems,
    readAssets,
    async readPage(pageId: string, query: WebflowPageDetailQuery): Promise<WebflowPageDetailDto> {
      const context = selectContext(query)
      const warnings: WebflowReadWarning[] = []
      const pages = await loadPages(context, warnings)
      const page = pages.find(page => page.id === pageId || identity('page', page.id, page.localeId ?? context.localeId) === pageId)
      if (!page) {
        if (warnings.some(({ code }) => code === 'missingScope')) throw new WebflowApiError('scope')
        throw notFound('Webflow page', pageId)
      }
      const row = pageRow(page, pages, context)
      const unavailable = (domState: 'template' | 'unavailable'): WebflowPageDetailDto => ({
        ...metadata(context, warnings, null, false), page: row, domState, coverage: 'unavailable',
        total: 0, truncated: false, nextCursor: null, lastUpdated: null, branchId: page.branchId ?? null, nodes: [], components: null,
      })
      if (page.collectionId) return unavailable('template')

      try {
        const content = await client.getPageContent(page.id, { localeId: context.secondaryLocaleId })
        if (page.branchId !== undefined && page.branchId !== content.branchId) throw new WebflowApiError('upstream')
        if (content.truncated) warnings.push({ code: 'incompleteSource', resource: 'dom', detail: 'The provider DOM exceeded the read limit.' })
        if (content.nodes.some(node => node.type === 'unknown')) warnings.push({
          code: 'incompleteSource', resource: 'dom', detail: 'Unknown Webflow node types are present. Their identity and attributes are available.',
        })
        const { rows, ...window } = paged(content.nodes, query, context, warnings, `page:${page.id}:${content.branchId ?? ''}:${content.lastUpdated ?? ''}`)
        const components = query.include === 'components'
          ? await readPageComponents(client, { ...content, nodes: rows }, context.secondaryLocaleId)
            .then(entries => entries.map(entry => ({ ...entry, nodes: entry.nodes.map(describeNode) })))
          : null
        if (components?.some(component => component.coverage !== 'complete')) warnings.push({
          code: components.some(component => component.coverage === 'scope') ? 'missingScope' : 'incompleteSource',
          resource: 'components', detail: 'Some component content or properties are unavailable.',
        })
        return { ...window, ...metadata(context, warnings, window.revision, true), page: row, domState: 'available',
          lastUpdated: content.lastUpdated, branchId: content.branchId, nodes: rows.map(describeNode), components }
      } catch (error) {
        if (!contributesToWarning(error) || error.kind === 'conflict') throw error
        warnProvider(warnings, 'dom', error)
        return unavailable('unavailable')
      }
    },
    async readItem(itemId: string, query: WebflowItemDetailQuery): Promise<WebflowItemDetailDto> {
      const context = selectContext(query)
      const warnings: WebflowReadWarning[] = []
      const { summary, staged, live, catalog } = await searchForItem(query, itemId, context, warnings)
      if (staged?.state === 'missing' && live?.state === 'unpublished'
        || [staged?.state, live?.state].every(state => state === undefined || state === 'missing')) {
        throw notFound('Webflow item', itemId)
      }
      const [pages, detail] = await Promise.all([loadPages(context, warnings), loadCollection(summary, warnings)])
      const referencesCatalog = query.include === 'references'
        ? (await mapWithConcurrency(limitMembership(catalog, MAX_COLLECTIONS, 'collections', warnings), COLLECTION_CONCURRENCY,
            collection => collection.id === detail?.id ? Promise.resolve(detail) : loadCollection(collection, warnings)))
          .filter((collection) => collection !== null)
        : []
      const describe = async (version: ItemVersion | undefined, source: ItemSource): Promise<WebflowItemDetailRow | null> => {
        if (!version?.item) {
          if (version?.state === 'unavailable') warnings.push({ code: 'unavailable', resource: source, detail: 'This item version is unavailable from Webflow.' })
          return null
        }
        const references = detail && query.include === 'references'
          ? await readWebflowReferences(client, referencesCatalog, detail, version.item, source, context) : []
        if (references.some(reference => reference.coverage !== 'complete')) warnings.push({
          code: references.some(reference => reference.coverage === 'scope') ? 'missingScope' : 'incompleteSource',
          resource: 'references', detail: 'Some reference targets could not be resolved.',
        })
        const fieldData = publicItemFields(version.item, detail)
        const imagePlacements = detail?.fields.flatMap(field => {
          if (field.type !== 'Image' || !field.slug) return []
          const parsed = webflowCmsImageValueSchema.safeParse(fieldData[field.slug])
          if (!parsed.success) return []
          return [{ locator: 'fieldData/' + field.slug, assetId: null, fileId: parsed.data.fileId, url: evidenceImageUrl(parsed.data.url),
            alt: parsed.data.alt ?? null, altState: webflowAltState(parsed.data.alt) }]
        }) ?? []
        return { ...itemRow(version.item, summary.id, source, context, pages, detail ?? undefined), fieldData, references,
          ...(imagePlacements.length ? { imagePlacements } : {}) }
      }
      const stagedRow = await describe(staged, 'staged')
      const liveRow = await describe(live, 'live')
      const revision = webflowRevision([stagedRow, liveRow, staged?.state, live?.state])
      return {
        ...metadata(context, warnings, revision, Boolean(stagedRow || liveRow)),
        collection: collectionRow(summary, detail), staged: stagedRow, live: liveRow,
        stagedState: staged?.state === 'unpublished' ? 'unavailable' : staged?.state ?? 'unrequested',
        liveState: live?.state ?? 'unrequested',
      }
    },
    async readInventory(query: WebflowInventoryQuery): Promise<WebflowInventoryDto> {
      const section = query.section ?? 'urls'
      if (query.url !== undefined && !['urls', 'pages', 'items'].includes(section)) {
        throw validationError('Select a URL, page, or item inventory section when filtering by URL.')
      }
      if (query.collection !== undefined && !['urls', 'collections', 'items'].includes(section)) {
        throw validationError('Select a URL, collection, or item inventory section when filtering by collection.')
      }
      switch (section) {
        case 'pages': return { ...await readPages(query), section }
        case 'collections': return { ...await readCollections({ ...query, collection: query.collection ?? query.id }), section }
        case 'items': return { ...await readItems(query), section }
        case 'assets': return { ...await readAssets(query), section }
        case 'locales': {
          const context = selectContext(query)
          const locales = context.locales.filter(locale =>
            (query.localeId === undefined || locale.localeId === context.localeId && locale.cmsLocaleId === context.cmsLocaleId)
            && (query.id === undefined || locale.localeId === query.id || locale.cmsLocaleId === query.id))
          return { ...paged(locales, query, context, [], 'locales'), section }
        }
        case 'urls': {
          const context = selectContext(query)
          const warnings: WebflowReadWarning[] = []
          const rows = await publishedUrls(query, context, warnings)
          return { ...paged(rows, query, context, warnings, 'urls'), section }
        }
      }
    },
  }
}

export type WebflowReadService = Awaited<ReturnType<typeof createWebflowReadService>>
