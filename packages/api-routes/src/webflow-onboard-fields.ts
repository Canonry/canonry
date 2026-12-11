import {
  validationError,
  type WebflowCollectionField,
  type WebflowFieldIdentity,
  type WebflowFieldToCreate,
  type WebflowMappingField,
  type WebflowOnboardDto,
  type WebflowOnboardOptions,
} from '@canonry/canonry-contracts'
import type { WebflowCollection } from '@canonry/canonry-integration-webflow'

type FieldRule = {
  types: readonly string[]
  names: readonly string[]
}

const rules = {
  title: { types: ['PlainText'], names: ['name'] },
  slug: { types: ['PlainText'], names: ['slug'] },
  body: { types: ['RichText'], names: ['body', 'post-body', 'post-content', 'article-body', 'article-content', 'content'] },
  summary: { types: ['PlainText'], names: ['summary', 'post-summary', 'excerpt', 'intro', 'teaser'] },
  coverImage: { types: ['Image'], names: ['cover-image', 'main-image', 'hero-image', 'featured-image', 'post-image'] },
  author: { types: ['Reference'], names: ['author', 'post-author', 'byline'] },
  publishedDate: { types: ['DateTime'], names: ['published-date', 'publication-date', 'date-published', 'publish-date', 'published-at'] },
  structuredData: { types: ['PlainText'], names: ['canonry-structured-data', 'structured-data', 'json-ld', 'schema-markup'] },
  reference: { types: ['PlainText'], names: ['canonry-reference'] },
  seoTitle: { types: ['PlainText'], names: ['seo-title', 'meta-title', 'search-title', 'title-tag'] },
  seoDescription: { types: ['PlainText'], names: ['seo-description', 'meta-description', 'search-description'] },
  socialImage: { types: ['Image'], names: ['social-image', 'open-graph-image', 'og-image', 'sharing-image'] },
  imageAlt: { types: ['PlainText'], names: ['image-alt', 'image-alt-text', 'cover-image-alt', 'alt-text'] },
  canonicalUrl: { types: ['Link', 'PlainText'], names: ['canonical', 'canonical-url', 'canonical-link'] },
  category: { types: ['Reference', 'Option', 'PlainText'], names: ['category', 'post-category', 'topic'] },
  tags: { types: ['MultiReference'], names: ['tags', 'post-tags', 'topic-tags'] },
  modifiedDate: { types: ['DateTime'], names: ['modified-date', 'last-modified', 'last-updated', 'updated-date', 'updated-at'] },
} satisfies Record<WebflowMappingField, FieldRule>

const creatableFields: readonly WebflowFieldToCreate[] = [
  { field: 'reference', slug: 'canonry-reference', displayName: 'Canonry Reference', type: 'PlainText', isRequired: false },
  { field: 'structuredData', slug: 'canonry-structured-data', displayName: 'Canonry Structured Data', type: 'PlainText', isRequired: false },
]

const publishFields = new Set<WebflowMappingField>([
  'title', 'slug', 'body', 'summary', 'coverImage', 'author', 'publishedDate', 'structuredData', 'reference',
])

export const requiredWebflowFields: readonly WebflowMappingField[] = ['title', 'slug', 'body', 'reference']

