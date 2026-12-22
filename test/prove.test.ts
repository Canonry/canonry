import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { cacheFolders, provide } from '../scripts/proofs/dafny.mjs'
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

it('keeps Dafny in one folder per user, then in this checkout', () => {
  const checkout = join(import.meta.dirname, '../node_modules/.cache')
  const home = () => join(dir, 'home')
  expect(cacheFolders({}, home)).toEqual([join(home(), process.platform === 'win32' ? 'AppData/Local' : '.cache', 'canonry'), checkout])
  for (const name of ['XDG_CACHE_HOME', 'LOCALAPPDATA']) expect(cacheFolders({ [name]: dir }, home)).toEqual([join(dir, 'canonry'), checkout])
  expect(cacheFolders({ XDG_CACHE_HOME: 'relative' }, home)).toEqual([checkout])
  expect(cacheFolders({}, () => { throw new Error('no account') })).toEqual([checkout])
  expect(cacheFolders({})[0]).not.toContain(process.env.HOME) // A test's HOME is a throwaway folder.
})

it.skipIf(process.platform === 'win32')('installs only the pinned archive, in the first folder that takes it', () => {
  // A zip of dafny/dafny, which has mode 755 and holds the word Dafny.
  writeFileSync(join(dir, 'zip'), 'UEsDBBQAAAAIAAAAIQDRoTZ2BwAAAAUAAAALAAAAZGFmbnkvZGFmbnlzSUzLqwQAUEsBAhQDFAAAAAgAAAAhANGhNnYHAAAABQAAAAsAAAAAAAAAAAAAAO0BAAAAAGRhZm55L2RhZm55UEsFBgAAAAABAAEAOQAAADAAAAAAAA==', 'base64')
  const digest = '5fbc2055e59e5c2f00be5da7cee309866f08e15c54eaeabb6b2398f2451b55d0'
  writeFileSync(join(dir, 'curl'), `#!/bin/sh\n/bin/cp '${dir}/zip' "$9"`, { mode: 0o755 }) // The ninth argument is the -o file.
  vi.stubEnv('PATH', dir)
  onTestFinished(() => { vi.unstubAllEnvs() })
  const [cache, next] = [join(dir, 'cache'), join(dir, 'next')]
  expect(() => provide('release', 'another digest', [cache, next])).toThrow('Dafny archive checksum mismatch')
  expect([readdirSync(cache), existsSync(next)]).toEqual([[], false])
  const binary = provide('release', digest, [file, cache]) // No folder fits in a file.
  expect([binary, readdirSync(cache)]).toEqual([join(cache, 'release/dafny'), ['release']])
  expect([readFileSync(binary, 'utf8'), statSync(binary).mode & 0o700]).toEqual(['Dafny', 0o700])
  writeFileSync(join(dir, 'curl'), '#!/bin/sh\nexit 6') // Offline.
  expect(provide('release', digest, [next, cache])).toBe(binary)
  writeFileSync(join(dir, 'curl'), '#!/bin/sh\nexit 23') // No room for the download.
  expect(() => provide('another', digest, [cache, next])).toThrow(next)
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
