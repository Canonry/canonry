import {
  notFound,
  operationInProgress,
  providerError,
  unknownOutcome,
  type WebflowCollectionMapping,
  type WebflowConnectionRecord,
  type WebflowFieldToCreate,
  type WebflowOnboardDto,
  type WebflowOnboardOptions,
} from '@canonry/canonry-contracts'
import { WebflowApiError, type WebflowClient, type WebflowCollection, type WebflowCollectionSummary, type WebflowSite } from '@canonry/canonry-integration-webflow'
import { describeWebflowFields, normalizedWebflowName, planWebflowFields, requiredWebflowFields } from './webflow-onboard-fields.js'

const blogNames = new Set(['blog', 'blogs', 'blog-post', 'blog-posts', 'posts', 'post', 'article', 'articles', 'news', 'noticias', 'articulos'])
const designerGuidance = 'Create a blog collection and its template page in Webflow Designer. Include Name, Slug, a Rich Text body, and a Plain Text caller reference.'
const applyQueues = new Map<string, Promise<unknown>>()

type OnboardContext = {
  client: WebflowClient
  projectName: string
  connection: WebflowConnectionRecord
  options: WebflowOnboardOptions
  apply: boolean
  describeLocales: (site: WebflowSite) => WebflowOnboardDto['locales']
  currentConnection: () => WebflowConnectionRecord
  recordVerifiedWrite: () => void
  saveMapping: (mapping: WebflowCollectionMapping) => void
}

function collectionIdentity({ id, displayName, singularName, slug }: WebflowCollectionSummary): NonNullable<WebflowOnboardDto['collection']> {
  return { id, displayName, singularName, slug: slug ?? null }
}

function chooseCollection(
  collections: WebflowCollectionSummary[],
  selector?: string,
  saved?: string | null,
): WebflowCollectionSummary | undefined {
  if (selector !== undefined) {
    const selected = collections.find(row => row.id === selector)
    if (selected) return selected
    const matches = collections.filter(row => row.slug === selector)
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) return undefined
    throw notFound('Webflow collection', 'selected collection')
  }
  const previous = collections.find(row => row.id === saved)
  if (previous) return previous
  const blog = collections.filter(row =>
    [row.slug ?? '', row.displayName, row.singularName].some(name => {
      const normalized = normalizedWebflowName(name)
      return blogNames.has(normalized) || /-(?:posts?|articles?)$/.test(normalized)
    }),
  )
  return blog.length === 1 ? blog[0] : undefined
}

async function readCollection(client: WebflowClient, id: string): Promise<WebflowCollection> {
  const collection = await client.getCollection(id)
  if (collection.id !== id) throw new WebflowApiError('upstream')
  return collection
}

async function lockedApply<T>(siteId: string, operation: () => Promise<T>): Promise<T> {
  const previous = applyQueues.get(siteId)
  const pending = previous ? previous.then(operation, operation) : operation()
  applyQueues.set(siteId, pending)
  try {
    return await pending
  } finally {
    if (applyQueues.get(siteId) === pending) applyQueues.delete(siteId)
  }
}

function buildPlan(
  base: WebflowOnboardDto, source: WebflowCollection, options: WebflowOnboardOptions,
  connection: WebflowConnectionRecord,
): WebflowOnboardDto {
  const fields = describeWebflowFields(source)
  const saved = connection.collectionMapping
  const layout = planWebflowFields(fields, options, saved?.collectionId === source.id ? saved.fields : undefined)
  const structuredData = layout.mappings.find(mapping => mapping.field === 'structuredData')
  const structuredDataBlocked = options.structuredData && !structuredData?.target && structuredData?.status !== 'will_create'
  const blocked = layout.missingRequired.length > 0 || structuredDataBlocked
  return {
    ...base,
    ...layout,
    fields,
    collection: collectionIdentity(source),
    status: blocked ? 'blocked' : 'ready',
    guidance: blocked
      ? 'Add the missing compatible fields in Webflow Designer or use --map to resolve a field choice.'
      : null,
  }
}

