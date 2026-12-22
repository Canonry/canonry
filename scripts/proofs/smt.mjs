// Equivalence checks, in parts that run side by side. Only UNSAT for the negated
// claim is a proof. Unknown, a solver diagnostic, a missing result or a deadline
// fails the gate.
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

/** Returns one message per part that failed, or nothing. */
export async function proveEquivalences(dafny, claims, cwd) {
  const z3 = solver(dafny)
  if (process.env.Z3_PATH) {
    assert.match(execFileSync(z3, ['-version'], { encoding: 'utf8' }), /^Z3 version 4\.14\.1\b/)
  }
  // `stopped` says why the solver did not finish cleanly.
  async function run(file, input) {
    writeFileSync(join(cwd, file), input)
    const { stdout, stderr, killed, message } = await promisify(execFile)(z3, ['-smt2', file], { cwd, timeout: DEADLINE_MINUTES * 60_000 })
      .catch(error => error)
    return {
      answers: stdout.split(/\r?\n/).filter(Boolean),
      stopped: killed ? `no answer in ${DEADLINE_MINUTES} minutes` : message ?? stderr.trim(),
    }
  }
  const names = new Set()
  const problems = claims.map(({ name, variables, actual, expected, nullable }) => {
    assert.ok(name && !names.has(name), 'Duplicate or missing proof name ' + name)
    names.add(name)
    const declarations = Object.entries(variables).map(([symbol, type]) => {
      assert.match(symbol, /^[a-z]\w*$/i)
      assert.ok(['String', 'Int', 'Bool', 'Float64', '(_ BitVec 54)'].includes(type))
      return `(declare-const ${symbol} ${type})`
    })
    return { name, text: [
      '(reset)',
      `(set-option :rlimit ${WORK_LIMIT})`,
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
      `(assert (distinct ${actual} ${expected}))`,
      '(check-sat)',
    ].join('\n') }
  })
  assert.ok(problems.length, 'Missing equivalence checks')
  async function solve(part, file) {
    const { answers, stopped } = await run(file, part.map(({ text }) => text).join('\n'))
    if (!stopped && answers.length === part.length && answers.every(answer => answer === 'unsat')) return undefined
    // The answers come in order, so the first one that is not a proof, or is missing, names the claim to look at.
    const proved = answers.findIndex(answer => answer !== 'unsat')
    const answer = answers[proved]
    const { name, text } = part[answer ? proved : answers.length] ?? { name: 'the last claim' }
    if (answer === 'sat') {
      const { answers: model } = await run(file, text + '\n(get-model)')
      return `Failed to prove ${name}: ${model.join(' ')}`
    }
    if (answer === 'unknown') {
      // Z3 words its limit in several ways, such as "canceled". Its count of the work is exact.
      const { answers: [, reason, work] } = await run(file, text + '\n(get-info :reason-unknown)\n(get-info :rlimit)')
      const limited = Number(/\d+/.exec(work)?.[0]) >= WORK_LIMIT
      return `Z3 could not decide ${name} (${limited ? 'resource limit reached' : /"(.*)"/.exec(reason)?.[1]}). ${UNDECIDED}`
    }
    return `Z3 stopped at ${name}: ${[answer, stopped].filter(Boolean).join(' ') || `${answers.length} answers for ${part.length} claims`}`
  }
  // `pnpm verify` runs three lanes side by side, so this one takes a third of the
  // cores. The hardest claim is a fifth of all the work: more parts gain little.
  const count = Math.max(1, Math.min(4, problems.length, Math.floor(availableParallelism() / 3)))
  const parts = Array.from({ length: count }, (_, part) => problems.filter((_, index) => index % count === part))
  const failures = (await Promise.all(parts.map((part, index) => solve(part, `claims-${index}.smt2`)))).filter(Boolean)
  if (failures.length) return failures.map(failure => failure.replace(/\s+/g, ' ').trim())
  console.log(`[prove] Z3 verified ${claims.length} equivalences`)
}
