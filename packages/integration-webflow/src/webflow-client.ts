import { isRetryableHttpError, redactKnownSecrets, retryAfterDelayMs, withRetry } from '@canonry/canonry-contracts'
import { z, type ZodType } from 'zod'
import {
  assetSchema,
  assetUploadSchema,
  collectionSchema,
  collectionSummarySchema,
  componentOverrideSchema,
  pageNodeSchema,
  fieldSchema,
  itemSchema,
  pageContentSchema,
  pageSchema,
  paginationSchema,
  publicationSchema,
  siteSchema,
  WebflowApiError,
  type WebflowConnection,
  type WebflowCreateAsset,
  type WebflowCreateField,
  type WebflowCreateItem,
  type WebflowErrorKind,
  type WebflowList,
  type WebflowListItemsOptions,
  type WebflowListOptions,
  type WebflowPageContent,
  type WebflowPageContentOptions,
  type WebflowPageSettings,
  type WebflowUpdateItem,
} from './types.js'

const API_ROOT = 'https://api.webflow.com/v2'
const REQUEST_TIMEOUT_MS = 30_000
// A long or unknown cooldown belongs to the caller (sync checkpoints retryAt).
const MAX_RETRY_DELAY_MS = 5_000
const PAGE_SIZE = 100
const MAX_PAGES = 100
const MAX_ROWS = PAGE_SIZE * MAX_PAGES

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
type Query = Record<string, string | number | undefined>

const errorCodeSchema = z.object({ code: z.string() })
const errorKindsByCode: ReadonlyMap<string, WebflowErrorKind> = new Map([
  ['invalid_credentials', 'auth'],
  ['invalid_auth_version', 'auth'],
  ['not_authorized', 'auth'],
  ['missing_scopes', 'scope'],
  ['insufficient_permissions', 'scope'],
  ['forbidden', 'scope'],
  ['collection_not_found', 'not_found'],
  ['item_not_found', 'not_found'],
  ['resource_not_found', 'not_found'],
  ['conflict', 'conflict'],
  ['duplicate_collection', 'conflict'],
  ['validation_error', 'validation'],
  ['bad_request', 'validation'],
  ['too_many_requests', 'rate_limited'],
  ['internal_error', 'upstream'],
  ['service_unavailable', 'upstream'],
])
const errorKindsByStatus: ReadonlyMap<number, WebflowErrorKind> = new Map([
  [400, 'validation'],
  [401, 'auth'],
  [403, 'scope'],
  [404, 'not_found'],
  [409, 'conflict'],
  [422, 'validation'],
])

const draftWriteReceipt = z.object({ id: z.string().min(1) })
const collectionsSchema = z.object({ collections: z.array(collectionSummarySchema).default([]) })

function pathId(id: string): string {
  // IDs are path segments. In particular, URL parsing would resolve dot segments.
  if (!/^[\w-]+$/.test(id)) throw new WebflowApiError('validation')
  return id
}

function listBounds({ offset = 0, cap = MAX_ROWS }: WebflowListOptions) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(cap) || cap < 1) {
    throw new WebflowApiError('validation')
  }
  return { offset, cap: Math.min(cap, MAX_ROWS) }
}

