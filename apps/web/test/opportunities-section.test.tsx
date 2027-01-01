import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { type ContentTargetRowDto, type SiteAuditScoreDto } from '@canonry/canonry-contracts'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { OpportunitiesSection } from '../src/components/project/OpportunitiesSection.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { contentTargetEvidence, contentTargetReasons, leadingTarget, readinessFixes } from '../src/lib/opportunities.js'
import { createQueryClient } from '../src/queries/query-client.js'

afterEach(() => { cleanup(); vi.unstubAllGlobals() })
beforeEach(() => { window.sessionStorage.clear() })

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const missing = () => json({ error: { code: 'NOT_FOUND', message: 'recommendationBrief not found' } }, 404)

function target(overrides: Partial<ContentTargetRowDto> = {}): ContentTargetRowDto {
  return {
    targetRef: 'tgt_roof', query: 'roof repair near me', action: 'create', ourBestPage: null,
    winningCompetitor: { domain: 'everlast.example', url: 'https://everlast.example/repair', title: 'Repair', citationCount: 5 },
    score: 40, scoreBreakdown: { demand: 1, competitor: 1, absence: 1, gapSeverity: 1 }, drivers: [], demandSource: 'competitor-evidence',
    actionConfidence: 'high', existingAction: null, winnability: 0.8, winnabilityClass: 'ownable',
    citationAnswers: { checked: 15, citing: 0 }, mostCitedCompetitor: { domain: 'everlast.example', name: 'Everlast', answers: 6 }, queryClass: 'non-brand',
    ...overrides,
  } as ContentTargetRowDto
}

function score(factors: { id: string; name: string; points: number | null; pages: number }[]): SiteAuditScoreDto {
  return {
    hasData: true, runId: 'scan', auditedAt: '2026-12-26T12:00:00Z', aggregateScore: 72, pagesAudited: 100,
    factors: factors.map(factor => ({ id: factor.id, name: factor.name, weight: 5, sharePct: 5, avgScore: 60, status: 'partial', pagesPassing: 1, pagesPartial: 1, pagesFailing: 0, potentialPoints: factor.points })),
    crossCuttingIssues: [{ factorId: 'faq-content', factorName: 'FAQ Content', avgScore: 60, affectedPages: 40, totalPages: 100, affectedPct: 40, topRecommendations: ['Answer real customer questions.'] }],
    affectedPageRanking: { items: factors.map(factor => ({ factorId: factor.id, pagesBelowPass: factor.pages })) },
  } as unknown as SiteAuditScoreDto
}

interface World {
  targets: ContentTargetRowDto[]
  dismissals: unknown[]
  score: unknown
  ranked: unknown[]
  brief: unknown
  writes: { method: string; path: string; body: unknown }[]
}

