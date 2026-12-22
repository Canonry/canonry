import { afterEach, expect, onTestFinished, test } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { competitorLandscapeResponseSchema, measurementPlanResponseSchema } from '@canonry/canonry-contracts'

import { AccountProvider } from '../src/contexts/account-context.js'
import { CompetitorsPage } from '../src/pages/CompetitorsPage.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(cleanup)

const createdAt = '2026-08-01T12:00:00.000Z'
const market = (stableKey: string, label: string, domain: string, target: string) => ({
  stableKey, label, targetKeys: [target], competitors: [{ stableKey: domain, domain, label: domain, aliases: [] }],
})
const house = (stableKey: string, label: string) => ({
  stableKey, label, aliases: [label], urlMatchers: [{ kind: 'prefix', host: 'stays.example', pathPrefix: `/${stableKey}`, pathCase: 'insensitive' }], mentionNotApplicable: false, discoveryIdentity: `sitemap:${stableKey}`,
})
const node = (stableKey: string, queryId: string, queryText: string) => ({
  stableKey, queryId, queryText, context: { providers: ['openai'], models: { openai: 'search-model' }, location: null }, expectedSnapshots: 1,
})
const provenance = { source: 'manual', sourceId: null, capturedAt: createdAt }
const ADVANCED = measurementPlanResponseSchema.parse({ active: {
  revision: 7,
  checksum: 'a'.repeat(64),
  createdAt,
  plan: {
    schemaVersion: 2,
    identities: { projectBrand: { canonicalHost: 'stays.example', ownedHosts: ['stays.example'], names: ['Stays'] } },
    targets: [house('harbor', 'Harbor House'), house('pier', 'Pier House')],
    groups: [market('coast', 'Coast', 'coast-rival.example', 'pier'), market('lake', 'Lake', 'lake-rival.example', 'harbor')],
    querySnapshots: [{ queryId: 'q1', queryText: 'nearby stays', provenance }, { queryId: 'q2', queryText: 'rooms by the sea', provenance }],
    assignments: [
      { targetKey: 'harbor', queryId: 'q1', queryClass: 'non-brand', executionNodeKey: 'node1' },
      { targetKey: 'pier', queryId: 'q2', queryClass: 'non-brand', executionNodeKey: 'node2' },
    ],
    executionNodes: [node('node1', 'q1', 'nearby stays'), node('node2', 'q2', 'rooms by the sea')],
    usageEdges: [{ executionNodeKey: 'node1', targetKey: 'harbor', queryId: 'q1' }, { executionNodeKey: 'node2', targetKey: 'pier', queryId: 'q2' }],
    compiledChecksum: 'b'.repeat(64),
  },
} })
const NO_CHECKS = competitorLandscapeResponseSchema.parse({
  window: '90d', scope: { kind: 'project' }, runCount: 0, runIds: [],
  project: { domain: 'stays.example', label: 'Stays', surfaceClass: 'own', pinned: false, mentionCount: 0, shareOfVoice: null, citationCount: 0, answeredResults: 0, firstSeenAt: null, lastSeenAt: null, sampleUrls: [] },
  pinned: [], observed: [], otherSources: [],
  evidence: { answeredResults: 0, sourceResults: 0, missingAnswerTextResults: 0, mentionCredits: 0, incompleteSourceResults: 0, excludedProbeResults: 0, excludedNonCompletedResults: 0 },
  filters: { scope: 'project', groupKey: null, provider: null, queryClass: 'non-brand', location: null, runId: null },
  marketState: null,
  truncated: false,
})
const cited = (domain: string, citationCount: number) => ({ ...NO_CHECKS.project, domain, label: domain, surfaceClass: 'other' as const, citationCount })

const failure = (message: string, code = 'INTERNAL_ERROR', status = 500) => jsonResponse({ error: { code, message } }, status)

