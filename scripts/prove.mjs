import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir, totalmem } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { schemaProof } from './proofs/relations.mjs'
import { apiWindowClaims } from './proofs/api-windows.mjs'
import { aggregationProof, visibilityLemmas } from './proofs/aggregation.mjs'
import { attributionLemmas, attributionProof } from './proofs/attribution.mjs'
import { errorSites } from './proofs/error-contract.mjs'
import { responseClaims } from './proofs/error-response.mjs'
import { exitModel } from './proofs/cli-exits.mjs'
import { verifyCatalog } from './proofs/catalog.mjs'
import { extraContractClaims } from './proofs/contracts-extra.mjs'
import { webErrorClaims } from './proofs/web-errors.mjs'
import { webExtraClaims } from './proofs/web-extra.mjs'
import { contentClaims } from './proofs/content.mjs'
import { countSites } from './proofs/count-sites.mjs'
import { dafny } from './proofs/dafny.mjs'
import { dashboardModeClaims } from './proofs/dashboard-mode.mjs'
import { dictionaryClaims } from './proofs/dictionary.mjs'
import { dispatchClaims } from './proofs/dispatch.mjs'
import { domainClaims } from './proofs/domains.mjs'
import { domClaims } from './proofs/dom.mjs'
import { scalarClaims } from './proofs/ecmascript.mjs'
import { exactSumClaims } from './proofs/exact-sums.mjs'
import { healthProof } from './proofs/health.mjs'
import { lexicalProof } from './proofs/lexical-order.mjs'
import { locationHistoryProof } from './proofs/location-history.mjs'
import { mentionLemmas, mentionProof } from './proofs/mention.mjs'
import { metricsProof } from './proofs/metrics.mjs'
import { modelEvidenceLemmas, modelEvidenceProof } from './proofs/model-evidence.mjs'
import { modelHistoryProof } from './proofs/model-history.mjs'
import { resultSites } from './proofs/mcp-results.mjs'
import { modelKeyClaims } from './proofs/model-key.mjs'
import { mismatchClaims } from './proofs/model-mismatch.mjs'
import { movementLemmas, movementProof } from './proofs/movement.mjs'
import { numberClaims } from './proofs/numbers.mjs'
import { orderClaims } from './proofs/order.mjs'
import { planPresenceProof } from './proofs/plan-presence.mjs'
import { providerTotalsLemmas, providerTotalsProof } from './proofs/provider-totals.mjs'
import { readClaims } from './proofs/reads.mjs'
import { referralClaims } from './proofs/referrals.mjs'
import { rivalLemmas, rivalProof } from './proofs/rivals.mjs'
import { slotProof } from './proofs/slots.mjs'
import { proveEquivalences } from './proofs/smt.mjs'
import { rules } from './proofs/rules.mjs'
import { withProofParser } from './proofs/sources.mjs'
import { streakProof } from './proofs/streak.mjs'
import { streamSizeProof } from './proofs/stream-size.mjs'
import { indexSites } from './proofs/index-sites.mjs'
import { transactionSites } from './proofs/transactions.mjs'
import { sumSites } from './proofs/sum-sites.mjs'
import { sweepOrderClaims } from './proofs/sweep-order.mjs'
import { trafficCursorClaims } from './proofs/traffic-cursors.mjs'
import { transitionProof } from './proofs/transitions.mjs'
import { trafficPathClaims } from './proofs/traffic-paths.mjs'
import { wordpressWindowProof, wordpressWindowLemmas } from './proofs/wordpress-window.mjs'
import { wordpressClaims } from './proofs/wordpress.mjs'
import { cliRegistration } from '../packages/canonry/test/helpers/cli-registration.ts'
import { landscapeLemmas, landscapeProof } from './proofs/landscape.mjs'
import { planIdentityLemmas, planIdentityProof } from './proofs/plan-identity.mjs'
import { trafficRollupClaims } from './proofs/traffic-rollup.mjs'
import { integerParamClaims } from './proofs/integer-params.mjs'
import { cliNumberClaims } from './proofs/cli-numbers.mjs'
import { portfolioSizingPaths } from './proofs/portfolio-sizing.mjs'
import { overviewPageLemmas, overviewPageProof } from './proofs/overview-pages.mjs'
import { amplitudeProof, amplitudeLemmas } from './proofs/amplitude.mjs'
import { cronLanguages } from './proofs/cron.mjs'
import { schemaLanguages } from './proofs/language.mjs'
import { cliMatchLemmas, cliMatchProof } from './proofs/cli-match.mjs'
import { routeParamSites } from './proofs/route-params.mjs'
import { unicodeLemmas, unicodeProof } from './proofs/alias-unicode.mjs'
import { webKeySites } from './proofs/web-keys.mjs'
import { aliasLemmas, aliasProof } from './proofs/alias-conflict.mjs'
import { autoAliasClaims } from './proofs/auto-alias.mjs'
import { gaGroupingLemmas, gaGroupingProof } from './proofs/ga-grouping.mjs'
import { socialLemmas, socialModel } from './proofs/social-identity.mjs'
import { repairLemmas, repairProof } from './proofs/landing-repair.mjs'
import { ownershipLemmas, ownershipModel } from './proofs/url-ownership.mjs'
import { queryModel } from './proofs/url-query.mjs'
import { translate } from './proofs/translate.mjs'

