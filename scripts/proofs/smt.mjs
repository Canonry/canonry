// Equivalence checks, each in its own solver process, so an answer, a warning or a
// crash belongs to one claim. Only UNSAT for the negated claim is a proof. Unknown,
// a solver diagnostic, a missing result or a deadline fails the gate.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, realpathSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

// For each claim here and each Dafny proof. The solver counts its own work, and a
// proof takes the same amount on a busy machine as on an idle one. A clock would
// fail a proof that holds. The hardest one takes 15 million units.
export const WORK_LIMIT = 50_000_000
// Only for a solver that hangs.
export const DEADLINE_MINUTES = 10
export const UNDECIDED = 'It is not proved, and not shown to be wrong. At the resource limit, simplify it or raise WORK_LIMIT in scripts/proofs/smt.mjs.'

function solver(dafny) {
  if (process.env.Z3_PATH) return process.env.Z3_PATH
  const bin = join(dirname(realpathSync(dafny)), 'z3', 'bin')
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const z3 = join(bin, 'z3-4.14.1' + suffix)
  assert.ok(existsSync(z3), 'Set Z3_PATH to Z3 4.14.1 from the Dafny 4.11.0 distribution')
  return z3
}

// What Z3 reads as one token, with an apostrophe for each string. It splits `1-2` into `1` and `-2`.
const TOKEN = /^(?:[()']|-?\d+(?:\.\d+)?|#x[\da-f]+|#b[01]+|(?!-?\d)[\w~@$%^&*+=<>.?/-]+)$/i

/**
 * Whether Z3 reads `side` as one term, character for character. It decodes escapes, stops at a
 * NUL, splits glued text and skips a `!`, so without this check a false claim could come out as proved.
 */
function readsAsWritten(side) {
  if (/\\|[^\n\x20-\x7e]/.test(side)) return false
  const tokens = side.replace(/"[^"]*"/g, '\'').match(/[()]|[^\s()]+/g) ?? []
  let depth = 0
  // Only the last token may complete the term.
  return tokens.length > 0 && tokens.every((token, index) => {
    if (token === '(') depth++
    if (token === ')') depth--
    return TOKEN.test(token) && (index === tokens.length - 1 ? depth === 0 : depth > 0)
  })
}

/** Returns one message for each claim that is not proved, or nothing. */
export async function proveEquivalences(dafny, claims, cwd) {
  const z3 = solver(dafny)
  if (process.env.Z3_PATH) {
    assert.match(execFileSync(z3, ['-version'], { encoding: 'utf8' }), /^Z3 version 4\.14\.1\b/)
  }
  const names = new Set()
  const problems = claims.map(({ name, variables, actual, expected, nullable }, index) => {
    assert.ok(name && !names.has(name), 'Duplicate or missing proof name ' + name)
    names.add(name)
    const declarations = Object.entries(variables).map(([symbol, type]) => {
      assert.match(symbol, /^[a-z]\w*$/i)
      assert.ok(['String', 'Int', 'Bool', 'Float64', '(_ BitVec 54)'].includes(type))
      return `(declare-const ${symbol} ${type})`
    })
    const file = `claim-${index}.smt2`
    writeFileSync(join(cwd, file), [
      `(set-option :rlimit ${WORK_LIMIT})`,
      // Prints the counterexample after `sat`.
      '(set-option :dump-models true)',
      // These equivalences hold for *any* fixed binary64 division function,
      // including the JS round-to-nearest operation. Keeping division abstract
      // avoids bit-blasting the same 53-bit quotient on both sides.
      ...(actual.includes('(divide ') || expected.includes('(divide ') ? ['(declare-fun divide (Float64 Float64) Float64)'] : []),
      ...['jsRound', 'jsLog', 'fromFixed6', 'wirePercent'].filter(op => actual.includes('(' + op + ' ') || expected.includes('(' + op + ' '))
        .map(op => `(declare-fun ${op} (Float64) Float64)`),
      ...['jsString', 'percentLabel'].filter(op => actual.includes('(' + op + ' ') || expected.includes('(' + op + ' '))
        .map(op => `(declare-fun ${op} (Float64) String)`),
      ...(nullable ? ['(declare-datatypes () ((OptionalNumber none (some (number Float64)))))'] : []),
      ...declarations,
      // Refuse mixed types while Z3 reads the claim. It would take `true` for 1 and 7.5 for 7.
      '(set-option :int-real-coercions false)',
      `(assert (not (= ${actual} ${expected})))`,
      // While it solves, Z3 converts whole numbers and fractions itself.
      '(set-option :int-real-coercions true)',
      '(check-sat)',
      '(get-info :reason-unknown)',
      '(get-info :rlimit)',
    ].join('\n'))
    return { name, file, sides: [actual, expected] }
  })
  assert.ok(problems.length, 'Missing equivalence checks')
  async function solve({ name, file, sides }) {
    if (!sides.every(readsAsWritten)) {
      return `Z3 would misread ${name}. Build each side as one term in printable ASCII, with a space between two values and without a backslash, an exclamation mark, a doubled quote or a comment.`
    }
    let output
    try {
      const { stdout, stderr } = await promisify(execFile)(z3, ['-smt2', file], { cwd, timeout: DEADLINE_MINUTES * 60_000 })
      output = `${stderr} ${stdout}`
    } catch ({ stdout = '', stderr = '', killed, signal, code }) {
      // Also a solver that cannot start, for example without memory, so the others always finish first.
      output = `${stderr} ${stdout} ${killed ? `${DEADLINE_MINUTES}-minute limit reached` : `exit ${signal ?? code}`}`
    }
    output = output.replace(/\s+/g, ' ').trim()
    const [, types] = /\(error "[^"]*?: ([^"]*(?:\bsorts?\b|\bdeclared:)[^"]*)"\)/i.exec(output) ?? []
    if (types) return `Failed to prove ${name}, which mixes types: ${types}`
    const [, answer, reason, work] = /^(.*) \(:reason-unknown "(.*)"\) \(:rlimit (\d+)\)$/.exec(output) ?? [undefined, output]
    if (answer === 'unsat' && reason === '') return undefined
    if (work && /(?:^| )sat\b/.test(answer)) return `Failed to prove ${name}: ${answer}`
    // At its limit Z3 gives different reasons, such as "canceled". Its count of the work is exact.
    return `Z3 could not decide ${name} (${Number(work) >= WORK_LIMIT ? 'resource limit reached' : reason || answer || 'no answer'}). ${UNDECIDED}`
  }
  // `pnpm verify` runs three lanes side by side, so the solvers take a third of the cores.
  const solvers = Math.max(1, Math.floor(availableParallelism() / 3))
  const queue = problems.values()
  const results = []
  await Promise.all(Array.from({ length: solvers }, async () => {
    for (const problem of queue) results.push(await solve(problem))
  }))
  const failures = results.filter(Boolean)
  if (failures.length) return failures
  assert.equal(results.length, claims.length, 'Incomplete Z3 verification')
  console.log(`[prove] Z3 verified ${results.length} equivalences`)
}
