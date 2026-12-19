import { aggregateSentiment, RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import { beforeAll, expect, onTestFinished, test } from 'vitest'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'

import { AccountProvider } from '../src/contexts/account-context.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadAllLazyRoutes } from '../src/router/routes.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'
import { shownDay } from './date-display.js'

// Regression coverage for the "Mentioned" / "Competitor pressure" stat-cell
// alignment defect on the Overview rows: all stat cells in a
// `.project-row` must expose the SAME label/value/caption structure so
// `lg:items-center` can center them onto a shared baseline. Before the fix,
// "Mentioned" carried an optional 4th providerCoverage line and the pressure
// cell had no caption at all, so the two cells drifted to different heights.
//
// Renders via `renderToStaticMarkup` + `DOMParser`, mirroring
// `dashboard-class-baseline.test.tsx` and `app.test.tsx` — this suite is a
// structural DOM assertion, not a browser layout test.

beforeAll(async () => {
  await preloadAllLazyRoutes()
})

async function renderPage(
  path: string,
  mutate?: (fixture: ReturnType<typeof createDashboardFixture>) => void,
  viewer = false,
): Promise<Document> {
  const fixture = createDashboardFixture({})
  mutate?.(fixture)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: [path] })
  await router.load()

  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={viewer ? { name: 'viewer', role: 'viewer' } : null}><DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider></AccountProvider>
    </QueryClientProvider>,
  )

  return new DOMParser().parseFromString(html, 'text/html')
}

const renderOverview = renderPage.bind(null, '/')
const renderAttention = renderPage.bind(null, '/runs?runView=attention')

function statBlocks(row: Element): Element[] {
  return [...row.querySelectorAll('.project-row-stat .metric-inline-block')]
}

function slotClasses(block: Element): string[] {
  return [...block.children].map((child) => child.getAttribute('class') ?? '')
}

function attentionOf(doc: Document): Element {
  return [...doc.querySelectorAll('h2')].find(node => node.textContent === 'Needs attention')!.closest('section')!
}

test('every project row has separate mention, citation and pressure cells, each a three-slot label/value/caption block', async () => {
  const doc = await renderOverview()

  const rows = [...doc.querySelectorAll('.project-row')]
  expect(rows.length).toBe(3)

  for (const row of rows) {
    const blocks = statBlocks(row)
    expect(blocks.length).toBe(3)

    for (const block of blocks) {
      const slots = slotClasses(block)
      expect(slots.length).toBe(3)
      expect(slots[0]).toBe('metric-inline-label')
      expect(slots[1]!.startsWith('metric-inline-value')).toBe(true)
      expect(slots[2]!.startsWith('metric-inline-caption')).toBe(true)
    }
  }
})

test('the competitor citation label names what it counts, the same for sight and screen readers', async () => {
  const doc = await renderOverview()

  const rows = [...doc.querySelectorAll('.project-row')]
  expect(rows.length).toBe(3)

  for (const row of rows) {
    const [, , pressureBlock] = statBlocks(row)
    const label = pressureBlock!.querySelector('.metric-inline-label')!

    // A bare "Pressure" left the figure undefined, and "Competitor pressure"
    // hid that it counts only cited competitor sites, never mentions.
    expect(label.textContent).toBe('Competitors cited')
    expect(label.querySelector('[aria-hidden="true"], .sr-only')).toBeNull()
  }
})

test('a project with no competitors reads "No competitors set", not the API\'s "None"', async () => {
  const doc = await renderOverview(fixture => {
    const commandCenter = (id: string) => fixture.dashboard.projects.find(entry => entry.project.id === id)!
    const portfolioRow = (id: string) => fixture.dashboard.portfolioOverview.projects.find(entry => entry.project.id === id)!
    // The API scores a project with no competitors "None", the same word as
    // tracked competitors that never appear.
    commandCenter('project_citypoint').competitors = []
    portfolioRow('project_citypoint').competitorPressureLabel = 'None'
    portfolioRow('project_harbor').competitorPressureLabel = 'None'
    // Not yet measured outranks the missing competitors.
    commandCenter('project_northstar').competitors = []
    portfolioRow('project_northstar').hasMeasurement = false
  })

  const rows = [...doc.querySelectorAll('.project-row')]
  expect(rows.map(row => row.querySelector('.project-name')!.textContent)).toEqual(['Citypoint Dental NYC', 'Harbor Legal Group', 'Northstar Orthopedics'])
  expect(rows.map(row => statBlocks(row)[2]!.querySelector('.metric-inline-value')!.textContent)).toEqual([
    'No competitors set', 'None', 'Not measured',
  ])
})

