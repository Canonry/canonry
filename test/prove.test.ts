import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { cacheFor } from '../scripts/proofs/dafny.mjs'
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
export function narrows(s: string): boolean { return (s as 'a' | 'b') === 'a' }
export function first(n: number): boolean { return second(n) }
export function second(n: number): boolean { return first(n) }
export function member(m: string): boolean { return m in ['a', 'b'] }
export function listed(m: string): boolean { return ['a', 'b'].includes(m) }
`)
})
afterAll(() => rmSync(dir, { recursive: true, force: true }))

it('shares one Dafny per user, and keeps it in this checkout only where that user has no usable home', () => {
  const checkout = resolve(import.meta.dirname, '../node_modules/.cache')
  const shared = join(dir, 'home', process.platform === 'win32' ? 'AppData/Local' : '.cache', 'canonry')
  const at = (home: string, env = {}) => cacheFor('dafny/dafny', env, () => join(dir, home))
  expect(cacheFor('dafny/dafny', {}).startsWith(homedir())).toBe(false) // A test's HOME is a throwaway folder.
  expect(at('home')).toBe(shared)
  expect(at('rules.ts')).toBe(checkout) // A file, so no folder fits in it.
  expect(at('home', { XDG_CACHE_HOME: join(dir, 'xdg') })).toBe(join(dir, 'xdg/canonry'))
  expect(cacheFor('dafny/dafny', {}, () => { throw new Error('no account') })).toBe(checkout)
  if (process.platform !== 'win32' && process.getuid?.() !== 0) { // Those two write to read-only folders.
    chmodSync(shared, 0o555)
    expect(at('home')).toBe(checkout)
    chmodSync(shared, 0o755)
    mkdirSync(join(shared, 'dafny/dafny'), { recursive: true })
    chmodSync(shared, 0o555)
    expect(at('home')).toBe(shared) // Installed already, so nothing to write.
    chmodSync(shared, 0o755)
  }
})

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
  ['a sign-only contract on a non-comparator', 'tone(gained, lost)', contract, { unique: 'sign' }, "unique: 'sign' is only for a sort comparator"],
  // JavaScript's `in` tests property keys, so this is always false; the prover reads it as membership.
  ['`in` on a list', 'member(m)', ['outcome === (m === "a" || m === "b")'], {}, "uses `in`, which tests property keys in JavaScript"],
])('refuses %s', async (_case, signature, ensures, options, message) => {
  await expect(translate([entry(signature, ensures, options)])).rejects.toThrow(`${file}#${parseSignature(signature).name}: ${message}`)
})

it('reads another proved function only when the contracts do not depend on each other in a circle', async () => {
  const helper = entry('helper(n)', ['outcome === (n > 1)'])
  // Controls: a proved helper may be called and named; a cast of a value that cannot be null is kept.
  await expect(translate([helper, entry('calls(n)', ['outcome === helper(n)']), entry('narrows(s)', ['outcome === (s === "a")'])])).resolves.toContain('function calls(')
  // Control for the `in` refusal: the same membership written with includes translates.
  await expect(translate([entry('listed(m)', ['outcome === (m === "a" || m === "b")'])])).resolves.toContain('function listed(')
  await expect(translate([entry('first(n)', ['outcome === second(n)']), entry('second(n)', ['outcome === first(n)'])]))
    .rejects.toThrow(`${file}#first: The contracts of first -> second -> first read each other in a circle`)
  await expect(translate([entry('helper(n)', ['outcome === (n > 1)'], { unique: 'sign' }), entry('calls(n)', ['outcome === helper(n)'])]))
    .rejects.toThrow(`${file}#calls: The contract uses helper, which is not a parameter`)
})

it('refuses proof counts that differ from the reviewed budget', () => {
  expect(countProblem('rules', 307, 307)).toBeUndefined()
  expect(countProblem('rules', 306, 307)).toMatch(/^PROOF_COUNT_CHANGED: .* lists 307 rules, the proofs have 306\. Restore the missing proof, or lower "rules"/)
  expect(countProblem('lemmas', 169, 168)).toMatch(/^PROOF_COUNT_CHANGED: .* Raise "lemmas" to 169\.$/)
})
