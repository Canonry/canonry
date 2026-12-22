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
const market = (stableKey: string, label: string, domain: string) => ({
  stableKey, label, targetKeys: ['harbor'], competitors: [{ stableKey: domain, domain, label: domain, aliases: [] }],
})
const ADVANCED = measurementPlanResponseSchema.parse({ active: {
  revision: 7,
  checksum: 'a'.repeat(64),
  createdAt,
  plan: {
    schemaVersion: 2,
    identities: { projectBrand: { canonicalHost: 'stays.example', ownedHosts: ['stays.example'], names: ['Stays'] } },
    targets: [{ stableKey: 'harbor', label: 'Harbor House', aliases: ['Harbor House'], urlMatchers: [{ kind: 'prefix', host: 'stays.example', pathPrefix: '/harbor', pathCase: 'insensitive' }], mentionNotApplicable: false, discoveryIdentity: 'sitemap:harbor' }],
    groups: [market('coast', 'Coast', 'coast-rival.example'), market('lake', 'Lake', 'lake-rival.example')],
    querySnapshots: [{ queryId: 'q1', queryText: 'nearby stays', provenance: { source: 'manual', sourceId: null, capturedAt: createdAt } }],
    assignments: [{ targetKey: 'harbor', queryId: 'q1', queryClass: 'non-brand', executionNodeKey: 'node1' }],
    executionNodes: [{ stableKey: 'node1', queryId: 'q1', queryText: 'nearby stays', context: { providers: ['openai'], models: { openai: 'search-model' }, location: null }, expectedSnapshots: 1 }],
    usageEdges: [{ executionNodeKey: 'node1', targetKey: 'harbor', queryId: 'q1' }],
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

const failure = (message: string, code = 'INTERNAL_ERROR', status = 500) => jsonResponse({ error: { code, message } }, status)

/** Mounts the page over stored reads. `writes` is every write it sends; `failReads` makes the next results read fail. */
async function mount(plan: () => unknown, competitors: () => unknown, results: (runId: string | null) => Response | Promise<Response> = () => jsonResponse(NO_CHECKS), refuse: () => Response | null = () => null) {
  const writes: { path: string; body: unknown }[] = []
  const answer = (body: unknown) => body instanceof Response ? body : jsonResponse(body)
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
    if (path === '/projects/stays/analytics/competitors') return failing ? failure('temporary failure') : results(new URL(url, 'http://localhost').searchParams.get('runId'))
    if (path === '/projects/stays/notes') return jsonResponse({ notes: [] })
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'outside the fixture' } }, 404)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const root = createRootRoute({ validateSearch: (search: Record<string, unknown>) => search })
  const route = createRoute({ getParentRoute: () => root, path: '/projects/$projectName/competitors', component: () => <CompetitorsPage /> })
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
  let revision = 7
  const { writes } = await mount(() => ({ active: { ...ADVANCED.active, revision } }), () => [], undefined, () => {
    if (revision === 8) return null
    // Someone published the plan after this page read it.
    revision = 8
    return failure('The plan has a newer revision.', 'MEASUREMENT_PLAN_REVISION_CONFLICT', 409)
  })
  // Competitors kept only on markets still count as tracked, and all markets is read-only.
  expect(await screen.findByText('2 tracked competitors')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Add competitor' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Stop tracking' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: /All markets/ }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Lake' }))
  expect(await screen.findByText('lake-rival.example')).toBeTruthy()
  expect(screen.queryByText('coast-rival.example')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Stop tracking' })).toBeNull()

  const sheet = await addSite('https://www.new-rival.example/rooms', 'Save to draft')
  await sheet.findByText('This market changed after the page loaded. Save again to add the competitor.')
  fireEvent.change(sheet.getByRole('textbox', { name: 'Names' }), { target: { value: 'New Rival' } })
  fireEvent.click(sheet.getByRole('button', { name: 'Save to draft' }))
  const path = '/projects/stays/measurement-plan/draft/actions/pin-competitor'
  await waitFor(() => expect(writes).toEqual([
    { path, body: { expectedActiveRevision: 7, groupKey: 'lake', domain: 'new-rival.example' } },
    { path, body: { expectedActiveRevision: 8, groupKey: 'lake', domain: 'new-rival.example', label: 'New Rival' } },
  ]))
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

test('the numbers wait for the latest check, and a failed read is an error rather than Not measured', async () => {
  const results = competitorLandscapeResponseSchema.parse({
    ...NO_CHECKS, runCount: 1, runIds: ['r1'],
    project: { ...NO_CHECKS.project, mentionCount: 3, citationCount: 1, shareOfVoice: 75, answeredResults: 4 },
    // One answer listed no source. It still counts as an answer that did not cite the site.
    evidence: { ...NO_CHECKS.evidence, answeredResults: 4, sourceResults: 3, citationMeasuredResults: 4, mentionCredits: 4 },
  })
  let settle!: (response: Response) => void
  let latest = new Promise<Response>(resolve => { settle = resolve })
  await mount(() => ({ active: null }), () => [{ id: 'c1', domain: 'rival.example', aliases: [], autoAliases: [], createdAt }], runId => runId ? latest : jsonResponse(results))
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
  expect(screen.queryByRole('alert')).toBeNull()

  // The check's own answers did not load, so nobody can say where the competitor was named.
  fireEvent.click(screen.getByRole('button', { name: /^Expand rival/i }))
  expect((await screen.findByRole('alert')).textContent).toContain('Could not load the answers.')
  expect(screen.queryByText('Never named where you were missing')).toBeNull()
})