test('a partial sweep keeps its data-validity caveat in the caution tone rather than as faint text', async () => {
  const doc = await renderOverview((fixture) => {
    fixture.dashboard.portfolioOverview.projects[0]!.providerCoverage = '2 of 4 engines'
    fixture.dashboard.portfolioOverview.projects[1]!.providerCoverage = undefined
  })

  const rows = [...doc.querySelectorAll('.project-row')]
  const [partialMention] = statBlocks(rows[0]!)
  const [fullMention] = statBlocks(rows[1]!)

  const partialCaption = partialMention!.querySelector('.metric-inline-caption')!
  // Caution tone is the whole point: it is why the score above reads amber.
  expect(partialCaption.getAttribute('class')).toContain('text-caution')
  expect(partialCaption.textContent).toBe('Partial check: 61 of 100 answers · 2 of 4 engines')
  // Truncation is expected in a 9rem column, so the full text must survive on
  // the title attribute where a hover can still reach it.
  expect(partialCaption.getAttribute('title')).toBe('61 of 100 answers · 2 of 4 engines')

  // A complete sweep carries no caveat and must NOT borrow the caution tone.
  const fullCaption = fullMention!.querySelector('.metric-inline-caption')!
  expect(fullCaption.getAttribute('class')).not.toContain('text-caution')
})

test('a project with providerCoverage and one without it render the same number of slots', async () => {
  const doc = await renderOverview((fixture) => {
    fixture.dashboard.portfolioOverview.projects[0]!.providerCoverage = 'gemini only'
    fixture.dashboard.portfolioOverview.projects[1]!.providerCoverage = undefined
  })

  const rows = [...doc.querySelectorAll('.project-row')]
  const [withCoverageMention] = statBlocks(rows[0]!)
  const [withoutCoverageMention] = statBlocks(rows[1]!)

  expect(withCoverageMention!.children.length).toBe(3)
  expect(withoutCoverageMention!.children.length).toBe(3)
  expect(withCoverageMention!.children.length).toBe(withoutCoverageMention!.children.length)

  // The providerCoverage text must not be dropped — it has to land inside
  // the caption slot alongside the delta, not vanish or grow a 4th slot.
  const caption = withCoverageMention!.querySelector('.metric-inline-caption')!
  expect(caption.textContent).toMatch(/gemini only/)
})

/** The Infrastructure section's rows, as `label: detail` lines. */
function infrastructureRows(doc: Document): string[] {
  const heading = [...doc.querySelectorAll('h2')].find(node => node.textContent === 'Infrastructure')
  if (!heading) return []
  return [...heading.closest('section')!.querySelectorAll('.divide-y > div')]
    .map(row => `${row.querySelector('p')!.textContent}: ${row.querySelector('[title]')!.textContent}`)
}

const STALE_WORKER = { label: 'Worker', state: 'error' as const, detail: 'heartbeat stale · last seen 12m ago', version: 'phase-1', databaseConfigured: true }

test('Needs attention lists only unhealthy services and leaves Infrastructure out when none qualify', async () => {
  const healthy = await renderAttention()
  expect(infrastructureRows(healthy)).toEqual([])
  expect(healthy.body.textContent).not.toContain('Infrastructure')

  const degraded = (fixture: ReturnType<typeof createDashboardFixture>) => { fixture.health.workerStatus = STALE_WORKER }
  expect(infrastructureRows(await renderOverview(degraded))).toEqual([])
  expect(infrastructureRows(await renderPage('/runs', degraded))).toEqual([])
  expect(infrastructureRows(await renderAttention(degraded))).toEqual(['Worker: Needs attention'])
})

