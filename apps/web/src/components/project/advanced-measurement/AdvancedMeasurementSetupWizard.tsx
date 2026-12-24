import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'

import { cn } from '../../../lib/utils.js'
import { ToneBadge } from '../../shared/ToneBadge.js'
import { Button } from '../../ui/button.js'
import { ACTION, SetupHead } from './setup-parts.js'

export type AdvancedMeasurementSetupStep = 'import' | 'properties' | 'groups' | 'queries' | 'review'

const setupSteps: readonly { id: AdvancedMeasurementSetupStep; label: string }[] = [
  { id: 'import', label: 'Import' },
  { id: 'properties', label: 'Properties' },
  { id: 'groups', label: 'Groups' },
  { id: 'queries', label: 'Queries' },
  { id: 'review', label: 'Review and publish' },
]

export interface AdvancedMeasurementSetupWizardProps {
  currentStep: AdvancedMeasurementSetupStep
  hasDraft: boolean
  canEdit: boolean
  onDiscard?: () => void
  onStepChange?: (step: AdvancedMeasurementSetupStep) => void
  children: ReactNode
}

export function AdvancedMeasurementSetupWizard({
  currentStep,
  hasDraft,
  canEdit,
  onDiscard,
  onStepChange,
  children,
}: AdvancedMeasurementSetupWizardProps) {
  const previousStepRef = useRef<AdvancedMeasurementSetupStep | null>(null)
  const stepContentRef = useRef<HTMLDivElement>(null)
  const keepEditingRef = useRef<HTMLButtonElement>(null)
  const discardTriggerRef = useRef<HTMLButtonElement>(null)
  const wasDiscardArmedRef = useRef(false)
  const [discardArmed, setDiscardArmed] = useState(false)

  useEffect(() => {
    if (!hasDraft) setDiscardArmed(false)
  }, [hasDraft])

  useEffect(() => {
    const wasArmed = wasDiscardArmedRef.current
    wasDiscardArmedRef.current = discardArmed
    if (discardArmed) keepEditingRef.current?.focus()
    else if (wasArmed) discardTriggerRef.current?.focus()
  }, [discardArmed])

  useEffect(() => {
    const previousStep = previousStepRef.current
    previousStepRef.current = currentStep

    if (previousStep === null || previousStep === currentStep) return

    const heading = stepContentRef.current?.querySelector<HTMLElement>('h1, h2, h3, [role="heading"]')
    if (!heading) return

    heading.tabIndex = -1
    heading.focus()
  }, [currentStep])

  return (
    <div className="space-y-8">
      <SetupHead>{hasDraft ? (
        <div className="flex flex-wrap items-center gap-3">
          {canEdit && onDiscard ? discardArmed ? (
            <div className="flex flex-wrap items-center gap-3" role="group" aria-label="Confirm discard">
              <span className="text-copy-15 text-primary">Discard all unpublished changes?</span>
              <Button ref={keepEditingRef} type="button" variant="outline" className={ACTION} onClick={() => setDiscardArmed(false)}>
                Keep editing
              </Button>
              <Button type="button" variant="outline" className={cn(ACTION, 'text-negative')} onClick={onDiscard}>
                Discard unpublished changes
              </Button>
            </div>
          ) : (
            <>
              <ToneBadge tone="neutral">Draft</ToneBadge>
              <Button ref={discardTriggerRef} type="button" variant="outline" className={ACTION} onClick={() => setDiscardArmed(true)}>
                Discard changes
              </Button>
            </>
          ) : <ToneBadge tone="neutral">Draft</ToneBadge>}
        </div>
      ) : null}</SetupHead>

      <div role="group" aria-label="Advanced measurement setup progress">
        <ol className={cn('flex flex-wrap items-center gap-y-1', onStepChange ? 'gap-x-1' : 'gap-x-3')}>
          {setupSteps.map((step, index) => {
            const current = currentStep === step.id
            return (
              <li key={step.id} className="flex items-center gap-3">
                {onStepChange ? (
                  <button
                    type="button"
                    aria-current={current ? 'step' : undefined}
                    onClick={() => onStepChange(step.id)}
                    className={cn(
                      'inline-flex h-9 items-center rounded-lg px-3.5 text-copy-15-strong transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11',
                      current ? 'bg-(--picked) text-primary' : 'text-secondary hover:text-primary',
                    )}
                  >
                    {step.label}
                  </button>
                ) : (
                  // An editor moves with Back and Continue, so the steps read as a trail and not as tabs.
                  <>
                    {index > 0 ? <ChevronRight className="size-4 shrink-0 text-secondary" aria-hidden="true" /> : null}
                    <span aria-current={current ? 'step' : undefined} className={cn('text-copy-15-strong', current ? 'text-primary' : 'text-secondary')}>
                      {step.label}
                    </span>
                  </>
                )}
              </li>
            )
          })}
        </ol>
      </div>

      <div ref={stepContentRef}>{children}</div>
    </div>
  )
}
