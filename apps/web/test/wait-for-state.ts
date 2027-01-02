import { waitFor } from '@testing-library/react'

// renderHook has no DOM mutations to wake waitFor. Poll the hook state at a
// shorter interval while preserving React's act handling and the suite timeout.
export function waitForState<T>(read: () => T | Promise<T>) {
  return waitFor(read, { interval: 5 })
}
