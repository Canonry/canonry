// All proof passes must read the same OpenAPI catalog, including local routes.
// Building the Zod document once also avoids rebuilding it per adapter.
import { buildOpenApiDocument } from '../../packages/api-routes/src/openapi.ts'

export const document = buildOpenApiDocument({ includeCanonryLocal: true })