test('only administrators see unconfigured providers in Needs attention', async () => {
  // A stale worker keeps the section on screen, so the provider row's absence means something.
  const noProviders = (fixture: ReturnType<typeof createDashboardFixture>) => {
    fixture.dashboard.settings.providerStatuses = []
    fixture.health.workerStatus = STALE_WORKER
  }
  expect(infrastructureRows(await renderAttention(noProviders))).toEqual(['Worker: Needs attention', 'Providers: 0 of 0 configured'])
  const doc = await renderAttention(noProviders, true)
  expect(infrastructureRows(doc)).toEqual(['Worker: Needs attention'])
  expect(doc.body.textContent).not.toContain('None configured')
  expect(doc.body.textContent).not.toContain('0 of 0 configured')
})

test('shows non-brand server rates, names, and counts without mixing branded or unclassified answers', async () => {
  const doc = await renderOverview(fixture => {
    const [first, second, third] = fixture.dashboard.portfolioOverview.projects
    first!.project.displayName = 'Human project name'
    first!.mentionPopulations = [
      { queryClass: 'non-brand', queryCount: 2, answerCount: 3, mentionCoverage: { numerator: 2, denominator: 3, rate: 0.66666667 }, citationCoverage: { numerator: 1, denominator: 3, rate: 0.33333333 } },
      { queryClass: 'branded', queryCount: 5, answerCount: 10, mentionCoverage: { numerator: 9, denominator: 10, rate: 0.9 }, citationCoverage: { numerator: 4, denominator: 10, rate: 0.4 } },
    ]
    second!.mentionPopulations = [{ queryClass: 'non-brand', queryCount: 2, answerCount: 2, mentionCoverage: { numerator: 0, denominator: 2, rate: 0 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5 } }]
    third!.mentionPopulations = [{ queryClass: 'unknown', queryCount: 1, answerCount: 1, mentionCoverage: { numerator: 1, denominator: 1, rate: 1 }, citationCoverage: { numerator: 0, denominator: 1, rate: 0 } }]
  })
  const rows = [...doc.querySelectorAll('.project-row')]
  expect(rows.map(row => statBlocks(row)[0]!.querySelector('.metric-inline-value')?.textContent)).toEqual([
    '66.7% · non-brand queries', '0% · non-brand queries', 'Not measured · non-brand queries',
  ])
  expect(rows.map(row => statBlocks(row)[0]!.querySelector('.metric-inline-caption')?.textContent)).toEqual(['2 of 3 answers', '0 of 2 answers', ''])
  expect(rows.map(row => statBlocks(row)[1]!.querySelector('.metric-inline-value')?.textContent)).toEqual([
    '33.3% · non-brand queries', '50.0% · non-brand queries', 'Not measured · non-brand queries',
  ])
  expect(rows.map(row => statBlocks(row)[1]!.querySelector('.metric-inline-caption')?.textContent)).toEqual(['1 of 3 answers', '1 of 2 answers', ''])
  expect(rows[0]!.querySelector('.project-name')!.textContent).toBe('Human project name')
  expect(rows[0]!.querySelector('a')!.getAttribute('href')).not.toContain('Human')
  const branded = rows[0]!.querySelector('details')!
  expect(branded.hasAttribute('open')).toBe(false)
  expect(branded.querySelector('summary')!.textContent).toContain('Check details for Human project name')
  expect(branded.textContent).toContain('Branded queries')
  expect(branded.textContent).toContain('90.0% · branded queries · 9 of 10 answers')
  expect(rows[2]!.querySelector('details')!.textContent).toContain('Unclassified queries')
  // The API exposes no class-specific trend to place beside these figures.
  expect(doc.querySelector('.project-row .sparkline')).toBeNull()
})

// "What changed" says awaiting rather than all clear through the shared
// roll-up (`portfolioWhatChangedItems`), which owns that choice.
test('shows an awaiting-baseline state rather than zero performance', async () => {
  const doc = await renderOverview(fixture => {
    fixture.dashboard.portfolioOverview.projects.forEach(project => { project.hasMeasurement = false; project.mentionPopulations = undefined })
  }, true)
  expect([...doc.querySelectorAll('.metric-inline-value')].map(node => node.textContent)).toEqual(Array.from({ length: 3 }, () => ['Not measured · non-brand queries', 'Not measured · non-brand queries', 'Not measured']).flat())
})


