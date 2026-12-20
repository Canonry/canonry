import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { parseSignature, translate } from '../scripts/proofs/translate.mjs'
import { countProblem, verify } from '../scripts/proofs/verify.mjs'

let dir: string
let file: string
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'canonry-prove-test-'))
  file = join(dir, 'rules.ts')
  writeFileSync(file, `
const LIMIT = 50
function helper(n: number): boolean { return n > 1 }
export function tone(gained: number, lost: number): string { return gained > lost ? 'up' : lost > gained ? 'down' : 'flat' }
export function reached(n: number): boolean { return n >= LIMIT }
export function calls(n: number): boolean { return helper(n) }
export function casts(n: number | null): boolean { return (n as number) < 300 }
`)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const entry = (signature: string, ensures: string[], options = {}) => ({ file, ...parseSignature(signature), ensures, ...options })
const contract = ['(outcome === "up") === (gained > lost)', '(outcome === "down") === (lost > gained)', '(outcome === "flat") === (gained === lost)']

it('accepts an exact contract and names each function whose contract is loose, empty or broken', async () => {
  const failures = await verify([
    entry('tone(gained, lost)', contract),
    entry('reached(n)', ['outcome === (n >= 50)']),
    entry('tone(gained, lost)', contract.slice(0, 1), { id: 'loose' }),
    entry('tone(gained, lost)', ['outcome === outcome'], { id: 'empty' }),
    // The limit comes from the production file, so an old cutoff cannot pass.
    entry('reached(n)', ['outcome === (n >= 30)'], { id: 'moved' }),
  ])
  expect(failures.map(failure => failure.slice(file.length, failure.indexOf(',') > 0 ? failure.indexOf(',') : undefined))).toEqual([
    '#reached (moved): the code breaks this contract.',
    '#tone (loose): the contract allows two different answers for the same input',
    '#tone (empty): the contract allows two different answers for the same input',
  ])
}, 180_000)

it.each([
  ['swapped parameters', 'tone(lost, gained)', contract, {}, 'The parameters are now (gained, lost). Check every caller'],
  ['a call to a helper', 'calls(n)', ['outcome === (n > 1)'], {}, 'helper is not a constant. Calls to other functions are not supported'],
  ['a cast that hides null', 'casts(n)', ['outcome === (n !== null && n < 300)'], {}, 'Type casts are not supported'],
  ['a contract that names the function', 'reached(n)', ['outcome === reached(n)'], {}, 'The contract uses reached, which is not a parameter'],
  ['a mistyped option', 'reached(n)', ['outcome === (n >= 50)'], { uniqe: 'sign' }, 'Unknown option uniqe'],
])('refuses %s', async (_case, signature, ensures, options, message) => {
  await expect(translate([entry(signature, ensures, options)])).rejects.toThrow(`${file}#${parseSignature(signature).name}: ${message}`)
})

it('refuses a registry whose size differs from the reviewed count', () => {
  expect(countProblem(51, 51)).toBeUndefined()
  expect(countProblem(50, 51)).toMatch(/^PROOF_COUNT_CHANGED: .* lists 51 proofs, the registry has 50\. Restore the missing proof/)
  expect(countProblem(52, 51)).toMatch(/^PROOF_COUNT_CHANGED: .* Raise "proofs" to 52\.$/)
})
