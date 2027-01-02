/** Preview, upsert and declarative config require exactly one clock. */
export function hasOneScheduleTiming(schedule: { preset?: string; cron?: string; recurrence?: unknown }): boolean {
  return oneTimingSelected(schedule.preset !== undefined, schedule.cron !== undefined, schedule.recurrence !== undefined)
}

function oneTimingSelected(preset: boolean, cron: boolean, recurrence: boolean): boolean {
  if (recurrence) return !preset && !cron
  return preset !== cron
}

export const oneScheduleTimingMessage = { message: 'Exactly one of "preset", "cron", or "recurrence" must be provided' }
