import { useEffect, useRef, useState, type ReactNode } from 'react'

import { cn } from '../../../lib/utils.js'
import { ToneBadge } from '../../shared/ToneBadge.js'
import { Button } from '../../ui/button.js'
import { ACTION, SetupHead, StepMark } from './setup-parts.js'
import { SETUP_STEPS, type AdvancedMeasurementSetupStep, type SetupStepStatuses } from './setup-steps.js'

export interface AdvancedMeasurementSetupWizardProps {
  currentStep: AdvancedMeasurementSetupStep
  statuses: SetupStepStatuses
  hasDraft: boolean
  canEdit: boolean
  /** While a change is being saved the step stays open, so that a form can say if it was not saved. */
  isBusy: boolean
  onDiscard?: () => void
  onStepChange: (step: AdvancedMeasurementSetupStep) => void
  children: ReactNode
}

/** What a step's mark says, for someone who cannot see it. Its note already says what needs a fix. */
const STATE_WORDS = { done: 'Done', fix: '', open: '' } as const

export function AdvancedMeasurementSetupWizard({
  currentStep,
  statuses,
  hasDraft,
  canEdit,
  isBusy,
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
              <Button type="button" variant="outline" className={cn(ACTION, 'text-negative')} disabled={isBusy} onClick={onDiscard}>
                Discard unpublished changes
              </Button>
            </div>
          ) : (
            <>
              <ToneBadge tone="neutral">Draft</ToneBadge>
              <Button ref={discardTriggerRef} type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={() => setDiscardArmed(true)}>
                Discard changes
              </Button>
            </>
          ) : <ToneBadge tone="neutral">Draft</ToneBadge>}
        </div>
      ) : null}</SetupHead>

      <nav aria-label="Setup steps" className="border-b border-(--line-row)">
        <ol className="flex flex-wrap gap-x-9">
          {SETUP_STEPS.map((step, index) => {
            const current = currentStep === step.id
            const { state, note, locked = false } = statuses[step.id]
            return (
              <li key={step.id}>
                <button
                  type="button"
                  aria-current={current ? 'step' : undefined}
                  disabled={isBusy || (locked && !current)}
                  onClick={() => onStepChange(step.id)}
                  className={cn(
                    '-mb-px flex h-12 items-center gap-2 border-b-2 text-copy-15-strong transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:cursor-not-allowed',
                    current ? 'border-(--ds-gray-1000) text-primary' : 'border-transparent text-secondary enabled:hover:text-primary',
                    !current && state !== 'open' && 'text-primary',
                  )}
                >
                  <StepMark state={state} number={index + 1} current={current} />
                  {step.label}
                  {note ? <span className={cn('text-copy-14 font-normal tabular-nums', state === 'fix' ? 'text-caution' : 'text-secondary')}>{note}</span> : null}
                  {STATE_WORDS[state] ? <span className="sr-only">{STATE_WORDS[state]}</span> : null}
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      <div ref={stepContentRef}>{children}</div>
    </div>
  )
}
