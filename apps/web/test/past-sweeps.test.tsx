// Sweep times read in New York, as the approved mockups are drawn.
process.env.TZ = 'America/New_York'

import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { RunStatuses } from '@canonry/canonry-contracts'

const openRun = vi.fn()
vi.mock('../src/hooks/use-drawer.js', () => ({ useDrawer: () => ({ openRun }) }))

import { toRunListItem } from '../src/build-dashboard.js'
import { PastSweeps } from '../src/components/project/PastSweeps.js'
import { ainycRuns } from './ainyc-visibility-fixture.js'

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-29T14:00:00.000Z'))
})
afterAll(() => { vi.useRealTimers() })
afterEach(() => {
  cleanup()
  openRun.mockReset()
})

function rows() {
  return [...screen.getByRole('table', { name: 'Past checks' }).querySelectorAll('tbody tr')]
    .map(row => [...row.children].map(cell => cell.textContent ?? ''))
}

describe('run list items', () => {
  test('ainyc\'s sweeps read as the approved Past sweeps lines', () => {
    expect(ainycRuns().map(run => toRunListItem(run, 'ainyc')).map(item => [item.startedAt, item.triggerLabel, item.duration])).toEqual([
      ['Sep 29, 5:59 AM', 'Manual', '2 minutes 28 seconds'],
      ['Sep 29, 5:41 AM', 'Manual', '2 minutes 10 seconds'],
      // 233.956 seconds rounds down.
      ['Jul 14, 2:00 AM', 'Scheduled', '3 minutes 53 seconds'],
      ['May 28, 4:30 PM', 'Manual', '3 minutes 54 seconds'],
      ['May 16, 10:28 PM', 'Spot check', '5 seconds'],
    ])
  })

  test('a sweep outside the current year carries its year', () => {
    const [run] = ainycRuns()
    expect(toRunListItem({ ...run!, startedAt: '2025-09-29T09:59:38.446Z' }, 'ainyc').startedAt).toBe('Sep 29, 2025, 5:59 AM')
  })

  test.each([
    [RunStatuses.queued, null, null, 'Waiting'],
    [RunStatuses.running, '2026-09-29T10:00:00Z', null, 'Running'],
    [RunStatuses.completed, null, '2026-09-29T10:02:00Z', 'Unavailable'],
    [RunStatuses.failed, '2026-09-29T10:00:00Z', null, 'Unavailable'],
    [RunStatuses.cancelled, null, null, 'Unavailable'],
  ] as const)('a %s run with incomplete timing distinguishes creation from start', (status, startedAt, finishedAt, duration) => {
    const [run] = ainycRuns()
    const item = toRunListItem({ ...run!, status, startedAt, finishedAt }, 'ainyc')
    expect(item.startedAt).toBe(startedAt ? 'Sep 29, 6:00 AM' : 'Created Sep 29, 5:59 AM')
    expect(item.duration).toBe(duration)
  })

  test.each([
    ['2026-09-29T10:00:00.000Z', '2026-09-29T09:59:59.000Z', 'Unavailable'],
    ['2026-09-29T10:00:00.000Z', '2026-09-29T10:00:00.400Z', 'under 1 second'],
    ['2026-09-29T10:00:00.000Z', '2026-09-29T10:00:01.000Z', '1 second'],
    ['2026-09-29T10:00:00.000Z', '2026-09-29T10:01:00.000Z', '1 minute'],
    ['2026-09-29T10:00:00.000Z', '2026-09-29T10:01:01.000Z', '1 minute 1 second'],
    ['2026-09-29T10:00:00.000Z', '2026-09-29T11:05:30.000Z', '1 hour 5 minutes'],
    ['2026-09-29T10:00:00.000Z', '2026-09-29T12:00:59.000Z', '2 hours'],
  ])('a run from %s to %s lasts "%s"', (startedAt, finishedAt, words) => {
    const [run] = ainycRuns()
    expect(toRunListItem({ ...run!, startedAt, finishedAt }, 'ainyc').duration).toBe(words)
  })
})

function card(): HTMLElement {
  return screen.getByRole('heading', { name: 'Past checks' }).closest('section')!
}

function bullets(): string[] {
  return [...card().querySelectorAll('details.av-details li')].map(item => item.textContent ?? '')
}

