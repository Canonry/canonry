import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'

import { CompetitorCrowdChart, percentLevels, type CompetitorTrendMetric } from '../src/components/project/CompetitorTrend.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

/** Two checks of twenty answers. Each brand has [mentions before, mentions now, citations now]. */
const COUNTS = { 'summit.example': [6, 8, 4], 'roofcraft.example': [7, 6, 3], 'everlast.example': [5, 4, 2], 'peak.example': [3, 2, 1], 'ridge.example': [1, 1, 0] } as const
const trend = {
  truncated: false,
  points: ['2026-12-10', '2026-12-17'].map((day, now) => ({
    runId: day, createdAt: `${day}T15:00:00Z`, comparableToPrevious: now === 1, mentionCredits: 20, answeredResults: 20, sourceResults: 20, citationMeasuredResults: 20,
    brands: Object.entries(COUNTS).map(([domain, counts]) => ({ domain, mentionCount: counts[now]!, citationCount: counts[2], shareOfVoice: counts[now]! * 5 })),
  })),
}
const names = { 'summit.example': 'Summit Roofing', 'roofcraft.example': 'RoofCraft', 'everlast.example': 'Everlast Roofing', 'peak.example': 'Peak Roofs', 'ridge.example': 'Ridge & Co' }
const brand = (domain: keyof typeof names) => ({ domain, label: names[domain] })

function draw({ metric = 'mentioned', width = 1000, focusedDomain }: { metric?: CompetitorTrendMetric; width?: number; focusedDomain?: string } = {}) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width)
  render(<CompetitorCrowdChart trend={trend} metric={metric} project={brand('summit.example')} focusedDomain={focusedDomain}
    competitors={(['roofcraft.example', 'everlast.example', 'peak.example', 'ridge.example'] as const).map(brand)} />)
  const svg = document.querySelector('[aria-label$="by brand"] > svg')!
  const lines = [...svg.querySelectorAll('path')].filter(path => path.getAttribute('stroke') !== 'transparent')
  // A name's `title` repeats it in full, so only the text itself counts.
  const texts = [...svg.querySelectorAll('text')].map(text => [...text.childNodes].filter(node => node.nodeName === '#text').map(node => node.textContent).join(''))
  return { lines, texts }
}

test('the scale has round steps that hold the highest value', () => {
  expect([10, 18, 41.2, 60, 100].map(percentLevels)).toEqual([[0, 5, 10], [0, 5, 10, 15, 20], [0, 20, 40, 60], [0, 20, 40, 60], [0, 25, 50, 75, 100]])
})

test('a reader can tell the rivals apart without color, and read a value off the scale', () => {
  const { lines, texts } = draw()
  expect(texts).toEqual(expect.arrayContaining(['0%', '10%', '20%', '30%', '40%', 'Summit Roofing 40.0%', 'RoofCraft 30.0%', 'Everlast Roofing 20.0%', 'Peak Roofs 10.0%']))
  // The three rivals on top each have their own pattern. A fourth one stays in the background, unnamed.
  const patterns = lines.filter(line => line.getAttribute('stroke') === 'var(--rival)' && line.getAttribute('stroke-width') === '2').map(line => line.getAttribute('stroke-dasharray'))
  expect(new Set(patterns).size).toBe(3)
  expect(patterns).toHaveLength(3)
  expect(texts.some(text => text.includes('Ridge'))).toBe(false)
})

test('your line is blue for mentions and teal for citations', () => {
  const yours = (metric: CompetitorTrendMetric) => {
    const { lines } = draw({ metric })
    const stroke = lines.at(-1)!.getAttribute('stroke')
    cleanup()
    return stroke
  }
  expect([yours('share'), yours('mentioned'), yours('cited')]).toEqual(['var(--you)', 'var(--you)', 'var(--cited)'])
})

test('on a phone the chart keeps its width and names the lines below, strongest first', () => {
  const wide = draw().texts
  expect(wide).toContain('RoofCraft 30.0%')
  expect(screen.queryByRole('list', { name: 'Latest check' })).toBeNull()
  cleanup()
  const { texts } = draw({ width: 358, focusedDomain: 'ridge.example' })
  expect(texts.filter(text => /[a-z]{4}/i.test(text))).toEqual([])
  const rows = within(screen.getByRole('list', { name: 'Latest check' })).getAllByRole('listitem')
  // The opened rival is in the list too, however low it ranks.
  expect(rows.map(row => row.textContent)).toEqual(['Summit Roofing40.0%', 'RoofCraft30.0%', 'Everlast Roofing20.0%', 'Peak Roofs10.0%', 'Ridge & Co5.0%'])
  expect(rows.every(row => row.querySelector('svg line'))).toBe(true)
})
