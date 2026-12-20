import { fp, translateFloats } from './float.mjs'

const zero = fp(0)
const one = fp(1)
function bands(variable, high, low, [best, middle, worst] = ['positive', 'caution', 'negative']) {
  // NaN is unordered and cannot qualify for either positive threshold.
  return `(ite (or (fp.isNaN ${variable}) (fp.lt ${variable} ${fp(low)})) "${worst}"
    (ite (fp.lt ${variable} ${fp(high)}) "${middle}" "${best}"))`
}

function rate(part, total, missing) {
  const value = `(divide ${part} ${total})`
  return `(ite (or (fp.isNaN ${total}) (fp.leq ${total} ${zero}))
    ${missing} ${missing === 'none' ? '(some ' + value + ')' : value})`
}

const score = bands('score', 70, 40)
const clamp = `(ite (fp.gt value ${one}) ${one} (ite (fp.lt value ${zero}) ${zero} value))`
const intel = 'packages/intelligence/src/'
const page = 'apps/web/src/components/project/PageAuditEvidence.tsx'
const audit = 'apps/web/src/components/project/TechnicalAeoSection.tsx'
const contracts = 'packages/contracts/src/'
function rule(file, name, expected, constants) {
  return { file, name, expected, constants }
}

const finite = n => `(and (not (fp.isInfinite ${n})) (not (fp.isNaN ${n})))`
const change = '(divide (fp.sub RNE current baseline) baseline)'
const factor = `(ite percentUnit ${fp(1e6)} ${fp(1e8)})`

export const numberRules = [
  // Compare to the finite set of permitted codes over the entire JS number domain.
  rule(contracts + 'answer-service.ts', 'isRetrySafeStatus',
    '(or ' + [408, 429, ...Array.from({ length: 100 }, (_, i) => 500 + i)]
      .map(code => '(fp.eq status ' + fp(code) + ')').join(' ') + ')'),
  rule(contracts + 'statistics.ts', 'shareOf',
    `(ite (and ${finite('part')} ${finite('total')})
      (ite (fp.leq part ${zero}) (some ${zero}) (ite (fp.gt total ${zero}) (some (divide part total)) none)) none)`),
  rule(contracts + 'formatting.ts', 'relativeChangeRatio',
    `(ite (and (fp.gt baseline ${zero}) ${finite('current')} ${finite('baseline')} ${finite(change)}) (some ${change}) none)`),
  rule(contracts + 'technical-aeo.ts', 'templateLinkUbiquityAvailable',
    `(and (fp.leq ${fp(15)} pagesFetched) (not (fp.isInfinite pagesFetched)))`, ['TEMPLATE_LINK_MIN_FETCHED_PAGES']),
  rule(contracts + 'money.ts', 'dollarsToMicros',
    `(jsRound (fp.mul RNE dollars ${fp(1e6)}))`, ['MICROS_PER_UNIT']),
  rule(contracts + 'ads.ts', 'adsCpcMicros',
    `(ite (or (fp.isNaN clicks) (fp.leq clicks ${zero})) none (some (jsRound (divide spendMicros clicks))))`),
  rule(contracts + 'ratio-unit.ts', 'percentOf',
    `(ite (or (fp.isNaN whole) (fp.leq whole ${zero})) none (some (wirePercent (fp.mul RNE (divide part whole) ${fp(100)}))))`),
  rule(contracts + 'ratio-unit.ts', 'roundRatio',
    `(let ((scale ${factor})) (divide (fp.add RNE (jsRound (fromFixed6 (fp.mul RNE value scale))) ${zero}) scale))`),
  rule(contracts + 'money.ts', 'microsToDollars', `(divide micros ${fp(1e6)})`, ['MICROS_PER_UNIT']),
  rule(contracts + 'ads.ts', 'adsCtr', rate('clicks', 'impressions', 'none')),
  rule('packages/api-routes/src/bing-data.ts', 'ctrOf', rate('clicks', 'impressions', zero)),
  rule(intel + 'health.ts', 'citedRateOver', rate('cited', 'measured', 'none')),
  rule(contracts + 'ratio-unit.ts', 'clamp01', clamp),
  rule(intel + 'movement-summary.ts', 'movementTone',
    '(ite (fp.lt lost gained) "positive" (ite (fp.lt gained lost) "negative" "neutral"))'),
  rule(intel + 'score-tones.ts', 'gapTone',
    `(ite (fp.isZero gapCount) "positive"
      (ite (and (fp.gt totalCount ${zero}) (fp.leq ${fp(0.3)} (divide gapCount totalCount))) "negative" "caution"))`),
  rule(intel + 'score-tones.ts', 'scoreTone', score),
  rule(intel + 'mention-share.ts', 'mentionShareTone', bands('score', 50, 25)),
  rule('apps/web/src/lib/tone-helpers.ts', 'mentionShareTone', bands('percent', 50, 25)),
  rule(page, 'scoreTone', score),
  rule(page, 'scoreStatus', bands('score', 70, 40, ['pass', 'partial', 'fail'])),
  rule(audit, 'scoreTone', score),
  rule(audit, 'scoreTextClass', bands('score', 70, 40, ['text-positive-400', 'text-caution-400', 'text-negative-400'])),
  rule(audit, 'statusLabel', bands('score', 70, 40, ['Pass', 'Partial', 'Fail'])),
]

export function numberClaims() {
  return translateFloats(numberRules)
}
