import { beforeEach, vi } from 'vitest'
import * as telemetry from '../../src/telemetry.js'

// Keep the real outcome validation and capture events only for this test.
export function captureTelemetryEvents() {
  const events = vi.fn()
  beforeEach(() => {
    events.mockReset()
    const sink = vi.spyOn(telemetry, 'trackEvent').mockImplementation(events)
    return () => { sink.mockRestore() }
  })
  return events
}
