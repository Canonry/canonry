import { refreshKinds, SchedulableRunKinds } from '@canonry/canonry-contracts'
import { expect, it } from 'vitest'
import { integrationSchedules, schedules, scheduleTableForKind, scheduleTableForRow } from '../src/schema.js'

it('keeps legacy-known kinds and unknown stored kinds in the legacy table', () => {
  const legacy = [SchedulableRunKinds['data-refresh'], SchedulableRunKinds['gbp-sync'], SchedulableRunKinds['ads-sync'], SchedulableRunKinds['answer-visibility']]
  for (const kind of legacy) expect(scheduleTableForKind(kind)).toBe(schedules)
  const independent = refreshKinds.filter(kind => kind !== SchedulableRunKinds['gbp-sync'] && kind !== SchedulableRunKinds['ads-sync'])
  expect(independent).toHaveLength(7)
  for (const kind of independent) {
    expect(scheduleTableForKind(kind)).toBe(integrationSchedules)
    expect(scheduleTableForRow({ kind })).toBe(integrationSchedules)
  }
  // Only the seven independent kinds were ever written to integration_schedules.
  expect(scheduleTableForRow({ kind: 'kind-from-a-newer-server' })).toBe(schedules)
})
