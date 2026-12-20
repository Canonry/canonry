// A batch of equivalence checks. Only UNSAT for the negated claim is a proof.
// Unknown, a solver diagnostic, a missing result or a deadline fails the gate.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

function solver(dafny) {
  if (process.env.Z3_PATH) return process.env.Z3_PATH
  const bin = join(dirname(realpathSync(dafny)), 'z3', 'bin')
  const suffix = process.platform === 'win32' ? '.exe' : ''
  const z3 = join(bin, 'z3-4.14.1' + suffix)
  assert.ok(existsSync(z3), 'Set Z3_PATH to Z3 4.14.1 from the Dafny 4.11.0 distribution')
  return z3
}

export function proveEquivalences(dafny, claims) {
  const z3 = solver(dafny)
  if (process.env.Z3_PATH) {
    assert.match(execFileSync(z3, ['-version'], { encoding: 'utf8' }), /^Z3 version 4\.14\.1\b/)
  }
  const run = input => execFileSync(z3, ['-in', '-smt2'], { input, encoding: 'utf8', timeout: 60_000 }).trim()
  const names = new Set()
  const problems = claims.map(({ name, variables, actual, expected, nullable }) => {
    assert.ok(name && !names.has(name), 'Duplicate or missing proof name ' + name)
    names.add(name)
    const declarations = Object.entries(variables).map(([symbol, type]) => {
      assert.match(symbol, /^[a-z]\w*$/i)
      assert.ok(['String', 'Int', 'Bool', 'Float64'].includes(type))
      return `(declare-const ${symbol} ${type})`
    })
    return [
      '(reset)',
      '(set-option :timeout 5000)',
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
    ].join('\n')
  })
  assert.ok(problems.length, 'Missing equivalence checks')
  const results = run(problems.join('\n')).split(/\r?\n/)
  assert.equal(results.length, problems.length, 'Incomplete Z3 verification')
  results.forEach((result, index) => {
    if (result === 'unsat') return
    const details = result === 'sat' ? run(problems[index] + '\n(get-model)') : result
    throw new Error(`Failed to prove ${claims[index].name}\n${details}`)
  })
  console.log(`[prove] Z3 verified ${claims.length} equivalences`)
}