// Bound TypeScript's native workers when this runs beside lint and typecheck.
process.env.GOMAXPROCS ??= '2'

const obligations = new Map(rules.map(({ name, id = name, ensures }) => [id, ensures.length]))
assert.ok(obligations.size, 'Empty proof registry')
assert.equal(obligations.size, rules.length, 'Duplicate proof names')
const total = rules.reduce((sum, rule) => sum + rule.ensures.length, 0)
console.log(`[prove] ${rules.length} production decisions, ${total} postconditions`)
function verifyBindings(parser) {
  verifyCatalog()
  console.log(`[prove] ${portfolioSizingPaths()} compact portfolio sizing paths`)
  const formats = schemaLanguages()
  console.log(`[prove] ${formats.languages} input languages across ${formats.bindings} schema bindings and ${cronLanguages()} cron fields`)
  const cli = cliRegistration(parser)
  assert.ok(cli.checked && cli.sites.length)
  console.log(`[prove] ${cli.commands} CLI commands, ${cli.checked} direct option reads, ${routeParamSites().length} route parameter readers, ${webKeySites().length} web cache bindings`)
  console.log(`[prove] Checked ${errorSites().length} error bindings, ${exits.sites.length} CLI error paths and ${resultSites().length} MCP result helpers`)
  const schema = schemaProof()
  console.log(`[prove] ${schema.tables} tables, ${schema.indexes} indexes, ${schema.foreignKeys} foreign keys, ${schema.scoped} project paths`)
}

// Lower each mixed model once and feed the same extraction to both solvers.
const { program, claims, exits, queryProof, socialProof } = await withProofParser(async () => {
  const exits = exitModel()
  const query = queryModel()
  const social = socialModel()
  const program = await translate(rules)
  const refinements = scalarClaims(program, rules)
  console.log(`[prove] ${refinements.length} JS numeric refinements`)
  const claims = [
    ...apiWindowClaims(), ...cliNumberClaims(), ...integerParamClaims(), ...responseClaims(), ...webErrorClaims(), ...extraContractClaims(), ...webExtraClaims(),
    ...contentClaims(), ...dashboardModeClaims(), ...dictionaryClaims(), ...dispatchClaims(), ...domClaims(), ...domainClaims(), ...exactSumClaims(), ...mismatchClaims(), ...modelKeyClaims(), ...numberClaims(), ...orderClaims(), ...refinements,
    ...autoAliasClaims(), ...social.claims, ...query.claims, ...readClaims(), ...referralClaims(), ...sweepOrderClaims(), ...trafficRollupClaims(), ...trafficPathClaims(), ...trafficCursorClaims(), ...wordpressClaims(),
  ]
  return { program, claims, exits, queryProof: query.proof, socialProof: social.proof }
})
const verifier = dafny()
const compiler = fileURLToPath(new URL('../node_modules/lemmascript/tools/dist/lsc.js', import.meta.url))
const cores = availableParallelism()

function run(command, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', env: { ...process.env, LSC_RUN_LOG: 'false' } })
    child.once('error', reject)
    child.once('close', (code, signal) => {
      if (code === 0) resolve()
      else reject(new Error(command + ' failed (' + (signal ?? code) + ')'))
    })
  })
}

