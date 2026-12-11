import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { and, eq, isNull, or } from 'drizzle-orm'
import { escapeUTF8 } from 'entities'
import {
  encodeWebflowStructuredData, conflict, webflowCmsImageValueSchema, webflowAltState, hasPrivateWebflowUrlFields, notFound, providerError, redactKnownSecrets, shellQuote, unknownOutcome, validationError,
  type WebflowCollectionMapping, type WebflowConnectionRecord, type WebflowCreateDraft, type WebflowDraftPreview,
  type WebflowCmsImageValue, type WebflowDraftPreviewQuery, type WebflowDraftReceipt, type WebflowMappingField, type WebflowUpdateDraft,
} from '@canonry/canonry-contracts'
import { webflowDraftCreateAttempts, type DatabaseClient } from '@canonry/canonry-db'
import { WebflowApiError, type WebflowAsset, type WebflowClient, type WebflowItem } from '@canonry/canonry-integration-webflow'
import { convertWebflowDraftBody, equivalentWebflowRichText, projectDraftRichText } from './webflow-draft-rich-text.js'
import { webflowContext } from './webflow-evidence.js'
import { matchesWebflowCmsImageCopy, webflowCmsImageUrl, webflowHostedAssetUrl } from './webflow-asset-upload.js'

type Scope = Awaited<ReturnType<typeof getWebflowDraftScope>>
type Change = Pick<WebflowUpdateDraft, 'title' | 'slug' | 'body' | 'summary' | 'publishedDate' | 'fields' | 'structuredData' | 'images'>
type FieldValue = NonNullable<WebflowCreateDraft['fields']>[number]['value']
type WriteField = {
  label: string; slug: string; type: string; value: FieldValue | WebflowCmsImageValue
  asset?: { id: string; libraryAlt: string | null; coverWebp: boolean }
}
type WriteContext = {
  db: DatabaseClient
  client: WebflowClient
  connection: WebflowConnectionRecord
  projectName: string
  assertCurrent: () => void
  reportAcknowledgedWrite: (itemId: string, operation: 'create' | 'update') => void
  reportWrite: (itemId: string, operation: 'created' | 'updated' | 'published' | 'unpublished') => void
}
const locks = new Map<string, Promise<void>>()

export async function withWebflowDraftLock<T>(destination: string, action: () => Promise<T>): Promise<T> {
  const ahead = locks.get(destination)
  let unlock!: () => void
  const release = new Promise<void>(resolve => { unlock = resolve })
  locks.set(destination, release)
  await ahead
  try {
    return await action()
  } finally {
    if (locks.get(destination) === release) locks.delete(destination)
    unlock()
  }
}

export async function getWebflowDraftScope(client: WebflowClient, connection: WebflowConnectionRecord, localeId?: string) {
  const mapping = connection.collectionMapping
  if (!mapping || connection.mappedCollection !== mapping.collectionId) {
    throw validationError('Apply Webflow onboarding for this project before working with mapped drafts.')
  }
  const site = await client.getSite()
  if (site.id.toLowerCase() !== connection.siteId.toLowerCase()) throw new WebflowApiError('upstream')
  const { cmsLocaleId, secondaryLocaleId } = webflowContext(site, localeId)
  if (secondaryLocaleId && !cmsLocaleId) throw validationError('The selected locale has no Webflow CMS binding.')
  const catalog = await client.listCollections()
  if (!catalog.rows.some(row => row.id === mapping.collectionId)) throw notFound('Mapped Webflow collection', mapping.collectionId)
  const collection = await client.getCollection(mapping.collectionId)
  if (collection.id !== mapping.collectionId) throw new WebflowApiError('upstream')
  return {
    client, site, mapping, collection, cmsLocaleId, secrets: [connection.token, encodeURIComponent(connection.token)],
    requestLocale: secondaryLocaleId ? cmsLocaleId ?? undefined : undefined,
    destination: JSON.stringify([connection.siteId.toLowerCase(), mapping.collectionId, cmsLocaleId]),
  }
}

