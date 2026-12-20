import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dafny } from './proofs/dafny.mjs'
import { referralClaims } from './proofs/referrals.mjs'
import { proveEquivalences } from './proofs/smt.mjs'
import { rules } from './proofs/rules.mjs'
import { trafficPathClaims } from './proofs/traffic-paths.mjs'
import { translate } from './proofs/translate.mjs'

const obligations = new Map(rules.map(({ name, id = name, ensures }) => [id, ensures.length]))
assert.ok(obligations.size, 'Empty proof registry')
assert.equal(obligations.size, rules.length, 'Duplicate proof names')
const total = rules.reduce((sum, rule) => sum + rule.ensures.length, 0)
console.log(`[prove] ${rules.length} production decisions, ${total} postconditions`)
const verifier = dafny()
proveEquivalences(verifier, [...referralClaims(), ...trafficPathClaims()])
const compiler = fileURLToPath(new URL('../node_modules/lemmascript/tools/dist/lsc.js', import.meta.url))
const cwd = mkdtempSync(join(tmpdir(), 'canonry-proof-'))
try {
  writeFileSync(join(cwd, 'rules.ts'), translate(rules))
  execFileSync(process.execPath, [compiler, 'gen', '--backend=dafny', 'rules.ts'], {
    cwd, stdio: 'inherit', env: { ...process.env, LSC_RUN_LOG: 'false' },
  })
  const proof = readFileSync(join(cwd, 'rules.dfy'), 'utf8')
  const lemmas = proof.split('\nlemma ')
  for (const [name, count] of obligations) {
    const lemma = lemmas.find(block => block.startsWith(`${name}_ensures(`))
    assert.ok(lemma, 'Missing proof of ' + name)
    assert.equal(lemma.match(/^ +ensures /gm)?.length, count, name)
  }
  assert.doesNotMatch(proof, /\b(?:assume|axiom|requires)\b|:verify\s+false/)
  execFileSync(verifier, ['verify', '--cores', '2', '--verification-time-limit', '30', 'rules.dfy'], { cwd, stdio: 'inherit' })
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
