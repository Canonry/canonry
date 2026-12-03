import { describe, expect, it } from 'vitest'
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
