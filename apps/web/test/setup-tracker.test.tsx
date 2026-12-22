import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { useState, type MouseEventHandler, type ReactNode } from 'react'
import { RunKinds, WILDCARD_SCOPE, onboardingTelemetryEventSchema, projectSetupDtoSchema, type ProjectSetupDto } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameSchedulesQueryKey, getApiV1ProjectsByNameSetupQueryKey, getApiV1RunsQueryKey } from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../src/api.js'
import { AccountProvider, type ApiKeyAccess, type SignedInAccount } from '../src/contexts/account-context.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { getToasts } from '../src/lib/toast-store.js'
import { markOnboardingRunLaunched } from '../src/lib/onboarding-telemetry.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { ProjectSetupTracker } from '../src/pages/ProjectSetupTracker.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

const navigate = vi.hoisted(() => vi.fn())

const dashboardHost = vi.hoisted(() => ({ remote: false }))
vi.mock('../src/api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.js')>()
  return { ...actual, isLoopbackHostname: (hostname: string) => !dashboardHost.remote && actual.isLoopbackHostname(hostname) }
})

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    useNavigate: () => navigate,
    Link: ({ children, to, search, hash, className, onClick }: {
      children: ReactNode
      to: string
      search?: { siteHealthRunId?: string; scheduleKind?: string }
      hash?: string
      className?: string
      onClick?: MouseEventHandler<HTMLAnchorElement>
    }) => {
      const params = new URLSearchParams()
      if (search?.siteHealthRunId) params.set('siteHealthRunId', search.siteHealthRunId)
      if (search?.scheduleKind) params.set('scheduleKind', search.scheduleKind)
      const query = params.size > 0 ? `?${params.toString()}` : ''
      const fragment = hash ? `#${hash}` : ''
      // The real Link navigates through the router; an anchor click here would only be a jsdom navigation error.
      const handleClick: MouseEventHandler<HTMLAnchorElement> = (event) => {
        event.preventDefault()
        onClick?.(event)
      }
      return <a href={`${to}${query}${fragment}`} className={className} onClick={handleClick}>{children}</a>
    },
  }
})

// The panel's own steps run against the real panel in
// setup-ai-visibility-onboarding.test.tsx. Here it only hands the row back the
// way the panel does: Back closes it, and a launch reports the queued run.
vi.mock('../src/components/setup/AiVisibilitySetupPanel.js', () => ({
  AiVisibilitySetupPanel: ({ initialStep, replaceModels, hasBaseline, onClose, onLaunched }: { initialStep: string; replaceModels?: boolean; hasBaseline?: boolean; onClose: () => void; onLaunched: (runId: string) => void }) => (
    <div data-testid="setup-panel" data-initial-step={initialStep} data-replace-models={String(Boolean(replaceModels))} data-has-baseline={String(Boolean(hasBaseline))}>
      <h3>Panel step</h3>
      <button type="button" onClick={() => onClose()}>Back</button>
      <button type="button" onClick={() => onLaunched('panel-run')}>Run first check</button>
    </div>
  ),
}))

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  navigate.mockReset()
  window.sessionStorage.clear()
  dashboardHost.remote = false
})

const PROJECT = 'canonry-ai'

type SetupOverrides = {
  complete?: boolean
  firstResultAt?: string | null
  agentReadiness?: Partial<ProjectSetupDto['tracks']['agentReadiness']>
  aiVisibility?: Partial<ProjectSetupDto['tracks']['aiVisibility']>
}

/**
 * When the first result arrived: the earliest finishedAt among the tracks, as
 * the server computes it, unless the test states it outright.
 */
function derivedFirstResultAt(overrides: SetupOverrides): string | null {
  if (overrides.firstResultAt !== undefined) return overrides.firstResultAt
  const tracks = [overrides.agentReadiness, overrides.aiVisibility]
  const finished = tracks
    .filter(track => track?.state === 'completed' || track?.state === 'partial')
    .map(track => track?.finishedAt)
    .filter((value): value is string => typeof value === 'string')
    .sort((a, b) => Date.parse(a) - Date.parse(b))
  return finished[0] ?? null
}

/** A setup read as the server returns it, validated by the contract so the fixture cannot drift from it. */
function setupRead(overrides: SetupOverrides = {}): ProjectSetupDto {
  return projectSetupDtoSchema.parse({
    project: { name: PROJECT, displayName: 'Canonry', canonicalDomain: 'https://www.Canonry.ai/' },
    complete: overrides.complete ?? false,
    firstResultAt: derivedFirstResultAt(overrides),
    nextAction: 'run_agent_readiness',
    tracks: {
      agentReadiness: { state: 'not_started', runId: null, startedAt: null, finishedAt: null, progress: null, result: null, error: null, ...overrides.agentReadiness },
      aiVisibility: {
        state: 'not_started', runId: null, startedAt: null, finishedAt: null, baselineRunId: null, blockedBy: 'no_engine', engines: [],
        queries: { total: 0, nonBrand: 0, branded: 0, unclassified: 0 },
        progress: null, providerFailures: null, result: null, error: null, failedEngines: null,
        // A check is its one run unless a test names a sweep's runs.
        runIds: overrides.aiVisibility?.runId ? [overrides.aiVisibility.runId] : [],
        ...overrides.aiVisibility,
      },
    },
  })
}

function renderTracker(options: {
  setup: ProjectSetupDto | (() => Response)
  firstRun?: boolean
  /** The row a link named, as `?track=` carries it. */
  track?: 'agent-readiness' | 'ai-visibility'
  account?: SignedInAccount | null
  apiKey?: ApiKeyAccess | null
  /** What the project's own read says beyond its name and domain. */
  project?: { providerModels?: Record<string, string>; siteAuditMaxPages?: number | null }
  queryClient?: QueryClient
  onRequest?: (path: string, init?: RequestInit) => Response | undefined
}) {
  const requests: Array<{ path: string; method?: string; body?: RequestInit['body'] }> = []
  const restore = mockFetch(async (url, init) => {
    const path = pathOf(url)
    requests.push({ path, method: init?.method, body: init?.body })
    const handled = options.onRequest?.(path, init)
    if (handled) return handled
    if (path === `/api/v1/projects/${PROJECT}/setup`) {
      return typeof options.setup === 'function' ? options.setup() : jsonResponse(options.setup)
    }
    if (path === `/api/v1/projects/${PROJECT}`) {
      return jsonResponse({ id: 'project-1', name: PROJECT, displayName: 'Canonry', canonicalDomain: 'canonry.ai', country: 'US', language: 'en', providerModels: {}, siteAuditMaxPages: null, ...options.project })
    }
    return jsonResponse({})
  })
  onTestFinished(restore)
  const queryClient = options.queryClient ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })
  /** The page at its address: a row it opens becomes the row the address names, as with the real router. */
  function Page() {
    const [track, setTrack] = useState(options.track)
    navigate.mockImplementation(({ search }: { search: (prev: Pick<typeof options, 'track'>) => Pick<typeof options, 'track'> }) => { setTrack(search({ track }).track) })
    return <ProjectSetupTracker projectName={PROJECT} firstRun={options.firstRun ?? true} track={track} />
  }
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={options.account ?? null} apiKey={options.apiKey}>
        <DashboardProvider value={createDashboardFixture()}>
          <Page />
        </DashboardProvider>
      </AccountProvider>
    </QueryClientProvider>,
  )
  return { requests, queryClient }
}

function rowOf(heading: HTMLElement, name: string): HTMLElement {
  const item = heading.closest('li')
  if (!item) throw new Error(`no tracker row for ${name}`)
  return item
}

function row(name: string): HTMLElement {
  return rowOf(screen.getByRole('heading', { level: 2, name }), name)
}

/** A row once the setup read has loaded; until then the page is a skeleton. */
async function findRow(name: string): Promise<HTMLElement> {
  return rowOf(await screen.findByRole('heading', { level: 2, name }), name)
}

/** The scan start needs the project's id, which a separate read supplies. */
async function findScanStart(): Promise<HTMLButtonElement> {
  const button = await within(await findRow('Agent Readiness')).findByRole('button', { name: 'Run audit scan' }) as HTMLButtonElement
  await waitFor(() => expect(button.disabled).toBe(false))
  return button
}

/** The tracker's two state announcements (audit scan, then AI Visibility check), outside the rows. */
function statusLines(): string[] {
  return screen.getAllByRole('status').filter(region => !region.closest('li')).map(region => region.textContent ?? '')
}

/** The view's filled (primary) buttons and links: setup allows exactly one. */
function primaryActions(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('button, a')].filter(element => element.classList.contains('bg-accent'))
}

test('a partial scan shows its recorded warning and opens that same scan', async () => {
  const warning = 'The site returned HTTP 429. Retry after the rate limit clears.'
  renderTracker({ setup: setupRead({ agentReadiness: {
    state: 'partial', runId: 'limited-scan', termination: 'max-pages', result: { score: null, pagesScored: 0 }, error: warning,
  } }) })
  const scan = within(await findRow('Agent Readiness'))
  expect(scan.getByText(/returned HTTP 429.*stopped at the page limit/)).toBeTruthy()
  expect(statusLines()[0]).toContain(warning)
  expect(scan.getByText(/Score unavailable.*0 pages scored/)).toBeTruthy()
  expect(scan.getByRole('link', { name: 'Open Agent Readiness' }).getAttribute('href')).toContain('?siteHealthRunId=limited-scan')
})