function requestUrl(path: string, query: Query): URL {
  const url = new URL(`${API_ROOT}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) url.searchParams.set(key, String(value))
  }
  return url
}

async function responseError(response: Response): Promise<WebflowApiError> {
  const status = response.status
  // The HTTP status is sufficient for a throttle. Its body need not be readable.
  if (status === 429) {
    await response.body?.cancel().catch(() => {})
    const delayMs = retryAfterDelayMs({ retryAfter: response.headers.get('retry-after') })
    return new WebflowApiError('rate_limited', status, delayMs ?? undefined)
  }

  const code = errorCodeSchema.safeParse(await response.json().catch(() => undefined))
  const kind = (code.success ? errorKindsByCode.get(code.data.code) : undefined)
    ?? errorKindsByStatus.get(status)
    ?? 'upstream'
  return new WebflowApiError(kind, status)
}

function webflowPageError(cursor: number, offset: number, previousTotal: number | undefined, total: number): 'upstream' | 'conflict' | null {
  if (offset !== cursor) return 'upstream'
  if (previousTotal !== undefined && previousTotal !== total) return 'conflict'
  return null
}

function webflowNextOffset(cursor: number, total: number, advanced: boolean): number | null {
  return advanced && cursor < total ? cursor : null
}

function webflowWriteUnconfirmed(method: Method, status: number): boolean {
  return method !== 'GET' && (status >= 500 || status === 408 || (status >= 300 && status < 400))
}

function retryWebflowThrottle(kind: WebflowErrorKind, delayMs: number | null | undefined): boolean {
  return kind === 'rate_limited' && delayMs !== null && delayMs !== undefined && delayMs <= MAX_RETRY_DELAY_MS
}

async function readPages<T>(
  options: WebflowListOptions,
  read: (window: { offset: number; limit: number }) => Promise<{ entries: T[]; pagination: z.infer<typeof paginationSchema> }>,
): Promise<WebflowList<T>> {
  const { offset, cap } = listBounds(options)
  const rows: T[] = []
  let cursor = offset
  let total = 0
  let canAdvance = true

  for (let pageIndex = 0; pageIndex < MAX_PAGES && rows.length < cap; pageIndex++) {
    const limit = Math.min(PAGE_SIZE, cap - rows.length)
    const { entries, pagination } = await read({ offset: cursor, limit })
    const error = webflowPageError(cursor, pagination.offset, pageIndex > 0 ? total : undefined, pagination.total)
    if (error) throw new WebflowApiError(error)
    total = pagination.total

    const chunk = entries.slice(0, limit)
    rows.push(...chunk)
    cursor += chunk.length
    canAdvance = chunk.length > 0
    if (!canAdvance || cursor >= total) break
  }

  const truncated = cursor < total
  return { rows, total, truncated, nextOffset: webflowNextOffset(cursor, total, canAdvance) }
}

export type WebflowClient = ReturnType<typeof createWebflowClient>

export function createWebflowClient(connection: WebflowConnection) {
  const sitePath = `/sites/${pathId(connection.siteId)}`
  const { token, fetchImpl } = connection
  // Bearer tokens use RFC 6750 characters. Reject before constructing headers or dialing.
  if (!/^[\w.~+/-]+=*$/.test(token)) throw new WebflowApiError('auth')

  async function fetchOnce<T>(url: URL, method: Method, schema: ZodType<T> | null, body?: object): Promise<T | undefined> {
    const headers = new Headers({ Accept: 'application/json', Authorization: `Bearer ${token}` })
    let encodedBody: string | undefined
    if (body !== undefined) {
      try {
        const json: unknown = JSON.stringify(body)
        if (typeof json === 'string') encodedBody = json
      } catch {
        throw new WebflowApiError('validation')
      }
      if (encodedBody === undefined) throw new WebflowApiError('validation')
      headers.set('Content-Type', 'application/json')
    }

    const unconfirmed = method === 'GET' ? 'upstream' : 'unknown_outcome'
    let response: Response
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: encodedBody,
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new WebflowApiError(unconfirmed)
    }
    if (webflowWriteUnconfirmed(method, response.status)) {
      await response.body?.cancel().catch(() => {})
      throw new WebflowApiError('unknown_outcome', response.status)
    }
    if (!response.ok) throw await responseError(response)

    if (schema === null) {
      await response.body?.cancel().catch(() => {})
      return
    }

    const payload: unknown = await response.json().catch(() => undefined)
    const decoded = schema.safeParse(payload)
    if (!decoded.success) throw new WebflowApiError(unconfirmed, response.status)
    return decoded.data
  }

  function request<T>(path: string, method: Method, schema: ZodType<T>, query?: Query, body?: object): Promise<T>
  function request(path: string, method: Method, schema: null, query?: Query, body?: object): Promise<void>
  function request<T>(path: string, method: Method, schema: ZodType<T> | null, query: Query = {}, body?: object): Promise<T | undefined> {
    const url = requestUrl(path, query)
    const send = () => fetchOnce(url, method, schema, body)
    if (method !== 'GET') return send()
    return withRetry(send, {
      maxRetries: 2,
      baseDelayMs: 1_000,
      maxDelayMs: MAX_RETRY_DELAY_MS,
      jitter: false,
      isRetryable: (error) => error instanceof WebflowApiError
        && retryWebflowThrottle(error.kind, error.retryAfterMs)
        && isRetryableHttpError(error),
      computeDelayMs: (_attempt, error, defaultMs) => error instanceof WebflowApiError
        ? error.retryAfterMs ?? defaultMs
        : defaultMs,
    })
  }

  function readList<T>(
    path: string,
    key: string,
    row: ZodType<T>,
    options: WebflowListOptions,
    query: Query = {},
    componentId?: string,
  ): Promise<WebflowList<T>> {
    const schema = z.looseObject({ pagination: paginationSchema, ...(componentId ? { componentId: z.literal(componentId) } : {}) })
    const entriesSchema = z.array(row)
    return readPages(options, async (window) => {
      const page = await request(path, 'GET', schema, { ...query, ...window })
      const entries = entriesSchema.safeParse(page[key])
      if (!entries.success) throw new WebflowApiError('upstream')
      return { entries: entries.data, pagination: page.pagination }
    })
  }

  function readComponent<T>(
    componentId: string, field: 'nodes' | 'properties', row: ZodType<T>,
    { localeId, branchId, ...options }: WebflowPageContentOptions & { branchId?: string },
  ): Promise<WebflowList<T>> {
    const endpoint = field === 'nodes' ? 'dom' : 'properties'
    const path = `${sitePath}/components/${pathId(componentId)}/${endpoint}`
    return readList(path, field, row, options, { localeId, branchId }, componentId)
  }

  const collectionPath = (collectionId: string) => `/collections/${pathId(collectionId)}`
  const itemsPath = (collectionId: string) => `${collectionPath(collectionId)}/items`
  const itemPath = (collectionId: string, itemId: string) => `${itemsPath(collectionId)}/${pathId(itemId)}`

  return {
    getSite: () => request(sitePath, 'GET', siteSchema),
    listPages: (options: WebflowListOptions & { localeId?: string } = {}) =>
      readList(`${sitePath}/pages`, 'pages', pageSchema, options, { localeId: options.localeId }),
    getPage: async (pageId: string, localeId?: string) =>
      request(`/pages/${pathId(pageId)}`, 'GET', pageSchema, { localeId }),
    async getPageContent(pageId: string, { localeId, ...options }: WebflowPageContentOptions = {}): Promise<WebflowPageContent> {
      const path = `/pages/${pathId(pageId)}/dom`
      let snapshot: { branchId: string | null; lastUpdated: string | null; total: number } | undefined
      const { rows: nodes, ...list } = await readPages(options, async (window) => {
        const page = await request(path, 'GET', pageContentSchema, { localeId, ...window })
        if (page.pageId !== pageId) throw new WebflowApiError('upstream')

        const branchId = page.branchId ?? null
        const lastUpdated = page.lastUpdated ?? null
        const total = page.pagination.total
        if (snapshot && (
          lastUpdated === null || lastUpdated !== snapshot.lastUpdated || branchId !== snapshot.branchId || total !== snapshot.total
        )) {
          throw new WebflowApiError('conflict')
        }
        snapshot ??= { branchId, lastUpdated, total }
        return { entries: page.nodes, pagination: page.pagination }
      })
      return { ...list, pageId, branchId: snapshot?.branchId ?? null, lastUpdated: snapshot?.lastUpdated ?? null, nodes }
    },
    getComponentContent: async (componentId: string, options: WebflowPageContentOptions & { branchId?: string } = {}) =>
      readComponent(componentId, 'nodes', pageNodeSchema, options),
    getComponentProperties: async (componentId: string, options: WebflowPageContentOptions & { branchId?: string } = {}) =>
      readComponent(componentId, 'properties', componentOverrideSchema, options),
    updatePageSettings: async (pageId: string, settings: WebflowPageSettings, localeId?: string) =>
      request(`/pages/${pathId(pageId)}`, 'PUT', pageSchema, { localeId }, settings),
    async listCollections(options: WebflowListOptions = {}) {
      // Webflow returns every collection in one response and accepts no paging parameters.
      const { offset, cap } = listBounds(options)
      const { collections } = await request(`${sitePath}/collections`, 'GET', collectionsSchema)
      const end = offset + cap
      const truncated = end < collections.length
      return { rows: collections.slice(offset, end), total: collections.length, truncated, nextOffset: truncated ? end : null }
    },
    getCollection: async (collectionId: string) => request(collectionPath(collectionId), 'GET', collectionSchema),
    createField: async (collectionId: string, field: WebflowCreateField) =>
      request(`${collectionPath(collectionId)}/fields`, 'POST', fieldSchema, {}, field),
    listItems: async (collectionId: string, { offset, cap, ...query }: WebflowListItemsOptions = {}) =>
      readList(itemsPath(collectionId), 'items', itemSchema, { offset, cap }, query),
    listLiveItems: async (collectionId: string, { offset, cap, ...query }: WebflowListItemsOptions = {}) =>
      readList(`${itemsPath(collectionId)}/live`, 'items', itemSchema, { offset, cap }, query),
    getItem: async (collectionId: string, itemId: string, cmsLocaleId?: string) =>
      request(itemPath(collectionId, itemId), 'GET', itemSchema, { cmsLocaleId }),
    createItem: async (collectionId: string, item: WebflowCreateItem) =>
      request(itemsPath(collectionId), 'POST', itemSchema, { skipInvalidFiles: 'false' }, item),
    updateItem: async (collectionId: string, itemId: string, item: WebflowUpdateItem) =>
      request(itemPath(collectionId, itemId), 'PATCH', itemSchema, { skipInvalidFiles: 'false' }, item),
    createDraftItem: (collectionId: string, item: WebflowCreateItem) =>
      request(itemsPath(collectionId), 'POST', draftWriteReceipt, { skipInvalidFiles: 'false' }, { ...item, isDraft: true }),
    updateDraftItem: (collectionId: string, itemId: string, item: WebflowUpdateItem) =>
      request(itemPath(collectionId, itemId), 'PATCH', null, { skipInvalidFiles: 'false' }, { ...item, isDraft: true }),
    async publishItem(collectionId: string, itemId: string, cmsLocaleId?: string) {
      const id = pathId(itemId)
      const body = cmsLocaleId === undefined ? { itemIds: [id] } : { items: [{ id, cmsLocaleIds: [pathId(cmsLocaleId)] }] }
      const receipt = await request(`${itemsPath(collectionId)}/publish`, 'POST', publicationSchema, {}, body)
      return { ...receipt, errors: receipt.errors?.map((error) => redactKnownSecrets(error, [token])) }
    },
    getLiveItem: async (collectionId: string, itemId: string, cmsLocaleId?: string) =>
      request(`${itemPath(collectionId, itemId)}/live`, 'GET', itemSchema, { cmsLocaleId }),
    deleteLiveItem: async (collectionId: string, itemId: string, cmsLocaleId?: string) =>
      request(`${itemPath(collectionId, itemId)}/live`, 'DELETE', null, { cmsLocaleId: cmsLocaleId === undefined ? undefined : pathId(cmsLocaleId) }),
    listAssets: (options: WebflowListOptions & { localeId?: string; folderId?: string } = {}) =>
      readList(`${sitePath}/assets`, 'assets', assetSchema, options, { localeId: options.localeId, folderId: options.folderId }),
    createAssetMetadata: (asset: WebflowCreateAsset) =>
      request(`${sitePath}/assets`, 'POST', assetUploadSchema, {}, asset),
    setAssetAlt: (assetId: string, altText: string) =>
      request(`/assets/${pathId(assetId)}`, 'PATCH', assetSchema, {}, { altText }),
    getAsset: async (assetId: string, localeId?: string) =>
      request(`/assets/${pathId(assetId)}`, 'GET', assetSchema, { localeId }),
  }
}
