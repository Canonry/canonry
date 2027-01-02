import { vi } from 'vitest'

// Local queues hand work to setImmediate or a promise. Observe completion
// promptly while keeping the normal timeout for slow or contended workers.
export function waitForDispatch(check: () => void, options?: { timeout: number }) {
  return vi.waitFor(check, { interval: 5, ...options })
}