test('a partial scan with a score gives the recorded depth limit in plain words', async () => {
  renderTracker({ setup: setupRead({ agentReadiness: {
    state: 'partial', runId: 'shallow', result: { score: 62, pagesScored: 4 }, termination: 'max-depth',
  } }) })
  const scan = within(await findRow('Agent Readiness'))
  expect(scan.getByText(/stopped at the depth limit/)).toBeTruthy()
  expect(scan.getByText('62')).toBeTruthy()
})

test('a new project leads with the free audit scan and keeps AI Visibility beside it, with no optional or skipped steps', async () => {
  renderTracker({ setup: setupRead() })

  expect(await screen.findByRole('heading', { level: 1, name: 'Set up Canonry' })).toBeTruthy()
  // The stored domain is raw; the page shows the normalized host.
  expect(screen.getByText('Canonry · canonry.ai')).toBeTruthy()
  expect(within(row('Website')).getByText('canonry.ai · United States · English')).toBeTruthy()

  const scan = row('Agent Readiness')
  expect(within(scan).getByText('Not started')).toBeTruthy()
  const ai = row('AI Visibility')
  expect(within(ai).getByText('Whether AI answers mention Canonry and cite canonry.ai. Needs an AI engine.')).toBeTruthy()

  expect(primaryActions().map(action => action.textContent)).toEqual(['Run audit scan'])
  expect(within(ai).getByRole('button', { name: 'Connect an AI engine' }).classList.contains('bg-accent')).toBe(false)
  expect(screen.queryByText(/optional|skipped|skip/i)).toBeNull()
})

test('an existing project reads Project setup, not the first setup', async () => {
  renderTracker({ setup: setupRead(), firstRun: false })
  expect(await screen.findByRole('heading', { level: 1, name: 'Project setup' })).toBeTruthy()
})

test('while the AI Visibility check runs it shows the server progress and engine failures, and the scan is the one primary action', async () => {
  renderTracker({
    setup: setupRead({
      aiVisibility: {
        state: 'running', runId: 'run-ai', startedAt: '2026-11-10T04:02:00.000Z', blockedBy: null,
        engines: ['gemini', 'openai', 'claude'], queries: { total: 5, nonBrand: 4, branded: 1, unclassified: 0 },
        progress: { answersSaved: 6, answersPlanned: 15 },
        providerFailures: { gemini: { message: 'Quota exceeded for this API key.', failedQueries: 2, stopped: false } },
      },
    }),
  })

  const ai = await findRow('AI Visibility')
  const bar = within(ai).getByRole('progressbar', { name: 'AI Visibility check progress' })
  expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['6', '15'])
  expect(within(ai).getByText('6 of 15 answers saved')).toBeTruthy()
  expect(within(ai).getByText('Gemini: 2 queries failed.')).toBeTruthy()
  expect(within(ai).getByText('You can leave this page. The check keeps running.', { exact: false })).toBeTruthy()
  expect(within(ai).getByText('4 non-brand · 1 branded')).toBeTruthy()
  // The check never offers a box for the other track: the scan's own row does.
  expect(screen.queryByText('Check Agent Readiness')).toBeNull()
  expect(primaryActions().map(action => action.textContent)).toEqual(['Run audit scan'])
})

test.each([
  // A site smaller than the cap: the bar measures the pages found, so it can fill.
  { pagesFound: 75, count: '10 of 75', max: '75' },
  // A site at or past the cap: the scan stops at the cap.
  { pagesFound: 240, count: '10 of up to 100', max: '100' },
])('a running audit scan with $pagesFound pages found counts its checked pages as "$count"', async ({ pagesFound, count, max }) => {
  renderTracker({
    setup: setupRead({
      agentReadiness: {
        state: 'running', runId: 'run-scan', startedAt: '2026-11-10T04:02:00.000Z',
        progress: { phase: 'checking', pagesFound, pagesChecked: 10, pageLimit: 100, linksFound: 414, pagesFailed: 0 },
      },
    }),
  })

  const scan = await findRow('Agent Readiness')
  const bar = within(scan).getByRole('progressbar', { name: 'Agent Readiness audit scan progress' })
  expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['10', max])
  expect(within(scan).getByText('Checking pages')).toBeTruthy()
  expect(within(scan).getByText(count)).toBeTruthy()
  const details = within(scan).getByText('Scan details').closest('details')!
  expect(within(details).getByText('Links found').nextElementSibling?.textContent).toBe('414')
  // With the scan running, the next start is AI Visibility's.
  expect(primaryActions().map(action => action.textContent)).toEqual(['Connect an AI engine'])
})

test('before the first answer the check bar pulses instead of filling', async () => {
  renderTracker({
    setup: setupRead({ aiVisibility: { state: 'queued', runId: 'run-ai', blockedBy: null, progress: { answersSaved: 0, answersPlanned: null } } }),
  })
  const bar = within(await findRow('AI Visibility')).getByRole('progressbar', { name: 'AI Visibility check progress' })
  expect(bar.getAttribute('aria-valuenow')).toBeNull()
  expect(within(row('AI Visibility')).getByText('Waiting to start')).toBeTruthy()
})

test('with both results, setup reads complete, the exit is primary, and the first result keeps its query classes apart', async () => {
  renderTracker({
    setup: setupRead({
      complete: true,
      agentReadiness: { state: 'completed', runId: 'run-scan', finishedAt: '2026-11-10T04:03:00.000Z', result: { score: 83.6, pagesScored: 75 } },
      aiVisibility: {
        state: 'completed', runId: 'run-ai', finishedAt: '2026-11-10T04:04:00.000Z', baselineRunId: 'run-ai', blockedBy: null,
        engines: ['gemini'], queries: { total: 5, nonBrand: 4, branded: 1, unclassified: 0 },
        result: {
          answers: 5, engines: 1,
          queryCounts: { totalQueries: 5, citedQueries: 1, mentionedQueries: 2 },
          queryCountsByClass: {
            nonBrand: { totalQueries: 4, citedQueries: 0, mentionedQueries: 1 },
            branded: { totalQueries: 1, citedQueries: 1, mentionedQueries: 1 },
            unclassifiedQueries: 0,
          },
        },
      },
    }),
  })

  expect(await screen.findByText('Setup complete · Canonry · canonry.ai')).toBeTruthy()
  expect(primaryActions().map(action => action.textContent)).toEqual(['Open project'])
  // The score carries the same figure weight as the check results (83.6 rounds to 84).
  const score = within(row('Agent Readiness')).getByText('84')
  expect(score.classList.contains('text-heading-20')).toBe(true)
  expect(score.nextElementSibling?.textContent).toBe('of 100 · 75 pages scored')

  const ai = row('AI Visibility')
  expect(within(ai).getByText(/^Baseline · 5 answers from 1 engine/)).toBeTruthy()
  const table = within(ai).getByRole('table', { name: 'First AI Visibility check by query class' })
  const cells = (label: string) => [...within(table).getByRole('rowheader', { name: label }).closest('tr')!.querySelectorAll('td')].map(cell => cell.textContent)
  expect(cells('Non-brand')).toEqual(['1 of 4 queries', '0 of 4 queries'])
  expect(cells('Branded')).toEqual(['1 of 1 query', '1 of 1 query'])
  expect(screen.getByRole('heading', { name: 'What else this project can do' })).toBeTruthy()
  // This server does not say what repeats, so the page offers nothing it cannot confirm.
  expect(screen.queryByRole('button', { name: /every week/ })).toBeNull()
  // What a screen reader hears when each track finishes: the score, and the answers and engines.
  expect(statusLines()).toEqual(['Agent Readiness audit scan complete. Score 84 of 100.', 'AI Visibility check complete. 5 answers from 1 engine.'])
})

/** A weekly repeat as the server reports it once saved. */
const WEEKLY = {
  enabled: true, preset: null, cronExpr: '', recurrence: { everyDays: 7, startDate: '2026-12-28', time: '15:40' },
  timezone: 'America/New_York', nextRunAt: '2026-12-28T20:40:00.000Z',
}
const PAUSED_DAILY = { enabled: false, preset: 'daily', cronExpr: '0 6 * * *', recurrence: null, timezone: 'UTC', nextRunAt: null }

