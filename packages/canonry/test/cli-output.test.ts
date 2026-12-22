import { describe, it, expect, vi } from 'vitest'
import { emitJsonl } from '../src/cli-output.js'

function captureStdout(fn: () => void): string {
  let buf = ''
  const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    buf += String(chunk)
    return true
  })
  try {
    fn()
  } finally {
    spy.mockRestore()
  }
  return buf
}

describe('emitJsonl', () => {
  it('writes iterable rows as compact, newline-terminated JSON, including nested values', () => {
    function* records() {
      yield { id: 'x' }
      yield { id: 'y', nested: { deep: [1, 2] } }
    }
    const out = captureStdout(() => emitJsonl(records()))
    expect(out).toBe('{"id":"x"}\n{"id":"y","nested":{"deep":[1,2]}}\n')
  })

  it('prints nothing for empty input (so "no records" stays distinct from failure)', () => {
    const out = captureStdout(() => emitJsonl([]))
    expect(out).toBe('')
  })
})
