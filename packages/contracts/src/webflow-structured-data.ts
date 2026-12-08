import { validationError } from './errors.js'

const singletons = new Set(['Article', 'BlogPosting', 'NewsArticle', 'WebPage', 'FAQPage', 'BreadcrumbList', 'WebSite'])
const nonempty = (value: unknown): value is string => typeof value === 'string' && Boolean(value.trim())
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** Validate a self-contained document. Remote contexts and entity URIs are data only. */
export function encodeWebflowStructuredData(raw: string, maxLength?: number): string {
  if (raw.length > 128 * 1024) throw validationError('The JSON-LD document exceeds the 128 Ki character limit.')
  let document: unknown
  try {
    document = JSON.parse(raw)
  } catch {
    throw validationError('Structured data must be valid JSON.')
  }
  const ids = new Set<string>()
  const refs = new Set<string>()
  const seen = new Set<string>()
  let count = 0
  function visit(value: unknown, depth: number, top = false) {
    if (depth > 48 || ++count > 8192) throw validationError('The JSON-LD graph is too deep or large to validate.')
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1, top)
      return
    }
    if (!object(value)) {
      if (top) throw validationError('Each JSON-LD graph entry must be an object with an @type.')
      return
    }
    const id = value['@id']
    if (id !== undefined) {
      if (!nonempty(id)) throw validationError('Every JSON-LD @id must be a non-empty string.')
      if (Object.keys(value).length === 1) {
        refs.add(id)
        return
      }
      if (ids.has(id)) throw validationError('Conflicting JSON-LD definitions for @id ' + id.slice(0, 200))
      ids.add(id)
    }
    const graph = value['@graph']
    if (graph !== undefined && (!Array.isArray(graph) || !graph.length)) {
      throw validationError('Use a non-empty array of typed entries for @graph.')
    }
    const type = value['@type']
    if (type !== undefined || (top && graph === undefined)) {
      const types = Array.isArray(type) ? type : [type]
      if (!types.length || !types.every(nonempty)) throw validationError('Supply a non-empty JSON-LD @type.')
      for (const name of types) {
        const local = name.replace(/^https?:\/\/schema\.org\//iu, '')
        if (singletons.has(local)) {
          if (seen.has(local)) throw validationError('Duplicate singleton JSON-LD type ' + local)
          seen.add(local)
        }
      }
    }
    for (const [key, child] of Object.entries(value)) {
      if (!['@context', '@type', '@id'].includes(key)) visit(child, depth + 1, key === '@graph')
    }
  }
  const roots = Array.isArray(document) ? document : [document]
  if (!roots.length) throw validationError('Supply a JSON-LD document with @context and @type.')
  for (const root of roots) {
    const context = object(root) ? root['@context'] : null
    const contexts = Array.isArray(context) ? context : [context]
    if (!contexts.length || contexts.some(entry => !nonempty(entry) && !(object(entry) && Object.keys(entry).length))) {
      throw validationError('Supply an @context for each JSON-LD document.')
    }
    visit(root, 0, true)
  }
  for (const id of refs) {
    if (!ids.has(id)) throw validationError('Unresolved JSON-LD @id reference ' + id.slice(0, 200))
  }
  // JSON string escapes keep the value inert even inside an HTML raw-text script element.
  const encoded = JSON.stringify(document).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026')
  if (maxLength !== undefined && encoded.length > maxLength) {
    throw validationError('Encoded JSON-LD length ' + encoded.length + ' exceeds the field maximum ' + maxLength + '.',
      { actualLength: encoded.length, maxLength })
  }
  return encoded
}