test('one click beside a result repeats it weekly: its size first, saved once, and never over a schedule made elsewhere', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-21T20:40:30.000Z') })
  const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions
  let timeZone = 'America/New_York'
  const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    .mockImplementation(function (this: Intl.DateTimeFormat) { return { ...resolvedOptions.call(this), timeZone } })
  onTestFinished(() => { zone.mockRestore(); vi.useRealTimers() })
  type Schedule = ProjectSetupDto['tracks']['aiVisibility']['schedule']
  const finished = (scan: Schedule, check: Schedule) => setupRead({
    complete: true,
    agentReadiness: { state: 'completed', runId: 'run-scan', finishedAt: '2026-12-21T20:00:00.000Z', result: { score: 70, pagesScored: 12 }, schedule: scan },
    aiVisibility: {
      state: 'completed', runId: 'run-ai', finishedAt: '2026-12-21T20:10:00.000Z', baselineRunId: 'run-ai', blockedBy: null,
      engines: ['gemini', 'local'], queries: { total: 5, nonBrand: 4, branded: 1, unclassified: 0 },
      result: { answers: 10, engines: 2, queryCounts: null, queryCountsByClass: null }, schedule: check,
    },
  })
  let setup = finished(null, null)
  let reply = (): Response => { throw new Error('nothing repeats until someone asks for it') }
  const saves: unknown[] = []
  const { requests, queryClient } = renderTracker({
    setup: () => jsonResponse(setup),
    onRequest: (path, init) => {
      if (path !== `/api/v1/projects/${PROJECT}/schedule`) return undefined
      saves.push(JSON.parse(String(init?.body)))
      return reply()
    },
  })
  const counted = () => telemetry(requests).filter(event => event.event === 'onboarding.step_completed')

  const scan = within(await findRow('Agent Readiness'))
  const check = within(row('AI Visibility'))
  expect(await scan.findByText('Scans the full site (up to 50,000 pages) each week. No AI engine needed.')).toBeTruthy()
  // One engine is a Local model server; the other still spends the provider account.
  expect(check.getByText('Asks 2 engines your 5 queries each week, using your provider account.')).toBeTruthy()
  expect(primaryActions().map(action => action.textContent)).toEqual(['Open project'])
  expect(screen.getByRole('link', { name: 'Set up Scheduled checks' })).toBeTruthy()

  // Another tab scheduled the scan first: the row shows that schedule and keeps it as it is.
  const listed = getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path: { name: PROJECT } })
  queryClient.setQueryData(listed, [])
  const weekly = { recurrence: WEEKLY.recurrence, timezone: 'America/New_York', enabled: true, providers: [], expectedUpdatedAt: null }
  reply = () => {
    setup = finished(PAUSED_DAILY, null)
    return jsonResponse({ error: { code: 'SCHEDULE_VERSION_CONFLICT', message: 'Schedule changed since it was read.' } }, 409)
  }
  fireEvent.click(scan.getByRole('button', { name: 'Scan every week' }))
  expect(await scan.findByText('Paused · Every day at 6:00 AM · UTC')).toBeTruthy()
  expect(scan.queryByRole('button', { name: 'Scan every week' })).toBeNull()
  expect(scan.queryByRole('alert')).toBeNull()
  expect(queryClient.getQueryState(listed)?.isInvalidated).toBe(true)
  // Focus was never on the button, so it stays where the reader put it.
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  expect(scan.getByRole('link', { name: /^Change ?scan schedule$/ }).getAttribute('href')).toBe('/projects/$projectName/settings?scheduleKind=site-audit#scheduled-runs')
  // The weekly scan checks links, as the first scan here did.
  expect(saves).toEqual([{ ...weekly, kind: 'site-audit', siteAudit: { checkDeadLinks: true } }])

  reply = () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'The database is locked.' } }, 500)
  timeZone = 'Etc/Unknown'
  const button = check.getByRole('button', { name: 'Check every week' })
  fireEvent.click(button)
  expect((await check.findByRole('alert')).textContent).toBe('The weekly check could not be turned on. The database is locked.')
  expect(counted()).toEqual([])
  // This computer names no zone a calendar knows, so the week is counted in UTC.
  expect(saves[1]).toEqual({ ...weekly, kind: 'answer-visibility', timezone: 'UTC', recurrence: { everyDays: 7, startDate: '2026-12-28', time: '20:40' } })
  timeZone = 'America/New_York'

  reply = () => {
    setup = finished({ ...PAUSED_DAILY, enabled: true, nextRunAt: '2026-12-22T06:00:00.000Z' }, WEEKLY)
    return jsonResponse({ ...WEEKLY, id: 'schedule-1', projectId: 'project-1', kind: 'answer-visibility', providers: [], createdAt: WEEKLY.nextRunAt, updatedAt: WEEKLY.nextRunAt }, 201)
  }
  button.focus()
  fireEvent.click(button)
  fireEvent.click(button)
  const repeats = await check.findByText('Repeats · Every Monday at 3:40 PM · New York')
  expect(check.getByText('Next check: Mon, Dec 28, 2026, 3:40 PM EST. If Canonry is stopped, the check waits for it.')).toBeTruthy()
  // Someone turned the scan's own schedule on meanwhile. Canonry starts a missed run when it is back, however the repeat is written.
  expect(scan.getByText('Next scan: Tue, Dec 22, 2026, 6:00 AM UTC. If Canonry is stopped, the scan waits for it.')).toBeTruthy()
  expect(check.queryByRole('alert')).toBeNull()
  // One save for two presses.
  expect(saves.slice(2)).toEqual([{ ...weekly, kind: 'answer-visibility' }])
  // The pressed button is gone, so focus goes to what took its place.
  expect(document.activeElement?.contains(repeats)).toBe(true)
  expect(check.getByRole('link', { name: /^Change ?check schedule$/ }).getAttribute('href')).toBe('/projects/$projectName/settings?scheduleKind=answer-visibility#scheduled-runs')
  expect(screen.getByRole('link', { name: 'Change Scheduled checks' })).toBeTruthy()
  await waitFor(() => expect(counted()).toMatchObject([{ step: 'finish', nextAction: 'set_schedule' }]))
})

test('Change opens a job that repeats and this account may edit, else the row sets one up', async () => {
  const SCANS = '/projects/$projectName/settings?scheduleKind=site-audit#scheduled-runs'
  const CHECKS = '/projects/$projectName/settings#scheduled-runs'
  const writer = { apiKey: { id: 'key-1', scopes: [WILDCARD_SCOPE], projectId: 'project-1', readOnly: false } }
  for (const { scans, checks, checked = true, managed = [], access = {}, row: expected } of [
    { scans: true, checks: false, row: ['Change', SCANS] },
    { scans: false, checks: true, row: ['Change', CHECKS] },
    { scans: true, checks: true, row: ['Change', CHECKS] },
    // Only the scan has a result, and only the check repeats.
    { scans: false, checks: true, checked: false, row: ['Change', CHECKS] },
    // A job on the deployment's own timing is not this account's to change.
    { scans: true, checks: true, managed: ['answer-visibility'], row: ['Change', SCANS] },
    { scans: false, checks: true, managed: ['answer-visibility'], row: ['Set up', SCANS] },
    { scans: true, checks: false, managed: ['site-audit'], access: writer, row: ['Set up', CHECKS] },
  ]) {
    window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: managed } }
    renderTracker({ ...access, setup: setupRead({
      agentReadiness: { state: 'completed', runId: 'run-scan', finishedAt: '2026-12-21T20:00:00.000Z', result: { score: 70, pagesScored: 12 }, schedule: scans ? WEEKLY : null },
      aiVisibility: {
        blockedBy: null, schedule: checks ? WEEKLY : null,
        ...(checked ? { state: 'completed', runId: 'run-ai', finishedAt: '2026-12-21T20:10:00.000Z', baselineRunId: 'run-ai', result: { answers: 1, engines: 1, queryCounts: null, queryCountsByClass: null } } : {}),
      },
    }) })
    await findRow('AI Visibility')
    const link = screen.getByRole('link', { name: /Scheduled checks$/ })
    expect([link.textContent?.replace('Scheduled checks', '').trim(), link.getAttribute('href')], JSON.stringify({ scans, checks, checked, managed })).toEqual(expected)
    cleanup()
  }
})

test.each(['failed', 'cancelled', 'not_started'] as const)('what repeats a track stays in view when its latest run is %s, which itself offers nothing to repeat', async (state) => {
  const latest = (schedules: { scan: typeof WEEKLY | null; check: typeof PAUSED_DAILY | null }) => setupRead({
    agentReadiness: { state, runId: state === 'not_started' ? null : 'run-scan', schedule: schedules.scan },
    aiVisibility: { state, runId: state === 'not_started' ? null : 'run-ai', blockedBy: null, engines: ['gemini'], error: state === 'failed' ? 'Gemini went away' : null, schedule: schedules.check },
  })
  renderTracker({ setup: latest({ scan: WEEKLY, check: PAUSED_DAILY }) })
  expect(within(await findRow('Agent Readiness')).getByText('Repeats · Every Monday at 3:40 PM · New York')).toBeTruthy()
  expect(within(row('AI Visibility')).getByText('Paused · Every day at 6:00 AM · UTC')).toBeTruthy()
  // Beside why it failed, not in its place.
  expect(within(row('AI Visibility')).queryByText('Gemini went away') !== null).toBe(state === 'failed')
  cleanup()
  renderTracker({ setup: latest({ scan: null, check: null }) })
  await findRow('Agent Readiness')
  expect(screen.queryByRole('button', { name: /every week/ })).toBeNull()
})

test('a finished setup is read again when its tab regains focus, though the app leaves other reads alone', async () => {
  const queryClient = createQueryClient()
  onTestFinished(() => { focusManager.setFocused(undefined); queryClient.clear() })
  const { requests } = renderTracker({ queryClient, setup: setupRead({ complete: true, agentReadiness: UNSCORED_SCAN, aiVisibility: { state: 'completed', runId: 'run-ai', baselineRunId: 'run-ai', blockedBy: null } }) })
  await findRow('AI Visibility')
  const reads = () => requests.filter(request => request.path === `/api/v1/projects/${PROJECT}/setup`).length
  expect(reads()).toBe(1)
  act(() => { focusManager.setFocused(false); focusManager.setFocused(true) })
  await waitFor(() => expect(reads()).toBe(2))
})

const INSPECT_AUDIT = `cnry agent-readiness issues ${PROJECT} --format json`
const RUN_AUDIT = `cnry agent-readiness run ${PROJECT} --max-pages 100 --wait`
const DIAGNOSE_AUDIT = `cnry project setup ${PROJECT} --format json`
const SUGGEST_QUERIES = `Use cnry to suggest queries for ${PROJECT}, then run an AI Visibility check once I approve, or say what blocks it.`
/** A finished scan that scored no page, as when the homepage redirects to another host. */
const UNSCORED_SCAN = { state: 'completed' as const, runId: 'run-scan', finishedAt: '2026-11-10T04:03:00.000Z', result: { score: null, pagesScored: 0 } }

