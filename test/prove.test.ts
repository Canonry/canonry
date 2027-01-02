import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { autoAliasClaims, binary } from '../scripts/proofs/auto-alias.mjs'
import { cacheFolders, dafny, provide } from '../scripts/proofs/dafny.mjs'
import { proveEquivalences } from '../scripts/proofs/smt.mjs'
import { parseSignature, translate } from '../scripts/proofs/translate.mjs'
import { assumption, countProblem, verify } from '../scripts/proofs/verify.mjs'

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
export function mixed(s: string): boolean { return s === 1 }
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

it('accepts an exact contract and names each function that is loose, empty or broken, also inside a model', async () => {
  const failures = await verify([
    entry('tone(gained, lost)', contract),
    entry('reached(n)', ['outcome === (n >= 50)']),
    entry('tone(gained, lost)', contract.slice(0, 1), { id: 'loose' }),
    entry('tone(gained, lost)', ['outcome === outcome'], { id: 'empty' }),
    // The limit comes from the production file, so an old cutoff cannot pass.
    entry('reached(n)', ['outcome === (n >= 30)'], { id: 'moved' }),
  ], { models: async () => `
lemma Holds(n: int) ensures n < n + 1 {}
opaque ghost function {:induction false} Population(n: int): nat { n }
ghost predicate Measured(n: int) { 10 / n > 1 }
type MetricClass = n: int | n > 9
datatype HealthRow = HealthRow(n: nat := -1)
method Generated(n: int) returns (m: nat) { m := n; }
` })
  const brief = (messages: string[]) => messages.map(message => message.replace(file, '').split(/, so|\. (?:Read|See|Without|Add)/)[0])
  expect(brief(failures)).toEqual([
    '#reached (moved): the code breaks this contract.',
    '#tone (loose): the contract allows two different answers for the same input',
    '#tone (empty): the contract allows two different answers for the same input',
    // Not `Holds`, the lemma above them. Each file is the one that declares this name.
    'the proof model Population in scripts/proofs/health.dfy does not verify',
    'the proof model Measured in scripts/proofs/aggregation.dfy does not verify',
    'the proof model MetricClass in scripts/proofs/metrics.dfy does not verify',
    'the proof model HealthRow in scripts/proofs/health.dfy does not verify',
    'the proof model Generated in scripts/proofs/ does not verify',
  ])
  // `Open` misses a brace, and Dafny stops at the next line. `Guilty` and `Listed` are wrong themselves, before
  // their name. A model that Dafny cannot read hides no mistake in a rule, and neither run repeats the other.
  // Dafny only warns about a lemma without a body and about this quantifier. That does not blame the code, and
  // hides no error.
  const quantifier = 'forall(i: number, i + n === n + i)'
  const [open, guilty, listed, warned] = await Promise.all([
    verify([entry('mixed(s)', ['outcome === (s === "a")'])], {
      models: async () => 'lemma Open(n: int)\n{\n  if n > 0 {\n}\nghost predicate Measured(n: int) { n > 1 }\n',
    }),
    verify([entry('reached(n)', ['outcome === (n >= 30)', quantifier])], {
      models: async () => 'lemma Holds(n: int) ensures n < n + 1 {}\nghost lemma Guilty(n: int) ensures n < n + 1 {}\n',
    }),
    verify([entry('reached(n)', ['outcome === (n >= 50)'])], {
      models: async () => 'function Count(n: int): int { n }\nlemma {:fuel Count 2} Listed(n: int) ensures n < n + 1 {}\n',
    }),
    verify([entry('reached(n)', ['outcome === (n >= 50)', quantifier])], {
      models: async () => 'lemma Bare(n: int) ensures n > n + 1\nlemma Holds(n: int) ensures n < n + 1 {}\n',
    }),
  ])
  expect(brief(open)).toEqual(['#mixed: cannot be modelled', 'the proof model Open in scripts/proofs/ does not verify', 'Dafny failed with exit 2'])
  const warning = 'Dafny warns about #reached: Could not find a trigger for this quantifier'
  expect(brief(guilty)).toEqual([warning, '#reached: the code breaks this contract.', 'the proof model Guilty in scripts/proofs/ does not verify', 'Dafny failed with exit 2'])
  expect(brief(listed)).toEqual(['the proof model Listed in scripts/proofs/ does not verify', 'Dafny failed with exit 2'])
  expect(brief(warned)).toEqual([
    warning,
    'Dafny warns about the proof model Bare in scripts/proofs/: This ensures clause is part of a bodyless method',
    'Dafny failed with exit 2',
  ])
}, 180_000)

it('refuses a proof text that takes something for granted, and no word outside the code', async () => {
  for (const text of [
    '@Axiom lemma F() ensures false',
    'lemma F() ensures false { assume {:axiom} false; }',
    'method F() ensures false { expect false; }',
    'method F() ensures false decreases * { while true decreases * {} }',
    'lemma {:selective_checking} F() ensures false {}',
    'abstract module A { lemma F() ensures false }',
    'trait T { lemma F() ensures false }',
    'type Empty = n: int | n > 9 && n < 5 witness *',
    // None of these quotes opens a string.
    '// 5" wide\nlemma {:axiom} F() ensures false // 6" wide',
    '// wide\rlemma {:axiom} F() ensures false',
    'const q := \'"\' lemma {:axiom} F() ensures false const r := \'"\'',
    'const q := @"\\" lemma {:axiom} F() ensures false const r := ""',
    '/* " */ lemma {:axiom} F() ensures false // "',
    '/* /* */ " */ lemma {:axiom} F() ensures false // "',
    'function f(c\': char): string { [c\',\'"\'] } lemma {:axiom} F() ensures false // "',
    'const q := [\'😀\',\'"\'] lemma {:axiom} F() ensures false // "',
  ]) expect(assumption(text), text).toBeTruthy()
  expect(assumption('/* We assume "nothing. */ lemma F() ensures "assume \\" axiom" != "" && \'"\' != \'a\' {} // "requires')).toBeUndefined()
  await expect(verify([entry('reached(n)', ['outcome === (n >= 50)'])], { models: async () => 'include "other.dfy"' }))
    .rejects.toThrow('would rest on an assumption, `include`')
}, 60_000)

