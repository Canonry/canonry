import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => { vi.useRealTimers() })

it('rejects clearing a faked immediate once real timers are back', () => {
  vi.useFakeTimers()
  const faked = setImmediate(() => {})
  vi.useRealTimers()
  expect(() => clearImmediate(faked)).toThrow(/created by fake timers/)
})

it('still clears real immediates, and faked ones while timers are faked', async () => {
  const ran = vi.fn()
  clearImmediate(setImmediate(ran))
  clearImmediate(undefined)
  await new Promise(resolve => setImmediate(resolve))
  vi.useFakeTimers()
  clearImmediate(setImmediate(ran))
  vi.runAllTimers()
  expect(ran).not.toHaveBeenCalled()
})