test('shows MCP as its own infrastructure row for viewers only when it is unavailable', async () => {
  const available = await renderAttention(fixture => {
    fixture.health.apiStatus.mcp = { status: 'available' }
  }, true)
  expect(infrastructureRows(available)).toEqual([])

  const doc = await renderAttention(fixture => {
    fixture.health.apiStatus.mcp = { status: 'unavailable' }
  }, true)
  expect(infrastructureRows(doc)).toEqual(['MCP: Unavailable'])
  const label = [...doc.querySelectorAll('p')].find(node => node.textContent === 'MCP')!
  const row = label.parentElement!.parentElement!
  expect(row.textContent).toContain('The MCP transport is not fully available.')
  expect(row.querySelector('[title]')?.getAttribute('title')).toContain('The MCP transport is not fully available.')
})

/**
 * A project's sentiment overview as the server sends it. The overview figure
 * reads `branded`; `overall` and `nonBrand` get their own, different counts so
 * a row that read either would show a different figure.
 */
function sentimentOverview(branded: Parameters<typeof aggregateSentiment>[0]) {
  const selection = { mode: 'simple' as const, scope: 'project' as const, queryClass: 'branded' as const, runId: 'run', revision: null, evaluationDefinitionId: 'definition' }
  const ratings = (count: number, outcome: 'favorable' | 'mixed' | 'unfavorable') => Array.from({ length: count }, (_, index) => ({ assessmentId: `${outcome}${index}`, sourceSnapshotId: `${outcome}${index}`, outcome }))
  const nonBrand = { ...aggregateSentiment([...ratings(19, 'favorable'), ...ratings(1, 'mixed')]), reason: null, runIds: ['run'], selection: { ...selection, queryClass: 'non-brand' as const } }
  return {
    configured: true,
    branded: { ...aggregateSentiment(branded), reason: null, runIds: ['run'], selection },
    nonBrand,
    overall: { ...aggregateSentiment([...branded, ...ratings(19, 'favorable'), ...ratings(1, 'mixed')]), reason: null, runIds: ['run'], queryClass: 'all' as const },
  }
}

