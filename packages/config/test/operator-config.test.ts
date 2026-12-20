import fc from 'fast-check'
import { expect, it } from 'vitest'
import { resolveOperatorApiKeyIds } from '../src/index.js'

it('keeps first occurrence order and rejects a malformed entry even in an otherwise valid operator list', () => {
  const parse = (ids: string) => resolveOperatorApiKeyIds({ CANONRY_OPERATOR_KEY_IDS: ids })
  expect(resolveOperatorApiKeyIds({})).toEqual([])
  expect(parse(' ')).toEqual([])
  const allowed = 'a'.repeat(256)
  const max = [allowed, ...Array.from({ length: 99 }, (_, i) => 'key_' + i)]
  const error = 'CANONRY_OPERATOR_KEY_IDS must contain at most 100 comma-separated API key IDs (letters, digits, underscores, hyphens; no wildcards).'
  expect(parse(max.join(','))).toEqual(max)
  expect(() => parse([...max, 'extra'].join(','))).toThrow(error)
  expect(() => parse(allowed + 'a')).toThrow(error)

  const ids = fc.array(fc.stringMatching(/^[\w-]{1,24}$/), { minLength: 1, maxLength: 10 })
  fc.assert(fc.property(ids, fc.constantFrom('*', 'key 1', 'key\n1', ''), (keys, invalid) => {
    const list = [...keys, keys[0]!].join(', ')
    expect(parse(list)).toEqual(keys.filter((key, i) => keys.indexOf(key) === i))
    expect(() => parse(invalid + ',' + list)).toThrow(error)
    expect(() => parse(list + ',' + invalid)).toThrow(error)
  }), {
    seed: 481, numRuns: 12,
    examples: [[['key_first', 'second-id'], '*'], [['key_1'], ''], [['key_1'], 'key 1'], [['key_1'], 'key\n1']],
  })
})
