import { describe, expect, it } from 'vitest'
import { BATCH_ITEM_SENT_DESCRIPTION } from '@canonry/canonry-contracts'
import { buildOpenApiDocument } from '../src/openapi.js'

type JsonSchema = {
  $ref?: string
  type?: string
  enum?: string[]
  required?: string[]
  properties?: Record<string, JsonSchema>
  items?: JsonSchema
}

const doc = buildOpenApiDocument() as unknown as {
  paths: Record<string, Record<string, { description?: string; responses: Record<string, { content?: Record<string, { schema: JsonSchema }> }> }>>
  components: { schemas: Record<string, JsonSchema> }
}

function resolve(schema: JsonSchema): JsonSchema {
  if (!schema.$ref) return schema
  const name = schema.$ref.split('/').pop()!
  return doc.components.schemas[name]!
}

/**
 * The four batch routes answer 200 with a result per item. Each failed item
 * now carries `code`, so a caller (the CLI, an agent) can tell a fix from a
 * retry per item. The field is additive: optional on every item.
 */
describe('OpenAPI: per-item failure code on the batch routes', () => {
  it.each([
    ['/api/v1/projects/{name}/google/indexing/request', 'IndexingRequestResponseDto'],
    ['/api/v1/projects/{name}/google/gsc/sitemaps/submit', 'GscSubmitSitemapsResponseDto'],
    ['/api/v1/projects/{name}/bing/request-indexing', 'BingIndexingRequestResponseDto'],
    ['/api/v1/projects/{name}/wordpress/schema/deploy', 'WordpressSchemaDeployResultDto'],
  ])('POST %s returns %s whose result items carry an optional code', (route, component) => {
    const operation = doc.paths[route]!.post!
    const response = operation.responses['200']!.content!['application/json']!.schema
    expect(response.$ref).toBe(`#/components/schemas/${component}`)

    const item = resolve(resolve(response).properties!.results!.items!)
    expect(item.properties!.code!.enum).toEqual(['VALIDATION_ERROR', 'NOT_FOUND', 'FORBIDDEN', 'PROVIDER_ERROR'])
    expect(item.required ?? []).not.toContain('code')
    expect(operation.description).toContain('PROVIDER_ERROR')
  })
})

/**
 * The two batches that spend a provider allowance per URL also say whether
 * each URL was sent. `false` means the provider never took it, so a caller can
 * ask for it again without submitting it twice. Sitemap submission and schema
 * deploy spend no per-URL allowance and repeat safely, so they carry no such
 * field.
 */
describe('OpenAPI: per-item sent on the URL-submission routes', () => {
  function resultItem(route: string): JsonSchema {
    const response = doc.paths[route]!.post!.responses['200']!.content!['application/json']!.schema
    return resolve(resolve(response).properties!.results!.items!)
  }

  it.each([
    ['/api/v1/projects/{name}/google/indexing/request'],
    ['/api/v1/projects/{name}/bing/request-indexing'],
  ])('POST %s result items carry a required boolean sent with the shared description', (route) => {
    const item = resultItem(route) as JsonSchema & { properties: Record<string, JsonSchema & { description?: string }> }
    expect(item.properties.sent!.type).toBe('boolean')
    expect(item.required).toContain('sent')
    expect(item.properties.sent!.description).toBe(BATCH_ITEM_SENT_DESCRIPTION)
    expect(doc.paths[route]!.post!.description).toContain('Every item carries `sent`: false')
  })

  it.each([
    ['/api/v1/projects/{name}/google/gsc/sitemaps/submit'],
    ['/api/v1/projects/{name}/wordpress/schema/deploy'],
  ])('POST %s result items have no sent field', (route) => {
    expect(resultItem(route).properties!.sent).toBeUndefined()
  })
})
