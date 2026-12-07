import {
  decodePercentEscapes,
  hasPrivateWebflowUrlFields,
  isPrivateWebflowUrlKey,
  redactKnownSecrets,
  redactLogString,
  type WebflowInventoryUrlRow,
  type WebflowPublicHtmlDto,
  type WebflowPublicSchemaEntity,
  type WebflowSeoSignalsDto,
  type WebflowSnapshotObservationDto,
} from '@canonry/canonry-contracts'
import { randomUUID } from 'node:crypto'

const MAX_PUBLIC_BYTES = 96 * 1024
const MAX_SIGNALS_BYTES = 48 * 1024
// Persist only the article and FAQ facts supported by the snapshot contract.
const snapshotSchemaFacts = new Set([
  '@id', '@type', 'url', 'mainEntityOfPage', 'headline', 'name', 'image', 'author', 'datePublished',
  'dateModified', 'description', 'publisher', 'text', 'acceptedAnswer.text',
])
const schemaFactHash = /^[\da-f]{64}$/u
const signedQuery = /[?&](?:x-amz-[\w-]+|x-goog-[\w-]+|sig(?:nature)?|key-pair-id|awsaccesskeyid)=/i

const policyQuery = /[?&]policy=([^&#\s"'<>]*)/gi

export function hasCompleteWebflowHtml(evidence: WebflowPublicHtmlDto | null): evidence is WebflowPublicHtmlDto {
  const status = evidence?.transport.status
  return evidence?.transport.coverage === 'complete' && status != null && status >= 200 && status < 300
}

export function containsCredential(value: string, token: string): boolean {
  let decoded = value
  for (let attempt = 0; attempt < 3; attempt++) {
    if (decoded.includes(token) || signedQuery.test(decoded)) return true
    for (const match of decoded.matchAll(policyQuery)) {
      if (isPrivateWebflowUrlKey('policy', match[1])) return true
    }
    const next = decodePercentEscapes(decoded)
    if (next === decoded) break
    decoded = next
  }
  return false
}

export function snapshotSignals<T>(value: T | null, token: string): T | null {
  if (value === null) return null
  const json = JSON.stringify(value)
  return Buffer.byteLength(json) <= MAX_SIGNALS_BYTES && !containsCredential(json, token) ? value : null
}

export function snapshotUrl(value: string | null | undefined, base?: string): string | null {
  if (!value) return null
  const url = URL.parse(value, base)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.port || hasPrivateWebflowUrlFields(url)) return null
  url.hash = ''
  return url.href.length <= 2048 ? url.href : null
}

function authoredLink(value: string | null, base: string) {
  if (value === null) return null
  const resolved = URL.parse(value, base)
  if (!resolved) return null
  if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') return null
  return snapshotUrl(value, base) ? value.slice(0, 2048) : null
}

function text(value: string | null, token: string) {
  if (value === null) return null
  const redacted = redactKnownSecrets(value, [token, encodeURIComponent(token)])
  if (containsCredential(redacted, token)) return '[REDACTED]'
  const safe = redactLogString(redacted)
  // The diagnostic length limit can clip its own suffix. A prefix is not exact SEO evidence.
  return safe.length < redacted.length && redacted.startsWith(safe) ? safe + '[TRUNCATED]' : safe
}

function projectSchemaFacts(factHashes: WebflowPublicSchemaEntity['factHashes']): Pick<WebflowPublicSchemaEntity, 'factHashes'> {
  if (!factHashes) return {}
  const supported = Object.entries(factHashes).filter(([name]) => snapshotSchemaFacts.has(name))
  if (supported.some(([, hash]) => !schemaFactHash.test(hash))) return {}
  return { factHashes: Object.fromEntries(supported) }
}

/** Only projected server HTML evidence crosses the persistence boundary. */
export function projectWebflowPublicEvidence(input: WebflowPublicHtmlDto, authoredUrl: string, token: string): WebflowPublicHtmlDto {
  const safeUrl = (value: string | null) => value !== null && !containsCredential(value, token) ? snapshotUrl(value) : null
  const base = safeUrl(input.transport.finalUrl) ?? authoredUrl
  const transport = {
    ...input.transport,
    requestedUrl: authoredUrl,
    finalUrl: safeUrl(input.transport.finalUrl),
    contentType: text(input.transport.contentType, token),
    redirects: input.transport.redirects.flatMap(redirect => {
      const from = safeUrl(redirect.from)
      const to = safeUrl(redirect.to)
      return from && to ? [{ from, to, status: redirect.status }] : []
    }),
  }
  const evidence = {
    transport,
    metadata: input.metadata.map(row => ({
      ...row,
      name: text(row.name, token),
      value: row.resolvedUrl && !safeUrl(row.resolvedUrl)
        ? null
        : text(row.value, token),
      resolvedUrl: safeUrl(row.resolvedUrl),
    })),
    headings: input.headings.map(row => ({ ...row, text: text(row.text, token) ?? '' })),
    content: input.content.map(row => ({ ...row, text: text(row.text, token) ?? '' })),
    links: input.links.map(row => ({
      ...row,
      authoredUrl: text(authoredLink(row.authoredUrl, base), token) ?? '',
      resolvedUrl: safeUrl(row.resolvedUrl),
      text: text(row.text, token) ?? '',
      rel: row.rel.map(part => text(part, token) ?? ''),
    })),
    images: input.images.map(row => ({
      ...row,
      authoredSrc: text(authoredLink(row.authoredSrc, base), token),
      resolvedSrc: safeUrl(row.resolvedSrc),
      alt: text(row.alt, token),
    })),
    schema: input.schema.map(row => ({
      ...row, error: text(row.error, token), entities: row.entities.map(entity => ({
        pointer: text(entity.pointer, token) ?? '',
        entityId: text(authoredLink(entity.entityId, base), token),
        types: entity.types.map(part => text(part, token) ?? ''),
        observedFactCount: entity.observedFactCount,
        ...projectSchemaFacts(entity.factHashes),
        references: entity.references.flatMap(reference => {
          const id = text(authoredLink(reference.entityId, base), token)
          return id ? [{ pointer: text(reference.pointer, token) ?? '', entityId: id }] : []
        }),
      })),
    })),
    findings: [...input.findings],
  }

  const sections = [evidence.content, evidence.links, evidence.images, evidence.schema, evidence.headings, evidence.metadata]
  while (Buffer.byteLength(JSON.stringify(evidence)) > MAX_PUBLIC_BYTES) {
    evidence.transport.coverage = 'partial'
    evidence.transport.state = 'truncated'
    evidence.findings = []
    if (sections.every(section => section.length === 0)) break
    for (const section of sections) section.splice(Math.floor(section.length / 2))
  }
  return evidence
}

export function snapshotObservation(row: WebflowInventoryUrlRow, evidence: WebflowPublicHtmlDto, token: string,
  sourceRevision: string | null, signals: WebflowSeoSignalsDto | null): WebflowSnapshotObservationDto {
  const publicEvidence = projectWebflowPublicEvidence(evidence, row.url, token)
  const canonicals = [...new Set(publicEvidence.metadata.flatMap(entry =>
    entry.kind === 'canonical' && entry.resolvedUrl ? [entry.resolvedUrl] : []))]
  const safeSignals = snapshotSignals(signals, token)
  return {
    id: randomUUID(), identity: row.identity, kind: row.kind, resourceId: row.id, localeId: row.localeId,
    cmsLocaleId: row.cmsLocaleId, collectionId: row.collectionId, title: text(row.title, token),
    authoredUrl: row.url, resolvedUrl: publicEvidence.transport.finalUrl, canonical: canonicals.length === 1 ? canonicals[0]! : null,
    observedAt: publicEvidence.transport.observedAt, sourceRevision, contentHash: publicEvidence.transport.contentHash,
    publication: row.publication,
    coverage: signals && !safeSignals && publicEvidence.transport.coverage === 'complete' ? 'partial' : publicEvidence.transport.coverage,
    publicEvidence, signals: safeSignals,
  }
}