function historyProgram() {
  const lexical = lexicalProof()
  const sums = sumSites()
  const counts = countSites()
  const indexes = indexSites()
  assert.ok(sums.length && counts.length && indexes.length, 'Missing production folds')
  console.log(`[prove] ${sums.length} sum projections, ${counts.length} filter counts and ${indexes.length} business indexes`)
  const histories = [
    readFileSync(new URL('./proofs/indexes.dfy', import.meta.url), 'utf8'),
    readFileSync(new URL('./proofs/array-folds.dfy', import.meta.url), 'utf8'),
    readFileSync(new URL('./proofs/url-query.dfy', import.meta.url), 'utf8'), queryProof,
    amplitudeProof(), cliMatchProof(), unicodeProof(), planIdentityProof(), landscapeProof(), overviewPageProof(),
    aliasProof(), gaGroupingProof(), ownershipModel().proof, repairProof(), socialProof,
    exits.program, streamSizeProof(), planPresenceProof(), attributionProof(), modelEvidenceProof(),
    aggregationProof(), healthProof(), lexical.program, wordpressWindowProof(), locationHistoryProof(), metricsProof(), modelHistoryProof(),
    mentionProof(), movementProof(), providerTotalsProof(), slotProof(), streakProof(), transitionProof(), rivalProof(),
  ].join('\n')
  const inductive = [
    ...amplitudeLemmas, ...cliMatchLemmas, ...unicodeLemmas, ...planIdentityLemmas, ...landscapeLemmas, ...overviewPageLemmas,
    ...aliasLemmas, ...gaGroupingLemmas, ...ownershipLemmas, ...repairLemmas, ...socialLemmas,
    'QueryRawPair', 'InsertQueryOrder', 'QueryRoundTrip', 'QueryIdempotent',
    'BatchRetry', 'IndexMembership', 'IndexCardinality', 'IndexFirstAppearance',
    'OrderedReduction<T>', 'ProjectionAppend', 'ExactReduction', 'FilteredLength', 'StreamByteLimits', 'PlanPresence',
    'CitationHistories', 'IndependentSignals', 'QueryHistories', 'ConsecutiveRuns', 'RunReduction', 'AppendGapRow', 'GapRows', 'GapPublication', 'DuplicateAnswers', 'QueryTotals', 'MapReduction', 'GaugeInputs',
    'HealthPairCounts', 'HealthPartition', 'HealthProviderTotals', 'HealthRates', 'HealthTrends',
    'SlotIdentity', 'SlotEvidence', 'SlotPartition',
    ...attributionLemmas, ...modelEvidenceLemmas,
    ...wordpressWindowLemmas, ...visibilityLemmas, ...lexical.lemmas, ...mentionLemmas, ...movementLemmas, ...providerTotalsLemmas, ...rivalLemmas,
    'AnswerKeys', 'TransitionBaseline', 'CurrentCitations', 'CitationEvents', 'MarketIdentity',
    'TimelineBaselines', 'TimelinePoints', 'TimelineScopes', 'ModelBaselines', 'ModelChanges',
    'StreakPrefixes', 'CitationStreak', 'MentionStreak',
    'ObservedQueryTotals', 'ObservedClassTotals', 'HistoryCoverage', 'HistoryCounts', 'HistoryRates',
  ]
  for (const name of inductive) {
    const declaration = histories.split('\nlemma ' + name + '(')
    assert.equal(declaration.length, 2, name)
    assert.match(declaration[1].split('\n{')[0], /\n +ensures /, name)
  }
  console.log(`[prove] ${inductive.length} aggregation, ordering and history lemmas`)
  return histories
}

// Drain both operations before disposing compiler inputs, including on
// translation failure. Keep small hosts serial.
async function together(first, second) {
  if (cores < 4) {
    await first()
    return second()
  }
  const results = await Promise.allSettled([Promise.resolve().then(first), Promise.resolve().then(second)])
  const errors = results.filter(r => r.status === 'rejected').map(r => r.reason)
  if (errors.length) throw new AggregateError(errors, 'Business rule verification failed')
  return results[1].value
}

async function proveHistories(cwd) {
  writeFileSync(join(cwd, 'rules.ts'), program)
  const histories = await together(
    () => run(process.execPath, [compiler, 'gen', '--backend=dafny', 'rules.ts'], cwd),
    () => withProofParser(historyProgram),
  )
  const proof = readFileSync(join(cwd, 'rules.dfy'), 'utf8') + histories
  writeFileSync(join(cwd, 'rules.dfy'), proof)
  // LemmaScript proves expression functions with a companion lemma. Switch
  // statements compile to a method with the contract on the method itself.
  const blocks = proof.split(/\n(?=(?:lemma|method|function|datatype) )/)
  for (const [name, count] of obligations) {
    const matches = blocks.filter(block => block.startsWith(`lemma ${name}_ensures(`) || block.startsWith(`method ${name}(`))
    assert.equal(matches.length, 1, 'Expected one proof of ' + name)
    const [header, body] = matches[0].split('\n{')
    assert.ok(body && /^\}/m.test(body), 'Missing proof body ' + name)
    assert.equal(header.match(/^ +ensures /gm)?.length, count, name)
  }
  assert.doesNotMatch(proof, /\b(?:assume|axiom|requires)\b|:verify\s+false/)
  const verify = () => run(verifier, ['verify', '--cores', String(Math.min(2, cores)), '--verification-time-limit', '30', 'rules.dfy'], cwd)
  // The type checker needs a full program. Only overlap its peak heap
  // with Dafny on the same large hosts that run verify checks in parallel.
  const overlap = cores >= 8 && (process.constrainedMemory() || totalmem()) >= 24 * 1024 ** 3
  if (overlap) {
    await together(verify, checkBindings)
  } else {
    await checkBindings()
    await verify()
  }
}

async function checkBindings() {
  // Release syntax trees before loading the workspace type graph.
  await withProofParser(verifyBindings)
  const sites = transactionSites()
  assert.ok(sites.length, 'Missing SQLite transaction callbacks')
  console.log(`[prove] Checked ${sites.length} synchronous transaction callbacks`)
}

// A single standalone Z3 process can run alongside LemmaScript and up to
// two Dafny workers. Drain both before removing their private inputs.
const cwd = mkdtempSync(join(tmpdir(), 'canonry-proof-'))
try {
  await together(() => proveEquivalences(verifier, claims, cwd), () => proveHistories(cwd))
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
