import type { ComponentProps } from 'react'
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { AdvancedMeasurementSetupWizard } from '../src/components/project/advanced-measurement/AdvancedMeasurementSetupWizard.js'
import type { SetupStepStatuses } from '../src/components/project/advanced-measurement/setup-steps.js'

afterEach(cleanup)

const statuses: SetupStepStatuses = {
  import: { state: 'done', note: '215 pages' },
  properties: { state: 'fix', note: '2 to fix' },
  queries: { state: 'open' },
  review: { state: 'open', locked: true },
}
const headings = { import: 'Add Properties', properties: 'Properties', queries: 'Queries', review: 'Review and publish' }

function renderWizard(overrides: Partial<ComponentProps<typeof AdvancedMeasurementSetupWizard>> = {}) {
  const element = (next: typeof overrides) => {
    const props = { currentStep: 'properties' as const, statuses, hasDraft: true, canEdit: true, isBusy: false, onDiscard: vi.fn(), onStepChange: vi.fn(), ...overrides, ...next }
    return <AdvancedMeasurementSetupWizard {...props}><h2>{headings[props.currentStep]}</h2></AdvancedMeasurementSetupWizard>
  }
  const view = render(element({}))
  return (next: typeof overrides) => view.rerender(element(next))
}

test('says in words where each step stands, and opens every step that is not locked', () => {
  const onStepChange = vi.fn()
  const update = renderWizard({ onStepChange })
  const steps = within(screen.getByRole('navigation', { name: 'Setup steps' })).getAllByRole('button')
  expect(steps.map(step => step.textContent)).toEqual(['Import215 pagesDone', '2Properties2 to fix', '3Queries', '4Review'])
  expect(steps.map(step => step.getAttribute('aria-current'))).toEqual([null, 'step', null, null])
  for (const step of steps) fireEvent.click(step)
  expect(onStepChange.mock.calls).toEqual([['import'], ['properties'], ['queries']])
  // Someone else can empty the setup while Review is open.
  update({ currentStep: 'review' })
  expect(steps[3]).toHaveProperty('disabled', false)
  // A form can still answer that its change was not saved.
  update({ isBusy: true })
  for (const button of screen.getAllByRole('button')) expect(button, button.textContent!).toHaveProperty('disabled', true)
})

test('moves focus to the heading of a step that opens, and leaves it alone on the first one', () => {
  const update = renderWizard()
  expect(document.activeElement).toBe(document.body)
  update({ currentStep: 'queries' })
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Queries' }))
})

test('discards a draft only once it is confirmed, and never for a viewer', () => {
  const onDiscard = vi.fn()
  const update = renderWizard({ onDiscard })
  const button = (name: string) => screen.getByRole('button', { name })
  fireEvent.click(button('Discard changes'))
  expect(document.activeElement).toBe(button('Keep editing'))
  fireEvent.click(button('Keep editing'))
  expect(document.activeElement).toBe(button('Discard changes'))
  expect(onDiscard).not.toHaveBeenCalled()
  fireEvent.click(button('Discard changes'))
  fireEvent.click(button('Discard unpublished changes'))
  expect(onDiscard).toHaveBeenCalledTimes(1)

  update({ canEdit: false })
  expect(screen.getByText('Draft')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /discard/i })).toBeNull()
})