test('before any track has a result, the next steps stay hidden', async () => {
  renderTracker({ setup: setupRead() })

  await findRow('AI Visibility')
  expect(screen.queryByRole('heading', { name: 'What else this project can do' })).toBeNull()

  // A failed track with a finishedAt timestamp still has no result.
  cleanup()
  renderTracker({
    setup: setupRead({
      agentReadiness: { state: 'failed', runId: 'run-fail', finishedAt: '2026-11-10T04:03:00.000Z', error: 'Timed out' },
    }),
  })
  await findRow('AI Visibility')
  expect(screen.queryByRole('heading', { name: 'What else this project can do' })).toBeNull()
})

test.each([
  {
    name: 'only Agent Readiness completed',
    expectedScheduleHref: '/projects/$projectName/settings?scheduleKind=site-audit#scheduled-runs',
    expectedAuditCommand: INSPECT_AUDIT,
    expectedVisibilityPrompt: SUGGEST_QUERIES,
    overrides: {
      agentReadiness: { state: 'completed' as const, runId: 'run-scan', finishedAt: '2026-11-10T04:03:00.000Z', result: { score: 70, pagesScored: 12 } },
    },
  },
  {
    // There are no issues to read and the same scan would score nothing again, so the agent reads why.
    name: 'the only Agent Readiness scan scored no page',
    expectedScheduleHref: '/projects/$projectName/settings?scheduleKind=site-audit#scheduled-runs',
    expectedAuditCommand: DIAGNOSE_AUDIT,
    expectedVisibilityPrompt: SUGGEST_QUERIES,
    overrides: { agentReadiness: UNSCORED_SCAN },
  },
  {
    // The read lists only the rescan; the result it does not list is still the earlier scan's.
    name: 'an Agent Readiness rescan is running before any check',
    expectedScheduleHref: '/projects/$projectName/settings?scheduleKind=site-audit#scheduled-runs',
    expectedAuditCommand: INSPECT_AUDIT,
    expectedVisibilityPrompt: `Use cnry to run my first AI Visibility check for ${PROJECT}, or say what blocks it.`,
    overrides: {
      firstResultAt: '2026-11-10T04:03:00.000Z',
      agentReadiness: { state: 'running' as const, runId: 'run-scan-2' },
      // An Advanced project takes its queries from the measurement plan, not this list.
      aiVisibility: { mode: 'advanced' as const, blockedBy: 'plan_unpublished' as const },
    },
  },
  {
    name: 'only AI Visibility completed',
    expectedScheduleHref: '/projects/$projectName/settings#scheduled-runs',
    expectedAuditCommand: RUN_AUDIT,
    expectedVisibilityPrompt: `Use cnry to review ${PROJECT} AI Visibility gaps and propose what to improve next.`,
    overrides: {
      aiVisibility: {
        state: 'completed' as const, runId: 'run-ai', finishedAt: '2026-11-10T04:03:00.000Z', baselineRunId: 'run-ai', blockedBy: null, engines: ['gemini'],
        result: { answers: 1, engines: 1, queryCounts: null, queryCountsByClass: null },
      },
    },
  },
  {
    name: 'baseline AI Visibility exists while a later check is running',
    expectedScheduleHref: '/projects/$projectName/settings#scheduled-runs',
    expectedAuditCommand: INSPECT_AUDIT,
    expectedVisibilityPrompt: `Use cnry to review ${PROJECT} AI Visibility gaps and propose what to improve next.`,
    overrides: {
      firstResultAt: '2026-11-10T04:03:00.000Z',
      agentReadiness: { state: 'completed' as const, runId: 'run-scan', finishedAt: '2026-11-10T04:03:00.000Z', result: { score: 70, pagesScored: 12 } },
      aiVisibility: {
        state: 'running' as const, runId: 'run-ai-2', baselineRunId: 'run-ai-1', blockedBy: null, engines: ['gemini'],
      },
    },
  },
])('the next steps appear as soon as one track has a result ($name)', async ({ overrides, expectedScheduleHref, expectedAuditCommand, expectedVisibilityPrompt }) => {
  renderTracker({ setup: setupRead(overrides) })

  await findRow('AI Visibility')
  // Setup itself is not complete; one result already makes the suggestions useful.
  expect(screen.getByText('Canonry · canonry.ai')).toBeTruthy()
  expect(screen.queryByText(/Setup complete/)).toBeNull()
  expect(screen.getByRole('heading', { name: 'What else this project can do' })).toBeTruthy()
  expect(screen.getByText(expectedAuditCommand)).toBeTruthy()
  expect(screen.getByText(expectedVisibilityPrompt)).toBeTruthy()
  expect(screen.getByRole('link', { name: /Server traffic/ }).getAttribute('href')).toBe('/projects/$projectName/traffic')
  expect(screen.getByRole('link', { name: /SEO data/ }).getAttribute('href')).toBe('/projects/$projectName/seo-data')
  expect(screen.getByRole('link', { name: /Scheduled checks/ }).getAttribute('href')).toBe(expectedScheduleHref)
})