function mappedField(scope: Scope, key: WebflowMappingField) {
  const saved = scope.mapping.fields[key]
  const current = saved && scope.collection.fields.find(field => field.id === saved.id && field.slug === saved.slug && field.type === saved.type)
  if (!current || !current.slug || current.isEditable === false && key !== 'title' && key !== 'slug') {
    throw validationError('A required Webflow field mapping is missing or has changed. Review onboarding before editing drafts.', { field: key })
  }
  return { id: current.id, slug: current.slug, type: current.type }
}

function customValue(type: string, value: FieldValue): FieldValue {
  if (['Image', 'MultiImage', 'File'].includes(type)) throw validationError('Asset fields require an asset-specific operation.')
  if (value === null) return value
  if (type === 'Number') {
    const number = typeof value === 'string' && value.trim() ? Number(value) : value
    if (typeof number === 'number' && Number.isFinite(number)) return number
  } else if (type === 'Switch') {
    if (value === true || value === 'true') return true
    if (value === false || value === 'false') return false
  } else if (type === 'MultiReference') {
    if (Array.isArray(value) && value.every(x => /^[\w-]+$/.test(x))) return value
    if (typeof value === 'string' && /^[\w-]+(?:,[\w-]+)*$/.test(value)) return value.split(',')
  } else if (typeof value === 'string' && ['PlainText', 'Option', 'Reference', 'Color', 'DateTime', 'Email', 'Link', 'Phone', 'VideoLink'].includes(type)) {
    if (type === 'DateTime' && Number.isNaN(Date.parse(value))) throw validationError('A Webflow date field requires a valid date.')
    return value
  } else if (typeof value === 'string' && type === 'RichText') {
    return convertWebflowDraftBody({ format: 'html', content: value })
  }
  throw validationError('The custom value does not match a supported Webflow field type.', { type })
}

async function fieldsToWrite(scope: Scope, input: Change, reference?: string): Promise<WriteField[]> {
  const entries = new Map<string, WriteField>()
  const schemaField = scope.mapping.fields.structuredData
  const add = (label: string, target: { id: string; slug: string; type: string }, value: WriteField['value'], encodedSchema = false) => {
    if (!encodedSchema && schemaField && (target.id === schemaField.id || target.slug === schemaField.slug)) {
      throw validationError('Use structuredData for the mapped JSON-LD field.')
    }
    if (entries.has(target.slug)) throw validationError('Supply each Webflow field once.', { field: label })
    const entry: WriteField = { label, ...target, value }
    entries.set(target.slug, entry)
    return entry
  }
  const mappedValues = [
    ['title', input.title], ['slug', input.slug], ['reference', reference],
    ['body', input.body === undefined ? undefined : convertWebflowDraftBody(input.body)],
    ['summary', input.summary], ['publishedDate', input.publishedDate],
  ] as const
  const referenceSlug = mappedField(scope, 'reference').slug
  for (const [key, value] of mappedValues) {
    if (value === undefined) continue
    const target = mappedField(scope, key)
    add(key, target, customValue(target.type, value))
  }
  if (input.structuredData !== undefined) {
    const target = mappedField(scope, 'structuredData')
    const field = scope.collection.fields.find(f => f.slug === target.slug)
    const maximum = field?.validations?.maxLength
    if (target.type !== 'PlainText') throw validationError('Use a plain text field for JSON-LD.')
    add('structuredData', target, encodeWebflowStructuredData(input.structuredData, typeof maximum === 'number' ? maximum : undefined), true)
  }
  for (const entry of input.fields ?? []) {
    const field = scope.collection.fields.find(field => field.slug === entry.slug)
    if (!field || field.isEditable === false || ['name', 'slug', referenceSlug, '__proto__', 'constructor', 'prototype'].includes(entry.slug)) {
      throw validationError('Use an editable custom field slug. Use the dedicated options for title and slug. The reference is immutable.', { field: entry.slug })
    }
    add(entry.slug, { id: field.id, slug: entry.slug, type: field.type }, customValue(field.type, entry.value))
  }
  const assets = new Map<string, WebflowAsset>()
  for (const image of input.images ?? []) {
    const field = scope.collection.fields.find(field => field.slug === image.slug)
    if (!field || field.isEditable === false || field.type !== 'Image' || entries.has(image.slug)
      || ['__proto__', 'constructor', 'prototype'].includes(image.slug)) {
      throw validationError('Use each editable Webflow Image field once.', { field: image.slug })
    }
    let asset = assets.get(image.assetId)
    if (!asset) {
      asset = await scope.client.getAsset(image.assetId)
      assets.set(image.assetId, asset)
    }
    const url = webflowHostedAssetUrl(asset.hostedUrl, scope.site.id)
    if (asset.id !== image.assetId || asset.siteId !== scope.site.id || !url || !/^image\/(?:png|jpeg|webp)$/u.test(asset.contentType ?? '')
      || redactKnownSecrets(url.href, scope.secrets) !== url.href) {
      throw validationError('Choose a JPEG, PNG or WebP asset from the connected Webflow site.', { field: image.slug })
    }
    const libraryAlt = asset.altText ?? null
    const alt = image.alt ?? libraryAlt ?? undefined
    if (alt !== undefined && redactKnownSecrets(alt, scope.secrets) !== alt) {
      throw validationError('Image alt text must not contain the site credential.', { field: image.slug })
    }
    const entry = add(image.slug, { id: field.id, slug: image.slug, type: field.type },
      { fileId: asset.id, url: url.href, ...(alt !== undefined ? { alt } : {}) })
    entry.asset = { id: asset.id, libraryAlt, coverWebp: scope.mapping.fields.coverImage?.slug === image.slug && asset.contentType === 'image/webp' }
  }
  return [...entries.values()]
}

