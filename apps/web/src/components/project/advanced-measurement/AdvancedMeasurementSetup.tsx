import { AdvancedMeasurementImportStep, type AdvancedMeasurementImportStepProps } from './SetupImport.js'
import { AdvancedMeasurementPropertiesStep, type AdvancedMeasurementPropertiesStepProps } from './SetupProperties.js'
import { AdvancedMeasurementQueriesStep, type AdvancedMeasurementQueriesStepProps } from './SetupQueries.js'
import { AdvancedMeasurementReviewStep, type AdvancedMeasurementReviewStepProps } from './SetupReview.js'
import { AdvancedMeasurementSetupWizard } from './AdvancedMeasurementSetupWizard.js'
import type { AdvancedMeasurementSetupStep, SetupStepStatuses } from './setup-steps.js'

interface SetupBaseProps {
  statuses: SetupStepStatuses
  hasDraft: boolean
  canEdit: boolean
  isBusy: boolean
  onDiscard?: () => void
  onStepChange: (step: AdvancedMeasurementSetupStep) => void
}

export type AdvancedMeasurementSetupProps = SetupBaseProps & (
  | { currentStep: 'import'; pages: Omit<AdvancedMeasurementImportStepProps, 'access'> }
  | { currentStep: 'properties'; properties: Omit<AdvancedMeasurementPropertiesStepProps, 'access'> }
  | { currentStep: 'queries'; queries: Omit<AdvancedMeasurementQueriesStepProps, 'access'> }
  | { currentStep: 'review'; review: Omit<AdvancedMeasurementReviewStepProps, 'access'> }
)

function stepContent(props: AdvancedMeasurementSetupProps) {
  const access = props.canEdit ? 'editor' as const : 'viewer' as const

  if (props.currentStep === 'import') return <AdvancedMeasurementImportStep {...props.pages} access={access} />
  if (props.currentStep === 'properties') return <AdvancedMeasurementPropertiesStep {...props.properties} access={access} />
  if (props.currentStep === 'queries') return <AdvancedMeasurementQueriesStep {...props.queries} access={access} />
  return <AdvancedMeasurementReviewStep {...props.review} access={access} />
}

export function AdvancedMeasurementSetup(props: AdvancedMeasurementSetupProps) {
  return (
    <AdvancedMeasurementSetupWizard
      currentStep={props.currentStep}
      statuses={props.statuses}
      hasDraft={props.hasDraft}
      canEdit={props.canEdit}
      isBusy={props.isBusy}
      onDiscard={props.onDiscard}
      onStepChange={props.onStepChange}
    >
      {stepContent(props)}
    </AdvancedMeasurementSetupWizard>
  )
}
