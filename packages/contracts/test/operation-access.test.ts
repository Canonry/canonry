import { describe, expect, it } from 'vitest'
import {
  READ_SEMANTIC_OPERATIONS,
  operationAccess,
  readOnlyKeyMaySend,
} from '../src/operation-access.js'

describe('operation access classification', () => {
  it('classifies provider reads, stored reads, semantic previews, and writes', () => {
    expect(operationAccess('get', '/api/v1/projects/{name}/google/properties')).toBe('live')
    expect(operationAccess('get', '/api/v1/projects/{name}/competitors')).toBe('stored')
    expect(operationAccess('post', '/api/v1/projects/{name}/measurement-plan/compile-preview')).toBe('stored')
    expect(operationAccess('post', '/api/v1/projects/{name}/measurement-plan/draft/actions/preview-route-markets')).toBe('stored')
    expect(operationAccess('post', '/api/v1/projects/{name}/measurement-discovery')).toBe('live')
    expect(operationAccess('post', '/api/v1/projects/{name}/competitor-changes/preview')).toBe('stored')
    expect(operationAccess('post', '/api/v1/projects/{name}/queries/replace-preview')).toBe('stored')
    expect(operationAccess('delete', '/api/v1/projects/{name}/agent/transcript')).toBe('write')
  })

  it('lets a read-only key send reads and the previews the server opens to it, nothing else', () => {
    expect(readOnlyKeyMaySend('GET /api/v1/projects/{name}/competitors')).toBe(true)
    expect(readOnlyKeyMaySend('HEAD /api/v1/projects/{name}/competitors')).toBe(true)
    expect(readOnlyKeyMaySend('POST /api/v1/projects/{name}/schedule/preview')).toBe(true)
    expect(readOnlyKeyMaySend('POST /api/v1/projects/{name}/seo/refresh-intents')).toBe(true)
    // Stored previews that keep write-scope authorization: stored, but a POST the gate refuses.
    expect(operationAccess('POST', '/api/v1/projects/{name}/queries/replace-preview')).toBe('stored')
    expect(readOnlyKeyMaySend('POST /api/v1/projects/{name}/queries/replace-preview')).toBe(false)
    expect(readOnlyKeyMaySend('POST /api/v1/projects/{name}/query-tracking/preview')).toBe(false)
    expect(readOnlyKeyMaySend('POST /api/v1/apply/preview')).toBe(false)
    expect(readOnlyKeyMaySend('PUT /api/v1/projects/{name}')).toBe(false)
    expect(readOnlyKeyMaySend('PATCH /api/v1/projects/{name}')).toBe(false)
    expect(readOnlyKeyMaySend('DELETE /api/v1/projects/{name}')).toBe(false)
    for (const operation of READ_SEMANTIC_OPERATIONS) expect(readOnlyKeyMaySend(operation), operation).toBe(true)
  })

  it('reads the method in any case, as operationAccess does', () => {
    expect(operationAccess('post', '/api/v1/projects/{name}/schedule/preview')).toBe('stored')
    for (const operation of READ_SEMANTIC_OPERATIONS) {
      const separator = operation.indexOf(' ')
      const lower = `${operation.slice(0, separator).toLowerCase()}${operation.slice(separator)}`
      expect(readOnlyKeyMaySend(lower), lower).toBe(true)
    }
    expect(readOnlyKeyMaySend('get /api/v1/projects/{name}/competitors')).toBe(true)
    expect(readOnlyKeyMaySend('post /api/v1/projects/{name}/queries/replace-preview')).toBe(false)
    expect(readOnlyKeyMaySend('Delete /api/v1/projects/{name}')).toBe(false)
  })
})