/** Mounts the page over stored reads, with any others in `reads`. `writes` is every write it sends; `failReads` makes the next results read fail. */
async function mount(plan: () => unknown, competitors: () => unknown, results: (query: URLSearchParams) => Response | Promise<Response> = () => jsonResponse(NO_CHECKS), refuse: () => Response | null = () => null, reads: Record<string, unknown> = {}, firstCheckAt: string | null = null) {
  const writes: { path: string; body: unknown }[] = []
  const answer = (body: unknown) => body instanceof Response ? body.clone() : jsonResponse(body)
  let failing = false
  onTestFinished(mockFetch((url, init) => {
    const path = pathOf(url).split('?')[0]!.replace(/^\/api\/v1/, '')
    if (init?.method && init.method !== 'GET') {
      writes.push({ path, body: JSON.parse(String(init.body)) })
      return refuse() ?? jsonResponse(path.endsWith('/pin-competitor') ? { draftCreated: true } : [], 200)
    }
    if (path === '/projects/stays') return jsonResponse({ id: 'p1', name: 'stays', displayName: 'Stays', canonicalDomain: 'stays.example', providers: ['openai'], locations: [] })
    if (path === '/projects/stays/measurement-plan') return answer(plan())
    if (path === '/projects/stays/competitors') return answer(competitors())
    if (path === '/projects/stays/analytics/competitors') return failing ? failure('temporary failure') : results(new URL(url, 'http://localhost').searchParams)
    if (path === '/projects/stays/notes') return jsonResponse({ notes: [] })
    if (path in reads) return answer(reads[path])
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'outside the fixture' } }, 404)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const root = createRootRoute({ validateSearch: (search: Record<string, unknown>) => search })
  const route = createRoute({ getParentRoute: () => root, path: '/projects/$projectName/competitors', component: () => <CompetitorsPage firstCheckAt={firstCheckAt} /> })
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/projects/stays/competitors'] }) })
  await router.load()
  render(<AccountProvider account={{ name: 'Sam', role: 'admin' }}><QueryClientProvider client={client}><RouterProvider router={router as never} /></QueryClientProvider></AccountProvider>)
  return { writes, failReads: () => { failing = true; void client.invalidateQueries() } }
}

async function addSite(domain: string, save: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Add competitor' }))
  const sheet = within(await screen.findByRole('dialog', { name: 'Add competitor' }))
  fireEvent.change(sheet.getByRole('textbox', { name: 'Website' }), { target: { value: domain } })
  fireEvent.click(sheet.getByRole('button', { name: save }))
  return sheet
}