function world(overrides: Partial<World> = {}): World {
  const state: World = {
    targets: [target(), target({ targetRef: 'tgt_forum', query: 'roof forum advice', winnabilityClass: 'ceded', winnability: 0.1, mostCitedCompetitor: undefined, citationAnswers: { checked: 15, citing: 1 } })],
    dismissals: [{ targetRef: 'tgt_old', addressedUrl: null, note: null, dismissedAt: '2026-12-20T12:00:00Z', query: null, action: null }],
    score: score([{ id: 'faq-content', name: 'FAQ Content', points: 2.3, pages: 40 }]),
    ranked: [{ keyword: 'roof leak detection', url: 'https://example.com/leaks', rankOrganic: 11, searchVolume: 2900 }],
    brief: null, writes: [], ...overrides,
  }
  vi.stubGlobal('fetch', async (request: Request) => {
    const { pathname, searchParams } = new URL(request.url)
    const path = pathname.split('/projects/demo')[1]!
    if (request.method !== 'GET') {
      const body = request.method === 'POST' ? await request.json().catch(() => null) as unknown : null
      state.writes.push({ method: request.method, path, body })
      if (path === '/content/dismissals') {
        state.targets = state.targets.filter(row => row.targetRef !== (body as { targetRef: string }).targetRef)
        return json({ targetRef: 'tgt_roof', addressedUrl: null, note: null, dismissedAt: '2026-12-27T12:00:00Z', query: 'roof repair near me', action: 'create' })
      }
      if (path.startsWith('/content/dismissals/')) {
        state.dismissals = []
        return json({ targetRef: 'tgt_old', restored: true })
      }
      state.brief = { brief: { angle: 'Same-day repair', whyWinnable: 'Local firms are cited.', schemaHookup: 'LocalBusiness', controllableSurfaceRationale: '' } }
      return json(state.brief)
    }
    if (path === '/content/targets') return json({ targets: state.targets, contextMetrics: { runTimestamp: '2026-12-26T12:00:00Z' } })
    if (path === '/content/dismissals') return json({ dismissals: state.dismissals })
    if (path.endsWith('/brief')) return state.brief ? json(state.brief) : missing()
    if (path === '/agent-readiness') return json(state.score)
    if (path === '/seo/profiles') return json({ profiles: state.ranked.length ? [{ id: 'main', name: 'Main', scope: { kind: 'project' }, capabilities: ['ranked-keywords'], targets: [], createdAt: '2026-12-01T00:00:00Z' }] : [] })
    if (path === '/seo/overview') return json({ evidenceRunId: 'seo-run', evidenceRun: { finishedAt: '2026-12-25T12:00:00Z' } })
    if (path === '/seo/ranked-keywords') {
      expect(Object.fromEntries(searchParams)).toEqual({ profileId: 'main', runId: 'seo-run', band: '11-20', sort: '-volume', limit: '100', offset: '0' })
      return json({ runId: 'seo-run', total: 140, limit: 100, offset: 0, items: state.ranked })
    }
    throw new Error(`Unexpected request ${request.method} ${path}`)
  })
  return state
}

