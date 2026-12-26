import { describe, expect, it } from 'vitest'
import {
  buildVisibilityReport,
  visibilityComparisonPopulation,
  type VisibilityReportReaderInput,
} from '../src/visibility-report-reader.js'

const AT = '2026-09-04T12:00:00.000Z'

describe('exact engine-row source membership', () => {
  it('deduplicates shared target edges and never invents an ID for an unanswered slot', () => {
    const source = run()
    source.observations = source.observations.filter(observation => observation.slotId !== 'beta-slot')
    const report = buildVisibilityReport(input({ runs: [source], selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 50 } }))
    const rows = report.populations[0]!.queries.items
    expect(rows.find(row => row.location === 'Alpha')!.sourceSnapshotIds).toEqual(['answer-alpha'])
    expect(rows.find(row => row.location === 'Beta')!.sourceSnapshotIds).toEqual([])
  })
})

describe('per-target uncertain identity and positive citation evidence', () => {
  it('keeps a known citation when source capture is partial, without fabricating a negative', () => {
    const selected = run()
    selected.observations[0]!.citationComplete = false
    const report = buildVisibilityReport(input({ runs: [selected], selection: { queryClass: 'non-brand', scope: 'market', scopeKey: 'alpha', queryKey: 'nearby:alpha', location: { kind: 'all' }, limit: 50 } }))
    const population = report.populations[0]!
    expect(population.summary.citationCoverage.reason).toBe('evidence-incomplete')
    expect(population.queries.items[0]!.citationCoverage.reason).toBe('evidence-incomplete')
    expect(population.breakdown.properties[0]!.citationCoverage.reason).toBe('evidence-incomplete')
    expect(population.breakdown.groups[0]!.citationCoverage.reason).toBe('evidence-incomplete')
    expect(report.populations[0]!.evidence.items[0]!.cited).toBe(true)
    selected.observations[0]!.citedTargetKeys = []
    const absent = buildVisibilityReport(input({ runs: [selected], selection: { queryClass: 'non-brand', scope: 'market', scopeKey: 'alpha', queryKey: 'nearby:alpha', location: { kind: 'all' }, limit: 50 } }))
    expect(absent.populations[0]!.summary.citationCoverage.reason).toBe('evidence-incomplete')
    expect(absent.populations[0]!.evidence.items[0]!.cited).toBeNull()
  })

  it('retains property reach established by one answer when another has uncertain identity', () => {
    const selected = run()
    const observations = selected.observations.map((observation, index) => ({
      ...observation,
      ...(index === 1 ? { unknownMentionTargetKeys: ['north'] } : {}),
    }))
    const report = buildVisibilityReport(input({
      runs: [{ ...selected, observations }],
      selection: { queryClass: 'non-brand', scope: 'property', scopeKey: 'north', location: { kind: 'all' }, limit: 50 },
    }))
    const summary = report.populations[0]!.summary
    // The uncertain answer leaves the rate; the one attributable answer names North.
    expect(summary.mentionCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1, unattributed: 1 })
    expect(summary.propertyReach).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(summary.outcomes).toMatchObject({ bothSignals: 1, notMeasured: 0, total: 1 })
  })

  it('retains per-property uncertainty and its reason in summary and answer evidence', () => {
    const selected = run()
    selected.observations[0]!.mentionedTargetKeys = []
    const observations = selected.observations.map((observation, index) => ({ ...observation, ...(index === 0 ? { unknownMentionTargetKeys: ['north'] } : {}) }))
    const report = buildVisibilityReport(input({ runs: [{ ...selected, observations }], selection: { queryClass: 'non-brand', scope: 'market', scopeKey: 'alpha', queryKey: 'nearby:alpha', location: { kind: 'all' }, limit: 50 } }))
    expect(report.populations[0]!.summary.mentionCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'identity-ambiguous' })
    expect(report.populations[0]!.evidence.items[0]).toMatchObject({ mentioned: null, mentionUnavailableReason: 'identity-ambiguous', cited: true })
    observations[0]!.unknownMentionTargetKeys = ['south']
    observations[0]!.mentionedTargetKeys = ['north']
    const known = buildVisibilityReport(input({ runs: [{ ...selected, observations }], selection: { queryClass: 'non-brand', scope: 'market', scopeKey: 'alpha', location: { kind: 'all' }, limit: 50 } }))
    expect(known.populations[0]!.summary.mentionCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
  })
})

describe('answers whose source list was partly saved', () => {
  function partlySavedReport(selected: ReturnType<typeof brandedRun>) {
    return buildVisibilityReport(input({
      activeDefinition: selected.definition,
      runs: [selected],
      selection: { queryClass: 'branded', scope: 'project', location: { kind: 'all' }, limit: 50 },
    })).populations[0]!
  }

  it('shows on each engine row what the saved links cite, outside the rate', () => {
    // Three one-answer rows. Answer 0 saved a link to North; answer 1 saved none.
    const selected = brandedRun(['mentioned', 'mentioned', 'not-mentioned'])
    selected.observations[0]!.citationComplete = false
    selected.observations[1]!.citationComplete = false
    const population = partlySavedReport(selected)

    expect(population.queries.items.map(row => [row.queryKey, row.citationCoverage, row.uncheckedSources])).toEqual([
      ['brand:0', { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }, { answers: 1, citedAnswers: 1, citedTargetKeys: ['north'] }],
      ['brand:1', { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }, { answers: 1, citedAnswers: 0, citedTargetKeys: [] }],
      ['brand:2', { numerator: 0, denominator: 1, rate: 0 }, undefined],
    ])
    // The saved North link never enters the rate: 0 of the 1 checked answer.
    expect(population.summary.citationCoverage).toEqual({ numerator: 0, denominator: 1, rate: 0, unchecked: 2 })
  })

  it('counts the Properties that read not measured only because of a partly saved answer', () => {
    // North is mentioned, its one checked answer cites nothing, and its other
    // answer's sources were partly saved. South has no branded answer at all,
    // which is a different reason to be not measured.
    const selected = brandedRun(['mentioned', 'not-mentioned'])
    selected.observations[0]!.citedTargetKeys = []
    selected.observations[1]!.citationComplete = false
    const population = partlySavedReport(selected)
    expect(population.summary.outcomes).toEqual({ bothSignals: 0, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 2, total: 2 })
    expect(population.summary.notMeasuredUnchecked).toBe(1)
  })

  it('does not blame a partly saved answer when another gap also leaves the Property unmeasured', () => {
    // An unknown mention: the answer kept no text.
    const noText = brandedRun(['no-text'])
    noText.observations[0]!.citedTargetKeys = []
    noText.observations[0]!.citationComplete = false
    expect(partlySavedReport(noText).summary).not.toHaveProperty('notMeasuredUnchecked')

    // A missing answer beside the unchecked one.
    const missing = brandedRun(['mentioned', 'mentioned'])
    missing.observations[0]!.citedTargetKeys = []
    missing.observations[0]!.citationComplete = false
    missing.observations = missing.observations.slice(0, 1)
    const population = partlySavedReport(missing)
    expect(population.summary.outcomes.notMeasured).toBe(2)
    expect(population.summary).not.toHaveProperty('notMeasuredUnchecked')
  })

  it('leaves both fields off when every answer was fully saved', () => {
    const population = partlySavedReport(brandedRun(['mentioned', 'not-mentioned']))
    expect(population.summary).not.toHaveProperty('notMeasuredUnchecked')
    expect(population.queries.items.every(row => !('uncheckedSources' in row))).toBe(true)
  })
})

