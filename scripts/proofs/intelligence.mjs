import { CompetitorSuggestionReasons } from '../../packages/contracts/src/competitor-suggestions.ts'
import { ConversionTrackingFindingOutcomes, ConversionTrackingRuntimeObservations } from '../../packages/contracts/src/conversion-tracking.ts'

function decision(module, name, ensures, options = {}) {
  return { file: 'packages/intelligence/src/' + module + '.ts', name, ensures, ...options }
}

const mapping = "GtmGoogleAdsTagFieldMappingDto['source']"
const finding = 'ConversionTrackingFindingOutcome'
function integrity(name, strings, ensures) {
  return decision('conversion-tracking-integrity', name, ensures, {
    strings, bindings: { ConversionTrackingFindingOutcomes, ConversionTrackingRuntimeObservations },
  })
}

const eligibleSurface = '(!claimed && hosts <= 1 && (surface === "unknown" || surface === "direct-competitor"))'
const nullableString = { output: 'string | null' }

export const intelligenceRules = [
  decision('snapshot-key', 'sameRunLocation', [
    'outcome === (current === previous || ((current === null || current === undefined) && (previous === null || previous === undefined)))',
  ]),
  decision('citation-changes', 'citationDecision', [
    'outcome.gain === (current === true && pair === false && !pairWasCited)',
    'outcome.loss === (current === false && pair === true && !pairNowCited)',
    'outcome.first === (current === true && query === false && !queryWasCited)',
    'outcome.pickup === (current === true && queryWasCited && pair === false && !pairWasCited)',
    'outcome.pickup ==> outcome.gain && !outcome.first',
    'outcome.loss ==> !outcome.gain && !outcome.first && !outcome.pickup',
  ], { output: 'CitationDecision' }),
  decision('query-coverage', 'nextCoverage', [
    '(outcome === undefined) === (previous === undefined && observation === null)',
    '(outcome === true) === (previous === true || observation === true)',
    '(outcome === false) === ((previous === false && observation !== true) || (previous === undefined && observation === false))',
  ], { output: 'boolean | undefined' }),
  decision('query-coverage', 'partialProviderRun', [
    'outcome === (present < configured && configured >= 2)',
  ]),
  decision('persistent-gaps', 'nextGapStreak', [
    'cited ==> outcome === 0',
    '!cited && lastMeasured === index ==> outcome === streak',
    '!cited && lastMeasured + 1 === index ==> outcome === streak + 1',
    '!cited && lastMeasured !== index && lastMeasured + 1 !== index ==> outcome === 1',
    'streak >= 0 ==> outcome >= 0 && outcome <= streak + 1',
  ]),
  decision('persistent-gaps', 'terminalGap', [
    '(outcome === null) === (lastMeasured + 1 === runCount ? streak < threshold : threshold > 0)',
    'outcome !== null ==> outcome === (lastMeasured + 1 === runCount ? streak : 0)',
  ], { output: 'number | null' }),
  decision('gap-query-score', 'addGapEvidence', [
    '(outcome === "project") === (previous === "project" || project)',
    '(outcome === "competitor-only") === (!project && previous !== "project" && (previous === "competitor-only" || rivalCount > 0))',
    '(outcome === "neither") === (!project && previous !== "project" && previous !== "competitor-only" && rivalCount <= 0)',
  ], { strings: ['GapEvidence'] }),
  decision('health', 'pairContribution', [
    'outcome.cited === (cited === true ? 1 : 0)',
    'outcome.citationNotMeasured === (cited === null ? 1 : 0)',
    'outcome.mentioned === (mentioned === true ? 1 : 0)',
    'outcome.cited + outcome.citationNotMeasured <= 1',
  ], { output: 'PairContribution' }),
  decision('movement-summary', 'compareBaskets', [
    'outcome.comparable === (currentCount > 0 && added <= 0 && removed <= 0)',
    'outcome.querySetChanged === (added > 0 || removed > 0)',
  ], { output: 'BasketComparison' }),
  decision('share-of-voice-frame', 'frameBasis', [
    'tracked ==> outcome === "tracked"',
    '!tracked && inherited !== undefined ==> outcome === inherited',
    '!tracked && inherited === undefined ==> outcome === (candidates > 0 ? "observed" : null)',
  ], { ...nullableString, strings: ["'observed'"] }),
  decision('share-of-voice-frame', 'publicationBlocker', [
    '(outcome === "select-query-class") === !classSelected',
    '(outcome === "no-competitors") === (classSelected && basis === null)',
    '(outcome === "insufficient-observed") === (classSelected && basis !== null && basis !== "tracked" && competitors < 3)',
    '(outcome === "no-answers") === (classSelected && basis !== null && (basis === "tracked" || competitors >= 3) && answers === 0)',
    '(outcome === "no-mentions") === (classSelected && basis !== null && (basis === "tracked" || competitors >= 3) && answers !== 0 && mentions === 0)',
    '(outcome === null) === (classSelected && basis !== null && (basis === "tracked" || competitors >= 3) && answers !== 0 && mentions !== 0)',
  ], { ...nullableString, constants: ['MIN_OBSERVED_COMPETITORS'], strings: ['ShareBasis'] }),
  decision('content-targets', 'hasTargetEvidence', [
    '!outcome === (impressions <= 0 && competitorCount <= 0 && !cited)',
  ]),
  decision('mention-share', 'mentionShareScope', [
    '(outcome === "pooled") === (available !== true && branded <= 0 && nonBrand <= 0)',
    '(outcome === "non-brand") === (available === true || branded > 0 || nonBrand > 0)',
  ]),
  decision('competitor-pressure-score', 'pressureBand', [
    '(outcome === "High") === (total > 0 && 2 * overlap >= total)',
    '(outcome === "Moderate") === (2 * overlap < total && 5 * overlap >= total && total > 0)',
    '(outcome === "Low") === (overlap > 0 && (5 * overlap < total || total <= 0))',
    '(outcome === "None") === (overlap <= 0)',
  ]),
  decision('content-classifier', 'contentAction', [
    '(outcome === "create") === (position === null || (!cited && position !== null && position > 30))',
    '(outcome === "add-schema") === (position !== null && cited && hasSchema === false)',
    '(outcome === null) === (position !== null && cited && hasSchema !== false)',
    '(outcome === "refresh") === (position !== null && !cited && position <= 10)',
    '(outcome === "expand") === (position !== null && !cited && position > 10 && position <= 30)',
  ], { ...nullableString, constants: ['SEO_STRONG_THRESHOLD', 'SEO_WEAK_THRESHOLD'] }),
  decision('competitor-suggestions', 'evidenceExclusion', [
    '(outcome === "claimed-by-alias") === claimed',
    '(outcome === "shared-host") === (!claimed && hosts > 1)',
    '(outcome === "non-competitor-surface") === (!claimed && hosts <= 1 && surface !== "direct-competitor" && surface !== "unknown")',
    `(outcome === "not-named") === (${eligibleSurface} && named < minAnswers && named === 0)`,
    `(outcome === "below-min-answers") === (${eligibleSurface} && named < minAnswers && named !== 0)`,
    `(outcome === "unpaired-name") === (${eligibleSurface} && named >= minAnswers && paired === 0 && surface === "unknown")`,
    `(outcome === null) === (${eligibleSurface} && named >= minAnswers && (paired !== 0 || surface === "direct-competitor"))`,
  ], { ...nullableString, strings: ["CompetitorSuggestion['surfaceClass']"], bindings: { CompetitorSuggestionReasons } }),
  decision('gbp-analyzer', 'worseMetric', [
    'outcome === (prior >= 10 && delta <= -40 && (incumbent === undefined || delta < incumbent))',
  ], { constants: ['GBP_METRIC_MIN_BASELINE', 'GBP_METRIC_DROP_PCT'] }),
  decision('gbp-analyzer', 'worseKeyword', [
    'outcome === (dropPct >= 40 && (incumbent === undefined || incumbent < dropPct))',
  ], { constants: ['GBP_KEYWORD_DROP_PCT'] }),
  decision('gbp-analyzer', 'keywordSeverity', [
    '(outcome === "high") === (dropPct >= 70 && !actionsHeld)',
    '(outcome === "medium") === (dropPct < 70 || actionsHeld)',
  ], { constants: ['GBP_KEYWORD_SEVERE_PCT'] }),
  integrity('mappingPresence', [mapping], [
    '(outcome === "pass") === (source === "literal" || (source === "variable-ref" && resolved))',
    '(outcome === "fail") === (source === "absent")',
    'outcome === "pass" || outcome === "fail" || outcome === "unknown"',
  ]),
  integrity('mappingMatch', [mapping], [
    '(outcome === "pass") === (source === "literal" && literal === expected)',
    '(outcome === "fail") === (source === "absent" || (source === "literal" && literal !== expected))',
    '(outcome === "unknown") === (source !== "literal" && source !== "absent")',
  ]),
  integrity('logicalAnd', [finding], [
    '(outcome === "fail") === ("fail" in outcomes)',
    '(outcome === "unknown") === (!("fail" in outcomes) && "unknown" in outcomes)',
    '(outcome === "pass") === (!("fail" in outcomes) && !("unknown" in outcomes))',
  ]),
  integrity('logicalOr', [finding], [
    '(outcome === "pass") === ("pass" in outcomes)',
    '(outcome === "unknown") === (!("pass" in outcomes) && "unknown" in outcomes)',
    '(outcome === "fail") === (!("pass" in outcomes) && !("unknown" in outcomes))',
  ]),
  integrity('withBlockingTriggers', [finding], [
    '(outcome === "pass") === (!blocked && findingResult === "pass")',
    '(outcome === "unknown") === (findingResult === "unknown" || (blocked && findingResult === "pass"))',
    'findingResult !== "pass" ==> outcome === findingResult',
  ]),
  integrity('runtimeFinding', ['ConversionTrackingRuntimeObservation'], [
    '(outcome === "pass") === (observation === "observed")',
    '(outcome === "unknown") === (observation !== "observed")',
  ]),
]