describe('PastSweeps', () => {
  test('history opens and closes without losing sweep detail actions', () => {
    const runs = ainycRuns().map(run => toRunListItem(run, 'ainyc'))
    render(<PastSweeps runs={runs} collapsed />)
    const history = card().querySelector<HTMLDetailsElement>('details.av-history')!
    expect(history.open).toBe(false)
    const heading = screen.getByRole('heading', { name: 'Past checks' })
    const summary = heading.closest('summary')!
    // The toggle is named by its heading alone; the count describes it.
    expect(summary.getAttribute('aria-labelledby')).toBe(heading.id)
    expect(document.getElementById(summary.getAttribute('aria-describedby')!)?.textContent).toBe(`${runs.length} recent`)
    fireEvent.click(summary)
    expect(history.open).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: `View the ${runs[0]!.startedAt} check` }))
    expect(openRun).toHaveBeenCalledWith(runs[0]!.id)
    fireEvent.click(summary)
    expect(history.open).toBe(false)
  })

  test('one line per sweep, the spot check labelled and the time opening its run', () => {
    render(<PastSweeps runs={ainycRuns().map(run => toRunListItem(run, 'ainyc'))} />)

    expect(screen.getByRole('heading', { name: 'Past checks' })).toBeTruthy()
    // Every sweep says its status, a completed one included.
    expect(rows()).toEqual([
      ['Sep 29, 5:59 AM', 'Manual', '2 minutes 28 seconds', 'completed'],
      ['Sep 29, 5:41 AM', 'Manual', '2 minutes 10 seconds', 'completed'],
      ['Jul 14, 2:00 AM', 'Scheduled', '3 minutes 53 seconds', 'completed'],
      ['May 28, 4:30 PM', 'Manual', '3 minutes 54 seconds', 'completed'],
      ['May 16, 10:28 PM', 'Spot check', '5 seconds', 'completed'],
    ])

    fireEvent.click(screen.getByRole('button', { name: 'View the Jul 14, 2:00 AM check' }))
    expect(openRun).toHaveBeenCalledWith('8891101e-7224-4843-8912-5c88d2579095')
  })

  test('keeps the error detail on a partial or failed sweep', () => {
    const [latest, previous, older] = ainycRuns()
    const runs = [
      toRunListItem({ ...latest!, status: 'partial', error: { message: 'claude: credit balance too low' } }, 'ainyc'),
      toRunListItem({ ...previous!, status: 'failed', error: null }, 'ainyc'),
      toRunListItem({ ...older!, status: 'cancelled' }, 'ainyc'),
    ]
    render(<PastSweeps runs={runs} />)

    const [partial, failed, cancelled] = rows()
    expect(partial![3]).toMatch(/^partial.*credit balance too low/)
    expect(failed![3]).toBe('failedRun failed.')
    // A cancelled sweep says so, with no error detail to repeat.
    expect(cancelled![3]).toBe('cancelled')
  })

  test('restores the run count, each run\'s summary and status detail, and a word for a running or queued sweep', () => {
    const [latest, previous, older] = ainycRuns()
    const runs = [
      toRunListItem({ ...latest!, status: 'running', finishedAt: null }, 'ainyc'),
      toRunListItem({ ...previous!, status: 'queued', startedAt: null, finishedAt: null }, 'ainyc'),
      toRunListItem(older!, 'ainyc'),
    ]
    render(<PastSweeps runs={runs} />)

    expect(card().querySelector('.av-card-head .av-card-meta')?.textContent).toBe('3 recent')
    expect(rows().map(row => row.at(-1))).toEqual(['running', 'queued', 'completed'])
    expect(card().querySelector('tbody tr:first-child .av-status')!.className).toContain('text-info-300')
    // The old run card's title and detail line, one bullet per run, in closed Details.
    expect(card().querySelector<HTMLDetailsElement>('details.av-details')!.open).toBe(false)
    expect(bullets()).toEqual([
      'Sep 29, 5:59 AM: AI Visibility check in progress. Provider queries in progress.',
      `${runs[1]!.startedAt}: AI Visibility check queued. Waiting for execution slot.`,
      'Jul 14, 2:00 AM: AI Visibility check completed. All queries checked.',
    ])
  })

  test('names each run\'s kind in a column when the list holds more than AI sweeps', () => {
    const [latest, previous] = ainycRuns()
    render(<PastSweeps runs={[toRunListItem(latest!, 'ainyc'), toRunListItem({ ...previous!, kind: 'gsc-sync' }, 'ainyc')]} />)

    const table = screen.getByRole('table', { name: 'Past checks' })
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Started', 'Type', 'Trigger', 'Duration', 'Status'])
    expect(rows().map(row => row[1])).toEqual(['AI Visibility check', 'GSC sync'])
    cleanup()
    // Only AI sweeps: the card's title already says what they are.
    render(<PastSweeps runs={[toRunListItem(latest!, 'ainyc')]} />)
    expect(within(screen.getByRole('table', { name: 'Past checks' })).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Started', 'Trigger', 'Duration', 'Status'])
  })

  test('adds a location column only when the sweeps span locations', () => {
    const [latest, previous] = ainycRuns()
    render(<PastSweeps runs={[toRunListItem(latest!, 'ainyc'), toRunListItem({ ...previous!, location: 'brooklyn' }, 'ainyc')]} />)

    const table = screen.getByRole('table', { name: 'Past checks' })
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Started', 'Trigger', 'Location', 'Duration', 'Status'])
    expect(rows().map(row => row[2])).toEqual(['nyc', 'brooklyn'])
  })
})
