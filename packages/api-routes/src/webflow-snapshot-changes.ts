import {
  compareText,
  type WebflowSnapshotChangeDto,
  type WebflowSnapshotFieldChange,
  type WebflowSnapshotObservationDto,
} from '@canonry/canonry-contracts'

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
  ['structuredData', evidence => evidence.schema],
]

function values(section: Section) {
  return JSON.stringify(section.map(({ id: _id, location: _location, ...evidence }) => evidence))
}

function changesToFields(previous: Observation, current: Observation): WebflowSnapshotFieldChange[] {
  if (!previous.publicEvidence || !current.publicEvidence || previous.coverage !== 'complete' || current.coverage !== 'complete') {
    return []
  }
  return sections.flatMap(([field, select]) => {
    const before = select(previous.publicEvidence!)
    const after = select(current.publicEvidence!)
    if (values(before) === values(after)) return []
    return [{ field, oldEvidenceIds: before.map(row => row.id), newEvidenceIds: after.map(row => row.id) }]
  })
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
