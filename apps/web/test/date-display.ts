import { onTestFinished, vi } from 'vitest'

/**
 * Pins the clock to noon UTC on Dec 20, 2026 for one test, faking only
 * `Date`. That instant is in 2026 in every time zone and comes after every
 * fixture day.
 *
 * The dashboard prints a day without its year inside the current year
 * ("Jul 1") and with it in any other ("Jul 1, 2025"). The fixtures are 2026
 * days, so with the clock pinned a test can expect "Jul 1" whatever year the
 * suite runs in, and it still fails if a date goes back to always printing
 * its year. Call it first in the test, before anything renders.
 */
export function pinClockIn2026(): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-20T12:00:00.000Z'))
  onTestFinished(() => { vi.useRealTimers() })
}
