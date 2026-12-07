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

type Entity = WebflowPublicSchemaBlock['entities'][number]
type PublicEntity = { entity: Entity; blockId: string }
const maxPublicEntities = 5000
const maxDifferences = 1000
const rootPointer = /^(?:\/\d+)?(?:\/@graph\/\d+)*$/u
const articleTypes = new Set(['Article', 'BlogPosting', 'NewsArticle', 'FAQPage'])

function primaryEntities(entities: Entity[]): Entity[] {
  const roots = entities.filter(entity => rootPointer.test(entity.pointer))
  const articles = roots.filter(entity => entity.types.some(type => articleTypes.has(type.replace(/^https?:\/\/schema\.org\//iu, ''))))
  if (articles.length) return articles
  const referenced = new Set(entities.flatMap(entity => entity.references.map(reference => reference.entityId)))
  const main = roots.filter(entity => entity.entityId === null || !referenced.has(entity.entityId))
  return main.length ? main : roots
}

function indexPublished(rows: PublicEntity[]) {
  const ids = new Map<string, PublicEntity[]>()
  const shapes = new Map<string, PublicEntity[]>()
  function remember(index: Map<string, PublicEntity[]>, key: string, row: PublicEntity) {
    const found = index.get(key)
    if (found) found.push(row)
    else index.set(key, [row])
  }
  for (const row of rows) {
    if (row.entity.entityId !== null) remember(ids, row.entity.entityId, row)
    for (const type of new Set(row.entity.types)) remember(shapes, JSON.stringify([row.entity.pointer, type]), row)
  }
  return (expected: Entity, within?: Set<string>): PublicEntity[] => {
    const exact = expected.entityId === null ? undefined : ids.get(expected.entityId)
    if (exact?.length) return exact
    const positional = [...new Set(expected.types.flatMap(type => shapes.get(JSON.stringify([expected.pointer, type])) ?? []))]
      .filter(row => !within || within.has(row.blockId))
    const name = expected.factHashes?.headline ?? expected.factHashes?.name
    const named = name ? positional.filter(row => (row.entity.factHashes?.headline ?? row.entity.factHashes?.name) === name) : []
    return named.length ? named : positional
  }
}

function entityReferences(entity: Entity) {
  return new Map(entity.references.map(reference => [reference.pointer.slice(entity.pointer.length), reference.entityId]))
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
  if (live.state === 'invalid') return result('malformed')
  if (!complete || live.state === 'truncated' || published.length > maxPublicEntities
    || blocks.some(block => block.state === 'truncated')) return result('unavailable')

  const primary = primaryEntities(live.entities)
  if (!primary.length) return result('malformed')
  const findCandidates = indexPublished(published)
  const anchors = new Map(primary.map(entity => [entity, findCandidates(entity)]))
  const anchoredBlocks = new Set([...anchors.values()].flatMap(rows => rows.map(row => row.blockId)))
  if (anchoredBlocks.size === 0) return result(blocks.some(block => block.state === 'invalid') ? 'malformed' : 'missing')

  let conflict = false
  for (const expected of live.entities) {
    const candidates = anchors.get(expected) ?? findCandidates(expected, anchoredBlocks)
    if (!candidates.length) {
      differences.push({ field: 'entity', pointer: expected.pointer, blockId: live.id, expected: expected.entityId, observed: null })
    } else {
      const first = candidates[0]!.entity
      const firstReferences = entityReferences(first)
      if (candidates.some(({ entity }) => !isDeepStrictEqual(first.factHashes, entity.factHashes)
        || !isDeepStrictEqual(firstReferences, entityReferences(entity)))) conflict = true
      const wantedReferences = entityReferences(expected)
      for (const { entity, blockId } of candidates) {
        const wanted = expected.factHashes ?? {}
        const seen = entity.factHashes ?? {}
        for (const field of new Set([...Object.keys(wanted), ...Object.keys(seen)])) {
          if (wanted[field] === seen[field]) continue
          if (differences.length >= maxDifferences) return result('unavailable')
          differences.push({
            field, blockId, pointer: entity.pointer, expected: wanted[field] ?? null, observed: seen[field] ?? null,
          })
        }
        const seenReferences = entityReferences(entity)
        for (const path of new Set([...wantedReferences.keys(), ...seenReferences.keys()])) {
          const wantedId = wantedReferences.get(path)
          const seenId = seenReferences.get(path)
          if (wantedId === seenId) continue
          const field = path.split('/')[1]?.replaceAll('~1', '/').replaceAll('~0', '~')
          if (field && wanted[field] !== seen[field]) continue
          if (differences.length >= maxDifferences) return result('unavailable')
          differences.push({
            field: 'reference', blockId, pointer: entity.pointer + path,
            expected: wantedId === undefined ? null : webflowRevision([wantedId]),
            observed: seenId === undefined ? null : webflowRevision([seenId]),
          })
        }
      }
    }
    if (differences.length >= maxDifferences) return result('unavailable')
  }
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
