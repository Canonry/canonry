// Every proof in one run: the rule registry, the models of histories, SQL and
// bindings, and the Z3 equivalences. Returns one message per failed check.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { availableParallelism, tmpdir, totalmem } from 'node:os'
import { dafny } from './dafny.mjs'
import { translate } from './translate.mjs'
import { countProblem, verify } from './verify.mjs'
import { schemaProof } from './relations.mjs'
import { apiWindowClaims } from './api-windows.mjs'
import { aggregationProof, visibilityLemmas } from './aggregation.mjs'
import { attributionLemmas, attributionProof } from './attribution.mjs'
import { errorSites } from './error-contract.mjs'
import { responseClaims } from './error-response.mjs'
import { exitModel } from './cli-exits.mjs'
import { verifyCatalog } from './catalog.mjs'
import { extraContractClaims } from './contracts-extra.mjs'
import { webErrorClaims } from './web-errors.mjs'
import { webExtraClaims } from './web-extra.mjs'
import { contentClaims } from './content.mjs'
import { countSites } from './count-sites.mjs'
import { dashboardModeClaims } from './dashboard-mode.mjs'
import { dictionaryClaims } from './dictionary.mjs'
import { dispatchClaims } from './dispatch.mjs'
import { domainClaims } from './domains.mjs'
import { domClaims } from './dom.mjs'
import { scalarClaims } from './ecmascript.mjs'
import { exactSumClaims } from './exact-sums.mjs'
import { healthProof } from './health.mjs'
import { lexicalProof } from './lexical-order.mjs'
import { locationHistoryProof } from './location-history.mjs'
import { mentionLemmas, mentionProof } from './mention.mjs'
import { metricsProof } from './metrics.mjs'
import { modelEvidenceLemmas, modelEvidenceProof } from './model-evidence.mjs'
import { modelHistoryProof } from './model-history.mjs'
import { resultSites } from './mcp-results.mjs'
import { modelKeyClaims } from './model-key.mjs'
import { mismatchClaims } from './model-mismatch.mjs'
import { movementLemmas, movementProof } from './movement.mjs'
import { numberClaims } from './numbers.mjs'
import { orderClaims } from './order.mjs'
import { planPresenceProof } from './plan-presence.mjs'
import { providerTotalsLemmas, providerTotalsProof } from './provider-totals.mjs'
import { readClaims } from './reads.mjs'
import { referralClaims } from './referrals.mjs'
import { rivalLemmas, rivalProof } from './rivals.mjs'
import { slotProof } from './slots.mjs'
import { proveEquivalences } from './smt.mjs'
import { withProofParser } from './sources.mjs'
import { streakProof } from './streak.mjs'
import { streamSizeProof } from './stream-size.mjs'
import { indexSites } from './index-sites.mjs'
import { transactionSites } from './transactions.mjs'
import { sumSites } from './sum-sites.mjs'
import { sweepOrderClaims } from './sweep-order.mjs'
import { trafficCursorClaims } from './traffic-cursors.mjs'
import { transitionProof } from './transitions.mjs'
import { trafficPathClaims } from './traffic-paths.mjs'
import { wordpressWindowProof, wordpressWindowLemmas } from './wordpress-window.mjs'
import { wordpressClaims } from './wordpress.mjs'
import { cliRegistration } from '../../packages/canonry/test/helpers/cli-registration.ts'
import { landscapeLemmas, landscapeProof } from './landscape.mjs'
import { planIdentityLemmas, planIdentityProof } from './plan-identity.mjs'
import { trafficRollupClaims } from './traffic-rollup.mjs'
import { integerParamClaims } from './integer-params.mjs'
import { cliNumberClaims } from './cli-numbers.mjs'
import { portfolioSizingPaths } from './portfolio-sizing.mjs'
import { overviewPageLemmas, overviewPageProof } from './overview-pages.mjs'
import { amplitudeProof, amplitudeLemmas } from './amplitude.mjs'
import { cronLanguages } from './cron.mjs'
import { schemaLanguages } from './language.mjs'
import { cliMatchLemmas, cliMatchProof } from './cli-match.mjs'
import { routeParamSites } from './route-params.mjs'
import { unicodeLemmas, unicodeProof } from './alias-unicode.mjs'
import { webKeySites } from './web-keys.mjs'
import { aliasLemmas, aliasProof } from './alias-conflict.mjs'
import { autoAliasClaims } from './auto-alias.mjs'
import { gaGroupingLemmas, gaGroupingProof } from './ga-grouping.mjs'
import { socialLemmas, socialModel } from './social-identity.mjs'
import { repairLemmas, repairProof } from './landing-repair.mjs'
import { ownershipLemmas, ownershipModel } from './url-ownership.mjs'
import { queryModel } from './url-query.mjs'