type BrandedAnswer = 'mentioned' | 'not-mentioned' | 'unattributable' | 'no-text'

/**
 * One branded population over two Properties, one answer per slot, stored the
 * way `v2Observations` maps a snapshot: `mentionComplete` follows the answer
 * text, and an uncertain identity lands in `unknownMentionTargetKeys`.
 */
function brandedRun(answers: readonly BrandedAnswer[]) {
  const base = definition(2)
  const slots = answers.map((_, index) => ({
    id: `brand-slot-${index}`, executionId: `brand-exec-${index}`, queryKey: `brand:${index % 3}`, queryId: `brand-${index % 3}`,
    query: `Is North reliable? (${index % 3})`, provider: index % 2 === 0 ? 'openai' : 'gemini', location: 'Alpha',
  }))
  const edges = slots.map((slot, index) => ({
    id: `north-brand-${index}`, executionId: slot.executionId, targetKey: 'north', queryId: slot.queryId, queryClass: 'branded' as const,
    groupKeys: ['collection'], marketKeys: ['alpha'], competitorDomains: [],
  }))
  const observations = answers.map((answer, index) => ({
    slotId: slots[index]!.id, answerId: `brand-answer-${index}`, model: 'gpt-5',
    answerText: answer === 'no-text' ? null : answer === 'unattributable' ? 'Which North do you mean?' : 'North is reliable.',
    mentionComplete: answer !== 'no-text',
    mentionedTargetKeys: answer === 'mentioned' ? ['north'] : [],
    unknownMentionTargetKeys: answer === 'unattributable' ? ['north'] : [],
    citedTargetKeys: index === 0 ? ['north'] : [], citationComplete: true,
    competitorMentionDomains: [], competitorCitationDomains: [], observedCompetitorNames: [],
    sources: index === 0 ? ['https://north.example/brand'] : [], createdAt: AT,
  }))
  const frozen = { ...base, slots, edges }
  return run({ definition: frozen, observations })
}

function brandedReport(answers: readonly BrandedAnswer[], selection: Partial<VisibilityReportReaderInput['selection']> = {}) {
  const selected = brandedRun(answers)
  return buildVisibilityReport(input({
    activeDefinition: selected.definition,
    runs: [selected],
    selection: { queryClass: 'branded', scope: 'project', location: { kind: 'all' }, limit: 50, ...selection },
  })).populations[0]!
}

/** Ten mentioned, one not, one unattributable. */
const TWELVE: readonly BrandedAnswer[] = [...Array.from({ length: 10 }, () => 'mentioned' as const), 'not-mentioned', 'unattributable']

describe('mention coverage over attributable answers', () => {
  it('measures the attributable answers and reports how many it left out', () => {
    const population = brandedReport(TWELVE)
    // 10 of the 11 attributable answers. The uncertain answer is in neither side.
    expect(population.summary.mentionCoverage).toEqual({ numerator: 10, denominator: 11, rate: 10 / 11, unattributed: 1 })
    expect(population.summary.answerCount).toBe(12)
    // Mention and citation are independent: citation still reads all twelve answers.
    expect(population.summary.citationCoverage).toEqual({ numerator: 1, denominator: 12, rate: 1 / 12 })
    // Every other surface of the same rate agrees with the summary.
    expect(population.trend.at(-1)!.mentionCoverage).toEqual(population.summary.mentionCoverage)
    expect(population.breakdown.properties.find(row => row.id === 'north')!.mentionCoverage).toEqual(population.summary.mentionCoverage)
    expect(population.breakdown.groups.find(row => row.id === 'collection')!.mentionCoverage).toEqual(population.summary.mentionCoverage)
  })

  it('carries the count onto the query row that holds the uncertain answer only', () => {
    const rows = brandedReport(TWELVE).queries.items
    const withUnattributed = rows.filter(row => row.mentionCoverage.unattributed !== undefined)
    // Answer 11 is brand:2 on gemini (11 % 3 = 2, odd index).
    expect(withUnattributed.map(row => [row.queryKey, row.provider, row.mentionCoverage])).toEqual([
      ['brand:2', 'gemini', { numerator: 1, denominator: 1, rate: 1, unattributed: 1 }],
    ])
    expect(rows.reduce((total, row) => total + (row.mentionCoverage.denominator ?? 0) + (row.mentionCoverage.unattributed ?? 0), 0)).toBe(12)
  })

  it('keeps the unattributable answer as not checked in its evidence, never as not mentioned', () => {
    const population = brandedReport(TWELVE, { queryKey: 'brand:2' })
    const uncertain = population.evidence.items.find(row => row.answerId === 'brand-answer-11')!
    expect(uncertain).toMatchObject({ mentioned: null, mentionUnavailableReason: 'identity-ambiguous' })
    expect(population.evidence.items.find(row => row.answerId === 'brand-answer-2')).toMatchObject({ mentioned: true })
  })

  it('keeps one negative plus one unattributable answer an unknown outcome, consistent with reach', () => {
    // Answer 0 is not mentioned but cited; answer 1 cannot be tied to one property.
    const population = brandedReport(['not-mentioned', 'unattributable'])
    expect(population.summary.mentionCoverage).toEqual({ numerator: 0, denominator: 1, rate: 0, unattributed: 1 })
    expect(population.summary.propertyReach).toEqual({ numerator: null, denominator: null, rate: null, reason: 'identity-ambiguous' })
    // North is never "cited only": its mention outcome is unknown.
    expect(population.summary.outcomes).toMatchObject({ citedOnly: 0, neither: 0, notMeasured: 2, total: 2 })
    expect(population.breakdown.properties.find(row => row.id === 'north')!.mentionCoverage)
      .toEqual({ numerator: 0, denominator: 1, rate: 0, unattributed: 1 })
  })

  it('stays unavailable as identity-ambiguous when every answer is unattributable', () => {
    const population = brandedReport(['unattributable', 'unattributable'])
    expect(population.summary.mentionCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'identity-ambiguous' })
    expect(population.summary.citationCoverage).toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
  })

  it('still withholds the rate for a missing mention signal, even beside an uncertain answer', () => {
    const population = brandedReport(['mentioned', 'unattributable', 'no-text'])
    expect(population.summary.mentionCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
  })

  it('compares the partial rate with the previous sweep', () => {
    const previous = { ...brandedRun([...Array.from({ length: 9 }, () => 'mentioned' as const), 'not-mentioned', 'not-mentioned', 'not-mentioned']), id: 'run-1', createdAt: '2026-09-03T12:00:00.000Z' }
    const current = brandedRun(TWELVE)
    const report = buildVisibilityReport(input({
      activeDefinition: current.definition,
      runs: [previous, current],
      previous: { run: previous },
      selection: { queryClass: 'branded', scope: 'project', location: { kind: 'all' }, limit: 50 },
    }))
    const comparison = report.populations[0]!.comparison
    expect(comparison?.state).toBe('available')
    if (comparison?.state !== 'available') return
    expect(comparison.mentionCoverage).toEqual({ state: 'available', previous: { numerator: 9, denominator: 12, rate: 0.75 }, delta: 10 / 11 - 0.75 })
  })
})

