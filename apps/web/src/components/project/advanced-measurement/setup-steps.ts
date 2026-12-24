import type { MeasurementDraftAuthoring } from '@canonry/canonry-contracts'

import type { SetupIssue } from './setup-checks.js'
import { counted } from './setup-text.js'

export type AdvancedMeasurementSetupStep = 'import' | 'properties' | 'queries' | 'review'

export const SETUP_STEPS: readonly { id: AdvancedMeasurementSetupStep; label: string }[] = [
  { id: 'import', label: 'Import' },
  { id: 'properties', label: 'Properties' },
  { id: 'queries', label: 'Queries' },
  { id: 'review', label: 'Review' },
]

/** `open` keeps the step's number: nothing in it stops publishing, and it is not finished either. */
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

/**
 * What each step shows beside its name. The draft gives the counts, the server's check gives what needs a fix.
 * Without an answer from the check (`null`) a step keeps its number, because nobody knows yet that it is right.
 */
export function setupStepStatuses(
  authoring: MeasurementDraftAuthoring,
  queries: readonly { propertyIds?: readonly string[] }[],
  issues: readonly SetupIssue[] | null,
): SetupStepStatuses {
  const { hasPages, hasUndecided, hasIncluded } = setupContents(authoring)
  const included = authoring.targets.filter(target => target.status === 'included')
  const grouped = new Set(authoring.groups.flatMap(group => group.targetKeys))
  const ungrouped = included.filter(target => !grouped.has(target.stableKey)).length
  const measured = new Set(authoring.assignments.map(assignment => assignment.targetKey))
  const assigned = queries.filter(query => query.propertyIds?.length).length

  const groupNote = authoring.groups.length === 0 ? 'no groups'
    : ungrouped > 0 ? `${ungrouped} in no group` : null
  const properties: SetupStepStatus = fixes(issues ?? [], 'properties') ?? {
    state: issues && hasIncluded && !hasUndecided && !issues.some(issue => issue.step === 'properties') ? 'done' : 'open',
    ...(hasIncluded ? {
      note: groupNote ? `${included.length}, ${groupNote}` : `${included.length} in ${counted(authoring.groups.length, 'group')}`,
    } : {}),
  }
  const queriesStatus: SetupStepStatus = fixes(issues ?? [], 'queries') ?? {
    state: issues && hasIncluded && included.every(target => measured.has(target.stableKey)) ? 'done' : 'open',
    ...(assigned === 0 ? {} : { note: `${assigned} of ${queries.length} assigned` }),
  }

  return {
    import: hasPages ? { state: 'done', note: counted(authoring.targets.length, 'page') } : { state: 'open' },
    properties: { ...properties, locked: !hasPages },
    queries: { ...queriesStatus, locked: !hasIncluded },
    review: { state: 'open', locked: !hasIncluded },
  }
}

/** What a setup holds, as far as it decides which step can be open. */
export interface SetupContents {
  hasPages: boolean
  /** New pages still wait for a choice. */
  hasUndecided: boolean
  hasIncluded: boolean
  hasAssignments: boolean
}

export function setupContents(authoring: MeasurementDraftAuthoring | undefined): SetupContents {
  const targets = authoring?.targets ?? []
  return {
    hasPages: targets.length > 0,
    hasUndecided: targets.some(target => target.status === 'proposed'),
    hasIncluded: targets.some(target => target.status === 'included'),
    hasAssignments: (authoring?.assignments ?? []).length > 0,
  }
}

/** Where an opened setup starts: the first step that still has work in it. */
export function initialStepFor(setup: SetupContents, isPublished: boolean): AdvancedMeasurementSetupStep {
  if (!setup.hasPages) return 'import'
  if (setup.hasUndecided || !setup.hasIncluded) return 'properties'
  if (!setup.hasAssignments) return 'queries'
  return isPublished ? 'properties' : 'review'
}

/** The open step, or the latest one that still makes sense after someone else changed the draft. */
export function recoveredStepFor(
  setup: { hasPages: boolean; hasIncluded: boolean; hasAssignments: boolean },
  current: AdvancedMeasurementSetupStep,
): AdvancedMeasurementSetupStep {
  if (!setup.hasPages || current === 'import') return 'import'
  if (!setup.hasIncluded) return 'properties'
  if (!setup.hasAssignments && current === 'review') return 'queries'
  return current
}
