import { isDeepStrictEqual } from 'node:util'
import {
  compareText,
  type WebflowSnapshotChangeDto,
  type WebflowSnapshotFieldChange,
  type WebflowSnapshotObservationDto,
} from '@canonry/canonry-contracts'
import { hasCompleteWebflowHtml } from './webflow-snapshot-evidence.js'

type Observation = WebflowSnapshotObservationDto
type Evidence = NonNullable<Observation['publicEvidence']>
type Section = Array<{ id: string; location: unknown }>

const sections: ReadonlyArray<[WebflowSnapshotFieldChange['field'], (evidence: Evidence) => Section]> = [
  ['text', evidence => evidence.content],
  ['headings', evidence => evidence.headings],
  ['metadata', evidence => evidence.metadata.filter(row => row.kind !== 'canonical')],
  ['canonicals', evidence => evidence.metadata.filter(row => row.kind === 'canonical')],
  ['links', evidence => evidence.links],
  ['images', evidence => evidence.images],
]

function values(section: Section) {
  return JSON.stringify(section.map(({ id: _id, location: _location, ...evidence }) => evidence))
}

function structuredDataChanged(before: Evidence['schema'], after: Evidence['schema']) {
  const structure = (blocks: Evidence['schema']) => blocks.map(({ id: _id, location: _location, ...block }) => ({
    ...block, entities: block.entities.map(({ factHashes: _factHashes, observedFactCount: _count, ...entity }) => entity),
  }))
  if (!isDeepStrictEqual(structure(before), structure(after))) return true

  // Older snapshots preserved graph structure but had no observation of fact values.
  return before.some((block, blockIndex) => block.entities.some(({ factHashes, observedFactCount }, entityIndex) => {
    const entity = after[blockIndex]!.entities[entityIndex]!
    const newer = entity.factHashes
    if (!factHashes || !newer) return false
    if (observedFactCount === Object.keys(factHashes).length && entity.observedFactCount === Object.keys(newer).length) {
      return !isDeepStrictEqual(factHashes, newer)
    }
    return Object.entries(factHashes).some(([field, hash]) => Object.hasOwn(newer, field) && newer[field] !== hash)
  }))
}

function changesToFields(previous: Observation, current: Observation): WebflowSnapshotFieldChange[] {
  const { publicEvidence: before } = previous
  const { publicEvidence: after } = current
  if (!hasCompleteWebflowHtml(before) || !hasCompleteWebflowHtml(after)) return []

  const changes: WebflowSnapshotFieldChange[] = sections.flatMap(([field, select]) => {
    const oldEvidence = select(before)
    const newEvidence = select(after)
    if (values(oldEvidence) === values(newEvidence)) return []
    return [{ field, oldEvidenceIds: oldEvidence.map(row => row.id), newEvidenceIds: newEvidence.map(row => row.id) }]
  })
  if (structuredDataChanged(before.schema, after.schema)) {
    changes.push({ field: 'structuredData', oldEvidenceIds: before.schema.map(row => row.id), newEvidenceIds: after.schema.map(row => row.id) })
  }
  return changes
}

function describeChange(previous: Observation | undefined, current: Observation | undefined): WebflowSnapshotChangeDto | null {
  const row = current ?? previous!
  const fields = previous && current ? changesToFields(previous, current) : []
  const urlChanged = Boolean(previous && current && (previous.authoredUrl !== current.authoredUrl
    || (previous.resolvedUrl !== null && current.resolvedUrl !== null && previous.resolvedUrl !== current.resolvedUrl)))
  // Public transport failure is separate from publishing. A confirmed HTTP 404 or 410 is evidence about this URL.
  const oldStatus = previous?.publicEvidence?.transport.status
  const newStatus = current?.publicEvidence?.transport.status
  const missing = (status: number | null | undefined) => status === 404 || status === 410
  const publicationChanged = Boolean(previous && current && (previous.publication !== current.publication
    || (oldStatus != null && newStatus != null && missing(oldStatus) !== missing(newStatus)
      && (missing(oldStatus) ? newStatus >= 200 && newStatus < 300 : oldStatus >= 200 && oldStatus < 300))))
  if (previous && current && !fields.length && !urlChanged && !publicationChanged) return null
  return {
    identity: row.identity, localeId: row.localeId, kind: !previous ? 'added' : !current ? 'removed' : 'changed',
    oldObservationId: previous?.id ?? null, newObservationId: current?.id ?? null,
    oldUrl: previous?.authoredUrl ?? null, newUrl: current?.authoredUrl ?? null, urlChanged, publicationChanged, fields,
  }
}

export function diffWebflowSnapshots(
  previous: Observation[],
  current: Observation[],
  removalsMeasured: boolean,
): WebflowSnapshotChangeDto[] {
  const previousById = new Map(previous.map(row => [row.identity, row]))
  const currentById = new Map(current.map(row => [row.identity, row]))
  const identities = new Set([...currentById.keys(), ...(removalsMeasured ? previousById.keys() : [])])
  return [...identities].sort(compareText).flatMap(identity => {
    const change = describeChange(previousById.get(identity), currentById.get(identity))
    return change ? [change] : []
  })
}
