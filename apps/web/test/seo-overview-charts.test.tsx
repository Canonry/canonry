import { cleanup, render } from '@testing-library/react'
import { cloneElement, type ReactElement } from 'react'
import { afterEach, expect, test, vi } from 'vitest'

// jsdom has no layout, so the chart gets a size here and draws its real scale.
vi.mock('recharts', async importOriginal => ({
  ...await importOriginal<typeof import('recharts')>(),
  ResponsiveContainer: ({ children }: { children: ReactElement<{ width: number; height: number }> }) => cloneElement(children, { width: 800, height: 240 }),
}))

import { OneLineChart, PositionsChart } from '../src/components/project/SeoOverviewCharts.js'

afterEach(cleanup)

const days = ['2026-10-01', '2026-10-31', '2026-11-08']
const dots = (container: HTMLElement) => [...container.querySelectorAll('.recharts-line-dot')].map(dot => Number(dot.getAttribute('cx')))
/** How much longer the first gap is than the second. */
const gapRatio = ([a, b, c]: number[]) => (b! - a!) / (c! - b!)

test('updates stand as far apart as their dates', () => {
  const { container } = render(<OneLineChart label="Visits" first="Update" data={days.map((day, index) => ({ day, value: 10 + index }))} />)
  expect(dots(container)).toHaveLength(3)
  expect(gapRatio(dots(container))).toBeCloseTo(30 / 8, 1)
  expect([...container.querySelectorAll('.recharts-xAxis-tick-labels text')].map(tick => tick.textContent)).toEqual(['Oct 1', 'Oct 31', 'Nov 8'])
})

test('months stand evenly, whatever their length', () => {
  const { container } = render(<OneLineChart label="Volume" first="Month" monthly data={['2026-01-01', '2026-02-01', '2026-03-01'].map(day => ({ day, value: 5 }))} />)
  expect(gapRatio(dots(container))).toBeCloseTo(1, 5)
})

test('the positions chart uses the same dates', () => {
  const { container } = render(<PositionsChart label="Positions" readings={days.map(day => ({ day, bands: { top3: 1, pos4To10: 2, pos11To20: 3, pos21Plus: 4 } }))} />)
  const ticks = [...container.querySelectorAll('.recharts-xAxis-tick-labels text')].map(tick => Number(tick.getAttribute('x')))
  expect(gapRatio(ticks)).toBeCloseTo(30 / 8, 1)
})
