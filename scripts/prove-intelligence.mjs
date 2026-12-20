// Optional pilot. Prove the two production classifiers together, using
// mathematical integers for counts. See docs/testing.md for the tool versions.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SEVERITY_THRESHOLDS } from '../packages/intelligence/src/insight-severity.ts'

// LemmaScript cannot resolve our imported return aliases. Widen the output
// type and require the complete set of allowed values in the postconditions.
function specify(file, type, rules) {
  const source = readFileSync(new URL(`../packages/intelligence/src/${file}.ts`, import.meta.url), 'utf8')
  assert.ok(!source.includes('//@'), `Unexpected proof directives in ${file}`)
  const signature = `): ${type} {`
  assert.ok(source.includes(signature), `Unexpected signature in ${file}`)
  const spec = rules.map(rule => `  //@ ensures ${rule.replaceAll('result', '\\result')}`).join('\n')
  return source.replace(/^import type .*$/gm, '').replace(signature, `): string {\n  //@ verify\n${spec}`)
}

const confidence = specify('content-confidence', 'ActionConfidence', [
  '(result === "high") === (input.hasGsc && input.gscImpressions >= 100 && input.runsOfHistory >= 3)',
  '(result === "low") === (!input.hasGsc && !input.hasInventoryMatch)',
  'result === "low" || result === "medium" || result === "high"',
])

const absent = '(signals.gscImpressions === undefined && signals.recurrenceCount === undefined)'
const traffic = n => `(signals.gscImpressions !== undefined && signals.gscImpressions >= ${n})`
const recurring = '(signals.recurrenceCount !== undefined && signals.recurrenceCount >= 2)'
const severity = specify('insight-severity', 'InsightSeverity', [
  `(result === "critical") === (${traffic(100)} && ${recurring})`,
  `(result === "high" || result === "critical") === (${absent} || ${traffic(100)} || ${recurring})`,
  `(result !== "low") === (${absent} || ${traffic(10)} || ${recurring})`,
  'result === "low" || result === "medium" || result === "high" || result === "critical"',
])
  // Bind the anonymous constant object to the actual values exported by
  // production. The independent thresholds in the spec above stay fixed.
  .replace(/SEVERITY_THRESHOLDS\.(\w+)/g, (_, field) => {
    assert.ok(Number.isSafeInteger(SEVERITY_THRESHOLDS[field]))
    return String(SEVERITY_THRESHOLDS[field])
  })

const cwd = mkdtempSync(join(tmpdir(), 'canonry-proof-'))
try {
  writeFileSync(join(cwd, 'tiers.ts'), confidence + '\n' + severity)
  execFileSync('lsc', ['gen', '--backend=dafny', 'tiers.ts'], { cwd, env: { ...process.env, LSC_RUN_LOG: 'false' } })
  const proof = readFileSync(join(cwd, 'tiers.dfy'), 'utf8')
  assert.match(proof, /lemma calculateActionConfidence_ensures\(/)
  assert.match(proof, /lemma classifyRegressionSeverity_ensures\(/)
  assert.equal(proof.match(/^ +ensures /gm)?.length, 7)
  assert.doesNotMatch(proof, /\b(?:assume|axiom|requires)\b/)
  execFileSync('dafny', ['verify', '--verification-time-limit', '30', 'tiers.dfy'], { cwd, stdio: 'inherit' })
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