async function mount(role: 'admin' | 'viewer' = 'admin') {
  const root = createRootRoute()
  const page = createRoute({ getParentRoute: () => root, path: '/projects/$projectName/opportunities', component: () => <OpportunitiesSection projectName="demo" projectDomain="example.com" /> })
  const other = (path: string) => createRoute({ getParentRoute: () => root, path, component: () => null })
  const router = createRouter({
    routeTree: root.addChildren([page, other('/projects/$projectName/agent-readiness'), other('/projects/$projectName/seo-data')]),
    history: createMemoryHistory({ initialEntries: ['/projects/demo/opportunities'] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AccountProvider account={{ id: 'u', name: 'Dana', role } as never}><RouterProvider router={router as never} /></AccountProvider>
    </QueryClientProvider>,
  )
  return router
}

test('leads with one next step from each source and says where each came from', async () => {
  world()
  await mount()
  expect(await screen.findByText('Write a page for “roof repair near me”')).toBeTruthy()
  expect(screen.getByText('None of 15 recent answers cites you. 6 cite Everlast.')).toBeTruthy()
  expect(await screen.findByText('Lift “roof leak detection” onto the first page')).toBeTruthy()
  expect(screen.getByText('You are at position 11 for a search made 2,900 times a month.')).toBeTruthy()
  expect(await screen.findByText('Improve FAQ section on 40 pages')).toBeTruthy()
  // The list that reads one page of 100 still counts all of them.
  expect(screen.getByRole('tab', { name: /Google\s*140/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: /Google/ }))
  const link = await screen.findByRole('link', { name: 'The 1 most searched of 140. See all in SEO' })
  expect(link.getAttribute('href')).toContain('seoBand=')
  fireEvent.click(screen.getByRole('tab', { name: /Your site/ }))
  expect(within(screen.getByRole('table', { name: 'Your site' })).getByText('Answer real customer questions.')).toBeTruthy()
})

test('marks an opportunity as done and drops it from the list', async () => {
  const state = world()
  await mount()
  fireEvent.click(await screen.findByRole('button', { name: 'roof repair near me' }))
  // A missing brief is the usual case, not an error.
  expect(await screen.findByRole('button', { name: 'Write a brief' })).toBeTruthy()
  await waitFor(() => expect((screen.getByRole('button', { name: 'Write a brief' }) as HTMLButtonElement).disabled).toBe(false))
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Mark as done' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: 'roof repair near me' })).toBeNull())
  expect(state.writes).toEqual([{ method: 'POST', path: '/content/dismissals', body: { targetRef: 'tgt_roof' } }])
})

test('writes a brief once, on request, and never offers one for a query that is not winnable', async () => {
  const state = world()
  await mount()
  fireEvent.click(await screen.findByRole('button', { name: 'roof repair near me' }))
  const write = await screen.findByRole('button', { name: 'Write a brief' })
  await waitFor(() => expect((write as HTMLButtonElement).disabled).toBe(false))
  expect(state.writes).toEqual([])
  fireEvent.click(write)
  expect(await screen.findByText('Same-day repair')).toBeTruthy()
  expect(state.writes).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'roof forum advice' }))
  expect(await screen.findByText(/a page of your own is unlikely to take the place/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Write a brief' })).toBeNull()
})

test('puts a finished one back', async () => {
  const state = world()
  await mount()
  fireEvent.click(await screen.findByRole('tab', { name: /Done/ }))
  expect(screen.getByText('A query you no longer track')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Put back this query' }))
  await waitFor(() => expect(screen.queryByRole('tab', { name: /Done/ })).toBeNull())
  expect(state.writes).toEqual([{ method: 'DELETE', path: '/content/dismissals/tgt_old', body: null }])
})

test('a viewer reads the page without its buttons', async () => {
  world()
  await mount('viewer')
  fireEvent.click(await screen.findByRole('button', { name: 'roof repair near me' }))
  expect(await screen.findByText('Why this one')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Mark as done' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Write a brief' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: /Done/ }))
  expect(screen.queryByRole('button', { name: /Put back/ })).toBeNull()
})

test('says what fills the page when no source has anything', async () => {
  world({ targets: [], dismissals: [], ranked: [], score: { hasData: false, factors: [], crossCuttingIssues: [] } })
  await mount()
  expect(await screen.findByText('No opportunities yet')).toBeTruthy()
})

test('the words only claim what was counted', () => {
  expect(contentTargetEvidence(target({ citationAnswers: { checked: 15, citing: 3 }, mostCitedCompetitor: undefined }))).toBe('3 of 15 recent answers cite you.')
  expect(contentTargetEvidence(target({ citationAnswers: undefined, mostCitedCompetitor: { domain: 'everlast.example', answers: 1 } }))).toBe('1 cites everlast.example.')
  // The page match does not read service pages, so it never says there is none.
  expect(contentTargetReasons(target()).join(' ')).toContain('look for a service page')
})

test('leads with a general query that some answers leave the site out of', () => {
  const won = target({ targetRef: 'won', citationAnswers: { checked: 15, citing: 15 } })
  const branded = target({ targetRef: 'branded', queryClass: 'branded' })
  const ceded = target({ targetRef: 'ceded', winnabilityClass: 'ceded' })
  expect(leadingTarget([won, branded, ceded, target()])?.targetRef).toBe('tgt_roof')
  expect(leadingTarget([won, branded, ceded])).toBeUndefined()
})

test('keeps the open list in place while a slower one loads', async () => {
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  world()
  const answer = globalThis.fetch as unknown as (request: Request) => Promise<Response>
  vi.stubGlobal('fetch', async (request: Request) => {
    if (request.url.includes('/content/targets')) await held
    return answer(request)
  })
  await mount()
  await screen.findByText('Improve FAQ section on 40 pages')
  expect(screen.getByRole('tab', { name: 'AI answers', selected: true })).toBeTruthy()
  expect(within(screen.getByRole('tabpanel')).getByText('Loading…')).toBeTruthy()
  release()
  expect(await screen.findByRole('button', { name: 'roof repair near me' })).toBeTruthy()
})

test('ranks readiness checks by the points they could add and drops the finished ones', () => {
  const fixes = readinessFixes(score([
    { id: 'a', name: 'A', points: 0.4, pages: 90 },
    { id: 'b', name: 'B', points: 0, pages: 0 },
    { id: 'faq-content', name: 'FAQ Content', points: 2.3, pages: 40 },
    { id: 'c', name: 'C', points: null, pages: 5 },
  ]))
  expect(fixes.map(fix => fix.factorId)).toEqual(['faq-content', 'a', 'c'])
  expect(fixes[0]).toMatchObject({ action: 'Answer real customer questions.', pages: 40, pagesAudited: 100 })
})