describe('answers asked only for Properties whose name is unconfirmed', () => {
  /** North's branded answers beside a new page's own: "Botox" is in the plan, but nobody has said yet that its name counts. */
  function reportWithNewPage(north: readonly BrandedAnswer[], newPageAnswers: number, marked = true, selection: Partial<VisibilityReportReaderInput['selection']> = {}) {
    const total = north.length + newPageAnswers
    const base = brandedRun([...north, ...Array.from({ length: newPageAnswers }, () => 'not-mentioned' as const)])
    const frozen = {
      ...base.definition,
      targets: [...base.definition.targets, { id: 'botox', label: 'Botox', mentionEligible: false, ...(marked ? { nameUnconfirmed: true as const } : {}) }],
      edges: base.definition.edges.map((edge, index) => index < north.length ? edge : { ...edge, targetKey: 'botox', groupKeys: [], marketKeys: [] }),
    }
    const selected = { ...base, definition: frozen }
    expect(frozen.edges).toHaveLength(total)
    return buildVisibilityReport(input({
      activeDefinition: frozen,
      runs: [selected],
      selection: { queryClass: 'branded', scope: 'project', location: { kind: 'all' }, limit: 50, ...selection },
    })).populations[0]!
  }

  it('leaves them out of the whole site\'s mentions instead of withholding the number', () => {
    const population = reportWithNewPage(['mentioned', 'mentioned', 'not-mentioned'], 2)
    expect(population.summary.mentionCoverage).toEqual({ numerator: 2, denominator: 3, rate: 2 / 3, unattributed: 2 })
    // Citation needs no name, so it still reads all five answers.
    expect(population.summary.citationCoverage).toMatchObject({ denominator: 5 })
    expect(population.summary).toMatchObject({ notMeasuredUnconfirmed: 1, outcomes: { total: 3 } })
    expect(population.trend.at(-1)!.mentionCoverage).toEqual(population.summary.mentionCoverage)
    expect(population.breakdown.properties.find(row => row.id === 'botox')!.mentionCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'name-unconfirmed' })
  })

  it('names the reason on the answer itself and on a population of nothing else', () => {
    const nothingElse = reportWithNewPage([], 2, true, { queryKey: 'brand:0' })
    expect(nothingElse.summary.mentionCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'name-unconfirmed' })
    expect(nothingElse.evidence.items[0]).toMatchObject({ mentioned: null, mentionUnavailableReason: 'name-unconfirmed' })
  })

  it('still withholds the number for a missing answer, and for any other Property without names', () => {
    expect(reportWithNewPage(['mentioned', 'no-text'], 1).summary.mentionCoverage.reason).toBe('evidence-incomplete')
    // Revisions published before the marker keep reading as they did.
    const unmarked = reportWithNewPage(['mentioned', 'mentioned'], 1, false)
    expect(unmarked.summary.mentionCoverage.reason).toBe('evidence-incomplete')
    expect(unmarked.summary).not.toHaveProperty('notMeasuredUnconfirmed')
  })
})

it('gives a Simple change on the same answers alone: same place, whole checks, and sources both times', () => {
  type Run = VisibilityReportReaderInput['runs'][number]
  const change = (previous: Run, current: Run, extra: Run[] = []) => buildVisibilityReport(input({
    mode: 'simple', activeDefinition: current.definition, runs: [previous, ...extra, current], previousDay: { run: previous },
    selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 50 },
  })).populations[0]!.matchedChange
  const first = citationRun(['cited', 'cited', 'no-sources'], 'run-1', '2026-09-01T12:00:00.000Z')
  const latest = citationRun(['cited', 'not-cited', 'no-sources'])
  // The local model gives no sources, so it is no lost citation and not in the total.
  expect(change(first, latest)).toMatchObject({ state: 'available', citationCoverage: { previous: 2, current: 1, total: 2 } })

  const spot = { ...citationRun(['not-cited', 'not-cited'], 'run-spot', '2026-09-03T12:00:00.000Z'), scoped: true }
  expect(change(first, latest, [spot])).toMatchObject({ previousRun: { id: 'run-1' }, citationCoverage: { previous: 2, current: 1 } })

  const elsewhere = { ...first, definition: { ...first.definition, slots: first.definition.slots.map(slot => ({ ...slot, location: 'Beta' })) } }
  expect(change(elsewhere, latest)).toMatchObject({ state: 'unavailable', reason: 'no-shared-answers' })
})

type CitationAnswer = 'cited' | 'not-cited' | 'unchecked' | 'unchecked-cited' | 'missing' | 'no-sources'

/**
 * One non-brand population for North, one answer per slot, stored the way
 * `v2Observations` maps a snapshot: `citationComplete` is false for an answer
 * that was saved with incomplete source-link capture. A captured positive may
 * still be on such an answer (`unchecked-cited`). `missing` has no saved answer.
 * `no-sources` is a local model's answer: no sources at all, flagged
 * `citationMeasured: false` as the kernel marks it. The tracked competitor is
 * cited exactly where North is.
 */
function citationRun(answers: readonly CitationAnswer[], id = 'run-2', createdAt = AT) {
  const base = definition(2)
  const slots = answers.map((_, index) => ({
    id: `cite-slot-${index}`, executionId: `cite-exec-${index}`, queryKey: `nearby:${index % 3}`, queryId: `nearby-${index % 3}`,
    query: `Best service nearby? (${index % 3})`, provider: answers[index] === 'no-sources' ? 'local' : index % 2 === 0 ? 'openai' : 'gemini', location: 'Alpha',
  }))
  const edges = slots.map((slot, index) => ({
    id: `north-cite-${index}`, executionId: slot.executionId, targetKey: 'north', queryId: slot.queryId, queryClass: 'non-brand' as const,
    groupKeys: ['collection'], marketKeys: ['alpha'], competitorDomains: ['rival.example'],
  }))
  const observations = answers.flatMap((answer, index) => {
    if (answer === 'missing') return []
    const cited = answer === 'cited' || answer === 'unchecked-cited'
    return [{
      slotId: slots[index]!.id, answerId: `cite-answer-${index}`, model: 'gpt-5', answerText: 'North and Rival are options.',
      mentionedTargetKeys: ['north'], citedTargetKeys: cited ? ['north'] : [],
      citationComplete: answer === 'cited' || answer === 'not-cited',
      ...(answer === 'no-sources' ? { citationMeasured: false } : {}),
      competitorMentionDomains: ['rival.example'], competitorCitationDomains: cited ? ['rival.example'] : [], observedCompetitorNames: [],
      sources: cited ? ['https://north.example/alpha', 'https://rival.example/alpha'] : [], createdAt,
    }]
  })
  return run({ id, createdAt, definition: { ...base, slots, edges }, observations })
}

function citationReport(answers: readonly CitationAnswer[], selection: Partial<VisibilityReportReaderInput['selection']> = {}) {
  const selected = citationRun(answers)
  return buildVisibilityReport(input({
    activeDefinition: selected.definition,
    runs: [selected],
    selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 50, ...selection },
  })).populations[0]!
}

/** Three cited, six not cited, one saved answer whose sources could not be checked. */
const TEN: readonly CitationAnswer[] = [
  'cited', 'cited', 'cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'not-cited', 'unchecked',
]

