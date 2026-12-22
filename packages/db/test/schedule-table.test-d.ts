import { SchedulableRunKinds } from '@canonry/canonry-contracts'
import { expectTypeOf } from 'vitest'
import { integrationSchedules, schedules, scheduleTableForKind, scheduleTableForRow } from '../src/schema.js'

// A kind written in code must be a schedulable kind, so a typo does not
// compile and quietly select the legacy table.
// @ts-expect-error 'ga_sync' is not a schedulable kind.
expectTypeOf(scheduleTableForKind).toBeCallableWith('ga_sync')
expectTypeOf(scheduleTableForKind(SchedulableRunKinds['ga-sync'])).toEqualTypeOf<typeof integrationSchedules | typeof schedules>()
// A stored row may carry a kind this build does not know.
expectTypeOf(scheduleTableForRow).toBeCallableWith({ kind: 'kind-from-a-newer-server' })
