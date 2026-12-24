import type { MeasurementDraftAuthoring, MeasurementDraftResponse } from '@canonry/canonry-contracts'

import type { SetupIssue } from './setup-checks.js'
import { counted } from './setup-text.js'

type Draft = NonNullable<MeasurementDraftResponse['draft']>

export type AdvancedMeasurementSetupStep = 'import' | 'properties' | 'queries' | 'review'

export const SETUP_STEPS: readonly { id: AdvancedMeasurementSetupStep; label: string }[] = [
  { id: 'import', label: 'Import' },
  { id: 'properties', label: 'Properties' },
  { id: 'queries', label: 'Queries' },
  { id: 'review', label: 'Review' },
]

/** `open` keeps the step's number: nothing in it is wrong, and it is not finished either. */
export interface SetupStepStatus {
  state: 'done' | 'fix' | 'open'
  note?: string
  /** Nothing to do there yet, because an earlier step has to come first. */
  locked?: boolean
}
export type SetupStepStatuses = Readonly<Record<AdvancedMeasurementSetupStep, SetupStepStatus>>

function fixes(issues: readonly SetupIssue[], step: SetupIssue['step']): SetupStepStatus | null {
  const count = issues.filter(issue => issue.blocking && issue.step === step).length
  return count > 0 ? { state: 'fix', note: `${count} to fix` } : null
}

/** What each step shows beside its name. The draft gives the counts, the server's check gives what needs a fix. */
export function setupStepStatuses(
  authoring: MeasurementDraftAuthoring,
  queries: readonly { propertyIds?: readonly string[] }[],
  issues: readonly SetupIssue[],
): SetupStepStatuses {
  const included = authoring.targets.filter(target => target.status === 'included')
  const undecided = authoring.targets.some(target => target.status === 'proposed')
  const grouped = new Set(authoring.groups.flatMap(group => group.targetKeys))
  const ungrouped = included.filter(target => !grouped.has(target.stableKey)).length
  const measured = new Set(authoring.assignments.map(assignment => assignment.targetKey))
  const assigned = queries.filter(query => query.propertyIds?.length).length

  const groupNote = authoring.groups.length === 0 ? 'no groups'
    : ungrouped > 0 ? `${ungrouped} in no group` : null
  const properties: SetupStepStatus = fixes(issues, 'properties') ?? {
    state: included.length > 0 && !undecided ? 'done' : 'open',
    ...(included.length === 0 ? {} : {
      note: groupNote ? `${included.length}, ${groupNote}` : `${included.length} in ${counted(authoring.groups.length, 'group')}`,
    }),
  }
  const queriesStatus: SetupStepStatus = fixes(issues, 'queries') ?? {
    state: included.length > 0 && included.every(target => measured.has(target.stableKey)) ? 'done' : 'open',
    ...(assigned === 0 ? {} : { note: `${assigned} of ${queries.length} assigned` }),
  }

  return {
    import: authoring.targets.length > 0 ? { state: 'done', note: counted(authoring.targets.length, 'page') } : { state: 'open' },
    properties: { ...properties, locked: authoring.targets.length === 0 },
    queries: { ...queriesStatus, locked: included.length === 0 },
    review: { state: 'open', locked: included.length === 0 },
  }
}

/** Where an opened setup starts: the first step that still has work in it. */
export function initialStepFor(draft: Draft | null): AdvancedMeasurementSetupStep {
  if (!draft || draft.authoring.targets.length === 0) return 'import'
  if (draft.authoring.targets.some(target => target.status === 'proposed')) return 'properties'
  if (!draft.authoring.targets.some(target => target.status === 'included')) return 'properties'
  if (draft.authoring.assignments.length === 0) return 'queries'
  return draft.baseActiveRevision === null ? 'review' : 'properties'
}

/** The open step, or the latest one that still makes sense after someone else changed the draft. */
export function recoveredStepFor(draft: Draft | null, current: AdvancedMeasurementSetupStep): AdvancedMeasurementSetupStep {
  if (!draft || draft.authoring.targets.length === 0) return 'import'
  if (current === 'import') return current
  if (!draft.authoring.targets.some(target => target.status === 'included')) return 'properties'
  if (draft.authoring.assignments.length === 0 && current === 'review') return 'queries'
  return current
}