test('next steps respect viewer access and managed schedule policies in the setup tracker', async () => {
  const scanOnly = setupRead({
    agentReadiness: { state: 'completed', runId: 'run-scan', finishedAt: '2026-11-10T04:03:00.000Z', result: { score: 70, pagesScored: 12 }, schedule: null },
  })
  /** Both tracks finished and nothing repeats: each row can offer a weekly repeat. */
  const bothDone = (blockedBy: 'no_engine' | null = null) => setupRead({
    complete: true,
    agentReadiness: scanOnly.tracks.agentReadiness,
    aiVisibility: {
      state: 'completed', runId: 'run-ai', finishedAt: '2026-11-10T04:03:00.000Z', baselineRunId: 'run-ai', blockedBy,
      result: { answers: 1, engines: 1, queryCounts: null, queryCountsByClass: null }, schedule: null,
    },
  })
  const weeklyScan = () => screen.queryByRole('button', { name: 'Scan every week' })
  const weeklyCheck = () => screen.queryByRole('button', { name: 'Check every week' })
  const projectScopedWriter: ApiKeyAccess = { id: 'key-1', scopes: [WILDCARD_SCOPE], projectId: 'project-1', readOnly: false }

  // Viewers omit Settings write rows, read Open labels, and get no prompt that starts a check.
  renderTracker({ setup: scanOnly, account: { name: 'Viewer', role: 'viewer' } })
  await findRow('AI Visibility')
  expect(screen.queryByRole('link', { name: /Scheduled checks/ })).toBeNull()
  expect(screen.queryByRole('link', { name: /Notifications/ })).toBeNull()
  expect(screen.getByRole('link', { name: 'Open Server traffic' })).toBeTruthy()
  expect(screen.getByText(INSPECT_AUDIT)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Copy AI Visibility prompt' })).toBeNull()
  expect(weeklyScan()).toBeNull()
  cleanup()
  const repeating = {
    account: { name: 'Viewer', role: 'viewer' as const },
    setup: setupRead({
      aiVisibility: {
        state: 'completed', runId: 'run-ai', finishedAt: '2026-11-10T04:03:00.000Z', baselineRunId: 'run-ai', blockedBy: null,
        result: { answers: 1, engines: 1, queryCounts: null, queryCountsByClass: null }, schedule: WEEKLY,
      },
    }),
  }
  // A viewer reads what repeats, with no way to change it. A server elsewhere is someone else's to keep running.
  dashboardHost.remote = true
  renderTracker(repeating)
  expect(await screen.findByText('Next check: Mon, Dec 28, 2026, 3:40 PM EST.')).toBeTruthy()
  cleanup()
  dashboardHost.remote = false
  renderTracker(repeating)
  expect(within(await findRow('AI Visibility')).getByText('Repeats · Every Monday at 3:40 PM · New York')).toBeTruthy()
  expect(screen.queryByRole('link', { name: /^Change ?check schedule$/ })).toBeNull()
  expect(screen.getByText(`Use cnry to summarize ${PROJECT} AI Visibility stats and recent runs.`)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Copy Run audit prompt' })).toBeNull()
  // Reading why a scan scored nothing starts no work, so a viewer gets that prompt too.
  cleanup()
  renderTracker({ setup: setupRead({ agentReadiness: UNSCORED_SCAN }), account: { name: 'Viewer', role: 'viewer' } })
  await findRow('AI Visibility')
  expect(screen.getByText(DIAGNOSE_AUDIT)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Copy AI Visibility prompt' })).toBeNull()

  // Fully managed primary tracks hide Scheduled checks for a non-admin writer,
  // while an administrator keeps it preselected to site-audit.
  cleanup()
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['answer-visibility', 'site-audit'] } }
  renderTracker({ setup: bothDone(), apiKey: projectScopedWriter })
  await findRow('AI Visibility')
  expect(screen.queryByRole('link', { name: /Scheduled checks/ })).toBeNull()
  expect(screen.getByRole('link', { name: /Notifications/ })).toBeTruthy()
  expect([weeklyScan(), weeklyCheck()]).toEqual([null, null])

  cleanup()
  renderTracker({ setup: bothDone(), account: { name: 'Admin', role: 'admin' } })
  await findRow('AI Visibility')
  expect(weeklyScan()).toBeTruthy()
  // Managed checks belong to the deployment, for an administrator too.
  expect(weeklyCheck()).toBeNull()
  expect(screen.getByRole('link', { name: /Scheduled checks/ }).getAttribute('href')).toBe('/projects/$projectName/settings?scheduleKind=site-audit#scheduled-runs')

  // When only site-audit is managed, a non-admin writer keeps Scheduled checks
  // without preselecting the read-only managed site-audit schedule.
  cleanup()
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  renderTracker({ setup: bothDone(), apiKey: projectScopedWriter })
  await findRow('AI Visibility')
  expect(screen.getByRole('link', { name: /Scheduled checks/ }).getAttribute('href')).toBe('/projects/$projectName/settings#scheduled-runs')
  expect(weeklyScan()).toBeNull()
  expect(weeklyCheck()).toBeTruthy()

  // A check that could not start now is not offered; the scan still is, up to the project's saved page limit.
  cleanup()
  delete window.__CANONRY_CONFIG__
  renderTracker({ setup: bothDone('no_engine'), apiKey: projectScopedWriter, project: { siteAuditMaxPages: 2500 } })
  expect(await screen.findByText('Scans up to 2,500 pages each week. No AI engine needed.')).toBeTruthy()
  expect(weeklyScan()).toBeTruthy()
  expect(weeklyCheck()).toBeNull()

  // How much a weekly scan reads is the project's to say, so without its read there is nothing to agree to.
  cleanup()
  renderTracker({ setup: bothDone(), onRequest: path => path === `/api/v1/projects/${PROJECT}` ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is locked' } }, 500) : undefined })
  await findRow('AI Visibility')
  expect(weeklyCheck()).toBeTruthy()
  expect(weeklyScan()).toBeNull()

  // An embed and a public demo save nothing, whatever account they run as.
  for (const config of [{ embed: { enabled: true } }, { demo: { enabled: true, readOnly: true, sampleData: true } }]) {
    cleanup()
    window.__CANONRY_CONFIG__ = config
    renderTracker({ setup: bothDone(), account: { name: 'Admin', role: 'admin' } })
    await within(await findRow('Website')).findByText(/United States/)
    expect([weeklyScan(), weeklyCheck()]).toEqual([null, null])
  }
})

test('a complete setup keeps its next steps when its runs carry no finish time and a later scan failed', async () => {
  renderTracker({
    setup: setupRead({
      complete: true, firstResultAt: null,
      agentReadiness: { state: 'failed', runId: 'run-scan-2', error: 'Sitemap fetch failed: HTTP 503' },
    }),
  })

  await findRow('AI Visibility')
  expect(screen.getByRole('heading', { name: 'What else this project can do' })).toBeTruthy()
  // Setup completes only once a scan has finished, so the earlier scan's issues are still there to read.
  expect(screen.getByText(INSPECT_AUDIT)).toBeTruthy()
})

test('clicking Open project or row result links after a first result records finish actions once', async () => {
  const setup = setupRead({
    complete: true,
    agentReadiness: { state: 'completed', runId: 'run-scan', finishedAt: '2026-11-10T04:03:00.000Z', result: { score: 70, pagesScored: 12 } },
    aiVisibility: {
      state: 'completed', runId: 'run-ai', finishedAt: '2026-11-10T04:04:00.000Z', baselineRunId: 'run-ai', blockedBy: null, engines: ['gemini'],
      result: { answers: 1, engines: 1, queryCounts: null, queryCountsByClass: null },
    },
  })
  const { requests } = renderTracker({ setup })

  await findRow('AI Visibility')
  // Reaching the next steps starts the finish step these actions complete.
  await waitFor(() => expect(telemetry(requests)).toMatchObject([{ event: 'onboarding.started', step: 'finish', surface: 'platform' }]))
  const completed = () => telemetry(requests).flatMap(event => event.event === 'onboarding.step_completed' ? [event] : [])
  fireEvent.click(screen.getByRole('link', { name: 'Open Agent Readiness' }))
  fireEvent.click(screen.getByRole('link', { name: 'Open AI Visibility' }))
  await waitFor(() => expect(completed().map(event => event.nextAction)).toEqual(['review_page_health', 'open_project']))
  // Header Open project shares the open_project nextAction, so it does not count a second time.
  fireEvent.click(screen.getByRole('link', { name: 'Open project' }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(completed()).toHaveLength(2)
  for (const event of completed()) {
    expect(event).toMatchObject({
      event: 'onboarding.step_completed',
      step: 'finish',
      method: 'manual',
      surface: 'platform',
    })
  }

  // On a later visit the header alone completes the step it did not start again.
  cleanup()
  const later = renderTracker({ setup })
  await findRow('AI Visibility')
  fireEvent.click(screen.getByRole('link', { name: 'Open project' }))
  await waitFor(() => expect(telemetry(later.requests)).toMatchObject([{ event: 'onboarding.step_completed', nextAction: 'open_project' }]))
})

test('clicking Open project before any result records no finish telemetry', async () => {
  const { requests } = renderTracker({ setup: setupRead() })

  await findRow('AI Visibility')
  fireEvent.click(screen.getByRole('link', { name: 'Open project' }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(telemetry(requests)).toEqual([])
})

test('a later check reads as the latest check, never as the baseline', async () => {
  renderTracker({
    setup: setupRead({
      complete: true,
      // A scan that scored no page has nothing to compare a weekly one with.
      agentReadiness: { ...UNSCORED_SCAN, schedule: null },
      aiVisibility: {
        state: 'completed', runId: 'run-ai-2', finishedAt: '2026-11-12T04:04:00.000Z', baselineRunId: 'run-ai-1', blockedBy: null, engines: ['local'],
        // An Advanced project repeats its measurement plan, not the query list, and a Local model server spends no account.
        mode: 'advanced', schedule: null,
        result: { answers: 5, engines: 1, queryCounts: { totalQueries: 5, citedQueries: 1, mentionedQueries: 2 }, queryCountsByClass: null },
      },
    }),
  })

  const ai = await findRow('AI Visibility')
  expect(within(ai).getByText(/^Latest check · 5 answers from 1 engine/)).toBeTruthy()
  expect(within(ai).getByRole('table', { name: 'Latest AI Visibility check by query class' })).toBeTruthy()
  expect(within(ai).queryByText(/baseline/i)).toBeNull()
  expect(within(ai).getByText('Runs your measurement plan on 1 engine each week (5 answers last time).')).toBeTruthy()
  expect(screen.getAllByRole('button', { name: /every week/ }).map(button => button.textContent)).toEqual(['Check every week'])
})

test.each([
  { baselineRunId: null, summary: 'The check did not finish. No baseline was saved.', blockedBy: null, step: 'first-check' },
  // A later check that fails leaves the project's results as they were. What now blocks the next one comes first.
  { baselineRunId: 'run-ai-1', summary: 'The check did not finish. Earlier results are unchanged.', blockedBy: 'no_queries', step: 'queries' },
] as const)('a check that failed says so and offers to run it again (baseline $baselineRunId, blocker $blockedBy)', async ({ baselineRunId, summary, blockedBy, step }) => {
  renderTracker({
    setup: setupRead({
      agentReadiness: { state: 'completed', runId: 'run-scan', result: { score: 70, pagesScored: 12 } },
      aiVisibility: { state: 'failed', runId: 'run-ai', baselineRunId, blockedBy, engines: ['openrouter'], error: 'OpenRouter request failed (HTTP 402): Insufficient credits' },
    }),
  })

  const ai = await findRow('AI Visibility')
  expect(within(ai).getByText(summary)).toBeTruthy()
  expect(within(ai).getByText(/Insufficient credits/)).toBeTruthy()
  expect(primaryActions().map(action => action.textContent)).toEqual(['Run check again'])
  // The panel it reopens words its review by the same baseline.
  fireEvent.click(within(ai).getByRole('button', { name: 'Run check again' }))
  const panel = await screen.findByTestId('setup-panel')
  expect(panel.getAttribute('data-has-baseline')).toBe(String(baselineRunId !== null))
  expect(panel.getAttribute('data-initial-step')).toBe(step)
})

test('a failed check says what to do engine by engine, with each engine\'s own message one step away', async () => {
  renderTracker({
    setup: setupRead({
      agentReadiness: { state: 'completed', runId: 'run-scan', result: { score: 70, pagesScored: 12 } },
      aiVisibility: {
        state: 'failed', runId: 'run-ai', blockedBy: null, engines: ['gemini', 'openrouter:vendor/model-a'],
        error: 'gemini: Unexpected token < in JSON • openrouter:vendor/model-a: OpenRouter request failed (HTTP 402): Insufficient credits',
        failedEngines: [
          { provider: 'gemini', code: 'PARSE_ERROR', message: 'Unexpected token < in JSON', skipped: false },
          { provider: 'openrouter:vendor/model-a', code: 'PROVIDER_BILLING', message: 'OpenRouter request failed (HTTP 402): Insufficient credits', skipped: false },
        ],
      },
    }),
  })

  const ai = await findRow('AI Visibility')
  expect(within(ai).getByText('The check did not finish. No baseline was saved.')).toBeTruthy()
  // The credit belongs to the OpenRouter connection, not the model routed through it.
  const remedy = within(ai).getByText('Your OpenRouter account is out of credit. Add credit at OpenRouter, then run the check again.')
  const message = remedy.parentElement!.querySelector('details')!
  expect(message.open).toBe(false)
  expect(within(message).getByText('Engine message', { selector: 'summary' })).toBeTruthy()
  expect(within(message).getByText(/: OpenRouter request failed \(HTTP 402\): Insufficient credits$/)).toBeTruthy()
  // A failure with no step of its own shows the engine's words directly.
  expect(within(ai).getByText('Gemini: Unexpected token < in JSON')).toBeTruthy()
  // The one-line error is not repeated beside them.
  expect(within(ai).queryByText(/ • /)).toBeNull()
  expect(primaryActions().map(action => action.textContent)).toEqual(['Run check again'])
})

test('a failed check whose cause only the engine\'s message gives shows guidance and keeps that message open', async () => {
  const message = 'Something odd happened upstream'
  const missingModel = 'OpenRouter request failed (HTTP 404): No endpoints found for vendor/model-a.'
  renderTracker({
    setup: setupRead({
      aiVisibility: {
        state: 'failed', runId: 'run-ai', blockedBy: null, engines: ['gemini', 'openrouter:vendor/model-a'],
        error: `gemini: ${message} • openrouter:vendor/model-a: ${missingModel}`,
        failedEngines: [
          { provider: 'gemini', code: 'UNKNOWN', message, skipped: false },
          { provider: 'openrouter:vendor/model-a', code: 'MODEL_UNAVAILABLE', message: missingModel, skipped: false },
        ],
      },
    }),
  })

  const ai = await findRow('AI Visibility')
  for (const [guidance, raw] of [
    ['The Gemini check failed. Read the engine message for the cause, or try another engine.', `Gemini: ${message}`],
    ['OpenRouter cannot run the chosen model. Choose another model, then run the check again.', `Vendor: Model A via OpenRouter: ${missingModel}`],
  ] as const) {
    const details = within(ai).getByText(guidance).parentElement!.querySelector('details')!
    expect(details.open).toBe(true)
    expect(within(details).getByText('Engine message', { selector: 'summary' })).toBeTruthy()
    expect(within(details).getByText(raw).closest('details')).toBe(details)
  }
  // More than a model needs fixing, so this starts at the connections, though nothing blocks the check.
  fireEvent.click(within(ai).getByRole('button', { name: 'Change AI engines' }))
  expect((await screen.findByTestId('setup-panel')).getAttribute('data-initial-step')).toBe('engine')
})

test.each([
  // The project's OpenRouter models are chosen beside the check, a direct engine's model in its connection settings,
  { provider: 'openrouter:vendor/model-a', opens: 'first-check' },
  { provider: 'gemini', opens: 'engine' },
  // unless the project chose that engine's model itself.
  { provider: 'gemini', models: { gemini: 'gemini-x' }, opens: 'first-check' },
  // A measurement plan keeps the models it was published with, so the project's list would change nothing.
  { provider: 'openrouter:vendor/model-a', mode: 'advanced', opens: 'plan' },
  { provider: 'gemini', mode: 'advanced', models: { gemini: 'gemini-x' }, opens: 'plan' },
  { provider: 'gemini', mode: 'advanced', opens: 'engine' },
  // Another model does not bring back an account that is out of credit.
  { provider: 'openrouter:vendor/model-a', alsoFailed: [{ provider: 'openrouter:vendor/model-b', code: 'PROVIDER_BILLING', message: 'Insufficient credits', skipped: false }], opens: 'engine' },
] as const)('replacing a model starts where it was chosen ($provider, $models, $mode: $opens)', async ({ provider, mode, models, alsoFailed, opens }) => {
  const message = 'The model does not exist'
  renderTracker({ project: { providerModels: { ...models } }, setup: setupRead({ aiVisibility: {
    state: 'failed', runId: 'run-ai', blockedBy: null, engines: [provider], error: message, mode,
    failedEngines: [{ provider, code: 'MODEL_UNAVAILABLE', message, skipped: false }, ...(alsoFailed ?? [])],
  } }) })
  // The project's own choices come with its own read.
  await within(await findRow('Website')).findByText(/United States/)
  const ai = within(row('AI Visibility'))
  const change = ai.queryByRole('button', { name: 'Change AI engines' })
  const plan = ai.queryByRole('link', { name: 'Open measurement plan' })
  expect([change !== null, plan?.getAttribute('href')]).toEqual(opens === 'plan' ? [false, '/projects/$projectName/portfolio'] : [true, undefined])
  if (!change) return
  fireEvent.click(change)
  const panel = await screen.findByTestId('setup-panel')
  expect(panel.getAttribute('data-initial-step')).toBe(opens)
  // Choosing another model is the whole repair, so that step starts with its model list open.
  expect(panel.getAttribute('data-replace-models')).toBe(String(opens === 'first-check'))
})

test('an account that cannot repair the engines reads whom to ask, and for what', async () => {
  const CONNECTION = 'Ask an administrator to check the AI engine connection.'
  const MODEL = 'Ask an administrator to choose another model.'
  const writer = { apiKey: { id: 'key-1', scopes: [WILDCARD_SCOPE], projectId: 'project-1', readOnly: false } }
  const viewer = { account: { name: 'Viewer', role: 'viewer' as const } }
  for (const { access, mode, code, asks } of [
    { access: writer, mode: 'simple', code: 'PROVIDER_BILLING', asks: CONNECTION },
    { access: writer, mode: 'simple', code: 'MODEL_UNAVAILABLE', asks: MODEL },
    // Whoever may run checks may also edit the plan that chose the model.
    { access: writer, mode: 'advanced', code: 'MODEL_UNAVAILABLE', asks: null },
    { access: viewer, mode: 'advanced', code: 'MODEL_UNAVAILABLE', asks: MODEL },
  ] as const) {
    const engine = { provider: 'openrouter:vendor/model-a', code, message: 'It failed', skipped: false }
    renderTracker({ ...access, setup: setupRead({ aiVisibility: { state: 'failed', runId: 'run-ai', blockedBy: null, engines: [engine.provider], error: 'It failed', mode, failedEngines: [engine] } }) })
    const ai = within(await findRow('AI Visibility'))
    expect(ai.queryByText(/^Ask an administrator/)?.textContent ?? null, `${mode} ${code}`).toBe(asks)
    expect(ai.queryByRole('button', { name: 'Change AI engines' })).toBeNull()
    expect(ai.queryByRole('link', { name: 'Open measurement plan' }) !== null).toBe(asks === null)
    cleanup()
  }
})

test('a running scan stops only after a confirmation that says it keeps no score', async () => {
  let cancelled = false
  const { requests } = renderTracker({
    setup: () => jsonResponse(cancelled
      ? setupRead({ agentReadiness: { state: 'cancelled', runId: 'run-scan' } })
      : setupRead({ agentReadiness: { state: 'running', runId: 'run-scan', progress: { phase: 'checking', pagesFound: 40, pagesChecked: 10, pageLimit: 100, linksFound: 80, pagesFailed: 0 } } })),
    onRequest: (path, init) => {
      if (path !== '/api/v1/runs/run-scan/cancel' || init?.method !== 'POST') return undefined
      cancelled = true
      return jsonResponse({ id: 'run-scan', status: 'cancelled' })
    },
  })

  const ask = await within(await findRow('Agent Readiness')).findByRole('button', { name: 'Cancel scan' })
  ask.focus()
  fireEvent.click(ask)
  const confirm = within(row('Agent Readiness')).getByRole('group', { name: 'Stop the scan' })
  expect(within(confirm).getByText('Stop the scan? It saves no score.')).toBeTruthy()
  // Focus lands on Keep running, so a stray Enter keeps the scan.
  expect(document.activeElement).toBe(within(confirm).getByRole('button', { name: 'Keep running' }))
  fireEvent.click(within(confirm).getByRole('button', { name: 'Keep running' }))
  // Keeping it running puts focus back on the question.
  expect(document.activeElement).toBe(within(row('Agent Readiness')).getByRole('button', { name: 'Cancel scan' }))
  expect(requests.some(request => request.path.endsWith('/cancel'))).toBe(false)

  fireEvent.click(within(row('Agent Readiness')).getByRole('button', { name: 'Cancel scan' }))
  fireEvent.click(within(row('Agent Readiness')).getByRole('button', { name: 'Stop scan' }))
  await waitFor(() => expect(within(row('Agent Readiness')).getByText('Cancelled')).toBeTruthy())
  expect(requests.filter(request => request.method === 'POST' && request.path === '/api/v1/runs/run-scan/cancel')).toHaveLength(1)
  expect(within(row('Agent Readiness')).getByRole('button', { name: 'Run audit scan again' })).toBeTruthy()
})

test.each([
  { baselineRunId: null, note: 'Stop the check? It saves no baseline.', next: 'Review first check' },
  // Stopping a later check keeps the project's results; the next check is not its first.
  { baselineRunId: 'run-ai-1', note: 'Stop the check? Earlier results stay as they are.', next: 'Review check' },
] as const)('a running check stops through the same confirmation, which says what stopping keeps (baseline $baselineRunId)', async ({ baselineRunId, note, next }) => {
  let cancelled = false
  const { requests } = renderTracker({
    setup: () => jsonResponse(cancelled
      ? setupRead({ aiVisibility: { state: 'cancelled', runId: 'run-ai', baselineRunId, blockedBy: null, engines: ['openrouter'] } })
      : setupRead({ aiVisibility: { state: 'running', runId: 'run-ai', baselineRunId, blockedBy: null, engines: ['openrouter'], progress: { answersSaved: 2, answersPlanned: 8 } } })),
    onRequest: (path, init) => {
      if (path !== '/api/v1/runs/run-ai/cancel' || init?.method !== 'POST') return undefined
      cancelled = true
      return jsonResponse({ id: 'run-ai', status: 'cancelled' })
    },
  })

  fireEvent.click(await within(await findRow('AI Visibility')).findByRole('button', { name: 'Cancel check' }))
  expect(within(row('AI Visibility')).getByText(note)).toBeTruthy()
  fireEvent.click(within(row('AI Visibility')).getByRole('button', { name: 'Stop check' }))
  await waitFor(() => expect(within(row('AI Visibility')).getByText(/^The last check was cancelled\./)).toBeTruthy())
  expect(within(row('AI Visibility')).getByRole('button', { name: next })).toBeTruthy()
  expect(requests.filter(request => request.method === 'POST' && request.path === '/api/v1/runs/run-ai/cancel')).toHaveLength(1)
})

test('stopping a sweep over every location stops each of its runs, and a run that already finished is no error', async () => {
  let cancelled = false
  let refused = false
  const { requests } = renderTracker({
    setup: () => jsonResponse(cancelled
      ? setupRead({ aiVisibility: { state: 'partial', runId: 'run-south', runIds: ['run-south', 'run-north'], baselineRunId: 'run-south', blockedBy: null, engines: ['openrouter'], result: { answers: 2, engines: 1, queryCounts: null, queryCountsByClass: null } } })
      : setupRead({ aiVisibility: { state: 'running', runId: 'run-south', runIds: ['run-south', 'run-north'], blockedBy: null, engines: ['openrouter'], progress: { answersSaved: 2, answersPlanned: 4 } } })),
    onRequest: (path, init) => {
      if (init?.method !== 'POST') return undefined
      if (path === '/api/v1/runs/run-north/cancel') {
        return jsonResponse({ error: { code: 'RUN_NOT_CANCELLABLE', message: "Run 'run-north' is already in terminal state 'completed' and cannot be cancelled" } }, 409)
      }
      if (path !== '/api/v1/runs/run-south/cancel') return undefined
      if (!refused) {
        refused = true
        return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'The database is locked.' } }, 500)
      }
      cancelled = true
      return jsonResponse({ id: 'run-south', status: 'cancelled' })
    },
  })
  const stops = () => requests.filter(request => request.method === 'POST' && request.path.endsWith('/cancel')).map(request => request.path).sort()

  fireEvent.click(await within(await findRow('AI Visibility')).findByRole('button', { name: 'Cancel check' }))
  fireEvent.click(within(row('AI Visibility')).getByRole('button', { name: 'Stop check' }))
  // A run that could not be stopped says why, and the button is there to try again.
  expect((await within(row('AI Visibility')).findByRole('alert')).textContent).toBe('The check could not be stopped. The database is locked.')
  expect(stops()).toEqual(['/api/v1/runs/run-north/cancel', '/api/v1/runs/run-south/cancel'])
  await waitFor(() => expect(within(row('AI Visibility')).getByRole('button', { name: 'Stop check' }).getAttribute('aria-disabled')).toBeNull())
  fireEvent.click(within(row('AI Visibility')).getByRole('button', { name: 'Stop check' }))
  await waitFor(() => expect(within(row('AI Visibility')).getByText('Partial results')).toBeTruthy())
  expect(stops()).toHaveLength(4)
  expect(within(row('AI Visibility')).queryByRole('alert')).toBeNull()
})

test.each([
  { complete: false, polls: true },
  // A finished setup stops polling; it reads again when the window regains focus.
  { complete: true, polls: false },
])('an idle tracker polls for work started elsewhere only while setup is unfinished (complete: $complete)', async ({ complete, polls }) => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => { vi.useRealTimers() })
  const { requests } = renderTracker({
    setup: setupRead(complete
      ? {
        complete: true,
        agentReadiness: { state: 'completed', runId: 'run-scan', result: { score: 80, pagesScored: 40 } },
        aiVisibility: { state: 'completed', runId: 'run-ai', baselineRunId: 'run-ai', blockedBy: null, engines: ['gemini'], result: { answers: 5, engines: 1, queryCounts: null, queryCountsByClass: null } },
      }
      : {}),
  })
  await findRow('AI Visibility')
  const setupReads = () => requests.filter(request => request.path === `/api/v1/projects/${PROJECT}/setup`).length
  const before = setupReads()
  await vi.advanceTimersByTimeAsync(16_000)
  expect(setupReads() > before).toBe(polls)
})

test('a check started elsewhere after one launched here shows its own progress and result, never stuck at Queued', async () => {
  const agentReadiness = { state: 'completed' as const, runId: 'run-scan', finishedAt: '2026-11-10T04:03:00.000Z', result: { score: 70, pagesScored: 12 } }
  const queries = { total: 5, nonBrand: 5, branded: 0, unclassified: 0 }
  const reads = [
    setupRead({ agentReadiness, aiVisibility: { queries, blockedBy: null, engines: ['openrouter'] } }),
    // The launch from the panel, before the read lists it.
    setupRead({ agentReadiness, aiVisibility: { queries, blockedBy: null, engines: ['openrouter'] } }),
    // A newer check, started from the CLI or an agent.
    setupRead({ agentReadiness, aiVisibility: { queries, state: 'running', runId: 'cli-run', blockedBy: null, engines: ['openrouter'], progress: { answersSaved: 2, answersPlanned: 5 } } }),
    setupRead({
      agentReadiness,
      aiVisibility: {
        queries,
        state: 'completed', runId: 'cli-run', baselineRunId: 'cli-run', blockedBy: null, engines: ['openrouter'],
        result: { answers: 5, engines: 1, queryCounts: { totalQueries: 5, citedQueries: 1, mentionedQueries: 2 }, queryCountsByClass: null },
      },
    }),
  ]
  let read = 0
  const { queryClient } = renderTracker({ setup: () => jsonResponse(reads[Math.min(read++, reads.length - 1)]!) })
  const setupKey = getApiV1ProjectsByNameSetupQueryKey({ client: heyClient, path: { name: PROJECT } })

  const agentPrompt = () => screen.queryByRole('button', { name: 'Copy AI Visibility prompt' })?.previousElementSibling?.textContent ?? null
  fireEvent.click(await within(await findRow('AI Visibility')).findByRole('button', { name: 'Review first check' }))
  expect(agentPrompt()).toContain(`run my first AI Visibility check for ${PROJECT}`)
  fireEvent.click(await within(row('AI Visibility')).findByRole('button', { name: 'Run first check' }))
  await waitFor(() => expect(within(row('AI Visibility')).getByText('Queued')).toBeTruthy())
  // Nobody is asked to start the check that is already starting, then running.
  expect(agentPrompt()).toBeNull()

  await queryClient.invalidateQueries({ queryKey: setupKey })
  await waitFor(() => expect(within(row('AI Visibility')).getByText('2 of 5 answers saved')).toBeTruthy())
  expect(agentPrompt()).toBeNull()
  expect(within(row('AI Visibility')).getByText('Running')).toBeTruthy()
  expect(within(row('AI Visibility')).getByRole('button', { name: 'Cancel check' })).toBeTruthy()

  await queryClient.invalidateQueries({ queryKey: setupKey })
  await waitFor(() => expect(within(row('AI Visibility')).getByText('Complete')).toBeTruthy())
  expect(statusLines()[1]).toBe('AI Visibility check complete. 5 answers from 1 engine.')
  expect(agentPrompt()).toContain(`review ${PROJECT} AI Visibility gaps`)
})

test('a scan or check that finishes here reads the runs list again, so the top bar never lags the row', async () => {
  const aiVisibility = {
    state: 'completed' as const, runId: 'run-ai', finishedAt: '2026-11-10T04:03:00.000Z', baselineRunId: 'run-ai', blockedBy: null, engines: ['gemini'],
    result: { answers: 1, engines: 1, queryCounts: null, queryCountsByClass: null },
  }
  let reads = 0
  const { queryClient } = renderTracker({
    setup: () => {
      reads += 1
      return jsonResponse(reads === 1
        ? setupRead({ aiVisibility, agentReadiness: { state: 'running', runId: 'run-scan', progress: null } })
        : setupRead({ aiVisibility, agentReadiness: { state: 'failed', runId: 'run-scan', error: 'Site audit root URL rejected.' } }))
    },
  })
  const runsKey = getApiV1RunsQueryKey({ client: heyClient })
  queryClient.setQueryData(runsKey, [])

  await within(await findRow('Agent Readiness')).findByText('Running')
  expect(screen.queryByRole('button', { name: 'Copy Run audit prompt' })).toBeNull()
  expect(queryClient.getQueryState(runsKey)?.isInvalidated).toBe(false)
  await queryClient.invalidateQueries({ queryKey: getApiV1ProjectsByNameSetupQueryKey({ client: heyClient, path: { name: PROJECT } }) })
  await within(row('Agent Readiness')).findByText('Failed')
  expect(screen.getByRole('button', { name: 'Copy Run audit prompt' })).toBeTruthy()
  await waitFor(() => expect(queryClient.getQueryState(runsKey)?.isInvalidated).toBe(true))
})

test('closing the AI Visibility panel returns focus to the button that opened it', async () => {
  renderTracker({ setup: setupRead({ aiVisibility: { blockedBy: 'no_queries', engines: ['openrouter'] } }) })

  const open = await within(await findRow('AI Visibility')).findByRole('button', { name: 'Add queries' })
  open.focus()
  fireEvent.click(open)
  // The open panel takes the opener's place in the row.
  const back = await within(row('AI Visibility')).findByRole('button', { name: 'Back' })
  expect(within(row('AI Visibility')).queryByRole('button', { name: 'Add queries' })).toBeNull()
  back.focus()
  fireEvent.click(back)

  await waitFor(() => expect(document.activeElement).toBe(within(row('AI Visibility')).getByRole('button', { name: 'Add queries' })))
})

test('a check launched from the panel leaves focus on the AI Visibility row, which reads Queued until the server lists the check', async () => {
  renderTracker({ setup: setupRead({ aiVisibility: { blockedBy: null, engines: ['openrouter'], queries: { total: 3, nonBrand: 2, branded: 1, unclassified: 0 } } }) })

  const open = await within(await findRow('AI Visibility')).findByRole('button', { name: 'Review first check' })
  open.focus()
  fireEvent.click(open)
  const launch = await within(row('AI Visibility')).findByRole('button', { name: 'Run first check' })
  launch.focus()
  fireEvent.click(launch)

  // A queued check has no action in the row, so focus lands on the row's title.
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'AI Visibility' })))
  expect(within(row('AI Visibility')).getByText('Queued')).toBeTruthy()
  expect(within(row('AI Visibility')).getByRole('progressbar', { name: 'AI Visibility check progress' })).toBeTruthy()
  expect(statusLines()).toEqual(['', 'AI Visibility check queued.'])
  // The server does not list the check yet, so there is no run to stop.
  expect(within(row('AI Visibility')).queryByRole('button', { name: 'Cancel check' })).toBeNull()
})

