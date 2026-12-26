import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { VISIBILITY_DISPLAY_COPY, visibilityReportResponseSchema } from '@canonry/canonry-contracts'
import type { VisibilityReportComparison, VisibilityReportPopulationClass, VisibilityReportRate, VisibilityReportResponse } from '@canonry/canonry-contracts'
import { CHART_SERIES_COLORS, CHART_TONE } from '../src/components/shared/ChartPrimitives.js'
import { REPORT_TREND_UNCHECKED_NOTE, REPORT_CHANGE_COPY, REPORT_CLASS_NOUN, REPORT_HEADLINE_HELP, VisibilityReportView } from '../src/components/project/VisibilityTrendSection.js'
import { formatSweepDay } from '../src/lib/format-helpers.js'

// jsdom has no chart layout. Supply the plotted rows to the real dot renderer
// and expose line and fill identities so a hidden signal cannot leak through.
vi.mock('recharts', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>()
  const { createContext, useContext } = await import('react')
  type Row = Record<string, number | null>
  const Rows = createContext<Row[]>([])
  const passthrough = ({ children }: { children?: ReactNode }) => <div>{children}</div>
  const nul = () => null
  return {
    ...actual,
    ResponsiveContainer: passthrough,
    // The plotted rows ride on an attribute, so a test reads which rates are drawn.
    ComposedChart: ({ children, data = [] }: { children?: ReactNode; data?: Row[] }) => <Rows.Provider value={data}><svg data-points={JSON.stringify(data)}>{children}</svg></Rows.Provider>,
    CartesianGrid: nul,
    XAxis: nul,
    YAxis: nul,
    Tooltip: nul,
    ReferenceLine: ({ x }: { x: number }) => <line data-break={x} />,
    Area: ({ dataKey }: { dataKey: string }) => <path data-fill={dataKey} />,
    Line: function Line({ dataKey, stroke, strokeDasharray, dot }: {
      dataKey: string; stroke: string; strokeDasharray?: string
      dot: (props: { cx: number; cy?: number; index: number; points: { y: number | null }[] }) => ReactNode
    }) {
      const points = useContext(Rows).map(row => ({ y: row[dataKey] ?? null }))
      return <g data-line={dataKey} data-stroke={stroke} data-dasharray={strokeDasharray ?? ''}>
        {points.map(({ y }, index) => <g key={index}>{dot({ index, cx: index, cy: y ?? undefined, points })}</g>)}
      </g>
    },
  }
})

afterEach(cleanup)

// A midday-UTC sweep reads as the same calendar date in every zone from UTC-11 to UTC+11.
const DISPLAYED_RUN_AT = '2026-09-13T12:00:00.000Z'
const PREVIOUS_RUN = { id: 'run-1', createdAt: '2026-09-06T12:00:00.000Z', completedAt: '2026-09-06T12:30:00.000Z' }
/** Same year as the displayed check, so the caption drops the year. */
const PREVIOUS_DATE = 'Sep 6'
const EARLIER_YEAR_RUN = { id: 'run-0', createdAt: '2025-12-28T12:00:00.000Z', completedAt: '2025-12-28T12:30:00.000Z' }
const EARLIER_YEAR_DATE = 'Dec 28, 2025'
const CLASS_LABEL = { 'non-brand': 'Non-brand queries', branded: 'Branded queries', unknown: 'Unclassified queries' } as const

const VALUE_CLASS = 'text-heading-32 tabular-nums text-heading'
const DETAIL_CLASS = 'text-label-14 tabular-nums text-secondary'
// The left-out answers flag, pulled back so its icon lines up with the count above.
const FLAG_CLASS = '-ml-2 flex'
const REASON_CLASS = 'text-label-18 text-secondary'

function rate(numerator: number, denominator: number): VisibilityReportRate {
  return { numerator, denominator, rate: numerator / denominator }
}
const NOT_MEASURED: VisibilityReportRate = { numerator: null, denominator: null, rate: null, reason: 'no-population' }
const NOT_APPLICABLE: VisibilityReportRate = { numerator: null, denominator: null, rate: null, reason: 'not-applicable' }

// Current sweep: 24 of 36 answers mention, 24 of 36 cite, 12 of 12 Properties mentioned.
const CURRENT = { mentionCoverage: rate(24, 36), citationCoverage: rate(24, 36), propertyReach: rate(12, 12) }

/** The server's own delta: current rate minus previous rate, which the response schema re-checks. */
function change(current: VisibilityReportRate, previous: VisibilityReportRate) {
  return { state: 'available' as const, previous, delta: current.rate! - previous.rate! }
}

/** Down 3 of 36 answers mentioning, up 6 of 36 answers citing, no change in Property reach. */
const MOVED: VisibilityReportComparison = {
  state: 'available',
  previousRun: PREVIOUS_RUN,
  mentionCoverage: change(CURRENT.mentionCoverage, rate(27, 36)),
  citationCoverage: change(CURRENT.citationCoverage, rate(18, 36)),
  propertyReach: change(CURRENT.propertyReach, rate(12, 12)),
}

interface FixtureOptions {
  mode?: 'simple' | 'advanced'
  queryClass?: VisibilityReportPopulationClass
  scope?: 'project' | 'property'
  runId?: string | null
  queryCount?: number
  answerCount?: number
  summary?: Partial<typeof CURRENT>
  comparison?: VisibilityReportComparison
}

