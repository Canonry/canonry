import type { MeasurementReportResponse } from '@canonry/canonry-api-client'
import type { AdvancedMeasurementEvidence } from './AdvancedMeasurementOverview.js'

export type AdvancedMeasurementSurface =
  | 'simple-overview'
  | 'advanced-overview-v1'
  | 'advanced-overview'

export type AdvancedMeasurementSetupAction = 'set-up' | 'continue' | 'republish' | 'edit'

export interface AdvancedMeasurementStatus {
  activePlanSchemaVersion: number | null
  hasDraft: boolean
}

export interface AdvancedMeasurementMode {
  surface: AdvancedMeasurementSurface
  setupAction: AdvancedMeasurementSetupAction
}

export function advancedMeasurementSetupActionLabel(action: AdvancedMeasurementSetupAction): string {
  if (action === 'continue') return 'Continue setup'
  if (action === 'edit') return 'Edit setup'
  if (action === 'republish') return 'Republish setup'
  return 'Set up advanced measurement'
}

/**
 * The active published setup chooses the landing surface. An unpublished draft
 * never replaces the existing project overview.
 */
export function resolveAdvancedMeasurementMode(status: AdvancedMeasurementStatus): AdvancedMeasurementMode {
  if (status.activePlanSchemaVersion === null) {
    return {
      surface: 'simple-overview',
      setupAction: status.hasDraft ? 'continue' : 'set-up',
    }
  }

  if (status.activePlanSchemaVersion < 2) {
    return { surface: 'advanced-overview-v1', setupAction: 'republish' }
  }

  return {
    surface: 'advanced-overview',
    setupAction: status.hasDraft ? 'continue' : 'edit',
  }
}

// Both published plan formats read the same stored source classifications.
type ReportEvidence = MeasurementReportResponse['evidence'][number]

export function evidenceKind(classification: ReportEvidence['classification']): AdvancedMeasurementEvidence['kind'] {
  if (classification === 'assigned') return 'this-property'
  if (classification === 'sibling') return 'another-property'
  if (classification === 'ownedUnmapped') return 'owned-unassigned'
  if (classification === 'external') return 'external'
  if (classification === 'ambiguous') return 'multiple-properties'
  return 'invalid-url'
}

export function evidenceTone(classification: ReportEvidence['classification']): AdvancedMeasurementEvidence['tone'] {
  if (classification === 'assigned') return 'positive'
  if (classification === 'external') return 'neutral'
  if (classification === 'invalid') return 'negative'
  return 'caution'
}

interface AdvancedProjectTagPlan {
  targets: readonly unknown[]
  groups: readonly { parentGroupKey?: string }[]
}

/**
 * The public demo's header tag count line for a published advanced setup: every Property,
 * plus the top-level markets when the setup has any. Child groups are
 * navigation under a market, not markets of their own.
 */
export function advancedProjectTagDetail(plan: AdvancedProjectTagPlan): string {
  const properties = plan.targets.length
  const markets = plan.groups.filter(group => group.parentGroupKey === undefined).length
  const parts = [`${properties} ${properties === 1 ? 'property' : 'properties'}`]
  if (markets > 0) parts.push(`${markets} ${markets === 1 ? 'market' : 'markets'}`)
  return parts.join(' · ')
}
