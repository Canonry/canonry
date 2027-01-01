import { RatioUnits } from '@canonry/canonry-contracts'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

// Recharts draws nothing measurable in jsdom. The stub keeps what this chart
// decides observable: which lines it draws, the values on each, and the hover
// label for every check.
vi.mock('recharts', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>()
  const { createContext, useContext } = await import('react')
  type Row = Record<string, number>
  const Rows = createContext<Row[]>([])
  const nul = () => null
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
    ComposedChart: ({ children, data = [] }: { children?: ReactNode; data?: Row[] }) =>
      <Rows.Provider value={data}><svg>{children}</svg></Rows.Provider>,
    BarChart: ({ children, data = [] }: { children?: ReactNode; data?: Row[] }) =>
      <Rows.Provider value={data}><svg>{children}</svg></Rows.Provider>,
    Bar: nul,
    CartesianGrid: nul,
    XAxis: nul,
    YAxis: nul,
    Tooltip: function Tooltip({ labelFormatter }: { labelFormatter?: (value: unknown) => ReactNode }) {
      // A line row is keyed by its check's time, a column row by its group.
      return <foreignObject>{useContext(Rows).map(row => {
        const key = row.time ?? row.date
        return <p key={key} data-hover={key}>{labelFormatter?.(key)}</p>
      })}</foreignObject>
    },
    Line: function Line({ dataKey }: { dataKey: string }) {
      const values = useContext(Rows).flatMap(row => row[dataKey] === undefined ? [] : [row[dataKey]])
      return <g data-line={dataKey} data-values={values.join(',')} />
    },
  }
})

import { ProjectTrendPlot } from '../src/components/shared/ChartPrimitives.js'
import { pinClockIn2026 } from './date-display.js'

afterEach(cleanup)

const at = (iso: string) => Date.parse(iso)
const checks = ['2026-11-07T14:05:00Z', '2026-11-21T14:02:00Z', '2026-12-05T14:10:00Z', '2026-12-19T14:01:00Z'].map(at)

test('draws each series as one unbroken line through every measured check, and says on hover why a check is not compared', () => {
  const newest = at('2026-12-26T14:00:00Z')
  render(<ProjectTrendPlot label="Share of voice over time" unit={RatioUnits.percent} series={[
    // You: the second check came with new AI models; the third measured nothing.
    { label: 'You', slot: 0, color: 'var(--chart-series-1)', points: [
      { time: checks[0]!, rate: 12.5, continuity: 'comparable' },
      { time: checks[1]!, rate: 20, continuity: 'model-changed' },
      { time: checks[2]!, rate: null, continuity: 'comparable' },
      { time: checks[3]!, rate: 25, continuity: 'comparable' },
      // The competitor results say that two checks cannot be compared, not why.
      { time: newest, rate: 30, continuity: 'break' },
    ] },
    // A competitor measured on every check, with a changed query set on the fourth.
    { label: 'toteme.com', slot: 1, color: 'var(--chart-neutral-text)', points: [
      { time: checks[0]!, rate: 30, continuity: 'comparable' },
      { time: checks[1]!, rate: 27.5, continuity: 'model-changed' },
      { time: checks[2]!, rate: 25, continuity: 'comparable' },
      { time: checks[3]!, rate: 22.5, continuity: 'definition-changed' },
      { time: newest, rate: 20, continuity: 'comparable' },
    ] },
  ]} />)

  const chart = screen.getByRole('img', { name: 'Share of voice over time' })
  const lines = [...chart.querySelectorAll<SVGGElement>('[data-line]')].map(line => [line.dataset.line, line.dataset.values])
  // One line per series. The missing check gets no point; the line runs on to the next one.
  expect(lines).toEqual([['line-0', '12.5,20,25,30'], ['line-1', '30,27.5,25,22.5,20']])

  const hover = (time: number) => chart.querySelector(`[data-hover="${time}"]`)!.textContent
  expect(hover(checks[1]!)).toMatch(/· New engine or model, so not compared with the check before$/)
  expect(hover(checks[3]!)).toMatch(/· Queries changed, so not compared with the check before$/)
  expect(hover(newest)).toMatch(/· Not compared with the check before$/)
  expect(hover(checks[0]!)).not.toContain('not compared')
  expect(hover(checks[2]!)).not.toContain('not compared')
})

test('a setup change on a check that measured nothing still names its reason where the line joins across it', () => {
  // The models changed on a check that measured nothing, so it gets no point
  // and the line joins the checks either side of it. Those two checks still
  // straddle the change, so the next one says why it is not compared.
  const { unmount } = render(<ProjectTrendPlot label="Mention coverage over time" unit={RatioUnits.percent} series={[
    { label: 'You', slot: 0, color: 'var(--chart-series-1)', points: [
      { time: checks[0]!, rate: 12.5, continuity: 'comparable' },
      { time: checks[1]!, rate: null, continuity: 'model-changed' },
      { time: checks[2]!, rate: 20, continuity: 'comparable' },
      { time: checks[3]!, rate: 25, continuity: 'comparable' },
    ] },
  ]} />)
  let chart = screen.getByRole('img', { name: 'Mention coverage over time' })
  let hover = (time: number) => chart.querySelector(`[data-hover="${time}"]`)!.textContent
  expect(hover(checks[2]!)).toMatch(/· New engine or model, so not compared with the check before$/)
  expect(hover(checks[3]!)).not.toContain('not compared')
  unmount()

  // Control: a change before the first measured check has no line running
  // into that check, so nothing is named there.
  render(<ProjectTrendPlot label="Mention coverage over time" unit={RatioUnits.percent} series={[
    { label: 'You', slot: 0, color: 'var(--chart-series-1)', points: [
      { time: checks[0]!, rate: null, continuity: 'comparable' },
      { time: checks[1]!, rate: null, continuity: 'definition-changed' },
      { time: checks[2]!, rate: 20, continuity: 'comparable' },
      { time: checks[3]!, rate: 25, continuity: 'model-changed' },
    ] },
  ]} />)
  chart = screen.getByRole('img', { name: 'Mention coverage over time' })
  hover = (time: number) => chart.querySelector(`[data-hover="${time}"]`)!.textContent
  expect(hover(checks[2]!)).not.toContain('not compared')
  expect(hover(checks[3]!)).toMatch(/· New engine or model, so not compared with the check before$/)
})

test('a column names its check day in the one date style on hover', () => {
  pinClockIn2026()
  render(<ProjectTrendPlot label="Mention coverage by check" unit={RatioUnits.percent} columns series={[
    { label: 'You', slot: 0, color: 'var(--chart-series-1)', points: [
      { time: checks[0]!, rate: 12.5, continuity: 'comparable' },
      { time: checks[1]!, rate: 20, continuity: 'comparable' },
    ] },
  ]} />)
  const chart = screen.getByRole('img', { name: 'Mention coverage by check' })
  // "Nov 7", never the browser's "Sat Nov 07 2026".
  expect([...chart.querySelectorAll('[data-hover]')].map(row => row.textContent)).toEqual(['Nov 7', 'Nov 21'])
})