export function normalizedWebflowName(value: string): string {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

function fieldIdentity({ id, slug, type }: WebflowCollectionField): WebflowFieldIdentity | null {
  return slug ? { id, slug, type } : null
}

function isCompatible(
  field: WebflowMappingField, rule: FieldRule, target: WebflowFieldIdentity & Pick<WebflowCollectionField, 'editable'>,
): boolean {
  if (!rule.types.includes(target.type)) return false
  if (field === 'title' || field === 'slug') return target.slug === rule.names[0]
  return target.editable !== false
}

export function describeWebflowFields(collection: WebflowCollection): WebflowCollectionField[] {
  return collection.fields.map(field => {
    const reference = field.type === 'Reference' || field.type === 'MultiReference'
      ? field.metadata?.collectionId
      : null
    return {
      id: field.id,
      slug: field.slug ?? null,
      type: field.type,
      displayName: field.displayName,
      helpText: field.helpText ?? null,
      required: field.isRequired,
      editable: field.isEditable ?? null,
      referenceCollectionId: typeof reference === 'string' ? reference : null,
      metadata: field.metadata ?? null,
      validations: field.validations ?? null,
    }
  })
}

type Mapping = WebflowOnboardDto['mappings'][number]

export function planWebflowFields(
  fields: WebflowCollectionField[],
  options: WebflowOnboardOptions,
  saved?: Partial<Record<WebflowMappingField, WebflowFieldIdentity>>,
): Pick<WebflowOnboardDto, 'mappings' | 'missingRequired' | 'fieldsToCreate'> {
  const overrides = new Map((options.map ?? []).map(({ field, slug }) => [field, slug]))
  if (overrides.size !== (options.map?.length ?? 0)) {
    throw validationError('Each Canonry field accepts one explicit Webflow field mapping.')
  }
  const mappings: Mapping[] = []
  const fieldsToCreate: WebflowFieldToCreate[] = []
  const used = new Map<string, WebflowMappingField>()
  const available = fields.flatMap(field => {
    const identity = fieldIdentity(field)
    return identity ? [{ ...identity, editable: field.editable, name: normalizedWebflowName(field.displayName) }] : []
  })
  for (const [field, rule] of Object.entries(rules) as Array<[WebflowMappingField, FieldRule]>) {
    const override = overrides.get(field)
    const previous = saved?.[field]
    let status: Mapping['status'] = 'absent'
    let target: WebflowFieldIdentity | null = null
    let candidates: WebflowFieldIdentity[] = []

    if (override !== undefined) {
      const matches = available.filter(item => item.slug === override)
      if (matches.length !== 1) throw validationError('The explicit Webflow field slug must identify one field in this collection.', { field })
      const match = matches[0]!
      if (!isCompatible(field, rule, match)) {
        throw validationError('The explicit Webflow field is incompatible with this mapping.', { field, expectedTypes: rule.types })
      }
      target = match
      status = 'explicit'
    } else if (previous && available.some(item =>
      item.id === previous.id && item.slug === previous.slug && item.type === previous.type && isCompatible(field, rule, item),
    )) {
      target = previous
      status = 'confirmed'
    } else {
      const compatible = available.filter(item => isCompatible(field, rule, item))
      const named = compatible.filter(item => rule.names.includes(item.slug) || rule.names.includes(item.name))
      const matches = named.length || field !== 'body' ? named : compatible
      if (matches.length === 1) {
        target = matches[0]!
        status = 'inferred'
      } else if (matches.length > 1) {
        candidates = matches
        status = 'ambiguous'
      } else {
        const creation = creatableFields.find(item => item.field === field)
        const requested = field !== 'structuredData' || options.structuredData
        if (creation && requested && !fields.some(item => item.slug === creation.slug || normalizedWebflowName(item.displayName) === creation.slug)) {
          fieldsToCreate.push(creation)
          status = 'will_create'
        }
      }
    }
    if (target && publishFields.has(field)) {
      const conflict = used.get(target.id)
      if (conflict) {
        if (status === 'explicit' || overrides.has(conflict)) {
          throw validationError('Each publishing field needs a separate Webflow field.', { field, conflictingField: conflict })
        }
        candidates = [target]
        status = 'ambiguous'
        target = null
      } else {
        used.set(target.id, field)
      }
    }
    mappings.push({
      field, status,
      target: target && { id: target.id, slug: target.slug, type: target.type },
      candidates: candidates.map(({ id, slug, type }) => ({ id, slug, type })),
    })
  }
  const missingRequired = requiredWebflowFields.filter(field => {
    const mapping = mappings.find(item => item.field === field)
    return !mapping?.target && mapping?.status !== 'will_create'
  })
  return { mappings, missingRequired, fieldsToCreate }
}