describe('citation coverage over checked answers', () => {
  it('takes the rate over the checked answers and counts the unchecked one beside it', () => {
    const population = citationReport(TEN)
    const expected = { numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1 }
    expect(population.summary.answerCount).toBe(10)
    expect(population.summary.citationCoverage).toEqual(expected)
    // Every other surface of the same rate agrees with the summary.
    expect(population.trend.at(-1)!.citationCoverage).toEqual(expected)
    expect(population.breakdown.properties.find(row => row.id === 'north')!.citationCoverage).toEqual(expected)
    expect(population.breakdown.groups.find(row => row.id === 'collection')!.citationCoverage).toEqual(expected)
    // Mention and citation are independent: the unchecked answer still counts for mention.
    expect(population.summary.mentionCoverage).toEqual({ numerator: 10, denominator: 10, rate: 1 })
  })

  it('carries the count onto the query row that holds the unchecked answer only', () => {
    const rows = citationReport(TEN).queries.items
    // Answer 9 is nearby:0 on gemini (9 % 3 = 0, odd index).
    expect(rows.filter(row => row.citationCoverage.unchecked !== undefined)
      .map(row => [row.queryKey, row.provider, row.citationCoverage]))
      .toEqual([['nearby:0', 'gemini', { numerator: 0, denominator: 1, rate: 0, unchecked: 1 }]])
    expect(rows.reduce((total, row) => total + (row.citationCoverage.denominator ?? 0) + (row.citationCoverage.unchecked ?? 0), 0)).toBe(10)
  })

  it('applies the same rule to a tracked competitor, leaving its mention rate untouched', () => {
    expect(citationReport(TEN).competitors).toEqual([{
      domain: 'rival.example',
      answerCount: 10,
      mentionCoverage: { numerator: 10, denominator: 10, rate: 1 },
      citationCoverage: { numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1 },
    }])
  })

  it('excludes an unchecked answer even when it carries a captured positive', () => {
    const answers = TEN.map((answer, index) => index === 9 ? 'unchecked-cited' as const : answer)
    const population = citationReport(answers, { queryKey: 'nearby:0' })
    expect(population.summary.citationCoverage).toEqual({ numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1 })
    expect(population.competitors[0]!.citationCoverage).toEqual({ numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1 })
    // The answer evidence still shows the link that was seen.
    expect(population.evidence.items.find(row => row.answerId === 'cite-answer-9')).toMatchObject({ cited: true })
  })

  it('is unavailable as evidence-incomplete only when every answer is unchecked', () => {
    const population = citationReport(['unchecked', 'unchecked-cited'])
    expect(population.summary.citationCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    expect(population.competitors[0]!.citationCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
  })

  it('still withholds the rate for a missing answer, even beside an unchecked one', () => {
    const answers = TEN.map((answer, index) => index === 8 ? 'missing' as const : answer)
    const population = citationReport(answers)
    expect(population.summary.answerCount).toBe(9)
    expect(population.summary.citationCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    expect(population.breakdown.properties.find(row => row.id === 'north')!.citationCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    expect(population.competitors[0]!.citationCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
  })

  it('keeps a Property whose only possible citation is unchecked an unknown outcome', () => {
    // Mentioned in both answers, not cited in the checked one: 0 of 1, one unchecked.
    const population = citationReport(['not-cited', 'unchecked'])
    expect(population.summary.citationCoverage).toEqual({ numerator: 0, denominator: 1, rate: 0, unchecked: 1 })
    // North is never "mentioned only": its citation outcome is unknown. (South
    // has no assignment in this population, so it is not measured either.)
    expect(population.summary.outcomes).toMatchObject({ mentionedOnly: 0, notMeasured: 2, total: 2 })
  })

  it('compares the checked rate with the previous sweep', () => {
    const previous = citationRun(['cited', ...Array.from({ length: 9 }, () => 'not-cited' as const)], 'run-1', '2026-09-03T12:00:00.000Z')
    const current = citationRun(TEN)
    const report = buildVisibilityReport(input({
      activeDefinition: current.definition,
      runs: [previous, current],
      previous: { run: previous },
      selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 50 },
    }))
    const comparison = report.populations[0]!.comparison
    expect(comparison?.state).toBe('available')
    if (comparison?.state !== 'available') return
    expect(comparison.citationCoverage).toEqual({ state: 'available', previous: { numerator: 1, denominator: 10, rate: 0.1 }, delta: 3 / 9 - 0.1 })
  })

  it('keeps the per-answer unknown in the monthly comparison population, which excludes it itself', () => {
    const snapshots = visibilityComparisonPopulation(citationRun(TEN), {
      queryClass: 'all', scope: 'project', location: { kind: 'all' }, limit: 50,
    }).snapshots
    expect(snapshots.map(snapshot => snapshot.citation)).toEqual([true, true, true, false, false, false, false, false, false, null])
  })
})

describe('citation coverage beside engines that return no sources', () => {
  /** TEN plus two local-model answers whose citation was never measured. */
  const TWELVE: readonly CitationAnswer[] = [...TEN, 'no-sources', 'no-sources']

  it('leaves those answers out of both sides and counts them apart from unchecked ones', () => {
    const population = citationReport(TWELVE)
    const expected = { numerator: 3, denominator: 9, rate: 3 / 9, unchecked: 1, citationNotMeasured: 2 }
    expect(population.summary.answerCount).toBe(12)
    expect(population.summary.citationCoverage).toEqual(expected)
    expect(population.trend.at(-1)!.citationCoverage).toEqual(expected)
    expect(population.breakdown.properties.find(row => row.id === 'north')!.citationCoverage).toEqual(expected)
    expect(population.competitors[0]!.citationCoverage).toEqual(expected)
    // Their mention is measured like any other answer's.
    expect(population.summary.mentionCoverage).toEqual({ numerator: 12, denominator: 12, rate: 1 })
    // The local engine's own row has nothing to read, for its own reason.
    expect(population.queries.items.filter(row => row.provider === 'local').map(row => row.citationCoverage)).toEqual([
      { numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' },
      { numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' },
    ])
    expect(population.queries.items.filter(row => row.provider === 'local').some(row => row.uncheckedSources !== undefined)).toBe(false)
  })

  it('lets one checked answer decide the outcome beside an engine without sources', () => {
    // North is mentioned in both answers and not cited in the one that could cite.
    const population = citationReport(['not-cited', 'no-sources'])
    expect(population.summary.citationCoverage).toEqual({ numerator: 0, denominator: 1, rate: 0, citationNotMeasured: 1 })
    // Unlike a partly saved answer, it cannot hide a citation: North is mentioned
    // only. South has no assignment in this population, so it is not measured.
    expect(population.summary.outcomes).toEqual({ bothSignals: 0, mentionedOnly: 1, citedOnly: 0, neither: 0, notMeasured: 1, total: 2 })
    expect(population.summary).not.toHaveProperty('notMeasuredUnchecked')
    expect(population.summary).not.toHaveProperty('notMeasuredNoSources')
  })

  it('reads a Property answered only by engines without sources as not measured, never "sources partly saved"', () => {
    const population = citationReport(['no-sources', 'no-sources'], { queryKey: 'nearby:0' })
    expect(population.summary.citationCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' })
    expect(population.competitors[0]!.citationCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' })
    expect(population.summary.outcomes).toEqual({ bothSignals: 0, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 2, total: 2 })
    // North is the one not measured for this reason; South has no answer at all.
    expect(population.summary.notMeasuredNoSources).toBe(1)
    expect(population.summary).not.toHaveProperty('notMeasuredUnchecked')
    expect(population.evidence.items.map(row => [row.answerId, row.mentioned, row.cited, row.citationUnavailableReason]))
      .toEqual([['cite-answer-0', true, null, 'citation-not-measured']])
  })

  it('flags those answers in the monthly comparison population instead of leaving an unknown', () => {
    const snapshots = visibilityComparisonPopulation(citationRun(['cited', 'no-sources']), {
      queryClass: 'all', scope: 'project', location: { kind: 'all' }, limit: 50,
    }).snapshots
    expect(snapshots.map(snapshot => [snapshot.provider, snapshot.citation, snapshot.citationNotMeasured])).toEqual([
      ['openai', true, false],
      ['local', null, true],
    ])
  })
})

function input(overrides: Partial<VisibilityReportReaderInput> = {}): VisibilityReportReaderInput {
  return {
    mode: 'advanced',
    activeRevision: 2,
    pendingAssignmentCount: 0,
    selection: {
      queryClass: 'all',
      scope: 'project',
      location: { kind: 'all' },
      limit: 50,
    },
    activeDefinition: definition(2),
    runs: [run()],
    ...overrides,
  }
}

function definition(revision: number) {
  return {
    revision,
    provenance: { kind: 'frozen-advanced' as const, definitionRevision: revision },
    scopeOptions: [
      { id: 'project', label: 'Project', kind: 'project' as const, targetCount: 2 },
      { id: 'north', label: 'North', kind: 'property' as const, targetCount: 1 },
      { id: 'south', label: 'South', kind: 'property' as const, targetCount: 1 },
      { id: 'collection', label: 'Collection', kind: 'group' as const, targetCount: 2 },
      { id: 'alpha', label: 'Alpha', kind: 'market' as const, targetCount: 1 },
      { id: 'beta', label: 'Beta', kind: 'market' as const, targetCount: 1 },
    ],
    targets: [
      { id: 'north', label: 'North', mentionEligible: true },
      { id: 'south', label: 'South', mentionEligible: true },
    ],
    groups: [{ id: 'collection', label: 'Collection', targetKeys: ['north', 'south'] }],
    competitorAvailability: { state: 'available' as const },
    slots: [
      { id: 'alpha-slot', executionId: 'alpha-exec', queryKey: 'nearby:alpha', queryId: 'nearby', query: 'Best service nearby?', provider: 'openai', location: 'Alpha' },
      { id: 'beta-slot', executionId: 'beta-exec', queryKey: 'nearby:beta', queryId: 'nearby', query: 'Best service nearby?', provider: 'openai', location: 'Beta' },
      { id: 'brand-slot', executionId: 'brand-exec', queryKey: 'brand:alpha', queryId: 'brand', query: 'Is North reliable?', provider: 'openai', location: 'Alpha' },
    ],
    edges: [
      // Same Target, two contexts. A market must select exactly one of these.
      { id: 'north-alpha', executionId: 'alpha-exec', targetKey: 'north', queryId: 'nearby', queryClass: 'non-brand' as const, groupKeys: ['collection'], marketKeys: ['alpha'], competitorDomains: ['rival.example'] },
      { id: 'north-beta', executionId: 'beta-exec', targetKey: 'north', queryId: 'nearby', queryClass: 'non-brand' as const, groupKeys: ['collection'], marketKeys: ['beta'], competitorDomains: ['rival.example'] },
      { id: 'south-alpha', executionId: 'alpha-exec', targetKey: 'south', queryId: 'nearby', queryClass: 'unknown' as const, groupKeys: ['collection'], marketKeys: ['alpha'], competitorDomains: ['rival.example'] },
      { id: 'north-brand', executionId: 'brand-exec', targetKey: 'north', queryId: 'brand', queryClass: 'branded' as const, groupKeys: ['collection'], marketKeys: ['alpha'], competitorDomains: ['rival.example'] },
    ],
  }
}

function run(overrides: Partial<VisibilityReportReaderInput['runs'][number]> = {}) {
  return {
    id: 'run-2',
    createdAt: AT,
    completedAt: AT,
    state: 'measured' as const,
    probe: false,
    definition: definition(2),
    definitionId: 'v2',
    comparableDefinitionIds: [],
    modelFingerprint: 'openai:gpt-5',
    observations: [
      {
        slotId: 'alpha-slot', answerId: 'answer-alpha', model: 'gpt-5', answerText: 'North is recommended; Rival is also listed.',
        mentionedTargetKeys: ['north'], citedTargetKeys: ['north'], citationComplete: true,
        competitorMentionDomains: ['rival.example'], competitorCitationDomains: [], observedCompetitorNames: [],
        sources: ['https://north.example/alpha'], createdAt: AT,
      },
      {
        slotId: 'beta-slot', answerId: 'answer-beta', model: 'gpt-5', answerText: 'North is not named.',
        mentionedTargetKeys: [], citedTargetKeys: [], citationComplete: true,
        competitorMentionDomains: [], competitorCitationDomains: ['rival.example'], observedCompetitorNames: [],
        sources: ['https://rival.example/beta'], createdAt: AT,
      },
      {
        slotId: 'brand-slot', answerId: 'answer-brand', model: null, answerText: 'North is reliable.',
        mentionedTargetKeys: ['north'], citedTargetKeys: [], citationComplete: true,
        competitorMentionDomains: [], competitorCitationDomains: [], observedCompetitorNames: [],
        sources: [], createdAt: AT,
      },
    ],
    ...overrides,
  }
}

describe('buildVisibilityReport', () => {
  it('returns all classes as independent populations and never a pooled headline', () => {
    const report = buildVisibilityReport(input())

    expect(report.populations.map(population => population.queryClass)).toEqual(['branded', 'non-brand', 'unknown'])
    expect(report.populations.find(population => population.queryClass === 'non-brand')?.summary.mentionCoverage)
      .toEqual({ numerator: 1, denominator: 2, rate: 0.5 })
    expect(report.populations.find(population => population.queryClass === 'unknown')?.summary.mentionCoverage)
      .toEqual({ numerator: 0, denominator: 1, rate: 0 })
    expect(report.populations.map(population => [population.queryClass, population.breakdown.providers])).toEqual([
      ['branded', [{ provider: 'openai', queryCount: 1, answerCount: 1, mentionCoverage: { numerator: 1, denominator: 1, rate: 1 }, citationCoverage: { numerator: 0, denominator: 1, rate: 0 } }]],
      ['non-brand', [{ provider: 'openai', queryCount: 2, answerCount: 2, mentionCoverage: { numerator: 1, denominator: 2, rate: 0.5 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5 } }]],
      ['unknown', [{ provider: 'openai', queryCount: 1, answerCount: 1, mentionCoverage: { numerator: 0, denominator: 1, rate: 0 }, citationCoverage: { numerator: 0, denominator: 1, rate: 0 } }]],
    ])
  })

  it('deduplicates target edges per engine and withholds missing-answer rates within the frozen scope', () => {
    const selected = run()
    const geminiSlots = selected.definition.slots.filter(slot => slot.id !== 'brand-slot').map(slot => ({ ...slot, id: `gemini-${slot.id}`, provider: 'gemini' }))
    selected.definition.slots.push(...geminiSlots)
    selected.definition.edges.push({ ...selected.definition.edges[0]!, id: 'duplicate-alpha' })
    selected.observations.push({ ...selected.observations[0]!, slotId: 'gemini-alpha-slot', answerId: 'answer-gemini', model: 'gemini-model' })
    const report = buildVisibilityReport(input({ runs: [selected], selection: { ...input().selection, queryClass: 'non-brand' } }))
    expect(report.populations[0]!.breakdown.providers).toEqual([
      { provider: 'gemini', queryCount: 2, answerCount: 1, mentionCoverage: { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }, citationCoverage: { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' } },
      { provider: 'openai', queryCount: 2, answerCount: 2, mentionCoverage: { numerator: 1, denominator: 2, rate: 0.5 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5 } },
    ])
    const market = buildVisibilityReport(input({ runs: [selected], selection: { ...input().selection, queryClass: 'non-brand', scope: 'market', scopeKey: 'alpha' } }))
    expect(market.populations[0]!.breakdown.providers).toEqual([
      { provider: 'gemini', queryCount: 1, answerCount: 1, mentionCoverage: { numerator: 1, denominator: 1, rate: 1 }, citationCoverage: { numerator: 1, denominator: 1, rate: 1 } },
      { provider: 'openai', queryCount: 1, answerCount: 1, mentionCoverage: { numerator: 1, denominator: 1, rate: 1 }, citationCoverage: { numerator: 1, denominator: 1, rate: 1 } },
    ])
  })

  it.each(['project', 'group', 'property', 'market'] as const)('returns identical class populations and cursors within an all-class %s report', scope => {
    const scopeKeys = { project: undefined, group: 'collection', property: 'north', market: 'alpha' }
    const selection = { ...input().selection, scope, scopeKey: scopeKeys[scope], limit: 1 }
    const all = buildVisibilityReport(input({ selection }))
    for (const queryClass of ['non-brand', 'branded', 'unknown'] as const) {
      const population = all.populations.find(value => value.queryClass === queryClass)!
      const selected = buildVisibilityReport(input({ selection: { ...selection, queryClass } }))
      expect(selected).toEqual({ ...all, selection: { ...all.selection, queryClass }, populations: [population] })
      if (population.queries.nextCursor) {
        const next = buildVisibilityReport(input({ selection: { ...selection, queryClass, cursor: population.queries.nextCursor } }))
        expect(next.populations[0]!.queries.items[0]!.queryKey).not.toBe(population.queries.items[0]!.queryKey)
      }
    }
  })

  it('keeps a scoped Property denominator when a class has no assignment for one Property', () => {
    const report = buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 50 },
    }))
    const population = report.populations[0]!

    expect(population.summary.outcomes).toEqual({
      bothSignals: 1,
      mentionedOnly: 0,
      citedOnly: 0,
      neither: 0,
      notMeasured: 1,
      total: 2,
    })
    // The second Property has no non-brand assignment, so a reach percentage
    // would invent a measured zero. Its fixed scope population is instead
    // visible in the outcome partition and the unavailable server-owned rate.
    expect(population.summary.propertyReach)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    expect(population.breakdown.properties).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'south', queryCount: 0 }),
    ]))
  })

  it('selects a market from exact frozen edge membership, not every edge for its Target', () => {
    const report = buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'market', scopeKey: 'alpha', location: { kind: 'all' }, limit: 50 },
    }))
    const population = report.populations[0]!

    expect(population.summary.answerCount).toBe(1)
    expect(population.queries.items.map(row => row.location)).toEqual(['Alpha'])
    expect(population.queries.total).toBe(1)
  })

  it('intersects a linked market with its group before summary, evidence, competitors, and filters', () => {
    const selection = {
      queryClass: 'non-brand' as const,
      scope: 'group' as const,
      scopeKey: 'collection',
      marketKey: 'alpha',
      queryKey: 'nearby:alpha',
      location: { kind: 'all' as const },
      limit: 50,
    }
    const report = buildVisibilityReport(input({ selection }))
    const population = report.populations[0]!

    expect(report.selection.market).toMatchObject({ id: 'alpha', kind: 'market' })
    expect(population.summary).toMatchObject({ queryCount: 1, answerCount: 1 })
    expect(population.queries.items.map(row => row.location)).toEqual(['Alpha'])
    expect(population.evidence.items.map(row => row.answerId)).toEqual(['answer-alpha'])
    expect(population.competitors).toEqual([expect.objectContaining({
      domain: 'rival.example',
      mentionCoverage: { numerator: 1, denominator: 1, rate: 1 },
    })])
    expect(report.filterOptions.locations).toEqual([{ kind: 'all' }, { kind: 'exact', value: 'Alpha' }])
  })

  it('binds cursors to the selected market and rejects unknown markets', () => {
    const selected = run()
    selected.definition = {
      ...selected.definition,
      edges: selected.definition.edges.map(edge => edge.id === 'north-brand'
        ? { ...edge, queryClass: 'non-brand' as const }
        : edge),
    }
    const alpha = buildVisibilityReport(input({
      runs: [selected],
      selection: { queryClass: 'non-brand', scope: 'group', scopeKey: 'collection', marketKey: 'alpha', location: { kind: 'all' }, limit: 1 },
    }))
    const cursor = alpha.populations[0]!.queries.nextCursor
    expect(cursor).not.toBeNull()
    expect(() => buildVisibilityReport(input({
      runs: [selected],
      selection: { queryClass: 'non-brand', scope: 'group', scopeKey: 'collection', marketKey: 'beta', location: { kind: 'all' }, limit: 1, cursor: cursor! },
    }))).toThrow('does not match the current selection')
    expect(() => buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'market', scopeKey: 'alpha', marketKey: 'beta', location: { kind: 'all' }, limit: 50 },
    }))).toThrow('marketKey is not valid for market scope')
    expect(() => buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'project', marketKey: 'missing', location: { kind: 'all' }, limit: 50 },
    }))).toThrow('Market "missing" is not in this frozen definition')
  })

  it('keeps a market absent from an older frozen definition as an empty trend gap', () => {
    const older = run({ id: 'run-1', createdAt: '2026-09-03T12:00:00.000Z' })
    older.definition = {
      ...older.definition,
      scopeOptions: older.definition.scopeOptions.filter(option => option.id !== 'alpha'),
      edges: older.definition.edges.map(edge => ({ ...edge, marketKeys: edge.marketKeys.filter(key => key !== 'alpha') })),
    }
    const report = buildVisibilityReport(input({
      runs: [older, run()],
      selection: { queryClass: 'non-brand', scope: 'group', scopeKey: 'collection', marketKey: 'alpha', location: { kind: 'all' }, limit: 50 },
    }))
    expect(report.populations[0]!.trend.map(point => point.answerCount)).toEqual([0, 1])
  })

  it.each([undefined, 'alpha', 'beta'])('keeps group rows and direct summaries on the same population with market %s', marketKey => {
    const selected = run()
    selected.definition = {
      ...selected.definition,
      scopeOptions: selected.definition.scopeOptions.map(option => option.id === 'collection'
        ? { ...option, marketKeys: ['alpha'] }
        : option),
    }
    const selection = { queryClass: 'non-brand' as const, scope: 'project' as const, marketKey, location: { kind: 'all' as const }, limit: 50 }
    const report = buildVisibilityReport(input({ runs: [selected], selection }))
    const direct = buildVisibilityReport(input({ runs: [selected], selection: { ...selection, scope: 'group', scopeKey: 'collection' } }))
    const summary = direct.populations[0]!.summary
    expect(summary.mentionCoverage.rate).toBe(marketKey === undefined ? 0.5 : marketKey === 'alpha' ? 1 : 0)
    expect(report.populations[0]!.breakdown.groups).toEqual([expect.objectContaining({
      id: 'collection', queryCount: summary.queryCount,
      mentionCoverage: summary.mentionCoverage, citationCoverage: summary.citationCoverage,
    })])
    expect(direct.populations[0]!.breakdown.groups).toEqual(report.populations[0]!.breakdown.groups)
  })

  it('narrows a group’s shared-answer signals to the group’s own target edges', () => {
    const multiClass = run()
    multiClass.definition = {
      ...multiClass.definition,
      groups: [
        { id: 'north-only', label: 'North only', targetKeys: ['north'] },
        { id: 'south-only', label: 'South only', targetKeys: ['south'] },
      ],
      scopeOptions: [
        ...multiClass.definition.scopeOptions.filter(option => option.id !== 'collection'),
        { id: 'north-only', label: 'North only', kind: 'group', targetCount: 1 },
        { id: 'south-only', label: 'South only', kind: 'group', targetCount: 1 },
      ],
      // Both group edges intentionally share alpha's one answer. The old
      // aggregate group path would let South's mention make North look named.
      edges: multiClass.definition.edges.map(edge => {
        if (edge.id === 'north-alpha') return { ...edge, groupKeys: ['north-only'] }
        if (edge.id === 'south-alpha') return { ...edge, queryClass: 'non-brand' as const, groupKeys: ['south-only'] }
        return edge
      }),
    }
    multiClass.observations = multiClass.observations.map(observation => observation.slotId === 'alpha-slot'
      ? { ...observation, mentionedTargetKeys: ['south'] }
      : observation)

    const report = buildVisibilityReport(input({ runs: [multiClass] }))
    expect(report.populations.find(population => population.queryClass === 'non-brand')?.breakdown.groups)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: 'north-only',
          mentionCoverage: { numerator: 0, denominator: 2, rate: 0 },
        }),
      ]))
  })

  it('counts a shared slot once across overlapping Properties, markets and competitors on a pinned page', () => {
    const frozen = definition(2)
    const alpha = frozen.edges[0]!
    frozen.edges.push(
      { ...alpha, id: 'south-shared', targetKey: 'south' },
      { ...alpha, id: 'north-second-market', marketKeys: ['beta'] },
    )
    const pinned = run({ id: 'earlier', createdAt: '2026-09-03T12:00:00.000Z', definition: frozen })
    const selection = {
      queryClass: 'non-brand' as const, scope: 'project' as const, runId: pinned.id,
      location: { kind: 'all' as const }, limit: 1,
    }
    const runs = [pinned, run()]
    const population = buildVisibilityReport(input({ runs, selection })).populations[0]!
    const half = { numerator: 1, denominator: 2, rate: 0.5 }
    expect(population.breakdown.properties.map(row => [row.id, row.mentionCoverage])).toEqual([
      ['north', half], ['south', { numerator: 0, denominator: 1, rate: 0 }],
    ])
    expect(population.breakdown.groups[0]).toMatchObject({ queryCount: 2, mentionCoverage: half, citationCoverage: half })
    expect(population.competitors).toEqual([
      { domain: 'rival.example', answerCount: 2, mentionCoverage: half, citationCoverage: half },
    ])
    expect(population.queries.total).toBe(2)
    expect(population.queries.items[0]).toMatchObject({
      sourceSnapshotIds: ['answer-alpha'], marketKeys: ['alpha', 'beta'], targetKeys: ['north', 'south'],
    })
    const second = buildVisibilityReport(input({ runs, selection: { ...selection, cursor: population.queries.nextCursor! } }))
    expect(second.populations[0]!.queries.items[0]).toMatchObject({
      sourceSnapshotIds: ['answer-beta'], targetKeys: ['north'], mentionCoverage: { numerator: 0, denominator: 1, rate: 0 },
    })
  })

  it('uses each frozen competitor identity only for its own group-local answers', () => {
    const twoGroups = run()
    twoGroups.definition = {
      ...twoGroups.definition,
      groups: [
        { id: 'north-group', label: 'North group', targetKeys: ['north'] },
        { id: 'south-group', label: 'South group', targetKeys: ['south'] },
      ],
      scopeOptions: [
        ...twoGroups.definition.scopeOptions.filter(option => option.id !== 'collection'),
        { id: 'north-group', label: 'North group', kind: 'group', targetCount: 1 },
        { id: 'south-group', label: 'South group', kind: 'group', targetCount: 1 },
      ],
      edges: twoGroups.definition.edges.map(edge => {
        if (edge.id === 'north-alpha') {
          return { ...edge, groupKeys: ['north-group'], competitorDomains: ['north-rival.example'] }
        }
        if (edge.id === 'north-beta') {
          return {
            ...edge,
            targetKey: 'south',
            groupKeys: ['south-group'],
            competitorDomains: ['south-rival.example'],
          }
        }
        return edge
      }),
    }
    twoGroups.observations = twoGroups.observations.map(observation => {
      if (observation.slotId === 'alpha-slot') {
        return { ...observation, competitorMentionDomains: ['north-rival.example'] }
      }
      if (observation.slotId === 'beta-slot') {
        return { ...observation, competitorMentionDomains: ['south-rival.example'], competitorCitationDomains: [] }
      }
      return observation
    })

    const report = buildVisibilityReport(input({
      runs: [twoGroups],
      selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 50 },
    }))

    expect(report.populations[0]!.competitors).toEqual([
      expect.objectContaining({
        domain: 'north-rival.example',
        answerCount: 1,
        mentionCoverage: { numerator: 1, denominator: 1, rate: 1 },
      }),
      expect.objectContaining({
        domain: 'south-rival.example',
        answerCount: 1,
        mentionCoverage: { numerator: 1, denominator: 1, rate: 1 },
      }),
    ])
  })

  it('does not infer a model: a model filter includes only exact observed evidence', () => {
    const report = buildVisibilityReport(input({
      selection: { queryClass: 'all', scope: 'project', model: 'gpt-5', location: { kind: 'all' }, limit: 50 },
    }))

    expect(report.filterOptions.models).toEqual([{ provider: 'openai', model: 'gpt-5' }])
    expect(report.populations.find(population => population.queryClass === 'branded')?.summary.answerCount).toBe(0)
    expect(report.populations.find(population => population.queryClass === 'non-brand')?.summary.answerCount).toBe(2)
  })

  it('fans one frozen execution edge into each provider slot without mixing providers', () => {
    const multipleProviders = run()
    multipleProviders.definition = {
      ...multipleProviders.definition,
      slots: [
        ...multipleProviders.definition.slots,
        {
          id: 'alpha-claude-slot', executionId: 'alpha-exec', queryKey: 'nearby:alpha', queryId: 'nearby',
          query: 'Best service nearby?', provider: 'claude', location: 'Alpha',
        },
      ],
    }
    multipleProviders.observations = [
      ...multipleProviders.observations,
      {
        slotId: 'alpha-claude-slot', answerId: 'answer-alpha-claude', model: 'claude-sonnet', answerText: 'North is recommended.',
        mentionedTargetKeys: ['north'], citedTargetKeys: [], citationComplete: true,
        competitorMentionDomains: [], competitorCitationDomains: [], observedCompetitorNames: [], sources: [], createdAt: AT,
      },
    ]

    const report = buildVisibilityReport(input({
      runs: [multipleProviders],
      selection: { queryClass: 'non-brand', scope: 'project', provider: 'claude', location: { kind: 'all' }, limit: 50 },
    }))

    expect(report.populations[0]!.summary.answerCount).toBe(1)
    expect(report.populations[0]!.queries.items).toEqual([
      expect.objectContaining({ provider: 'claude', model: 'claude-sonnet' }),
    ])
  })

  it('keeps configured groups visible before a sweep and excludes groups outside a selected collection', () => {
    const activeDefinition = definition(3)
    activeDefinition.targets.push({ id: 'outside', label: 'Outside', mentionEligible: true })
    activeDefinition.groups.push({ id: 'unrelated', label: 'Unrelated', targetKeys: ['outside'] })
    activeDefinition.scopeOptions.push(
      { id: 'outside', label: 'Outside', kind: 'property', targetCount: 1 },
      { id: 'unrelated', label: 'Unrelated', kind: 'group', targetCount: 1 },
    )
    activeDefinition.scopeOptions[0]!.targetCount = 3
    const selection = { queryClass: 'non-brand' as const, scope: 'project' as const, location: { kind: 'all' as const }, limit: 50 }
    const project = buildVisibilityReport(input({ activeDefinition, runs: [], selection }))
    expect(project.selection.measurement.state).toBe('not-measured')
    expect(project.populations[0]!.breakdown.groups.map(group => group.id)).toEqual(['collection', 'unrelated'])
    const report = buildVisibilityReport(input({ activeDefinition, runs: [], selection: { ...selection, scope: 'group', scopeKey: 'collection' } }))
    const missing = { numerator: null, denominator: null, rate: null, reason: 'no-population' }
    expect(report.populations[0]!.breakdown.groups).toEqual([expect.objectContaining({
      id: 'collection', queryCount: 0, mentionCoverage: missing, citationCoverage: missing,
    })])
  })

  it('excludes probe runs even when a caller names their id', () => {
    const report = buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'project', runId: 'probe', location: { kind: 'all' }, limit: 50 },
      runs: [run({ id: 'probe', probe: true })],
    }))

    expect(report.selection.run.id).toBeNull()
    expect(report.selection.measurement.state).toBe('not-measured')
  })

  it('keeps answer text out of aggregate lists and returns it only for bounded query detail', () => {
    const aggregate = buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 50 },
    }))
    expect(aggregate.populations[0]!.evidence.items).toEqual([])

    const detail = buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'project', queryKey: 'nearby:alpha', location: { kind: 'all' }, limit: 50 },
    }))
    expect(detail.populations[0]!.evidence.items).toEqual([
      expect.objectContaining({ answerId: 'answer-alpha', answerText: 'North is recommended; Rival is also listed.' }),
    ])

    const idDetail = buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'project', queryId: 'nearby', location: { kind: 'all' }, limit: 50 },
    }))
    expect(idDetail.populations[0]!.evidence.items).toEqual([
      expect.objectContaining({ answerId: 'answer-alpha', answerText: null }),
      expect.objectContaining({ answerId: 'answer-beta', answerText: null }),
    ])
  })

  it('paginates query and evidence collections independently with selection-bound cursors', () => {
    const selection = {
      queryClass: 'non-brand' as const,
      scope: 'project' as const,
      queryId: 'nearby',
      location: { kind: 'all' as const },
      limit: 1,
    }
    const first = buildVisibilityReport(input({ selection }))
    const population = first.populations[0]!
    const queryCursor = population.queries.nextCursor
    const evidenceCursor = population.evidence.nextCursor
    expect(queryCursor).not.toBeNull()
    expect(evidenceCursor).not.toBeNull()

    const queryPage = buildVisibilityReport(input({ selection: { ...selection, cursor: queryCursor! } }))
    expect(queryPage.populations[0]!.queries.items.map(row => row.location)).toEqual(['Beta'])
    // A query cursor cannot accidentally page evidence; it remains its own
    // first page rather than rejecting the otherwise valid selection.
    expect(queryPage.populations[0]!.evidence.items.map(row => row.answerId)).toEqual(['answer-alpha'])

    const evidencePage = buildVisibilityReport(input({ selection: { ...selection, cursor: evidenceCursor! } }))
    expect(evidencePage.populations[0]!.evidence.items.map(row => row.answerId)).toEqual(['answer-beta'])
    expect(evidencePage.populations[0]!.queries.items.map(row => row.location)).toEqual(['Alpha'])
  })

  it('keeps a materially superseded run on its own frozen definition and breaks the trend', () => {
    const historicalDefinition = definition(1)
    historicalDefinition.edges = historicalDefinition.edges.filter(edge => edge.id !== 'south-alpha')
    const oldRun = run({
      id: 'run-1',
      createdAt: '2026-09-03T12:00:00.000Z',
      completedAt: '2026-09-03T12:00:00.000Z',
      definition: historicalDefinition,
      definitionId: 'v1',
      comparableDefinitionIds: [],
    })
    const active = definition(2)
    const report = buildVisibilityReport(input({
      activeRevision: 2,
      pendingAssignmentCount: 1,
      activeDefinition: active,
      runs: [oldRun],
      selection: { queryClass: 'all', scope: 'project', location: { kind: 'all' }, limit: 50 },
    }))

    expect(report.selection.revision).toBe(1)
    expect(report.selection.measurement).toMatchObject({ activeRevision: 2, measuredRevision: 1, awaitingSweep: true, pendingAssignmentCount: 1 })
    expect(report.populations.find(population => population.queryClass === 'unknown')?.summary.queryCount).toBe(0)
    expect(report.populations.find(population => population.queryClass === 'non-brand')?.trend[0]?.continuity)
      .toEqual({ state: 'first', comparedRunId: null })
  })

  it('preserves the label-only comparable chain but marks a model change as a break', () => {
    const first = run({
      id: 'run-1',
      createdAt: '2026-09-03T12:00:00.000Z',
      completedAt: '2026-09-03T12:00:00.000Z',
      definitionId: 'v1',
      comparableDefinitionIds: [],
    })
    const second = run({
      id: 'run-2',
      definitionId: 'v2',
      comparableDefinitionIds: ['v1'],
    })
    const report = buildVisibilityReport(input({ runs: [first, second] }))
    const trend = report.populations.find(population => population.queryClass === 'non-brand')!.trend

    expect(trend.map(point => point.continuity)).toEqual([
      { state: 'first', comparedRunId: null },
      { state: 'comparable', comparedRunId: 'run-1' },
    ])

    const modelBreak = buildVisibilityReport(input({ runs: [first, run({ definitionId: 'v2', comparableDefinitionIds: ['v1'], modelFingerprint: 'openai:gpt-6' })] }))
    expect(modelBreak.populations.find(population => population.queryClass === 'non-brand')!.trend[1]!.continuity)
      .toEqual({ state: 'model-changed', comparedRunId: 'run-1' })
  })

  it('keeps legacy simple history explicitly unknown instead of inferring a frozen non-brand class', () => {
    const simple = definition(1)
    simple.provenance = { kind: 'legacy-simple', definitionRevision: null }
    simple.revision = null
    simple.edges = simple.edges.map(edge => ({ ...edge, queryClass: 'unknown' as const }))
    const report = buildVisibilityReport(input({
      mode: 'simple',
      activeRevision: null,
      activeDefinition: simple,
      runs: [run({ definition: simple, definitionId: null, comparableDefinitionIds: [] })],
      selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 50 },
    }))

    expect(report.selection.provenance).toEqual({ kind: 'legacy-simple', definitionRevision: null })
    expect(report.populations[0]!.summary.queryCount).toBe(0)
  })

  it('applies search before query paging without changing the summary', () => {
    const base = buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, limit: 1 },
    }))
    const searched = buildVisibilityReport(input({
      selection: { queryClass: 'non-brand', scope: 'project', location: { kind: 'all' }, search: 'nearby', limit: 1 },
    }))

    expect(searched.populations[0]!.summary).toEqual(base.populations[0]!.summary)
    expect(searched.populations[0]!.queries.items).toHaveLength(1)
    expect(searched.populations[0]!.queries.items[0]!.query).toContain('nearby')
  })
})