test('on an Advanced site a competitor is drafted for the picked market and never added to the list every market shares', async () => {
  let plan: () => unknown = () => ADVANCED
  const newer = failure('The plan has a newer revision.', 'MEASUREMENT_PLAN_REVISION_CONFLICT', 409)
  const { writes } = await mount(() => plan(), () => [], undefined, () => {
    // Someone published the plan after this page read it, and the first try to read it again fails.
    if (writes.length === 1) plan = () => failure('Database is busy')
    if (writes.length === 2) plan = () => ({ active: { ...ADVANCED.active, revision: 8 } })
    return writes.length < 3 ? newer.clone() : null
  })
  // Competitors kept only on markets still count as tracked, and all markets is read-only.
  expect(await screen.findByText('2 tracked competitors')).toBeTruthy()
  // Checks from before the plan was published are not its own, so the page only speaks for this setup.
  expect(screen.getByText(/No AI checks/).textContent).toContain('No AI checks with this setup in the last 90 days')
  expect(screen.queryByRole('button', { name: 'Add competitor' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Stop tracking' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /All markets/ }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Lake' }))
  expect(await screen.findByText('lake-rival.example')).toBeTruthy()
  expect(screen.queryByText('coast-rival.example')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Stop tracking' })).toBeNull()

  const sheet = await addSite('https://www.new-rival.example/rooms', 'Save to draft')
  await sheet.findByText('This market changed after the page loaded. Save again to add the competitor.')
  // What was typed is still there. The names join the ones already saved for the site.
  fireEvent.change(sheet.getByRole('textbox', { name: 'Names' }), { target: { value: 'New Rival\nNR Stays' } })
  await sheet.findByRole('button', { name: 'Save to draft' }).then(button => fireEvent.click(button))
  await sheet.findByText('This market changed after the page loaded. Save again to add the competitor.')
  await sheet.findByRole('button', { name: 'Save to draft' }).then(button => fireEvent.click(button))
  const path = '/projects/stays/measurement-plan/draft/actions/pin-competitor'
  const body = { groupKey: 'lake', domain: 'new-rival.example' }
  await waitFor(() => expect(writes).toEqual([
    { path, body: { ...body, expectedActiveRevision: 7 } },
    { path, body: { ...body, expectedActiveRevision: 7, addAliases: ['New Rival', 'NR Stays'] } },
    { path, body: { ...body, expectedActiveRevision: 8, addAliases: ['New Rival', 'NR Stays'] } },
  ]))
})

test('a picked market shows its own cited sites and queries, not every market\'s', async () => {
  const lake = {
    ...NO_CHECKS, scope: { kind: 'group', groupKey: 'lake' }, runCount: 1, runIds: ['r1'], latestCheck: { createdAt, runIds: ['r1'] },
    pinned: [{ ...cited('lake-rival.example', 1), pinned: true, mentionCount: 2 }], otherSources: [cited('lake-guide.example', 3)],
    evidence: { ...NO_CHECKS.evidence, answeredResults: 4, sourceResults: 3, citationMeasuredResults: 4, mentionCredits: 2 },
  }
  // Only a market's own read knows its competitors: the run's answers name those every market shares.
  const namedInstead = { domain: 'lake-rival.example', queries: [{ query: 'nearby stays', providers: ['openai', 'gemini'] }] }
  await mount(() => ADVANCED, () => [], (query) => {
    const opened = query.get('namedInstead')
    if (opened && (opened !== 'lake-rival.example' || query.get('groupKey') !== 'lake' || query.get('runId') !== 'r1')) return failure('not the row that was opened')
    return jsonResponse(query.get('groupKey') === 'lake' ? competitorLandscapeResponseSchema.parse({ ...lake, ...(opened ? { namedInstead } : {}) }) : NO_CHECKS)
  }, undefined, {
    '/projects/stays/analytics/sources': { answerTotal: 9, byProvider: {}, ranked: { answerTotal: 9, domainTotal: 1, truncatedDomainCount: 0, entries: [{ domain: 'coast-guide.example', count: 9 }] } },
  })
  fireEvent.click(await screen.findByRole('button', { name: /All markets/ }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Lake' }))

  fireEvent.click(await screen.findByRole('button', { name: /^Expand lake.rival/i }))
  expect((await screen.findByText('nearby stays')).closest('li')!.textContent).toBe('nearby staysOpenAI, Gemini')

  fireEvent.click(screen.getByRole('tab', { name: 'Cited sites 2' }))
  const rows = within(screen.getByRole('table', { name: 'Cited sites' })).getAllByRole('row').slice(1).map(row => row.textContent)
  expect(rows).toEqual([expect.stringMatching(/^lake-guide\.example.*75.*3 of 4/), expect.stringMatching(/^lake-rival\.example.*25.*1 of 4/)])
})

test('a site without an Advanced plan adds to its one list, and keeps it on screen when a refresh fails', async () => {
  let list = (): unknown => failure('Database is busy')
  const { writes, failReads } = await mount(() => ({ active: null }), () => list())
  // A list that could not be read is not a site that tracks nobody.
  const unread = await screen.findByRole('alert')
  expect(unread.textContent).toContain('Could not load the tracked competitors.')
  expect(screen.queryByText('No competitors are tracked')).toBeNull()
  list = () => [{ id: 'c1', domain: 'rival.example', aliases: [], autoAliases: [], createdAt }]
  fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('button', { name: 'Stop tracking' })).toBeTruthy()
  await addSite('new-rival.example', 'Track')
  await waitFor(() => expect(writes).toEqual([{ path: '/projects/stays/competitors', body: { competitors: ['new-rival.example'] } }]))

  failReads()
  expect((await screen.findByRole('alert')).textContent).toContain('These are the last ones read.')
  expect(screen.getByText('rival.example')).toBeTruthy()
})

test('the numbers wait for the latest check in every location, and a failed read is an error rather than Not measured', async () => {
  const project = { ...NO_CHECKS.project, mentionCount: 3, citationCount: 1, shareOfVoice: 75, answeredResults: 4 }
  const results = competitorLandscapeResponseSchema.parse({
    ...NO_CHECKS, runCount: 2, runIds: ['south', 'north'], latestCheck: { createdAt, runIds: ['south', 'north'] }, project,
    // One answer listed no source. It still counts as an answer that did not cite the site.
    evidence: { ...NO_CHECKS.evidence, answeredResults: 4, sourceResults: 3, citationMeasuredResults: 4, mentionCredits: 4 },
    // The setup changed at the first of the day's two checks, so the day has no change from July.
    trend: { truncated: false, points: [['july', '2026-07-04T12:00:00.000Z', false], ['early', '2026-08-01T04:00:00.000Z', false], ['south', createdAt, true]].map(([runId, at, comparableToPrevious]) => ({
      runId, runIds: runId === 'south' ? ['south', 'north'] : undefined, createdAt: at, comparableToPrevious,
      mentionCredits: 4, answeredResults: 4, sourceResults: 3, citationMeasuredResults: 4, brands: [project].map(({ domain, mentionCount, citationCount, shareOfVoice }) => ({ domain, mentionCount, citationCount, shareOfVoice })),
    })) },
  })
  const list = (answerTotal: number) => ({ answerTotal, domainTotal: 1, truncatedDomainCount: 0, entries: [{ domain: 'guide.example', count: 2 }] })
  const tracked = () => [{ id: 'c1', domain: 'rival.example', aliases: [], autoAliases: [], createdAt }]
  let settle!: (response: Response) => void
  let latest = new Promise<Response>(resolve => { settle = resolve })
  let answersFail = true
  await mount(() => ({ active: null }), tracked, (query) => {
    if (query.get('queryClass') !== 'non-brand') return failure('one query type at a time')
    if (!query.has('runId')) return jsonResponse(results)
    if (query.get('runId') !== 'south,north') return failure('one location is not the whole check')
    if (query.has('namedInstead')) return answersFail ? failure('Database is busy') : jsonResponse({ ...results, namedInstead: { domain: 'rival.example', queries: [] } })
    return latest.then(response => response.clone())
  }, undefined, { '/projects/stays/analytics/sources': { answerTotal: 4, ranked: list(4), byProvider: { openai: list(2) } } })
  expect(await screen.findByText('Loading competitors')).toBeTruthy()
  expect(screen.queryByText('Not measured')).toBeNull()

  settle(jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'temporary failure' } }, 500))
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Could not load competitor results.')
  expect(screen.queryByText('Not measured')).toBeNull()

  latest = Promise.resolve(jsonResponse(results))
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('3 of 4 answers')).toBeTruthy()
  expect(screen.getByText('1 of 4 answers')).toBeTruthy()
  expect(screen.getByText('The last two checks differ, so no change is shown')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()

  // The check's own answers did not load, so nobody can say where the competitor was named.
  fireEvent.click(screen.getByRole('button', { name: /^Expand rival/i }))
  const unread = await screen.findByRole('alert')
  expect(unread.textContent).toContain('Could not load the answers.')
  expect(screen.queryByText('Never named where you were missing')).toBeNull()
  answersFail = false
  fireEvent.click(within(unread).getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('Never named where you were missing')).toBeTruthy()

  // A site's share is of the answers in view: every engine's, then the picked engine's.
  fireEvent.click(screen.getByRole('tab', { name: 'Cited sites 1' }))
  expect(await screen.findByText('2 of 4')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /All engines/ }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'OpenAI' }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Cited sites 1' }))
  expect(await screen.findByText('2 of 2')).toBeTruthy()

  // One point on the chart. It is the first check only when none came before it, earlier that day or a year ago.
  for (const [firstCheckAt, checks, change, chart] of [
    [createdAt, 1, 'First check', 'The trend starts with the next check'],
    ['2026-08-01T04:00:00.000Z', 2, 'One check in this period', 'One check in this period'],
    ['2025-08-01T04:00:00.000Z', 1, 'One check in this period', 'One check in this period'],
  ] as const) {
    cleanup()
    const trend = { truncated: false, points: results.trend!.points.slice(-checks) }
    await mount(() => ({ active: null }), tracked, () => jsonResponse({ ...results, trend }), undefined, {}, firstCheckAt)
    expect((await screen.findAllByText(/^(First check|One check in this period|The trend starts with the next check)$/)).map(line => line.textContent)).toEqual([change, chart])
  }

  // Three checks that named nobody. The last asked chosen queries only, which the sources read refuses.
  cleanup()
  const silent = competitorLandscapeResponseSchema.parse({
    ...NO_CHECKS, reason: 'no-mentions', runCount: 3, runIds: ['c', 'b', 'a'], latestCheck: { createdAt, runIds: ['c'] }, otherSources: [cited('guide.example', 3)],
    evidence: { ...NO_CHECKS.evidence, answeredResults: 4, sourceResults: 4, citationMeasuredResults: 4 },
  })
  await mount(() => ({ active: null }), tracked, () => jsonResponse(silent), undefined, {
    '/projects/stays/analytics/sources': failure('Run "c" asked chosen queries only.', 'VALIDATION_ERROR', 400),
  })
  expect(await screen.findAllByText('No brand was named in this period')).toHaveLength(2)
  expect(screen.queryByText(/^(First check|The trend starts with the next check)$/)).toBeNull()
  fireEvent.click(await screen.findByRole('tab', { name: 'Cited sites 1' }))
  expect(await screen.findByText('3 of 4')).toBeTruthy()
})