function headlineReport({ mode = 'advanced', queryClass = 'non-brand', scope = 'project', runId = 'run-2', queryCount = 12, answerCount = 36, summary, comparison }: FixtureOptions = {}): VisibilityReportResponse {
  const provenance = mode === 'advanced' ? { kind: 'frozen-advanced' as const, definitionRevision: 2 } : { kind: 'frozen-simple' as const, definitionRevision: null }
  const scopeOptions = [
    { id: 'project', label: 'Whole site', kind: 'project' as const, targetCount: 12 },
    { id: 'coastal-maine', label: 'Coastal Maine', kind: 'group' as const, targetCount: 4 },
    { id: 'harbor-house', label: 'Harbor House', kind: 'property' as const, targetCount: 1 },
  ]
  const rates = { ...CURRENT, ...(scope === 'property' || mode === 'simple' ? { propertyReach: NOT_APPLICABLE } : {}), ...summary }
  const previousAt = comparison?.previousRun?.createdAt ?? PREVIOUS_RUN.createdAt
  // Parsed so every fixture is a response the server could send, including the delta invariant.
  return visibilityReportResponseSchema.parse({
    selection: {
      mode, queryClass, scope: scopeOptions.find(option => option.kind === scope)!,
      provider: null, model: null, location: { kind: 'all' }, time: { from: null, to: null },
      revision: mode === 'advanced' ? 2 : null, run: { id: runId, explicit: false }, provenance,
      measurement: { state: 'measured', activeRevision: mode === 'advanced' ? 2 : null, measuredRevision: mode === 'advanced' ? 2 : null, awaitingSweep: false, pendingAssignmentCount: 0, completedAt: '2026-09-13T12:30:00.000Z' },
      availability: { state: 'available' },
    },
    scopeOptions,
    filterOptions: { providers: ['gemini'], models: [], locations: [{ kind: 'all' }] },
    populations: [{
      queryClass,
      summary: { queryCount, answerCount, ...rates, outcomes: { bothSignals: 12, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 0, total: 12 } },
      trend: [
        { runId: 'run-1', createdAt: previousAt, revision: mode === 'advanced' ? 2 : null, provenance, queryCount, answerCount, mentionCoverage: rate(27, 36), citationCoverage: rate(18, 36), continuity: { state: 'first', comparedRunId: null } },
        { runId: 'run-2', createdAt: DISPLAYED_RUN_AT, revision: mode === 'advanced' ? 2 : null, provenance, queryCount, answerCount, mentionCoverage: rates.mentionCoverage, citationCoverage: rates.citationCoverage, continuity: { state: 'comparable', comparedRunId: 'run-1' } },
      ],
      ...(comparison ? { comparison } : {}),
      queries: { items: [], total: 0, nextCursor: null },
      evidence: { items: [], total: 0, nextCursor: null },
      competitorAvailability: { state: 'available' }, competitors: [], observedCompetitors: [],
      breakdown: {
        groups: [{ id: 'coastal-maine', label: 'Coastal Maine', queryCount: 4, mentionCoverage: { numerator: 667, denominator: 1000, rate: 0.667 }, citationCoverage: NOT_MEASURED }],
        properties: [{ id: 'harbor-house', label: 'Harbor House', queryCount: 4, mentionCoverage: rate(3, 4), citationCoverage: rate(2, 4) }],
      },
    }],
  })
}

function strip(queryClass: VisibilityReportPopulationClass = 'non-brand'): HTMLElement {
  return screen.getByLabelText(`${CLASS_LABEL[queryClass]} headline results`)
}

/** The tile whose label is `label`, as its own element. */
function tile(label: string, queryClass: VisibilityReportPopulationClass = 'non-brand'): HTMLElement {
  return within(strip(queryClass)).getByText(label, { selector: 'dt span' }).closest('div')!
}

/** Every `dd` in that tile, as [text, exact class list]. */
function cell(label: string, queryClass: VisibilityReportPopulationClass = 'non-brand'): Array<[string, string]> {
  return [...tile(label, queryClass).querySelectorAll('dd')].map(definition => [definition.textContent ?? '', definition.className])
}

/** The value row's own spans: the rate, its screen-reader class suffix, then any change. */
function valueRow(label: string, queryClass: VisibilityReportPopulationClass = 'non-brand'): Array<[string, string]> {
  const value = tile(label, queryClass).querySelector('dd')!
  return [...value.children].map(part => [part.textContent ?? '', part.className])
}

/** What a sighted reader sees: the same text with every screen-reader-only span removed. */
function visibleText(element: HTMLElement): string {
  const copy = element.cloneNode(true) as HTMLElement
  for (const hidden of copy.querySelectorAll('.sr-only')) hidden.remove()
  return copy.textContent ?? ''
}

function section(queryClass: VisibilityReportPopulationClass = 'non-brand'): HTMLElement {
  return screen.getByRole('region', { name: CLASS_LABEL[queryClass], exact: true })
}

function caption(queryClass: VisibilityReportPopulationClass = 'non-brand'): string {
  return section(queryClass).querySelector('.report-headline-caption')!.textContent ?? ''
}

const MENTION_LABEL = 'Mentioned answers'
const CITATION_LABEL = 'Cited answers'
const REACH_LABEL = 'Properties mentioned'
const SR_CLASS_SUFFIX = ` · ${REPORT_CLASS_NOUN['non-brand']}`
const FIGURES = {
  [MENTION_LABEL]: ['66.7%', '24 of 36 answers'],
  [CITATION_LABEL]: ['66.7%', '24 of 36 answers'],
  [REACH_LABEL]: ['100%', '12 of 12 properties'],
} satisfies Record<string, [string, string]>

