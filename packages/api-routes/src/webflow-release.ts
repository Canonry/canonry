import { setTimeout as wait } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import {
  providerError,
  redactUrlPrivateFields,
  conflict,
  type WebflowPublicHtmlDto,
  type WebflowPublishItemDto,
  type WebflowUnpublishItemDto,
} from '@canonry/canonry-contracts'
import { WebflowApiError, type WebflowClient, type WebflowItem } from '@canonry/canonry-integration-webflow'
import { webflowRevision } from './webflow-evidence.js'
import { extractWebflowHtml } from './webflow-seo-extract.js'
import { robotsDirectives } from './webflow-seo-findings.js'

type PublicObservation = NonNullable<WebflowPublishItemDto['public']>

interface ReleaseInput {
  client: WebflowClient
  collectionId: string
  itemId: string
  cmsLocaleId?: string
  requestLocale?: string
  address: (item: WebflowItem) => string | null
  beforeWrite: () => void
}
interface PublishInput extends ReleaseInput {
  expectedUpdated: string
  titleField: string
  bodyField: string
  seoTitleField?: string
  readPublic: (url: string) => Promise<WebflowPublicHtmlDto>
}

const recheckDelayMs = 600
const markerFallbackUrl = new URL('https://example.invalid/')
const maxMarkerInput = 500_000

function itemReader(input: ReleaseInput) {
  const { client, collectionId, itemId, cmsLocaleId, requestLocale, address } = input
  async function read(source: 'live' | 'staged') {
    const getItem = source === 'live' ? client.getLiveItem : client.getItem
    const item = await getItem(collectionId, itemId, requestLocale).catch((error: unknown) => {
      if (error instanceof WebflowApiError && (error.kind === 'not_found' || (source === 'live' && error.kind === 'conflict'))) return null
      throw error
    })
    if (!item) return null
    if (item.id !== itemId || (cmsLocaleId !== undefined && item.cmsLocaleId !== cmsLocaleId)) {
      throw providerError('Webflow returned a different item or locale.')
    }
    return {
      item,
      observation: {
        itemId, cmsLocaleId: item.cmsLocaleId ?? null, url: address(item),
        lastUpdated: item.lastUpdated, lastPublished: item.lastPublished, observedAt: new Date().toISOString(),
      },
    }
  }
  return read
}

async function bestEffortRead<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read()
  } catch {
    // A verification error after submission must preserve the mutation outcome.
    return undefined
  }
}

function sameRevision(expected: WebflowItem, live: WebflowItem | undefined) {
  return live && Date.parse(live.lastUpdated) >= Date.parse(expected.lastUpdated) && !live.isArchived
    && expected.cmsLocaleId === live.cmsLocaleId && isDeepStrictEqual(expected.fieldData, live.fieldData)
}

function matchesPublishedRevision(expected: WebflowItem, live?: WebflowItem, previous?: WebflowItem) {
  const publishedAt = Date.parse(live?.lastPublished ?? '')
  return Boolean(sameRevision(expected, live) && publishedAt >= Date.parse(expected.lastUpdated)
    && (previous?.lastPublished == null || publishedAt > Date.parse(previous.lastPublished)))
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.normalize('NFC').replace(/\s+/gu, ' ').trim() : ''
}

function bodyMarker(item: WebflowItem | undefined, field: string) {
  const html = item?.fieldData[field]
  if (typeof html !== 'string' || html.length > maxMarkerInput) return ''
  const parsed = extractWebflowHtml(html, markerFallbackUrl, new Set(), '', null)
  return text(parsed.content.map(block => block.text).join(' '))
}

function contains(haystack: string, marker: string) {
  if (!marker) return false
  let start = haystack.indexOf(marker)
  while (start >= 0) {
    if (!/[\p{L}\p{N}]/u.test(haystack.charAt(start - 1))
      && !/[\p{L}\p{N}]/u.test(haystack.charAt(start + marker.length))) return true
    start = haystack.indexOf(marker, start + marker.length)
  }
  return false
}

function observePublic(
  evidence: WebflowPublicHtmlDto, expected: { names: string[]; previousNames: string[]; body: string; previousBody: string }, attempts: number,
): PublicObservation {
  const { metadata, headings, content, schema, transport } = evidence
  const observedTitle = metadata.find(entry => entry.kind === 'title')?.value ?? null
  const title = text(observedTitle)
  const titleMatches = expected.names.some(name => contains(title, name)
    && !expected.previousNames.some(previous => previous !== name && contains(previous, name) && contains(title, previous)))
  const prose = text(content.map(entry => entry.text).join(' '))
  const { body, previousBody } = expected
  const bodyMatches = body ? contains(prose, body) && (contains(body, previousBody) || !contains(prose, previousBody)) : null
  const robots = metadata.flatMap(({ kind, name, value }) => (kind === 'robots' || kind === 'x-robots-tag') && value
    ? [{ name, value }] : [])
  const directives = robotsDirectives(metadata).filter(entry => entry.crawler === null).map(entry => entry.visibility)
  return {
    attempts, title: observedTitle, titleMatches, bodyMatches,
    bodyMarker: body ? webflowRevision(body) : null,
    observedAt: transport.observedAt, state: transport.state, status: transport.status,
    finalUrl: transport.finalUrl, redirects: transport.redirects,
    canonical: metadata.flatMap(entry => {
      const url = entry.kind === 'canonical' ? redactUrlPrivateFields(entry.resolvedUrl) : null
      return url ? [url.url] : []
    }),
    headings: headings.map(({ level, text }) => ({ level, text })),
    robots, indexDirective: directives.includes('noindex') ? 'noindex' : directives.includes('index') ? 'index' : 'unspecified',
    crawlability: 'unverified', indexing: 'unverified',
    schema: schema.map(block => ({
      state: block.state, types: [...new Set(block.entities.flatMap(entity => entity.types))],
    })),
  }
}