function referenceFor(scope: Scope, item: WebflowItem): string | null {
  const value = item.fieldData[mappedField(scope, 'reference').slug]
  return typeof value === 'string' ? value : null
}

function validLocale(scope: Scope, item: WebflowItem) {
  const actual = item.cmsLocaleId ?? null
  return actual === scope.cmsLocaleId || (scope.requestLocale === undefined && (actual === null || scope.cmsLocaleId === null))
}

export async function readStagedWebflowItem(scope: Scope, id: string) {
  const item = await scope.client.getItem(scope.collection.id, id, scope.requestLocale)
  if (item.id !== id || !validLocale(scope, item)) throw new WebflowApiError('upstream')
  return item
}

function knownProviderRefusal(error: unknown) {
  return error instanceof WebflowApiError && error.kind !== 'unknown_outcome'
    && error.status !== undefined && [400, 401, 403, 404, 409, 413, 422, 429].includes(error.status)
}

function hashIdentity(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

function createRecovery(context: WriteContext, desired: WebflowCreateDraft) {
  const command = `canonry webflow items ${shellQuote(context.projectName)} --reference ${shellQuote(desired.reference)}`
    + ' --collection ' + shellQuote(context.connection.mappedCollection ?? '')
    + (desired.localeId ? ' --locale ' + shellQuote(desired.localeId) : '')
  return unknownOutcome('Webflow draft creation could not be confirmed. Look up its reference before retrying.', { command })
}

function equalValue(scope: Scope, field: WriteField, actual: unknown): boolean {
  if (field.asset) {
    const expected = webflowCmsImageValueSchema.parse(field.value)
    const observed = webflowCmsImageValueSchema.safeParse(actual)
    return observed.success && (!observed.data.url
      || redactKnownSecrets(observed.data.url, scope.secrets) === observed.data.url)
      && matchesWebflowCmsImageCopy(observed.data, expected)
      && (observed.data.alt ?? null) === (expected.alt ?? null)
  }
  if (field.type === 'RichText' && typeof field.value === 'string') return equivalentWebflowRichText(field.value, actual)
  if (field.type === 'DateTime' && typeof field.value === 'string' && typeof actual === 'string') {
    return Date.parse(field.value) === Date.parse(actual)
  }
  return isDeepStrictEqual(field.value, actual)
}

function imagePlacements(scope: Scope, item: WebflowItem) {
  return scope.collection.fields.flatMap(field => {
    if (field.type !== 'Image' || !field.slug) return []
    const value = webflowCmsImageValueSchema.safeParse(item.fieldData[field.slug])
    if (!value.success || redactKnownSecrets(value.data.fileId, scope.secrets) !== value.data.fileId) return []
    const alt = value.data.alt == null ? null : redactKnownSecrets(value.data.alt, scope.secrets)
    const candidate = webflowCmsImageUrl(value.data.url) ?? webflowHostedAssetUrl(value.data.url, scope.site.id)
    const url = candidate && redactKnownSecrets(candidate.href, scope.secrets) === candidate.href ? candidate.href : null
    return [{ locator: 'fieldData/' + field.slug, assetId: null, fileId: value.data.fileId, url, alt, altState: webflowAltState(alt) }]
  })
}

function receipt(scope: Scope, item: WebflowItem, adopted: boolean, fields: WriteField[] = []): WebflowDraftReceipt {
  const applied: string[] = []
  const mismatched: string[] = []
  for (const field of fields) {
    const target = equalValue(scope, field, item.fieldData[field.slug]) ? applied : mismatched
    target.push(field.label)
  }
  if (!adopted && item.isDraft !== true) mismatched.push('isDraft')
  const placements = imagePlacements(scope, item)
  const imageEvidence = placements.map(placement => {
    const asset = fields.find(field => 'fieldData/' + field.slug === placement.locator)?.asset
    return asset ? { ...placement, assetId: asset.id, libraryAlt: asset.libraryAlt, libraryAltState: webflowAltState(asset.libraryAlt) } : placement
  })
  const warnings = fields.filter(field => field.asset?.coverWebp)
    .map(field => ({ code: 'webp-cover-image' as const, locator: 'fieldData/' + field.slug }))
  const output = {
    ...(imageEvidence.length ? { imagePlacements: imageEvidence } : {}),
    ...(warnings.length ? { warnings } : {}),
    itemId: item.id, collectionId: scope.collection.id, cmsLocaleId: item.cmsLocaleId ?? scope.cmsLocaleId,
    lastUpdated: item.lastUpdated, reference: referenceFor(scope, item), adopted, live: false as const,
    applied, mismatched,
  }
  if (mismatched.length) throw providerError('Webflow accepted the write, but its staged read-back disagrees.', {
    itemId: output.itemId, cmsLocaleId: output.cmsLocaleId, lastUpdated: output.lastUpdated, applied, mismatched,
  })
  return output
}

export async function createWebflowDraft(context: WriteContext, input: WebflowCreateDraft): Promise<WebflowDraftReceipt> {
  if (input.structuredData !== undefined) encodeWebflowStructuredData(input.structuredData)
  const scope = await getWebflowDraftScope(context.client, context.connection, input.localeId)
  return withWebflowDraftLock(scope.destination, async () => {
    const { rows, truncated } = await scope.client.listItems(scope.collection.id, { cmsLocaleId: scope.requestLocale })
    if (truncated || rows.some(row => !validLocale(scope, row))) {
      throw conflict('Canonry could not search the full staged collection in this locale. No item was created.')
    }
    const matches = rows.filter(row => referenceFor(scope, row) === input.reference)
    if (matches.length > 1) throw conflict('More than one staged item already uses this reference.')
    const attempts = webflowDraftCreateAttempts
    const identity = { destination: scope.destination, referenceHash: hashIdentity(input.reference), slugHash: hashIdentity(input.slug) }
    const lookup = and(eq(attempts.destination, identity.destination), eq(attempts.referenceHash, identity.referenceHash))
    const existing = context.db.select().from(webflowDraftCreateAttempts).where(lookup).get()
    context.assertCurrent()
    if (matches.length === 1) {
      const adopted = await readStagedWebflowItem(scope, matches[0]!.id)
      context.assertCurrent()
      if (referenceFor(scope, adopted) !== input.reference || existing?.itemId && existing.itemId !== adopted.id) {
        throw conflict('The staged item’s reference or identity changed during lookup.')
      }
      const saved = context.db.insert(attempts).values({ ...identity, itemId: adopted.id }).onConflictDoUpdate({
        target: [attempts.destination, attempts.referenceHash],
        set: { itemId: adopted.id },
        setWhere: or(isNull(attempts.itemId), eq(attempts.itemId, adopted.id)),
      }).run()
      if (!saved.changes) throw conflict('The staged item’s identity changed during lookup.')
      return receipt(scope, adopted, true)
    }
    if (rows.some(row => row.fieldData.slug === input.slug)) throw conflict('The slug already belongs to a staged item with another reference.')
    if (existing) throw createRecovery(context, input)
    const fields = await fieldsToWrite(scope, input, input.reference)
    context.assertCurrent()
    const fieldData = Object.fromEntries(fields.map(row => [row.slug, row.value]))
    if (typeof fieldData.name !== 'string' || typeof fieldData.slug !== 'string') {
      throw validationError('Map the title and slug to Webflow’s built-in name and slug fields before creating drafts.')
    }
    const missing = scope.collection.fields.filter(field => field.isRequired && field.slug && fieldData[field.slug] == null)
    if (missing.length) throw validationError('Supply the required collection fields before creating a draft.', { fields: missing.map(field => field.slug) })
    context.assertCurrent()
    const claimed = context.db.insert(attempts).values(identity).onConflictDoNothing().run()
    if (!claimed.changes) throw createRecovery(context, input)
    let itemId: string
    try {
      const created = await scope.client.createDraftItem(scope.collection.id, {
        cmsLocaleId: scope.requestLocale, fieldData: { ...fieldData, name: fieldData.name, slug: fieldData.slug },
      })
      itemId = created.id
    } catch (error) {
      if (!knownProviderRefusal(error)) throw createRecovery(context, input)
      context.db.delete(webflowDraftCreateAttempts).where(lookup).run()
      throw error
    }
    // Keep the reference fenced even when the verification read fails.
    context.db.update(webflowDraftCreateAttempts).set({ itemId }).where(lookup).run()
    context.reportAcknowledgedWrite(itemId, 'create')
    const read = await readStagedWebflowItem(scope, itemId).catch(() => { throw createRecovery(context, input) })
    context.assertCurrent()
    const result = receipt(scope, read, false, fields)
    context.reportWrite(itemId, 'created')
    return result
  })
}

export async function updateWebflowDraft(context: WriteContext, id: string, input: WebflowUpdateDraft): Promise<WebflowDraftReceipt> {
  if (input.structuredData !== undefined) encodeWebflowStructuredData(input.structuredData)
  const scope = await getWebflowDraftScope(context.client, context.connection, input.localeId)
  return withWebflowDraftLock(scope.destination, async () => {
    const fields = await fieldsToWrite(scope, input)
    const prior = await readStagedWebflowItem(scope, id)
    context.assertCurrent()
    if (prior.isArchived || prior.lastUpdated !== input.expectedUpdated) throw conflict('The Webflow staged revision changed or is archived. Preview it again.', {
      expectedUpdated: input.expectedUpdated, actualUpdated: prior.lastUpdated,
    })
    const recovery = () => unknownOutcome('Webflow did not confirm the staged update. Read or preview the item before retrying.', { itemId: id })
    try {
      await scope.client.updateDraftItem(scope.collection.id, id, {
        cmsLocaleId: prior.cmsLocaleId ?? scope.requestLocale,
        fieldData: Object.fromEntries(fields.map(row => [row.slug, row.value])),
      })
    } catch (error) {
      if (!knownProviderRefusal(error)) throw recovery()
      throw error
    }
    context.reportAcknowledgedWrite(id, 'update')
    const read = await readStagedWebflowItem(scope, id).catch(() => { throw recovery() })
    context.assertCurrent()
    const result = receipt(scope, read, false, fields)
    context.reportWrite(id, 'updated')
    return result
  })
}

function stagedText(item: WebflowItem, fields: WebflowCollectionMapping['fields'], keys: WebflowMappingField[]) {
  for (const key of keys) {
    const field = fields[key]?.slug
    const value = field ? item.fieldData[field] : undefined
    if (field && typeof value === 'string' && value.trim()) return { field, value }
  }
  return null
}

function schemaReferences(value: string | undefined, token: string): string[] {
  if (!value) return []
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch { return [] }
  const references = new Set<string>()
  const visit = (entry: unknown, depth: number, key = ''): void => {
    if (depth > 12 || references.size >= 64) return
    if (Array.isArray(entry)) for (const item of entry.slice(0, 100)) visit(item, depth + 1, key)
    else if (entry && typeof entry === 'object') {
      for (const [field, nested] of Object.entries(entry).slice(0, 100)) visit(nested, depth + 1, field)
    } else if (typeof entry === 'string' && ['@id', '@context', 'url', 'sameAs', '$ref'].includes(key)) {
      const url = URL.parse(entry)
      if (url && ['http:', 'https:'].includes(url.protocol) && !hasPrivateWebflowUrlFields(url)
        && redactKnownSecrets(entry, [token, encodeURIComponent(token)]) === entry) references.add(entry)
    }
  }
  visit(parsed, 0)
  return [...references].sort()
}

export async function previewWebflowDraft(context: Pick<WriteContext, 'client' | 'connection'>, id: string,
  query: WebflowDraftPreviewQuery): Promise<WebflowDraftPreview> {
  const scope = await getWebflowDraftScope(context.client, context.connection, query.localeId)
  const staged = await readStagedWebflowItem(scope, id)
  let live: WebflowItem | null = null
  let comparison: WebflowDraftPreview['comparison'] = 'compared'
  try {
    live = await scope.client.getLiveItem(scope.collection.id, id, scope.requestLocale)
    if (live.id !== id || !validLocale(scope, live)) throw new WebflowApiError('upstream')
  } catch (error) {
    if (error instanceof WebflowApiError && (error.kind === 'not_found' || error.kind === 'conflict') && staged.lastPublished === null) {
      comparison = 'no_live_item'
    } else {
      comparison = 'unavailable'
    }
    live = null
  }
  const fields = scope.mapping.fields
  const token = context.connection.token
  const safe = (value: string) => redactKnownSecrets(value, [token, encodeURIComponent(token)])
  const title = stagedText(staged, fields, ['seoTitle', 'title'])
  const description = stagedText(staged, fields, ['seoDescription', 'summary'])
  const body = stagedText(staged, fields, ['body'])
  const { rendered, ...richText } = projectDraftRichText(body?.value ?? '', token)
  const changedFields = live ? [...new Set([...Object.keys(staged.fieldData), ...Object.keys(live.fieldData)])]
    .filter(key => !isDeepStrictEqual(staged.fieldData[key], live.fieldData[key])).sort().map(safe) : null
  const html = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
    + '<title>Private Webflow draft preview</title></head><body style="max-width:48rem;margin:3rem auto;padding:0 1rem;font:1rem/1.6 system-ui">'
    + '<header><h1>' + escapeUTF8(safe(staged.fieldData.name)) + '</h1><p>Staged revision <time>'
    + escapeUTF8(staged.lastUpdated) + '</time></p></header><main>' + rendered + '</main></body></html>'
  return {
    itemId: staged.id, collectionId: scope.collection.id, cmsLocaleId: staged.cmsLocaleId ?? scope.cmsLocaleId,
    lastUpdated: staged.lastUpdated, liveLastUpdated: live?.lastUpdated ?? null, comparison, changedFields,
    title: title ? { field: safe(title.field), value: safe(title.value) } : null,
    description: description ? { field: safe(description.field), value: safe(description.value) } : null,
    ...richText,
    imagePlacements: [...imagePlacements(scope, staged), ...richText.images.map((image, index) => ({
      locator: 'fieldData/' + (body?.field ?? 'body') + '/images/' + index,
      assetId: null, fileId: null, url: image.url, alt: image.alt, altState: webflowAltState(image.alt),
    }))],
    schemaReferences: schemaReferences(stagedText(staged, fields, ['structuredData'])?.value, token), html,
  }
}