async function createAndVerify(
  ctx: OnboardContext, collectionId: string, planned: WebflowFieldToCreate,
): Promise<{ collection: WebflowCollection; receipt: WebflowOnboardDto['createdFields'][number] }> {
  ctx.currentConnection()
  const { slug, field, ...request } = planned
  let receipt
  try {
    receipt = await ctx.client.createField(collectionId, request)
  } catch (error) {
    // A write can have landed when its response was lost. Refresh once and
    // return the original failure. A later apply starts from the current schema.
    await readCollection(ctx.client, collectionId).catch(() => undefined)
    if (error instanceof WebflowApiError && (error.kind === 'unknown_outcome' || error.kind === 'upstream')) {
      throw unknownOutcome('Webflow did not confirm the field write. Preview onboarding again before applying.', { kind: 'unknown_outcome' })
    }
    throw error
  }

  let collection: WebflowCollection
  try {
    collection = await readCollection(ctx.client, collectionId)
  } catch {
    throw unknownOutcome('Webflow returned a field write receipt but the collection could not be verified. Preview onboarding again before applying.', { kind: 'unknown_outcome' })
  }
  const saved = collection.fields.find(item => item.id === receipt.id)
  if (!saved || saved.slug !== slug || saved.type !== request.type || saved.displayName !== request.displayName
    || saved.isRequired !== request.isRequired || collection.fields.filter(item => item.slug === slug).length !== 1) {
    throw providerError('The Webflow field did not match the onboarding plan on read-back. Inspect the collection before applying again.')
  }
  ctx.recordVerifiedWrite()
  return { collection, receipt: { field, id: saved.id, slug, type: saved.type } }
}

async function inspectCollection(ctx: OnboardContext): Promise<WebflowOnboardDto> {
  const [site, { rows, truncated }] = await Promise.all([
    ctx.client.getSite(),
    ctx.client.listCollections({ cap: 10_000 }),
  ])
  if (site.id.toLowerCase() !== ctx.connection.siteId.toLowerCase() || truncated) throw new WebflowApiError('upstream')
  const base: WebflowOnboardDto = {
    projectName: ctx.projectName,
    siteId: ctx.connection.siteId,
    status: 'designer_required',
    collection: null,
    collections: rows.map(collectionIdentity),
    fields: [],
    locales: ctx.describeLocales(site),
    templateBinding: 'unverified',
    mappings: [],
    missingRequired: [...requiredWebflowFields],
    fieldsToCreate: [],
    createdFields: [],
    guidance: designerGuidance,
  }
  const current = ctx.currentConnection()
  if (!rows.length) return base
  const selection = chooseCollection(rows, ctx.options.collection, current.mappedCollection)
  if (!selection) {
    return {
      ...base, status: 'collection_required', missingRequired: [],
      guidance: 'Choose the blog collection by ID or slug with --collection.',
    }
  }
  if (!ctx.apply) {
    const collection = await readCollection(ctx.client, selection.id)
    return buildPlan(base, collection, ctx.options, ctx.currentConnection())
  }

  ctx.currentConnection()
  const source = await readCollection(ctx.client, selection.id)
  let plan = buildPlan(base, source, ctx.options, ctx.currentConnection())
  if (plan.status !== 'ready') return plan

  const createdFields: WebflowOnboardDto['createdFields'] = []
  for (const planned of plan.fieldsToCreate) {
    if (!plan.fieldsToCreate.some(item => item.field === planned.field)) continue
    const { collection, receipt } = await createAndVerify(ctx, selection.id, planned)
    createdFields.push(receipt)
    plan = buildPlan(base, collection, ctx.options, ctx.currentConnection())
    if (plan.status !== 'ready') {
      throw operationInProgress('The Webflow collection schema changed during onboarding. Review the plan before applying again.')
    }
  }
  if (plan.fieldsToCreate.length > 0) {
    throw operationInProgress('The Webflow collection schema changed during onboarding. Review the plan before applying again.')
  }
  const fields = Object.fromEntries(plan.mappings.flatMap(item => item.target ? [[item.field, item.target]] : []))
  ctx.saveMapping({ collectionId: selection.id, fields })
  return {
    ...plan,
    status: 'applied',
    createdFields,
    mappings: plan.mappings.map(item => item.target ? { ...item, status: 'confirmed' } : item),
  }
}

export function onboardWebflowCollection(ctx: OnboardContext): Promise<WebflowOnboardDto> {
  return ctx.apply ? lockedApply(ctx.connection.siteId, () => inspectCollection(ctx)) : inspectCollection(ctx)
}
