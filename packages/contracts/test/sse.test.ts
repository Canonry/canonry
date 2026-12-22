import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { createSseParser, parseSseText } from '../src/sse.js'

describe('SSE parser', () => {
  it('joins data lines, keeps event types and ids, and skips comments', () => {
    const { events, unterminated } = parseSseText(': keep-alive\nevent: delta\nid: 7\ndata: {"a":\ndata: 1}\n\ndata: plain\n\n')
    expect(events).toEqual([
      { event: 'delta', data: '{"a":\n1}', id: '7' },
      { event: null, data: 'plain', id: '7' },
    ])
    expect(unterminated).toBe(false)
  })

  it('dispatches complete data across arbitrary chunks and discards comments, pings and incomplete tails', () => {
    const input = 'data: one\r\n\r\nevent: ping\n\n: keepalive\nid: 7\nevent: delta\ndata: two\rdata: three\r\r'
    const expected = [{ event: null, data: 'one', id: null }, { event: 'delta', data: 'two\nthree', id: '7' }]
    fc.assert(fc.property(fc.integer({ min: 1, max: input.length }), fc.boolean(), (size, incomplete) => {
      const parser = createSseParser()
      const stream = incomplete ? input + 'data: cut off' : input
      const events = []
      for (let i = 0; i < stream.length; i += size) {
        events.push(...parser.push(stream.slice(i, i + size)))
        if (i + size <= 'data: one\r\n'.length) expect(events).toEqual([])
      }
      expect(events).toEqual(expected)
      expect(parser.end()).toEqual({ unterminated: incomplete })
    }), { seed: 7, numRuns: 14, examples: [[1, false], [10, true], [input.length, false]] })
    expect(parseSseText('data: done\n\ndata: cut off')).toEqual({
      events: [{ event: null, data: 'done', id: null }], unterminated: true,
    })
  })
})