it('converts a whole number only beside a fraction, and refuses a number that JavaScript rounds', () => {
  const share = binary('*', '0.25', 'named')
  const below = binary('<', 'cased', share)
  expect([share, below]).toEqual(['(* 0.25 (to_real named))', '(< (to_real cased) (* 0.25 (to_real named)))'])
  // A text is no number, even when a condition beside it has a fraction.
  const status = `(ite ${below} "lowercase" "")`
  expect(binary('=', '"apply"', status)).toBe(`(= "apply" ${status})`)
  const code = readFileSync(join(import.meta.dirname, '../packages/contracts/src/competitor-auto-aliases.ts'), 'utf8')
  const claims = (value: string) => {
    writeFileSync(join(dir, 'aliases.ts'), code.replace('< AUTO_ALIAS_MIN_NAME_CASED_SHARE *', `< ${value} *`))
    return autoAliasClaims(join(dir, 'aliases.ts')).map(({ actual }) => actual).join()
  }
  expect(claims('0.5')).toContain('(* 0.5 (to_real namingAnswers))')
  expect(() => claims('0.07')).toThrow('0.07 is not a whole number of quarters')
})

it('takes a claim for proved only when Z3 reads the same text and finds no counterexample', async () => {
  // All false in JavaScript. Z3 finds no counterexample for what it reads instead.
  const misread = {
    'a NUL': ['"a\0b"', '"a"'],
    'a comment': ['q q)) ;', '(+ q 1)'],
    'a doubled quote': ['(str.len "a""b")', '3'],
    'a glued date': ['2026-12-23', '2026-12-24'],
    'a glued operator': ['(* 2 3-1)', '(- 6)'],
    'a letter outside ASCII': ['(str.len "é")', '2'],
    'an escape': ['"\\u{61}"', '"a"'],
    'an exclamation mark': ['(! flag)', 'flag'],
    'two terms': ['(+ q 1)', 'q q'],
  }
  const mixed = {
    'a double beside a whole number': ['x', 'q'],
    'a flag as a number': ['(= flag 1)', 'flag'],
    'a whole number as a double': ['(fp.lt x q)', 'flag'],
    'a whole number in a double function': ['(divide x q)', 'x'],
  }
  const claims = Object.entries({ good: ['(+ q 1)', '(+ 1 q)'], wrong: ['q', '(+ q 1)'], ...mixed, ...misread })
    .map(([name, [actual, expected]]) => ({ name, variables: { q: 'Int', flag: 'Bool', x: 'Float64' }, actual, expected }))
  const failures = await proveEquivalences(dafny(), claims, dir)
  expect(failures?.sort()).toEqual([
    ...Object.keys(mixed).map(name => expect.stringMatching(new RegExp(`^Failed to prove ${name}, which mixes types: .*(?:\\bsorts?\\b|declared:)`, 'i'))),
    expect.stringMatching(/^Failed to prove wrong: sat .*define-fun q/),
    ...Object.keys(misread).map(name => expect.stringMatching(`^Z3 would misread ${name}\\. `)),
  ])
}, 60_000)

it.skipIf(process.platform === 'win32')('stops Dafny after 11 silent minutes, not after 11 minutes, and names the proof', async () => {
  // A wrapper script whose child holds the output open. One solver died and Dafny saw it.
  // Then each proof lasts until its file is gone. The run for the models ends at once, without an error line.
  writeFileSync(join(dir, 'hangs'), `#!/bin/sh
[ "$1" = --version ] && exec echo 4.11.0
case "$*" in *models.dfy) echo 'Verified 0/1 symbols. Waiting for Model to verify.'; exit 4;; esac
(echo 'rules.dfy(99,1): Error: Internal error occurred during verification: Pipe is broken.'
for proof in First Second Third; do
  echo "Verified 0/3 symbols. Waiting for $proof to verify."
  touch '${dir}/'$proof
  while [ -e '${dir}/'$proof ]; do sleep 0.05; done
done)
exit 1`, { mode: 0o755 })
  vi.stubEnv('DAFNY_PATH', join(dir, 'hangs'))
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  onTestFinished(() => { vi.useRealTimers(); vi.unstubAllEnvs() })
  const failures = verify([entry('reached(n)', ['outcome === (n >= 50)'])], { models: async () => 'lemma Model() {}' })
  // The first count comes within a minute, so 12 of them are at least 11 minutes.
  for (const [proof, counts] of [['First', 11], ['Second', 11], ['Third', 12]] as const) {
    await vi.waitFor(() => statSync(join(dir, proof)), 60_000)
    await new Promise(setImmediate) // The line above the file has now been read.
    for (let count = 0; count < counts; count++) vi.advanceTimersToNextTimer()
    if (proof === 'Third') expect(await failures).toEqual([
      expect.stringContaining(`Dafny could not decide ${file}#reached (Internal error `),
      expect.stringMatching(/^Dafny stopped at Third: no output for 11 minutes\. /),
      'Dafny failed with exit 4 at Model',
    ])
    rmSync(join(dir, proof))
  }
}, 90_000)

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