// Bound TypeScript's native workers when this runs beside lint and typecheck.
process.env.GOMAXPROCS ??= '2'
const cores = availableParallelism()
// Set by lower(): the CLI exit, query and social models feed both the bindings and the histories.
let exits, queryProof, socialProof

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

function historyProgram() {
  const lexical = lexicalProof()
  const sums = sumSites()
  const counts = countSites()
  const indexes = indexSites()
  assert.ok(sums.length && counts.length && indexes.length, 'Missing production folds')
  console.log(`[prove] ${sums.length} sum projections, ${counts.length} filter counts and ${indexes.length} business indexes`)
  const histories = [
    readFileSync(new URL('./indexes.dfy', import.meta.url), 'utf8'),
    readFileSync(new URL('./array-folds.dfy', import.meta.url), 'utf8'),
    readFileSync(new URL('./url-query.dfy', import.meta.url), 'utf8'), queryProof,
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
    'HealthPairCounts', 'HealthPartition', 'HealthReduceStep', 'HealthProviderTotals', 'HealthProviderRates', 'HealthRates', 'HealthTrends',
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
  lemmaCount = inductive.length
  return histories
}


async function lower(rules) {
  return withProofParser(async () => {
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
}

async function checkBindings() {
  // Release syntax trees before loading the workspace type graph.
  await withProofParser(verifyBindings)
  const sites = transactionSites()
  assert.ok(sites.length, 'Missing SQLite transaction callbacks')
  console.log(`[prove] Checked ${sites.length} synchronous transaction callbacks`)
}

// Unset until the models build: a model that fails to bind is reported once, not as a lost count.
let lemmaCount

// A failed assertion in a model names the model's own file and line, not the
// shared syntax helper it called, and keeps the report to one line.
function located(error) {
  const frames = error.stack?.split('\n').flatMap(line =>
    line.match(/((?:scripts\/proofs|packages\/canonry\/test\/helpers)\/[\w.-]+:\d+)/)?.[1] ?? []) ?? []
  const where = frames.find(frame => !frame.startsWith('scripts/proofs/syntax.mjs:')) ?? frames[0]
  const message = error.message.replace(/\s+/g, ' ').trim()
  if (!where || message.includes(where)) return message
  return error instanceof assert.AssertionError
    ? `${where} no longer matches the production code it reads (${message}). Update the code or the model together.`
    : `${message} (${where})`
}

async function settle(work) {
  try {
    return (await work()) ?? []
  } catch (error) {
    return error.failures ?? [located(error)]
  }
}

// Drain both operations before returning. Keep small hosts serial.
async function together(first, second) {
  if (cores < 4) return [...await settle(first), ...await settle(second)]
  return (await Promise.all([settle(first), settle(second)])).flat()
}

export async function prove() {
  const { rules } = await import('./rules.mjs')
  const { proofs } = JSON.parse(readFileSync(new URL('../../test-setup/test-budget.json', import.meta.url), 'utf8'))
  const total = rules.reduce((sum, rule) => sum + rule.ensures.length, 0)
  console.log(`[prove] ${rules.length} production decisions, ${total} postconditions`)
  const failures = [countProblem('rules', rules.length, proofs?.rules)]
  let lowered
  try {
    lowered = await lower(rules)
  } catch (error) {
    return [...failures, ...(error.failures ?? [located(error)])].filter(Boolean)
  }
  ;({ exits, queryProof, socialProof } = lowered)
  const verifier = dafny()
  // The type checker needs a full program. Only overlap its peak heap with Dafny on large hosts.
  const overlap = cores >= 8 && (process.constrainedMemory() || totalmem()) >= 24 * 1024 ** 3
  const checked = overlap ? undefined : await settle(checkBindings)
  const scratch = mkdtempSync(join(tmpdir(), 'canonry-z3-'))
  try {
    failures.push(...checked ?? [], ...await together(
      () => proveEquivalences(verifier, lowered.claims, scratch),
      () => verify(rules, {
        program: lowered.program,
        // A model that no longer binds is reported, and the rest still verify.
        models: () => withProofParser(historyProgram).catch(error => {
          failures.push(...error.failures ?? [located(error)])
          return ''
        }),
        alongside: overlap ? () => settle(checkBindings) : undefined,
      }),
    ))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
  if (lemmaCount !== undefined) failures.push(countProblem('lemmas', lemmaCount, proofs?.lemmas))
  return failures.filter(Boolean)
}
