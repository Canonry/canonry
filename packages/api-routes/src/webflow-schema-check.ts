import { isDeepStrictEqual } from 'node:util'
import {
  validationError, type WebflowCollectionMapping, type WebflowPublicSchemaBlock,
  type WebflowSchemaCheckDto, type WebflowSchemaCheckQuery,
} from '@canonry/canonry-contracts'
import { webflowRevision } from './webflow-evidence.js'
import type { WebflowReadService } from './webflow-read-service.js'
import { schemaEntities } from './webflow-seo-extract.js'
import { readWebflowPublicHtml } from './webflow-seo-html.js'

function observedGraph(value: unknown, source: string): WebflowPublicSchemaBlock | null {
  if (value == null || value === '') return null
  const identity = { id: webflowRevision([source, value]), location: null }
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value)
      if (parsed && typeof parsed === 'object') return { ...identity, ...schemaEntities(parsed) }
    } catch {
      // Retain the field evidence even when its content cannot be parsed.
    }
  }
  return { ...identity, state: 'invalid', error: 'Invalid JSON-LD field', entities: [] }
}

export function compareWebflowSchema(stagedText: unknown, liveText: unknown, blocks: WebflowPublicSchemaBlock[], complete: boolean) {
  const staged = observedGraph(stagedText, 'staged')
  const live = observedGraph(liveText, 'live')
  const published = blocks.filter(block => block.state === 'valid')
    .flatMap(block => block.entities.map(entity => ({ entity, blockId: block.id })))
  const publicTypes = [...new Set(published.flatMap(({ entity }) => entity.types))]
  const differences: WebflowSchemaCheckDto['differences'] = []
  const stagedMatchesLive = staged?.state === 'valid' && live?.state === 'valid'
    ? isDeepStrictEqual(staged.entities, live.entities) : null
  const result = (state: WebflowSchemaCheckDto['state']) => ({
    state, templateEmbedMissing: state === 'missing', differences, stagedMatchesLive, blocks, publicTypes, staged, live,
  })
  if (!live) return result(staged ? 'unavailable' : 'unset')
  if (live.state !== 'valid' || !live.entities.length) return result('malformed')
  if (!complete || blocks.some(block => block.state === 'truncated')) return result('unavailable')
  let matches = 0
  let conflict = false
  for (const expected of live.entities) {
    const byId = expected.entityId ? published.filter(row => row.entity.entityId === expected.entityId) : []
    const candidates = byId.length ? byId : published.filter(row => row.entity.types.some(type => expected.types.includes(type)))
    if (!candidates.length) {
      differences.push({ field: 'entity', pointer: expected.pointer, blockId: live.id, expected: expected.entityId, observed: null })
      continue
    }
    matches++
    const first = candidates[0]!.entity
    if (candidates.some(row => !isDeepStrictEqual(first.factHashes, row.entity.factHashes))) conflict = true
    for (const { entity, blockId } of candidates) {
      const wanted = expected.factHashes ?? {}
      const seen = entity.factHashes ?? {}
      for (const field of new Set([...Object.keys(wanted), ...Object.keys(seen)])) {
        if (wanted[field] !== seen[field]) differences.push({
          field, blockId, pointer: entity.pointer, expected: wanted[field] ?? null, observed: seen[field] ?? null,
        })
      }
    }
  }
  if (!matches) return result(blocks.some(block => block.state === 'invalid') ? 'malformed' : 'missing')
  return result(conflict ? 'conflict' : differences.length ? 'stale' : 'matched')
}

export async function readWebflowSchemaCheck(service: WebflowReadService, mapping: WebflowCollectionMapping | undefined,
  itemId: string, query: WebflowSchemaCheckQuery): Promise<WebflowSchemaCheckDto> {
  const field = mapping?.fields.structuredData
  if (!mapping || !field) throw validationError('Map a structuredData field with Webflow onboarding before checking schema.')
  const item = await service.readItem(itemId, { ...query, collection: mapping.collectionId, source: 'both' })
  if (!item.collection.fields?.some(f => f.id === field.id && f.slug === field.slug && f.type === 'PlainText')) {
    throw validationError('The Webflow structuredData mapping changed. Review onboarding before checking schema.')
  }
  const url = item.live?.url ?? null
  const html = url ? await readWebflowPublicHtml({ url, allowedHosts: [new URL(url).hostname] }) : null
  const comparison = compareWebflowSchema(item.staged?.fieldData[field.slug], item.live?.fieldData[field.slug],
    html?.schema ?? [], html?.transport.status === 200 && html.transport.coverage === 'complete')
  return {
    projectName: item.projectName, siteId: item.siteId, itemId: item.live?.id ?? item.staged?.id ?? itemId,
    collectionId: item.collection.id, localeId: item.localeId, cmsLocaleId: item.cmsLocaleId, url,
    observedAt: item.observedAt, field: field.slug, lastPublished: item.live?.lastPublished ?? null,
    lastUpdated: item.staged?.lastUpdated ?? null, transport: html?.transport ?? null,
    ...comparison, state: item.live ? comparison.state : 'unavailable',
  }
}