/** The two `dd`s of a tile with no change beside its value. */
function figure(label: keyof typeof FIGURES, queryClass: VisibilityReportPopulationClass = 'non-brand'): Array<[string, string]> {
  const [value, detail] = FIGURES[label]
  return [[`${value} · ${REPORT_CLASS_NOUN[queryClass]}`, 'report-headline-value'], [detail, DETAIL_CLASS]]
}

describe('headline strip', () => {
  it('pins the change words, class nouns and tile help', () => {
    expect(REPORT_CLASS_NOUN).toEqual({ 'non-brand': 'non-brand queries', branded: 'branded queries', unknown: 'unclassified queries' })
    expect(REPORT_CHANGE_COPY.up('8.3')).toBe('Up 8.3 pts')
    expect(REPORT_CHANGE_COPY.down('8.3')).toBe('Down 8.3 pts')
    expect(REPORT_CHANGE_COPY.none).toBe('No change')
    expect(REPORT_CHANGE_COPY.previousUnavailable).toBe('No earlier value')
    expect(REPORT_CHANGE_COPY.comparedWith(PREVIOUS_DATE)).toBe('vs Sep 6 check')
    expect(REPORT_CHANGE_COPY.noPreviousRun).toBe('No earlier check to compare')
    expect(REPORT_CHANGE_COPY.definitionChanged(PREVIOUS_DATE)).toBe('Not compared: setup changed since Sep 6')
    expect(REPORT_CHANGE_COPY.definitionChanged(null)).toBe('Not compared: setup changed')
    expect(REPORT_CHANGE_COPY.modelChanged(PREVIOUS_DATE)).toBe('Not compared with Sep 6. Engines or models changed or could not be verified.')
    expect(REPORT_CHANGE_COPY.modelChanged(null)).toBe('Not compared. Engines or models changed or could not be verified.')
    expect(REPORT_CHANGE_COPY.legacyUnknown).toBe('Not compared: older check lacks comparison details')
    expect(REPORT_CHANGE_COPY.partialRun).toBe('Not compared: a check was incomplete')
    expect(REPORT_CHANGE_COPY.scopedRun).toBe('Not compared: this check covered part of the project')
    expect(REPORT_CHANGE_COPY.explanation).toBe('Change compares this check with the check before it when both completed and used the same setup, engines and models.')
    // Mention reads the answer text and Cited reads the source links, in both modes.
    expect(REPORT_HEADLINE_HELP.simpleMention).toBe('Mentioned counts answers naming your brand in the answer text, not in the source links.')
    expect(REPORT_HEADLINE_HELP.simpleCitation).toBe('Cited counts answers linking to your site in the sources behind the answer, not in the answer text.')
    expect(REPORT_HEADLINE_HELP.advancedMention).toBe('An answer counts when it mentions any assigned property. This does not mean every property was mentioned. An answer that could not be tied to one property by name is left out of the rate, never counted as not mentioned.')
    expect(REPORT_HEADLINE_HELP.advancedCitation).toBe('An answer counts when it cites a matching URL for any assigned property. This does not mean every property was cited. An answer whose sources could not be checked is left out of the rate, as neither cited nor not cited, and counted on its own line. So is an answer from an engine that returns no sources.')
    // Server truth: eligible = the property has a name to match (`mentionEligible`),
    // reach counts a property once across its answers, and one unknown property
    // makes the whole rate unavailable rather than partial.
    expect(REPORT_HEADLINE_HELP.propertyReach).toBe('Selected properties named in at least one measured answer, out of the selected properties that have a name to match on. It counts properties, not answers, and shows no rate while any of those properties is unmeasured.')
  })

  it('groups the headline with the plot and shows the change beside each value', () => {
    render(<VisibilityReportView report={headlineReport({ comparison: MOVED })} onSelectionChange={() => {}} />)
    expect(strip().tagName).toBe('DL')
    expect(strip().children).toHaveLength(3)
    expect(strip().dataset.columns).toBe('3')
    expect(strip().closest('.report-frame')?.querySelector('[role="img"]')).toBeTruthy()
    for (const label of [MENTION_LABEL, CITATION_LABEL, REACH_LABEL] as const) {
      expect(tile(label).className).toBe('report-headline-tile')
    }
    expect(valueRow(MENTION_LABEL)).toEqual([['66.7%', VALUE_CLASS], [SR_CLASS_SUFFIX, 'sr-only'], ['Down 8.3 pts', 'text-label-14 text-negative']])
    expect(valueRow(CITATION_LABEL)).toEqual([['66.7%', VALUE_CLASS], [SR_CLASS_SUFFIX, 'sr-only'], ['Up 16.7 pts', 'text-label-14 text-positive']])
    expect(valueRow(REACH_LABEL)).toEqual([['100%', VALUE_CLASS], [SR_CLASS_SUFFIX, 'sr-only'], ['No change', 'text-label-14 text-secondary']])
    // One supporting line under the value, and nothing else.
    expect(cell(REACH_LABEL).map(([, className]) => className)).toEqual(['report-headline-value', DETAIL_CLASS])
    expect(cell(REACH_LABEL).at(-1)).toEqual(['12 of 12 properties', DETAIL_CLASS])
    expect(screen.queryByText('Queries measured')).toBeNull()
  })

  it('reads a change under 0.05 points as <0.1 in its own direction', () => {
    const comparison: VisibilityReportComparison = {
      ...MOVED,
      mentionCoverage: change(CURRENT.mentionCoverage, rate(2399, 3600)),
      citationCoverage: change(CURRENT.citationCoverage, rate(2401, 3600)),
    }
    render(<VisibilityReportView report={headlineReport({ comparison })} onSelectionChange={() => {}} />)
    expect(valueRow(MENTION_LABEL).at(-1)).toEqual(['Up <0.1 pts', 'text-label-14 text-positive'])
    expect(valueRow(CITATION_LABEL).at(-1)).toEqual(['Down <0.1 pts', 'text-label-14 text-negative'])
  })

  it('prints a line only for a missing previous value, not for an unavailable or inapplicable current value', () => {
    const comparison: VisibilityReportComparison = {
      state: 'available',
      previousRun: PREVIOUS_RUN,
      mentionCoverage: { state: 'unavailable', reason: 'previous-unavailable' },
      citationCoverage: { state: 'unavailable', reason: 'current-unavailable' },
      propertyReach: { state: 'unavailable', reason: 'not-applicable' },
    }
    render(<VisibilityReportView report={headlineReport({ comparison })} onSelectionChange={() => {}} />)
    expect(valueRow(MENTION_LABEL).at(-1)).toEqual([REPORT_CHANGE_COPY.previousUnavailable, 'text-label-14 text-secondary'])
    expect(cell(CITATION_LABEL)).toEqual(figure(CITATION_LABEL))
    expect(cell(REACH_LABEL)).toEqual(figure(REACH_LABEL))
  })

  it('names the comparison once in the caption and never in a tile', () => {
    render(<VisibilityReportView report={headlineReport({ comparison: MOVED })} onSelectionChange={() => {}} />)
    expect(caption()).toBe(`12 measured queries · 36 answers · vs ${PREVIOUS_DATE} check`)
    expect(within(section()).getByRole('button', { name: REPORT_CHANGE_COPY.explanation })).toBeTruthy()
    for (const label of [MENTION_LABEL, CITATION_LABEL, REACH_LABEL] as const) {
      expect(visibleText(tile(label))).not.toContain('vs ')
    }
  })

  it('keeps the year on a previous sweep from another year', () => {
    const comparison: VisibilityReportComparison = { ...MOVED, previousRun: EARLIER_YEAR_RUN }
    render(<VisibilityReportView report={headlineReport({ comparison })} onSelectionChange={() => {}} />)
    expect(caption()).toBe(`12 measured queries · 36 answers · vs ${EARLIER_YEAR_DATE} check`)
  })

  it.each([
    ['no-previous-run', null, REPORT_CHANGE_COPY.noPreviousRun],
    ['definition-changed', PREVIOUS_RUN, REPORT_CHANGE_COPY.definitionChanged(PREVIOUS_DATE)],
    ['definition-changed', null, REPORT_CHANGE_COPY.definitionChanged(null)],
    ['model-changed', PREVIOUS_RUN, REPORT_CHANGE_COPY.modelChanged(PREVIOUS_DATE)],
    ['model-changed', null, REPORT_CHANGE_COPY.modelChanged(null)],
    ['legacy-unknown', PREVIOUS_RUN, REPORT_CHANGE_COPY.legacyUnknown],
    ['partial-run', PREVIOUS_RUN, REPORT_CHANGE_COPY.partialRun],
    ['scoped-run', null, REPORT_CHANGE_COPY.scopedRun],
  ] as const)('captions an unavailable %s comparison (previous run %o) in place of the check date', (reason, previousRun, expected) => {
    render(<VisibilityReportView report={headlineReport({ comparison: { state: 'unavailable', reason, previousRun } })} onSelectionChange={() => {}} />)
    expect(caption()).toBe(`12 measured queries · 36 answers · ${expected}`)
    for (const label of [MENTION_LABEL, CITATION_LABEL, REACH_LABEL] as const) expect(cell(label)).toEqual(figure(label))
  })

  it('captions no comparison at all when no sweep is selected', () => {
    render(<VisibilityReportView report={headlineReport({ runId: null, comparison: { state: 'unavailable', reason: 'no-selected-run', previousRun: null } })} onSelectionChange={() => {}} />)
    expect(caption()).toBe('12 measured queries · 36 answers')
    for (const label of [MENTION_LABEL, CITATION_LABEL, REACH_LABEL] as const) expect(cell(label)).toEqual(figure(label))
  })

  it('captions no comparison when the server omits it', () => {
    render(<VisibilityReportView report={headlineReport()} onSelectionChange={() => {}} />)
    expect(caption()).toBe('12 measured queries · 36 answers')
    for (const label of [MENTION_LABEL, CITATION_LABEL, REACH_LABEL] as const) expect(cell(label)).toEqual(figure(label))
  })

  it('shows the reason for a null rate and never a change beside it', () => {
    // A null current rate has no available change, so the server marks that metric unavailable.
    const comparison: VisibilityReportComparison = { ...MOVED, mentionCoverage: { state: 'unavailable', reason: 'current-unavailable' } }
    render(<VisibilityReportView report={headlineReport({ summary: { mentionCoverage: NOT_MEASURED }, comparison })} onSelectionChange={() => {}} />)
    expect(cell(MENTION_LABEL)).toEqual([[`Not measured · ${REPORT_CLASS_NOUN['non-brand']}`, REASON_CLASS]])
    expect(valueRow(CITATION_LABEL).at(-1)).toEqual(['Up 16.7 pts', 'text-label-14 text-positive'])
  })

  it('shows the server rate over attributable answers and, under it, the answers it left out', () => {
    // 12 of 1152 branded answers asked which property was meant. The server left
    // them out of both sides of the rate; the tile states the rate and the count.
    const partial: VisibilityReportRate = { numerator: 1055, denominator: 1140, rate: 1055 / 1140, unattributed: 12 }
    render(<VisibilityReportView report={headlineReport({ queryClass: 'branded', answerCount: 1152, summary: { mentionCoverage: partial } })} onSelectionChange={() => {}} />)
    expect(cell(MENTION_LABEL, 'branded')).toEqual([
      [`92.5% · ${REPORT_CLASS_NOUN.branded}`, 'report-headline-value'],
      ['1055 of 1140 answers', DETAIL_CLASS],
      ['12 unattributed', FLAG_CLASS],
    ])
    expect(within(tile(MENTION_LABEL, 'branded')).getByRole('button', { name: '12 unattributed. 12 of 1152 answers could not be tied to one property by name, so this rate leaves them out.' })).toBeTruthy()
    expect(visibleText(tile(MENTION_LABEL, 'branded'))).not.toContain(VISIBILITY_DISPLAY_COPY.ambiguous)
    // Cited is a separate signal with its own denominator and no such line.
    expect(cell(CITATION_LABEL, 'branded')).toEqual(figure(CITATION_LABEL, 'branded'))
  })

  it('shows the server citation rate over checked answers and, under it, the answers whose sources could not be checked', () => {
    // The incident: 2 of 2796 saved answers had incomplete source capture. The
    // server left them out of both sides; the tile states the rate and the count.
    const checked: VisibilityReportRate = { numerator: 1397, denominator: 2794, rate: 0.5, unchecked: 2 }
    render(<VisibilityReportView report={headlineReport({ answerCount: 2796, summary: { mentionCoverage: rate(1398, 2796), citationCoverage: checked } })} onSelectionChange={() => {}} />)
    expect(cell(CITATION_LABEL)).toEqual([
      [`50.0% · ${REPORT_CLASS_NOUN['non-brand']}`, 'report-headline-value'],
      ['1397 of 2794 answers', DETAIL_CLASS],
      ['2 unchecked', FLAG_CLASS],
    ])
    expect(within(tile(CITATION_LABEL)).getByRole('button', { name: '2 unchecked. 2 of 2796 answers had sources that could not be checked, so this rate leaves them out.' })).toBeTruthy()
    // Mention reads the answer text, so its tile carries no source-check line.
    expect(cell(MENTION_LABEL)).toEqual([
      [`50.0% · ${REPORT_CLASS_NOUN['non-brand']}`, 'report-headline-value'],
      ['1398 of 2796 answers', DETAIL_CLASS],
    ])
  })

  it('reads each left-out count under its own signal only', () => {
    // A mention rate's count says nothing about sources, and a citation rate's
    // says nothing about property identity, whatever field a rate carries.
    const mention: VisibilityReportRate = { numerator: 24, denominator: 36, rate: 24 / 36, unchecked: 3 }
    const citation: VisibilityReportRate = { numerator: 24, denominator: 36, rate: 24 / 36, unattributed: 5 }
    render(<VisibilityReportView report={headlineReport({ summary: { mentionCoverage: mention, citationCoverage: citation } })} onSelectionChange={() => {}} />)
    expect(cell(MENTION_LABEL)).toEqual(figure(MENTION_LABEL))
    expect(cell(CITATION_LABEL)).toEqual(figure(CITATION_LABEL))
  })

  it('leaves a Simple Cited tile as the rate and its count under the Simple help', () => {
    // Simple citation state comes from stored cited domains, so the server never
    // leaves a Simple answer unchecked and the tile keeps its two lines.
    render(<VisibilityReportView report={headlineReport({ mode: 'simple' })} onSelectionChange={() => {}} />)
    expect(cell('Cited answers')).toEqual([[`66.7% · ${REPORT_CLASS_NOUN['non-brand']}`, 'report-headline-value'], ['24 of 36 answers', DETAIL_CLASS]])
    expect(within(tile('Cited answers')).getByRole('button', { name: REPORT_HEADLINE_HELP.simpleCitation })).toBeTruthy()
  })

  it('keeps an all-unattributable rate unavailable with its reason and no count line', () => {
    const ambiguous: VisibilityReportRate = { numerator: null, denominator: null, rate: null, reason: 'identity-ambiguous' }
    render(<VisibilityReportView report={headlineReport({ queryClass: 'branded', summary: { mentionCoverage: ambiguous } })} onSelectionChange={() => {}} />)
    expect(cell(MENTION_LABEL, 'branded')).toEqual([[`${VISIBILITY_DISPLAY_COPY.ambiguous} · ${REPORT_CLASS_NOUN.branded}`, REASON_CLASS]])
  })

  it.each([
    [12, 36, 'non-brand', '12 measured queries · 36 answers'],
    [1, 1, 'branded', '1 measured query · 1 answer'],
    [1, 2, 'unknown', '1 measured query · 2 answers'],
    [2, 1, 'unknown', '2 measured queries · 1 answer'],
  ] as const)('captions %i queries and %i answers for the %s class without naming the class', (queryCount, answerCount, queryClass, expected) => {
    render(<VisibilityReportView report={headlineReport({ queryClass, queryCount, answerCount })} onSelectionChange={() => {}} />)
    expect(caption(queryClass)).toBe(expected)
  })

  it.each(['non-brand', 'branded', 'unknown'] as const)('shows the %s class in the heading and keeps it in each tile for screen readers', queryClass => {
    render(<VisibilityReportView report={headlineReport({ queryClass, comparison: MOVED })} onSelectionChange={() => {}} />)
    const noun = REPORT_CLASS_NOUN[queryClass]
    expect(within(section(queryClass)).getByRole('heading', { level: 2, name: CLASS_LABEL[queryClass] })).toBeTruthy()
    expect(caption(queryClass)).not.toContain(noun.split(' ')[0])
    for (const label of [MENTION_LABEL, CITATION_LABEL, REACH_LABEL] as const) {
      const cellTile = tile(label, queryClass)
      expect([...cellTile.querySelectorAll('.sr-only')].map(node => node.textContent)).toEqual([` · ${noun}`])
      expect(cellTile.querySelector('dd')!.textContent).toContain(` · ${noun}`)
      expect(visibleText(cellTile)).not.toContain(noun)
    }
  })

  it.each([
    ['advanced aggregate', { mode: 'advanced', scope: 'project' } as const, [[MENTION_LABEL, 'advancedMention'], [CITATION_LABEL, 'advancedCitation'], [REACH_LABEL, 'propertyReach']] as const],
    ['advanced property', { mode: 'advanced', scope: 'property' } as const, [['Mentioned answers', 'advancedMention'], ['Cited answers', 'advancedCitation']] as const],
    ['simple', { mode: 'simple', scope: 'project' } as const, [['Mentioned answers', 'simpleMention'], ['Cited answers', 'simpleCitation']] as const],
  ])('gives every %s tile label its own help button', (_name, options, expected) => {
    const comparison: VisibilityReportComparison = { ...MOVED, propertyReach: { state: 'unavailable', reason: 'not-applicable' } }
    render(<VisibilityReportView report={headlineReport({ ...options, comparison: options.scope === 'property' || options.mode === 'simple' ? comparison : MOVED })} onSelectionChange={() => {}} />)
    expect(strip().children).toHaveLength(expected.length)
    expect(strip().dataset.columns).toBe(String(expected.length))
    for (const [label, help] of expected) {
      expect(within(tile(label)).getByRole('button', { name: REPORT_HEADLINE_HELP[help] })).toBeTruthy()
    }
  })

  it('renders exactly two tiles for a Property scope', () => {
    // A Property scope has no Property reach, so the server marks that change not applicable.
    const comparison: VisibilityReportComparison = { ...MOVED, propertyReach: { state: 'unavailable', reason: 'not-applicable' } }
    render(<VisibilityReportView report={headlineReport({ scope: 'property', comparison })} onSelectionChange={() => {}} />)
    expect(strip().children).toHaveLength(2)
    expect(strip().dataset.columns).toBe('2')
    expect(within(strip()).getAllByText(/answers$/, { selector: 'dt span' }).map(term => term.textContent)).toEqual(['Mentioned answers', 'Cited answers'])
    expect(within(strip()).queryByText(REACH_LABEL)).toBeNull()
    expect(valueRow('Mentioned answers').at(-1)).toEqual(['Down 8.3 pts', 'text-label-14 text-negative'])
  })

  it('keeps a first measurement compact while its exact rates remain reachable', () => {
    const report = headlineReport()
    report.populations[0]!.trend = [report.populations[0]!.trend[0]!]
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const help = 'This view has one measurement point. A trend needs at least two comparable points.'
    expect(screen.queryByText(help)).toBeNull()
    const trigger = screen.getByRole('button', { name: help })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.focus(trigger)
    expect(screen.getByText(help)).toBeTruthy()
    fireEvent.blur(trigger)
    expect(screen.queryByRole('img', { name: 'Non-brand queries mention and citation trend' })).toBeNull()
    const disclosure = screen.getByText('Measurement details').closest('details')!
    expect(disclosure.open).toBe(false)
    fireEvent.click(screen.getByText('Measurement details'))
    const table = screen.getByRole('table', { name: 'Non-brand queries trend data' })
    expect(within(table).getAllByRole('row')).toHaveLength(2)
    expect(within(table).getByText(formatSweepDay(report.populations[0]!.trend[0]!.createdAt))).toBeTruthy()
  })

  it('explains coincident trend lines only while both are visible and every point matches', () => {
    const report = headlineReport()
    const first = report.populations[0]!.trend[0]!
    first.citationCoverage = first.mentionCoverage
    const view = () => <VisibilityReportView report={report} onSelectionChange={() => {}} />
    const { rerender } = render(view())
    const note = () => screen.queryByText('Mention and citation rates match at every point.')
    expect(note()).toBeTruthy()
    const cited = screen.getByRole('checkbox', { name: 'Cited' })
    fireEvent.click(cited)
    expect(note()).toBeNull()
    fireEvent.click(cited)
    expect(note()).toBeTruthy()
    first.citationCoverage = NOT_MEASURED
    rerender(view())
    expect(note()).toBeNull()
  })

  it('toggles trend series from the checkbox legend without ever emptying the chart', () => {
    render(<VisibilityReportView report={headlineReport({ comparison: MOVED })} onSelectionChange={() => {}} />)
    const legend = screen.getByRole('group', { name: 'Trend legend' })
    const mentioned = within(legend).getByRole('checkbox', { name: 'Mentioned' }) as HTMLInputElement
    const cited = within(legend).getByRole('checkbox', { name: 'Cited' }) as HTMLInputElement
    const chart = screen.getByRole('img', { name: 'Non-brand queries mention and citation trend' })
    expect(within(legend).getAllByRole('checkbox')).toHaveLength(2)
    expect([mentioned.checked, mentioned.disabled, cited.checked, cited.disabled]).toEqual([true, false, true, false])
    expect(chart.getAttribute('data-visible-series')).toBe('mentioned cited')

    fireEvent.click(cited)
    expect(chart.getAttribute('data-visible-series')).toBe('mentioned')
    expect([mentioned.checked, mentioned.disabled, cited.checked, cited.disabled]).toEqual([true, true, false, false])

    fireEvent.click(cited)
    expect(chart.getAttribute('data-visible-series')).toBe('mentioned cited')
    fireEvent.click(mentioned)
    expect(chart.getAttribute('data-visible-series')).toBe('cited')
    expect([mentioned.checked, mentioned.disabled, cited.checked, cited.disabled]).toEqual([false, false, true, true])
  })

  it('keeps each signal one unbroken line across a model change, omits an unchecked series and draws Cited dashed with hollow dots', () => {
    const report = headlineReport({ comparison: MOVED })
    // A model change between the two sweeps is marked on the chart, never a break in its lines.
    report.populations[0]!.trend[1]!.continuity = { state: 'model-changed', comparedRunId: 'run-1' }
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const chart = screen.getByRole('img', { name: 'Non-brand queries mention and citation trend' })
    const lines = () => [...chart.querySelectorAll<SVGGElement>('[data-line]')].map(line => {
      const dot = line.querySelector('circle')!
      return { ...line.dataset, dotFill: dot.getAttribute('fill'), dotDasharray: dot.getAttribute('stroke-dasharray') }
    })
    const fills = () => [...chart.querySelectorAll('[data-fill]')].map(area => area.getAttribute('data-fill'))
    const mentioned = { line: 'mentioned', stroke: CHART_SERIES_COLORS[1], dasharray: '', dotFill: CHART_SERIES_COLORS[1], dotDasharray: 'none' }
    const cited = { line: 'cited', stroke: CHART_TONE.positive, dasharray: '6 4', dotFill: 'var(--chart-tooltip-bg)', dotDasharray: 'none' }
    expect(lines()).toEqual([mentioned, cited])
    expect(fills()).toEqual(['mentioned'])
    expect(chart.querySelector('[data-break]')?.getAttribute('data-break')).toBe(String(Date.parse('2026-09-10T00:00:00Z')))

    const legend = screen.getByRole('group', { name: 'Trend legend' })
    fireEvent.click(within(legend).getByRole('checkbox', { name: 'Cited' }))
    expect(lines()).toEqual([mentioned])

    fireEvent.click(within(legend).getByRole('checkbox', { name: 'Cited' }))
    fireEvent.click(within(legend).getByRole('checkbox', { name: 'Mentioned' }))
    expect(lines()).toEqual([cited])
    expect(fills()).toEqual(['cited'])
  })

  it('draws breakdown bars at the server rate and omits them for a null rate', () => {
    render(<VisibilityReportView report={headlineReport()} onSelectionChange={() => {}} />)
    const breakdown = screen.getByRole('region', { name: 'Scope breakdown' })
    const cells = (name: string) => [...within(breakdown).getByRole('button', { name }).closest('tr')!.querySelectorAll('td')]
    const bar = (td: HTMLElement) => {
      const track = td.querySelector<HTMLElement>('.report-rate-bar')
      const fill = track?.querySelector<HTMLElement>('.report-rate-bar-fill')
      return track ? { track: track.className, fill: fill?.className, width: fill?.style.width } : null
    }

    const [, , groupMentioned, groupCited] = cells('Coastal Maine')
    expect(bar(groupMentioned!)).toEqual({ track: 'report-rate-bar', fill: 'report-rate-bar-fill', width: '66.7%' })
    expect(groupCited!.textContent).toBe('Not measured')
    expect(bar(groupCited!)).toBeNull()

    fireEvent.click(within(breakdown).getByRole('radio', { name: 'Properties' }))
    const [, , propertyMentioned, propertyCited] = cells('Harbor House')
    expect(bar(propertyMentioned!)?.width).toBe('75%')
    expect(bar(propertyCited!)?.width).toBe('50%')
  })

  it('ranks a breakdown by mentions, strongest first, and sorts it by any column', () => {
    const report = headlineReport()
    const row = (label: string, queryCount: number, mentionCoverage: VisibilityReportRate, citationCoverage: VisibilityReportRate) => ({ id: label, label, queryCount, mentionCoverage, citationCoverage })
    report.populations[0]!.breakdown.properties = [
      row('Birch 2', 3, rate(1, 4), rate(1, 4)), row('Birch 10', 9, rate(1, 4), rate(3, 4)),
      row('Cedar', 1, NOT_MEASURED, rate(4, 4)), row('Dune', 5, rate(4, 4), NOT_MEASURED),
    ]
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const breakdown = within(screen.getByRole('region', { name: 'Scope breakdown' }))
    fireEvent.click(breakdown.getByRole('radio', { name: 'Properties' }))
    const names = () => [...breakdown.getByRole('table').querySelectorAll('tbody tr')].map(line => line.querySelector('button')!.textContent)
    const sorted = () => breakdown.getAllByRole('columnheader').filter(header => header.hasAttribute('aria-sort')).map(header => [header.textContent, header.getAttribute('aria-sort')])

    // Two Properties tie on mentions, so the one cited more comes first. Nobody measured Cedar, which is not a zero.
    expect(names()).toEqual(['Dune', 'Birch 10', 'Birch 2', 'Cedar'])
    expect(sorted()).toEqual([['Mentioned', 'descending']])
    fireEvent.click(breakdown.getByRole('button', { name: 'Mentioned' }))
    expect(names()).toEqual(['Birch 10', 'Birch 2', 'Dune', 'Cedar'])
    expect(sorted()).toEqual([['Mentioned', 'ascending']])
    fireEvent.click(breakdown.getByRole('button', { name: 'Cited' }))
    expect(names()).toEqual(['Cedar', 'Birch 10', 'Birch 2', 'Dune'])
    fireEvent.click(breakdown.getByRole('button', { name: 'Queries' }))
    expect(names()).toEqual(['Birch 10', 'Dune', 'Birch 2', 'Cedar'])
    fireEvent.click(breakdown.getByRole('button', { name: 'Property' }))
    expect(names()).toEqual(['Birch 2', 'Birch 10', 'Cedar', 'Dune'])
    expect(sorted()).toEqual([['Property', 'ascending']])
  })

  it('states the answers a breakdown row left out alongside its rate', () => {
    const report = headlineReport()
    report.populations[0]!.breakdown.properties[0]!.mentionCoverage = { numerator: 3, denominator: 4, rate: 0.75, unattributed: 1 }
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const breakdown = screen.getByRole('region', { name: 'Scope breakdown' })
    fireEvent.click(within(breakdown).getByRole('radio', { name: 'Properties' }))
    const [, , mentioned, cited] = [...within(breakdown).getByRole('button', { name: 'Harbor House' }).closest('tr')!.querySelectorAll('td')]
    expect(mentioned!.textContent).toBe('75.0% 3 of 41 unattributed')
    expect(within(mentioned!).getByRole('button', { name: '1 unattributed. 1 of 5 answers could not be tied to one property by name, so this rate leaves it out.' })).toBeTruthy()
    expect(cited!.textContent).toBe('50.0% 2 of 4')
  })

  it('states the answers whose sources could not be checked alongside a breakdown row\'s citation rate', () => {
    const report = headlineReport()
    report.populations[0]!.breakdown.properties[0]!.citationCoverage = { numerator: 2, denominator: 3, rate: 2 / 3, unchecked: 1 }
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const breakdown = screen.getByRole('region', { name: 'Scope breakdown' })
    fireEvent.click(within(breakdown).getByRole('radio', { name: 'Properties' }))
    const [, , mentioned, cited] = [...within(breakdown).getByRole('button', { name: 'Harbor House' }).closest('tr')!.querySelectorAll('td')]
    expect(mentioned!.textContent).toBe('75.0% 3 of 4')
    expect(cited!.textContent).toBe('66.7% 2 of 31 unchecked')
    expect(within(cited!).getByRole('button', { name: '1 unchecked. 1 of 4 answers had sources that could not be checked, so this rate leaves it out.' })).toBeTruthy()
  })

  it.each([
    ['one earlier check is still unavailable', { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' } as VisibilityReportRate, null, true],
    ['every check left some answers unchecked', { numerator: 9, denominator: 18, rate: 0.5, unchecked: 1 } as VisibilityReportRate, 0.5, false],
  ])('plots a check whose citation rate left unchecked answers out when %s', (_name, earlier, earlierPlotted, notesMissing) => {
    const report = headlineReport({ answerCount: 2796, summary: { mentionCoverage: rate(1398, 2796), citationCoverage: { numerator: 1397, denominator: 2794, rate: 0.5, unchecked: 2 } } })
    report.populations[0]!.trend[0]!.citationCoverage = earlier
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const chart = screen.getByRole('img', { name: 'Non-brand queries mention and citation trend' })
    // Before the rule, the displayed sweep's citation rate was withheld and drew no point.
    expect(JSON.parse(chart.querySelector<HTMLElement>('[data-points]')!.dataset.points!)).toEqual([
      { createdAt: Date.parse(PREVIOUS_RUN.createdAt), mentioned: 0.75, cited: earlierPlotted },
      { createdAt: Date.parse(DISPLAYED_RUN_AT), mentioned: 0.5, cited: 0.5 },
    ])
    const note = 'Missing citation results mean the saved evidence is incomplete.'
    const describedBy = chart.getAttribute('aria-describedby')
    // The displayed sweep left 2 answers unchecked, so the chart says Cited counts only checked answers in both cases.
    expect(describedBy === null ? '' : document.getElementById(describedBy)!.textContent).toBe(notesMissing ? `${note} ${REPORT_TREND_UNCHECKED_NOTE}` : REPORT_TREND_UNCHECKED_NOTE)
    // The history table carries the same count under Cited, never under Mentioned.
    const history = within(screen.getByRole('table', { name: 'Non-brand queries trend data' })).getAllByRole('row')
    const [, mentionedCell, citedCell] = [...history[2]!.querySelectorAll('td')]
    expect(mentionedCell!.textContent).toBe('50.0%1398 of 2796')
    expect(citedCell!.textContent).toBe('50.0%1397 of 27942 unchecked')
    expect(within(citedCell!).getByRole('button', { name: '2 unchecked. 2 of 2796 answers had sources that could not be checked, so this rate leaves them out.' })).toBeTruthy()
  })

  it('orders the strip, trend chart, breakdown, Property outcomes, and query results', () => {
    render(<VisibilityReportView report={headlineReport({ comparison: MOVED })} onSelectionChange={() => {}} />)
    const ordered = [
      strip(),
      screen.getByRole('img', { name: 'Non-brand queries mention and citation trend' }),
      screen.getByRole('region', { name: 'Scope breakdown' }),
      screen.getByText('Property outcomes', { selector: 'summary > span' }).closest('details')!,
      document.querySelector<HTMLElement>('details[data-query-results="non-brand"]')!,
    ]
    for (const [index, element] of ordered.slice(1).entries()) {
      expect(ordered[index]!.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    }
  })
})