test('starting the audit scan sends the first-scan cap, raises no queued toast, and reads setup again', async () => {
  let setupReads = 0
  const { requests } = renderTracker({
    setup: () => {
      setupReads += 1
      return jsonResponse(setupReads === 1
        ? setupRead()
        : setupRead({ agentReadiness: { state: 'queued', runId: 'run-scan', progress: null } }))
    },
    onRequest: (path, init) => path === `/api/v1/projects/${PROJECT}/agent-readiness/runs` && init?.method === 'POST'
      ? jsonResponse({ runId: 'run-scan', status: 'queued' })
      : undefined,
  })

  const button = await findScanStart()
  button.focus()
  fireEvent.click(button)

  await waitFor(() => expect(within(row('Agent Readiness')).getByText('Queued')).toBeTruthy())
  const start = requests.find(request => request.method === 'POST' && request.path.endsWith('/agent-readiness/runs'))
  // The first look covers the main domain only, whatever extra sites are saved.
  expect(JSON.parse(String(start?.body))).toEqual({ checkDeadLinks: true, maxPages: 100, sites: [] })
  expect(setupReads).toBe(2)
  expect(getToasts().some(toast => /queued/i.test(toast.title))).toBe(false)
  // Progress replaced the button that had focus, so focus stays in the row, on its title.
  expect(document.activeElement).toBe(screen.getByRole('heading', { level: 2, name: 'Agent Readiness' }))
  expect(statusLines()).toEqual(['Agent Readiness audit scan queued.', ''])
})

