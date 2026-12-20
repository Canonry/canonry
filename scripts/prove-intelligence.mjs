// Check production decision rules together over mathematical integers. See docs/testing.md for the tool versions.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isFunctionDeclaration } from 'typescript/ast'
import { API } from 'typescript/sync'
import { SEVERITY_THRESHOLDS } from '../packages/intelligence/src/insight-severity.ts'

const contracts = new Map()

// LemmaScript cannot resolve our imported return aliases. Widen the output
// type and require the complete set of allowed values in the postconditions.
function specify(file, name, type, rules, api) {
  const path = fileURLToPath(new URL(`../packages/${file}.ts`, import.meta.url))
  // Keep the supporting interfaces and constants for standalone modules.
  // In larger modules isolate just the named, self-contained function.
  let source
  if (api) {
    const lease = api.createSourceFileFromFile(path)
    try {
      const tree = lease.sourceFile
      const matches = tree.statements.filter(node => isFunctionDeclaration(node) && node.name?.text === name)
      assert.equal(matches.length, 1, name)
      source = matches[0].getText(tree)
    } finally {
      lease.dispose()
    }
  } else {
    source = readFileSync(path, 'utf8').replace(/^import type .*$/gm, '')
  }
  contracts.set(name, rules.length)
  assert.ok(!source.includes('//@'), `Unexpected proof directives in ${file}`)
  const signature = `): ${type} {`
  assert.ok(source.includes(signature), `Unexpected signature in ${file}`)
  const spec = rules.map(rule => `  //@ ensures ${rule.replaceAll('result', '\\result')}`).join('\n')
  const output = type === 'number' ? 'number' : 'string'
  return source.replace(signature, `): ${output} {\n  //@ verify\n${spec}`)
}

const confidence = specify('intelligence/src/content-confidence', 'calculateActionConfidence', 'ActionConfidence', [
  '(result === "high") === (input.hasGsc && input.gscImpressions >= 100 && input.runsOfHistory >= 3)',
  '(result === "low") === (!input.hasGsc && !input.hasInventoryMatch)',
  'result === "low" || result === "medium" || result === "high"',
])

const absent = '(signals.gscImpressions === undefined && signals.recurrenceCount === undefined)'
const traffic = n => `(signals.gscImpressions !== undefined && signals.gscImpressions >= ${n})`
const recurring = '(signals.recurrenceCount !== undefined && signals.recurrenceCount >= 2)'
const severity = specify('intelligence/src/insight-severity', 'classifyRegressionSeverity', 'InsightSeverity', [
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

function toneRules(positive, caution) {
  return [
    `(result === "positive") === (score >= ${positive})`,
    `(result === "caution") === (score >= ${caution} && score < ${positive})`,
    `(result === "negative") === (score < ${caution})`,
  ]
}

const api = new API()
const modules = [confidence, severity]
try {
  modules.push(
    specify('api-routes/src/analytics', 'bucketSizeForSpan', 'number', [
      '(result === 1) === (spanDays <= 14)',
      '(result === 7) === (spanDays > 14 && spanDays <= 60)',
      '(result === 14) === (spanDays > 60 && spanDays <= 180)',
      '(result === 30) === (spanDays > 180)',
    ], api),
    specify('intelligence/src/content-scorer', 'classifyDemandSource', 'DemandSource', [
      '(result === "both") === (gscImpressions > 0 && competitorCount > 0)',
      '(result === "competitor-evidence") === (gscImpressions <= 0 && competitorCount > 0)',
      '(result === "gsc") === (competitorCount <= 0)',
    ], api),
    specify('intelligence/src/movement-summary', 'movementTone', 'MetricTone', [
      '(result === "positive") === (gained > lost)',
      '(result === "negative") === (lost > gained)',
      '(result === "neutral") === (gained === lost)',
    ], api),
    specify('intelligence/src/score-tones', 'scoreTone', 'MetricTone', toneRules(70, 40), api),
    specify('intelligence/src/mention-share', 'mentionShareTone', 'MetricTone', toneRules(50, 25), api),
  )
} finally {
  api.close()
}

const cwd = mkdtempSync(join(tmpdir(), 'canonry-proof-'))
try {
  writeFileSync(join(cwd, 'tiers.ts'), modules.join('\n'))
  execFileSync('lsc', ['gen', '--backend=dafny', 'tiers.ts'], { cwd, stdio: 'inherit', env: { ...process.env, LSC_RUN_LOG: 'false' } })
  const proof = readFileSync(join(cwd, 'tiers.dfy'), 'utf8')
  for (const [name, count] of contracts) {
    const lemma = proof.split('\nlemma ').find(block => block.startsWith(`${name}_ensures(`))
    assert.ok(lemma, `Missing proof of ${name}`)
    assert.equal(lemma.match(/^ +ensures /gm)?.length, count, name)
  }
  assert.doesNotMatch(proof, /\b(?:assume|axiom|requires)\b/)
  execFileSync('dafny', ['verify', '--verification-time-limit', '30', 'tiers.dfy'], { cwd, stdio: 'inherit' })
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
