import { parseSignature } from './translate.mjs'

function decision(module, name, ensures, options = {}) {
  return { file: 'packages/intelligence/src/' + module + '.ts', ...parseSignature(name), ensures, ...options }
}

const mapping = "GtmGoogleAdsTagFieldMappingDto['source']"
const finding = 'ConversionTrackingFindingOutcome'
function integrity(name, strings, ensures) {
  return decision('conversion-tracking-integrity', name, ensures, {
    strings,
  })
}

const eligibleSurface = '(!claimed && hosts <= 1 && (surface === "unknown" || surface === "direct-competitor"))'
const nullableString = { output: 'string | null' }

export const intelligenceRules = [
  decision('snapshot-key', 'sameRunLocation(current, previous)', [
    'outcome === (current === previous || ((current === null || current === undefined) && (previous === null || previous === undefined)))',
  ]),
  decision('citation-changes', 'citationDecision(query, pair, current, queryWasCited, pairWasCited, pairNowCited)', [
    'outcome.gain === (current === true && pair === false && !pairWasCited)',
    'outcome.loss === (current === false && pair === true && !pairNowCited)',
    'outcome.first === (current === true && query === false && !queryWasCited)',
    'outcome.pickup === (current === true && queryWasCited && pair === false && !pairWasCited)',
    'outcome.pickup ==> outcome.gain && !outcome.first',
    'outcome.loss ==> !outcome.gain && !outcome.first && !outcome.pickup',
  ], { output: 'CitationDecision' }),
  decision('query-coverage', 'nextCoverage(previous, observation)', [
    '(outcome === undefined) === (previous === undefined && observation === null)',
    '(outcome === true) === (previous === true || observation === true)',
    '(outcome === false) === ((previous === false && observation !== true) || (previous === undefined && observation === false))',
  ], { output: 'boolean | undefined' }),
  decision('query-coverage', 'partialProviderRun(configured, present)', [
    'outcome === (present < configured && configured >= 2)',
  ]),
  decision('persistent-gaps', 'nextGapStreak(lastMeasured, streak, index, cited)', [
    'cited ==> outcome === 0',
    '!cited && lastMeasured === index ==> outcome === streak',
    '!cited && lastMeasured + 1 === index ==> outcome === streak + 1',
    '!cited && lastMeasured !== index && lastMeasured + 1 !== index ==> outcome === 1',
    'streak >= 0 ==> outcome >= 0 && outcome <= streak + 1',
  ]),
  decision('persistent-gaps', 'terminalGap(lastMeasured, streak, runCount, threshold)', [
    '(outcome === null) === (lastMeasured + 1 === runCount ? streak < threshold : threshold > 0)',
    'outcome !== null ==> outcome === (lastMeasured + 1 === runCount ? streak : 0)',
  ], { output: 'number | null' }),
  decision('gap-query-score', 'addGapEvidence(previous, project, rivalCount)', [
    '(outcome === "project") === (previous === "project" || project)',
    '(outcome === "competitor-only") === (!project && previous !== "project" && (previous === "competitor-only" || rivalCount > 0))',
    '(outcome === "neither") === (!project && previous !== "project" && previous !== "competitor-only" && rivalCount <= 0)',
  ], { strings: ['GapEvidence'] }),
  decision('health', 'pairContribution(cited, mentioned, searchSkipped)', [
    'outcome.excludedNoRetrieval === (searchSkipped === true ? 1 : 0)',
    'outcome.cited === (cited === true && searchSkipped !== true ? 1 : 0)',
    'outcome.citationNotMeasured === (cited === null && searchSkipped !== true ? 1 : 0)',
    'outcome.mentioned === (mentioned === true && searchSkipped !== true ? 1 : 0)',
    'outcome.cited + outcome.citationNotMeasured + outcome.excludedNoRetrieval <= 1',
  ], { output: 'PairContribution' }),
  decision('movement-summary', 'compareBaskets(currentCount, added, removed)', [
    'outcome.comparable === (currentCount > 0 && added <= 0 && removed <= 0)',
    'outcome.querySetChanged === (added > 0 || removed > 0)',
  ], { output: 'BasketComparison' }),
  decision('share-of-voice-frame', 'frameBasis(tracked, inherited, candidates)', [
    'tracked ==> outcome === "tracked"',
    '!tracked && inherited !== undefined ==> outcome === inherited',
    '!tracked && inherited === undefined ==> outcome === (candidates > 0 ? "observed" : null)',
  ], { ...nullableString, strings: ["'observed'"] }),
  decision('share-of-voice-frame', 'publicationBlocker(classSelected, basis, competitors, answers, mentions)', [
    '(outcome === "select-query-class") === !classSelected',
    '(outcome === "no-competitors") === (classSelected && basis === null)',
    '(outcome === "insufficient-observed") === (classSelected && basis !== null && basis !== "tracked" && competitors < 3)',
    '(outcome === "no-answers") === (classSelected && basis !== null && (basis === "tracked" || competitors >= 3) && answers === 0)',
    '(outcome === "no-mentions") === (classSelected && basis !== null && (basis === "tracked" || competitors >= 3) && answers !== 0 && mentions === 0)',
    '(outcome === null) === (classSelected && basis !== null && (basis === "tracked" || competitors >= 3) && answers !== 0 && mentions !== 0)',
  ], { ...nullableString, strings: ['ShareBasis'] }),
  decision('content-targets', 'hasTargetEvidence(impressions, competitorCount, cited)', [
    '!outcome === (impressions <= 0 && competitorCount <= 0 && !cited)',
  ]),
  decision('mention-share', 'mentionShareScope(available, branded, nonBrand)', [
    '(outcome === "pooled") === (available !== true && branded <= 0 && nonBrand <= 0)',
    '(outcome === "non-brand") === (available === true || branded > 0 || nonBrand > 0)',
  ]),
  decision('competitor-pressure-score', 'pressureBand(overlap, total)', [
    '(outcome === "High") === (total > 0 && 2 * overlap >= total)',
    '(outcome === "Moderate") === (2 * overlap < total && 5 * overlap >= total && total > 0)',
    '(outcome === "Low") === (overlap > 0 && (5 * overlap < total || total <= 0))',
    '(outcome === "None") === (overlap <= 0)',
  ]),
  decision('content-classifier', 'contentAction(position, cited, hasSchema)', [
    '(outcome === "create") === (position === null || (!cited && position !== null && position > 30))',
    '(outcome === "add-schema") === (position !== null && cited && hasSchema === false)',
    '(outcome === null) === (position !== null && cited && hasSchema !== false)',
    '(outcome === "refresh") === (position !== null && !cited && position <= 10)',
    '(outcome === "expand") === (position !== null && !cited && position > 10 && position <= 30)',
  ], { ...nullableString }),
  decision('competitor-suggestions', 'evidenceExclusion(claimed, hosts, surface, named, paired, minAnswers)', [
    '(outcome === "claimed-by-alias") === claimed',
    '(outcome === "shared-host") === (!claimed && hosts > 1)',
    '(outcome === "non-competitor-surface") === (!claimed && hosts <= 1 && surface !== "direct-competitor" && surface !== "unknown")',
    `(outcome === "not-named") === (${eligibleSurface} && named < minAnswers && named === 0)`,
    `(outcome === "below-min-answers") === (${eligibleSurface} && named < minAnswers && named !== 0)`,
    `(outcome === "unpaired-name") === (${eligibleSurface} && named >= minAnswers && paired === 0 && surface === "unknown")`,
    `(outcome === null) === (${eligibleSurface} && named >= minAnswers && (paired !== 0 || surface === "direct-competitor"))`,
  ], { ...nullableString, strings: ["CompetitorSuggestion['surfaceClass']"] }),
  decision('gbp-analyzer', 'worseMetric(delta, prior, incumbent)', [
    'outcome === (prior >= 10 && delta <= -40 && (incumbent === undefined || delta < incumbent))',
  ], ),
  decision('gbp-analyzer', 'worseKeyword(dropPct, incumbent)', [
    'outcome === (dropPct >= 40 && (incumbent === undefined || incumbent < dropPct))',
  ], ),
  decision('gbp-analyzer', 'keywordSeverity(dropPct, actionsHeld)', [
    '(outcome === "high") === (dropPct >= 70 && !actionsHeld)',
    '(outcome === "medium") === (dropPct < 70 || actionsHeld)',
  ], ),
  integrity('mappingPresence(source, resolved)', [mapping], [
    '(outcome === "pass") === (source === "literal" || (source === "variable-ref" && resolved))',
    '(outcome === "fail") === (source === "absent")',
    'outcome === "pass" || outcome === "fail" || outcome === "unknown"',
  ]),
  integrity('mappingMatch(source, literal, expected)', [mapping], [
    '(outcome === "pass") === (source === "literal" && literal === expected)',
    '(outcome === "fail") === (source === "absent" || (source === "literal" && literal !== expected))',
    '(outcome === "unknown") === (source !== "literal" && source !== "absent")',
  ]),
  integrity('logicalAnd(outcomes)', [finding], [
    '(outcome === "fail") === ("fail" in outcomes)',
    '(outcome === "unknown") === (!("fail" in outcomes) && "unknown" in outcomes)',
    '(outcome === "pass") === (!("fail" in outcomes) && !("unknown" in outcomes))',
  ]),
  integrity('logicalOr(outcomes)', [finding], [
    '(outcome === "pass") === ("pass" in outcomes)',
    '(outcome === "unknown") === (!("pass" in outcomes) && "unknown" in outcomes)',
    '(outcome === "fail") === (!("pass" in outcomes) && !("unknown" in outcomes))',
  ]),
  integrity('withBlockingTriggers(findingResult, blocked)', [finding], [
    '(outcome === "pass") === (!blocked && findingResult === "pass")',
    '(outcome === "unknown") === (findingResult === "unknown" || (blocked && findingResult === "pass"))',
    'findingResult !== "pass" ==> outcome === findingResult',
  ]),
  integrity('runtimeFinding(observation)', ['ConversionTrackingRuntimeObservation'], [
    '(outcome === "pass") === (observation === "observed")',
    '(outcome === "unknown") === (observation !== "observed")',
  ]),
]