test('a scan that cannot start says why in its row', async () => {
  renderTracker({
    setup: setupRead(),
    onRequest: (path, init) => path.endsWith('/agent-readiness/runs') && init?.method === 'POST'
      ? jsonResponse({ error: { code: 'RUN_IN_PROGRESS', message: 'A scan is already running.' } }, 409)
      : undefined,
  })
  fireEvent.click(await findScanStart())
  expect((await within(row('Agent Readiness')).findByRole('alert')).textContent).toBe('The audit scan could not start. A scan is already running.')
})

test.each([
  { blockedBy: 'no_engine', action: 'Connect an AI engine', step: 'engine' },
  { blockedBy: 'engines_failing', action: 'Repair connection', step: 'engine' },
  { blockedBy: 'no_queries', action: 'Add queries', step: 'queries' },
  { blockedBy: null, action: 'Review first check', step: 'first-check' },
] as const)('the AI Visibility action for blocker $blockedBy opens the panel at its $step step', async ({ blockedBy, action, step }) => {
  renderTracker({ setup: setupRead({ aiVisibility: { blockedBy, engines: blockedBy === 'no_engine' ? [] : ['openrouter'] } }) })
  fireEvent.click(await within(await findRow('AI Visibility')).findByRole('button', { name: action }))
  expect((await screen.findByTestId('setup-panel')).getAttribute('data-initial-step')).toBe(step)
})

