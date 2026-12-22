// Reduce a mirrored comparison to the order ranks of its two operands.
// Each coordinate is arbitrary. Identical sign programs share a single lemma.
// Binary64 subtraction and compareText are checked in order.mjs. A fixed
// locale collation is a total preorder, so equivalent strings share a rank.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { lexicalSites } from './lexical.mjs'

function directionProof(pattern) {
  const args = []
  const steps = []
  let left = []
  let right = []
  let result = '0'
  for (let i = pattern.length - 1; i >= 0; i--) {
    const a = 'a' + i
    const b = 'b' + i
    args.unshift(a + ': int', b + ': int')
    // Compare the actual || chain of signed comparisons with a single
    // lexicographic comparison on the original rows' signed ranks.
    const [x, y] = pattern[i] === 'A' ? [a, b] : [b, a]
    result = 'if ' + x + ' < ' + y + ' then -1 else if ' + x + ' > ' + y + ' then 1 else ' + result
    const sign = pattern[i] === 'A' ? '' : '-'
    steps.push(`  LexicalStep(${sign + a}, ${sign + b}, [${left}], [${right}]);`)
    left.unshift(sign + a)
    right.unshift(sign + b)
  }
  return `
lemma LexicalOrder${pattern}(${args.join(', ')})
  ensures LexicalCompare([${left}], [${right}]) == (${result})
{
${steps.join('\n')}
}
`
}

export function lexicalProof() {
  const sites = lexicalSites()
  assert.ok(sites.length)
  const patterns = new Set()
  for (const { keys } of sites) {
    assert.ok(keys.length)
    patterns.add(keys.map(({ kind, direction }) => {
      assert.ok(['number', 'locale', 'text'].includes(kind), kind)
      assert.ok(direction === 1 || direction === -1)
      return direction === 1 ? 'A' : 'D'
    }).join(''))
  }
  console.log(`[prove] ${sites.length} sort callbacks, ${patterns.size} comparison patterns`)
  const prefix = readFileSync(new URL('./lexical.dfy', import.meta.url), 'utf8')
  return {
    lemmas: ['LexicalStep', 'LexicalPairs', 'LexicalTriples', ...Array.from(patterns, p => 'LexicalOrder' + p)],
    program: prefix + Array.from(patterns, directionProof).join(''),
  }
}