test('one branded sentiment value belongs to the project identity and keeps help outside the link', async () => {
  // Ten branded ratings, the fewest that show a favorable share: 5 favorable, 5 mixed.
  const sentiment = sentimentOverview(Array.from({ length: 10 }, (_, index) => ({
    assessmentId: `a${index}`, sourceSnapshotId: `s${index}`, outcome: index % 2 === 0 ? 'favorable' as const : 'mixed' as const,
  })))
  // Overall pools 24 of 30 favorable and non-brand 19 of 20: neither is the figure.
  expect([sentiment.branded.score.favorableDisplay, sentiment.overall.score.favorableDisplay, sentiment.nonBrand.score.favorableDisplay]).toEqual(['50.0%', '80.0%', '95.0%'])
  const doc = await renderOverview(fixture => {
    fixture.dashboard.portfolioOverview.projects[0]!.sentiment = sentiment
  })
  const metric = doc.querySelector('[data-sentiment-score]')!
  const row = metric.closest('.project-row')!
  const links = row.querySelectorAll('a')
  const help = metric.querySelector('button')!
  expect(links).toHaveLength(1)
  expect(links[0]!.contains(help)).toBe(false)
  expect(links[0]!.getAttribute('href')).toMatch(/^\/projects\//)
  // The branded counts, 10 of 10 judged, never overall's 30 of 30.
  expect(help.getAttribute('aria-label')).toContain('10 of 10 judged')
  expect(help.getAttribute('aria-label')).not.toContain('30 of 30')
  expect(row.querySelector('.project-row-primary')!.contains(metric)).toBe(true)
  expect(statBlocks(row)).toHaveLength(3)
  expect(metric.textContent).toContain('Branded sentiment')
  expect(metric.textContent).toContain('50.0% favorable judgments, branded queries')
  expect(metric.textContent).not.toContain('80.0%')
  expect(metric.textContent).not.toContain('95.0%')
  expect(metric.textContent).not.toContain('Unavailable')
  expect(metric.textContent).not.toContain('judged')
  expect(row.querySelectorAll('[data-sentiment-score]')).toHaveLength(1)
})

test('branded sentiment stays in check details alongside the two non-brand rates and pressure', async () => {
  const doc = await renderOverview(fixture => {
    fixture.dashboard.portfolioOverview.projects[0]!.sentiment = sentimentOverview(Array.from({ length: 10 }, (_, index) => ({
      assessmentId: `a${index}`, sourceSnapshotId: `s${index}`, outcome: 'favorable' as const,
    })))
  })
  const rows = [...doc.querySelectorAll('.project-row')]
  expect(rows.length).toBeGreaterThan(1)
  for (const row of rows) {
    expect(row.querySelectorAll('details .project-row-stat')).toHaveLength(3)
    expect(row.querySelector('details .project-row-stat .metric-inline-label')!.textContent).toBe('Mentioned · non-brand')
  }
  expect(rows[0]!.querySelector('.project-row-primary')!.textContent).toContain('100% favorable')
  for (const row of rows.slice(1)) expect(row.textContent).not.toContain('Branded sentiment')
})

test('check details preserve both rates and pressure without reserving a sentiment column', async () => {
  const doc = await renderOverview()
  const rows = [...doc.querySelectorAll('.project-row')]
  for (const row of rows) {
    expect(row.querySelectorAll('details .project-row-stat')).toHaveLength(3)
    expect(row.querySelector('[data-sentiment-score]')).toBeNull()
  }
})

test('below 10 branded ratings the value reads "too few", as the Tone card does, whatever overall counts', async () => {
  const sentiment = sentimentOverview([
    { assessmentId: 'one', sourceSnapshotId: 'one', outcome: 'favorable' },
    { assessmentId: 'two', sourceSnapshotId: 'two', outcome: 'mixed' },
  ])
  // Overall pools 22 ratings, enough for a share; branded has 2.
  expect([sentiment.branded.coverage.judged, sentiment.overall.coverage.judged]).toEqual([2, 22])
  const doc = await renderOverview(fixture => {
    fixture.dashboard.portfolioOverview.projects[0]!.sentiment = sentiment
  })
  const metric = doc.querySelector('[data-sentiment-score]')!
  expect(statBlocks(metric.closest('.project-row')!)).toHaveLength(3)
  expect(metric.querySelector('button')!.getAttribute('aria-label')).toContain('2 of 2 judged')
  expect(metric.textContent).toContain('too few ratings for a favorable share, 2 of 10 needed, branded queries')
  expect(metric.textContent).not.toContain('%')
})

test('an unjudged branded score leaves no sentiment metric or grid slot, even with judged overall and non-brand scores', async () => {
  const sentiment = sentimentOverview([])
  expect([sentiment.branded.coverage.judged, sentiment.nonBrand.coverage.judged, sentiment.overall.coverage.judged]).toEqual([0, 20, 20])
  const doc = await renderOverview(fixture => {
    fixture.dashboard.portfolioOverview.projects[0]!.sentiment = sentiment
  })
  const row = doc.querySelector('.project-row')!
  expect(row.querySelector('[data-sentiment-score]')).toBeNull()
  expect(statBlocks(row)).toHaveLength(3)
})

test('opening Needs attention loads jobs on demand and preserves the viewer’s run filters through a retry', async () => {
  const projects = createDashboardFixture().dashboard.projects.map(item => item.project)
  const reads: string[] = []
  let queue: 'unavailable' | 'empty' | 'reopening' = 'unavailable'
  let failedHistoryRefresh = false
  const refresh = Promise.withResolvers<Response>()
  onTestFinished(mockFetch(input => {
    const path = new URL(input, 'http://localhost').pathname
    reads.push(path)
    if (path === '/api/v1/projects') return jsonResponse(projects)
    if (path === '/api/v1/runs') {
      if (queue !== 'empty' || failedHistoryRefresh) return jsonResponse([])
      failedHistoryRefresh = true
      return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Sweep history unavailable' } }, 503)
    }
    if (path === '/api/v1/runs/attention' && queue === 'reopening') return refresh.promise
    if (path === '/api/v1/runs/attention') return queue === 'unavailable'
      ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Unavailable' } }, 503)
      : jsonResponse({ since: '2026-10-27T12:00:00.000Z', items: [] })
    if (path === '/health') return jsonResponse({ status: 'ok' })
    return jsonResponse({}, 404)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  const router = createAppRouter(client, { initialEntries: ['/runs?runStatus=failed&runWindow=90d'] })
  await router.load()
  const { unmount } = render(
    <QueryClientProvider client={client}>
      <AccountProvider account={{ name: 'viewer', role: 'viewer' }}><RouterProvider router={router} /></AccountProvider>
    </QueryClientProvider>,
  )
  onTestFinished(() => { unmount(); client.clear() })

  await screen.findByRole('heading', { name: 'No runs match these filters' })
  expect(reads).not.toContain('/api/v1/runs/attention')
  fireEvent.click(screen.getByRole('button', { name: 'Needs attention' }))
  const retry = await screen.findByRole('button', { name: 'Retry loading jobs' })
  expect(screen.queryByRole('group', { name: 'Run filters' })).toBeNull()
  expect(screen.queryByText(/No jobs need attention/)).toBeNull()
  queue = 'empty'
  fireEvent.click(retry)
  await screen.findByText(`No jobs need attention since ${shownDay('Oct 27', 2026)}`)
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(failedHistoryRefresh).toBe(true)
  expect(screen.getByText(`No jobs need attention since ${shownDay('Oct 27', 2026)}`)).toBeTruthy()
  expect(reads).not.toContain('/api/v1/settings')
  expect(reads.filter(path => /\/overview(?:-summary)?$/.test(path))).toEqual([])
  fireEvent.click(screen.getByRole('button', { name: 'All runs' }))
  expect((await screen.findByLabelText('Filter runs by status') as HTMLSelectElement).value).toBe('failed')
  expect((screen.getByLabelText('Filter runs by date range') as HTMLSelectElement).value).toBe('90d')
  expect(screen.queryByRole('heading', { name: 'Needs attention' })).toBeNull()
  // The last empty response cannot confirm that the queue is still clear.
  queue = 'reopening'
  fireEvent.click(screen.getByRole('button', { name: 'Needs attention' }))
  await screen.findByRole('heading', { name: 'Needs attention' })
  expect(screen.queryByText(/No jobs need attention/)).toBeNull()
  expect(screen.getByText('Loading recent jobs…')).toBeTruthy()
  refresh.resolve(jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Unavailable' } }, 503))
  await screen.findByRole('button', { name: 'Retry loading jobs' })
  expect(screen.queryByText(/No jobs need attention/)).toBeNull()
})

test('embedded jobs keep the read window and never offer unavailable run links or drawers', async () => {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true } } as typeof window.__CANONRY_CONFIG__
  onTestFinished(() => { delete window.__CANONRY_CONFIG__ })
  const embedded = attentionOf(await renderAttention(fixture => {
    fixture.dashboard.portfolioOverview.recentRuns = []
    fixture.dashboard.portfolioOverview.activitySince = '2026-10-27T12:00:00.000Z'
  }))
  // Whole lines, so a date that still carries this year's number fails.
  const lines = (section: Element) => [...section.querySelectorAll('p')].map(line => line.textContent)
  expect(lines(embedded)).toContain(`No jobs need attention since ${shownDay('Oct 27', 2026)}`)
  expect(embedded.querySelectorAll('a')).toHaveLength(0)
  const active = attentionOf(await renderAttention(fixture => {
    fixture.dashboard.portfolioOverview.recentRuns = [fixture.dashboard.portfolioOverview.recentRuns[0]!]
    fixture.dashboard.portfolioOverview.activitySince = '2026-10-27T12:00:00.000Z'
  }))
  expect(active.textContent).toContain('Citypoint Dental NYC')
  expect(lines(active)).toContain(`Latest run per job since ${shownDay('Oct 27', 2026)}`)
  expect(active.querySelectorAll('a, button')).toHaveLength(0)
})

test('Needs attention distinguishes jobs at different locations in their detail controls', async () => {
  const doc = await renderAttention(fixture => {
    const [run] = fixture.dashboard.portfolioOverview.recentRuns
    fixture.dashboard.portfolioOverview.recentRuns = [
      { ...run!, id: 'run_texas', location: 'texas', status: RunStatuses.running, summary: 'AI Visibility check in progress' },
      { ...run!, id: 'run_michigan', location: 'michigan', status: RunStatuses.failed, summary: 'AI Visibility check failed' },
      { ...run!, id: 'run_ga', kind: RunKinds['ga-sync'], location: null, status: RunStatuses.failed, summary: 'GA sync failed' },
    ]
  })
  expect([...attentionOf(doc).querySelectorAll('button')].map(node => node.textContent)).toEqual([
    expect.stringContaining('AI Visibility check in progress · texas'),
    expect.stringContaining('AI Visibility check failed · michigan'),
    expect.stringMatching(/GA sync failed$/),
  ])
})