function publicServed(observation: PublicObservation | null) {
  return observation?.state === 'available' && observation.status === 200
    && observation.titleMatches && observation.bodyMatches === true
}

async function checkPublic(input: PublishInput, live: WebflowItem, prior: WebflowItem | undefined, url: string) {
  const titles = (item?: WebflowItem) => [text(item?.fieldData[input.titleField]), text(item?.fieldData[input.seoTitleField ?? ''])].filter(Boolean)
  const names = titles(live)
  const previousNames = titles(prior).filter(name => !names.includes(name))
  const body = bodyMarker(live, input.bodyField)
  const previousBody = bodyMarker(prior, input.bodyField)
  const expected = { names, previousNames, body, previousBody }
  const first = observePublic(await input.readPublic(url), expected, 1)
  if (publicServed(first) || !body || names.length === 0 || first.status === 429 || first.state === 'refused') return first
  await wait(recheckDelayMs)
  return observePublic(await input.readPublic(url), expected, 2)
}

export async function publishWebflowItem(input: PublishInput): Promise<WebflowPublishItemDto> {
  const { client, collectionId, itemId, requestLocale, expectedUpdated } = input
  const read = itemReader(input)
  const previous = await read('live')
  const staged = await read('staged')
  if (!staged || staged.item.isArchived || Date.parse(staged.item.lastUpdated) !== Date.parse(expectedUpdated)) {
    throw conflict(staged?.item.isArchived
      ? 'Archived Webflow items cannot be published.'
      : 'The staged Webflow item changed. Review the current draft before publishing.')
  }

  const requestedAt = new Date().toISOString()
  let current = previous
  let submission: WebflowPublishItemDto['submission'] = 'already-live'
  let published = matchesPublishedRevision(staged.item, previous?.item)
  if (!published) {
    input.beforeWrite()
    try {
      const receipt = await client.publishItem(collectionId, itemId, requestLocale)
      submission = receipt.publishedItemIds.length === 1 && receipt.publishedItemIds[0] === itemId && !receipt.errors?.length
        ? 'accepted' : 'rejected'
    } catch (error) {
      if (!(error instanceof WebflowApiError) || (error.kind !== 'unknown_outcome' && error.kind !== 'upstream')) throw error
      submission = 'unknown'
    }

    current = await bestEffortRead(() => read('live')) ?? null
    published = matchesPublishedRevision(staged.item, current?.item, previous?.item)
    if (!published && submission !== 'rejected') {
      await wait(recheckDelayMs)
      current = await bestEffortRead(() => read('live')) ?? null
      published = matchesPublishedRevision(staged.item, current?.item, previous?.item)
    }
  }

  const url = current?.observation.url ?? null
  const publicEvidence = published && current && url ? await checkPublic(input, current.item, previous?.item, url) : null
  const previousUrl = previous?.observation.url
  return {
    submission, published, served: publicServed(publicEvidence), url, collectionId, itemId,
    cmsLocaleId: staged.item.cmsLocaleId ?? null, requestedAt, observedAt: new Date().toISOString(),
    previous: previous?.observation ?? null, current: current?.observation ?? null, public: publicEvidence,
    previousUrlState: previousUrl ? previousUrl === url ? 'same-url' : 'unresolved' : null,
  }
}

export async function unpublishWebflowItem(input: ReleaseInput): Promise<WebflowUnpublishItemDto> {
  const { client, collectionId, itemId, cmsLocaleId } = input
  const read = itemReader(input)
  const previous = await read('live')
  const stagedBefore = await read('staged')
  if (!stagedBefore) throw conflict('The staged Webflow item is unavailable.')
  const requestedAt = new Date().toISOString()
  let submission: WebflowUnpublishItemDto['submission'] = 'already-absent'
  let current: typeof previous | undefined = previous
  let staged: typeof stagedBefore | null | undefined = stagedBefore

  if (previous) {
    input.beforeWrite()
    try {
      await client.deleteLiveItem(collectionId, itemId, cmsLocaleId ?? stagedBefore.item.cmsLocaleId ?? undefined)
      submission = 'accepted'
    } catch (error) {
      if (!(error instanceof WebflowApiError)
        || !['unknown_outcome', 'upstream', 'not_found'].includes(error.kind)) throw error
      submission = 'unknown'
    }
    current = await bestEffortRead(() => read('live'))
    if (current !== null) {
      await wait(recheckDelayMs)
      current = await bestEffortRead(() => read('live'))
    }
    staged = await bestEffortRead(() => read('staged'))
  }
  return {
    collectionId, itemId, requestedAt, observedAt: new Date().toISOString(), cmsLocaleId: stagedBefore.item.cmsLocaleId ?? null,
    submission, unpublished: current === null && Boolean(staged && isDeepStrictEqual(staged.item.fieldData, stagedBefore.item.fieldData)),
    previous: previous?.observation ?? null, current: current?.observation ?? null, staged: staged?.observation ?? null,
  }
}