test.each([
  { blockedBy: 'no_queries', step: 'queries' },
  { blockedBy: null, step: 'first-check' },
  // A plan is published on the measurement plan, so the link opens no panel.
  { blockedBy: 'plan_unpublished', step: null },
] as const)('a link to the AI Visibility row with blocker $blockedBy opens the panel at step $step', async ({ blockedBy, step }) => {
  renderTracker({ setup: setupRead({ aiVisibility: { blockedBy, engines: ['openrouter'] } }), track: 'ai-visibility' })
  await findRow('AI Visibility')
  if (step === null) {
    expect(screen.queryByTestId('setup-panel')).toBeNull()
    return
  }
  expect((await screen.findByTestId('setup-panel')).getAttribute('data-initial-step')).toBe(step)
})

test.each([
  { baselineRunId: null, line: 'Publish the measurement plan before the first check.' },
  { baselineRunId: 'run-ai-1', line: 'Publish the measurement plan before the next check.' },
] as const)('an Advanced project waiting on its published plan links to the measurement plan (baseline $baselineRunId)', async ({ baselineRunId, line }) => {
  renderTracker({ setup: setupRead({ agentReadiness: { state: 'completed', result: { score: 70, pagesScored: 12 } }, aiVisibility: { mode: 'advanced', baselineRunId, blockedBy: 'plan_unpublished' } }) })
  const ai = await findRow('AI Visibility')
  expect(within(ai).getByText(line)).toBeTruthy()
  expect(within(ai).getByRole('link', { name: 'Open measurement plan' }).getAttribute('href')).toBe('/projects/$projectName/portfolio')
})

test('an unknown project says so instead of showing an empty tracker', async () => {
  renderTracker({ setup: () => jsonResponse({ error: { code: 'NOT_FOUND', message: "Project 'canonry-ai' not found" } }, 404) })
  expect(await screen.findByText(`No project named ${PROJECT}.`)).toBeTruthy()
  expect(screen.queryByRole('list')).toBeNull()
})

/** The onboarding events the page sent, as the collector would validate them. */
function telemetry(requests: Array<{ path: string; body?: RequestInit['body'] }>) {
  return requests
    .filter(request => request.path === '/api/v1/telemetry/onboarding')
    .map(request => onboardingTelemetryEventSchema.parse(JSON.parse(String(request.body))))
}

test('a scan started here reports its start and its result on the Agent Readiness funnel', async () => {
  let reads = 0
  const { requests } = renderTracker({
    setup: () => {
      reads += 1
      return jsonResponse(reads === 1
        ? setupRead()
        : setupRead({ agentReadiness: { state: 'completed', runId: 'run-scan', result: { score: 80, pagesScored: 40 } } }))
    },
    onRequest: (path, init) => path.endsWith('/agent-readiness/runs') && init?.method === 'POST'
      ? jsonResponse({ runId: 'run-scan', status: 'queued' })
      : undefined,
  })

  fireEvent.click(await findScanStart())

  await waitFor(() => expect(telemetry(requests).some(event => event.event === 'onboarding.step_completed')).toBe(true))
  const events = telemetry(requests).map(event => `${event.surface} ${event.event} ${'step' in event ? event.step : '-'}`).sort()
  expect(events).toEqual([
    'platform run.requested -',
    'site_health onboarding.started run',
    'site_health onboarding.step_completed run',
  ])
})

test.each([
  { name: 'a check that saved answers', track: { state: 'completed' as const, answers: 4 }, expected: { event: 'onboarding.step_completed', method: 'automatic', countBucket: '4-5' } },
  { name: 'a check that saved nothing', track: { state: 'completed' as const, answers: 0 }, expected: { event: 'onboarding.blocked', action: 'retry_run', reasonCode: 'run_failed' } },
  { name: 'a failed check', track: { state: 'failed' as const, answers: null }, expected: { event: 'onboarding.blocked', action: 'retry_run', reasonCode: 'run_failed' } },
  { name: 'a cancelled check', track: { state: 'cancelled' as const, answers: null }, expected: { event: 'onboarding.blocked', action: 'retry_run', reasonCode: 'run_cancelled' } },
])('$name launched before a reload reports once on the AI Visibility funnel', async ({ track, expected }) => {
  markOnboardingRunLaunched(PROJECT, 'run-ai', RunKinds['answer-visibility'])
  const read = setupRead({
    agentReadiness: { state: 'completed', runId: 'run-scan', result: { score: 80, pagesScored: 40 } },
    aiVisibility: {
      state: track.state, runId: 'run-ai', baselineRunId: track.answers === null ? null : 'run-ai', blockedBy: null,
      result: track.answers === null ? null : { answers: track.answers, engines: 1, queryCounts: null, queryCountsByClass: null },
      error: track.state === 'failed' ? 'gemini: Quota exceeded' : null,
    },
  })
  const first = renderTracker({ setup: read })
  await waitFor(() => expect(telemetry(first.requests)).toHaveLength(1))
  expect(telemetry(first.requests)[0]).toMatchObject({ surface: 'wizard', step: 'run', ...expected })
  cleanup()

  // Reloading again reports nothing more: the outcome was recorded once.
  const second = renderTracker({ setup: read })
  await findRow('AI Visibility')
  expect(telemetry(second.requests)).toEqual([])
})
