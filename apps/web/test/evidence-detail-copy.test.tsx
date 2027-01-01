import { afterAll, afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { VisibilityStates } from '@canonry/canonry-contracts'

import { EVIDENCE_EMPTY_COPY, EvidenceDetailModal, EvidenceDrawer } from '../src/components/layout/EvidenceDetailModal.js'
import { createDashboardFixture } from '../src/mock-data.js'
import type { CitationInsightVm, RunHistoryPoint } from '../src/view-models.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

process.env.TZ = 'America/New_York'

// Labels drop the year only for the current one, and the day daylight saving ends moves each year.
beforeAll(() => { vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T17:00:00Z') }) })
afterAll(() => { vi.useRealTimers() })
afterEach(cleanup)

// Some ICU builds put a narrow no-break space before AM/PM.
const plain = (text: string | null | undefined) => (text ?? '').replace(/\u202f/g, ' ')

/** A local wall-clock instant in the pinned year. */
const at = (month: number, day: number, hour: number, minute: number) =>
  new Date(2026, month - 1, day, hour, minute).toISOString()

const NO_SOURCES = { citedDomains: [], citedCompetitorDomains: [], groundingSources: [], evidenceUrls: [], runHistory: [] }

function renderModal(overrides: Partial<CitationInsightVm>) {
  const project = createDashboardFixture({}).dashboard.projects[0]!
  render(<EvidenceDetailModal project={project} onClose={() => {}} evidence={{ ...project.visibilityEvidence[0]!, ...overrides }} />)
  return within(screen.getByRole('dialog'))
}

function twoChecks(): [RunHistoryPoint, RunHistoryPoint] {
  return [
    { runId: 'run_old', createdAt: at(11, 5, 10, 0), citationState: 'cited', answerMentioned: true },
    { runId: 'run_new', createdAt: at(11, 7, 9, 15), citationState: 'cited', answerMentioned: true },
  ]
}

function savedAnswer(): CitationInsightVm {
  return {
    ...createDashboardFixture().dashboard.projects[0]!.visibilityEvidence[0]!,
    answerSnippet: 'Walk-ins welcome on weekdays.', answerMentioned: true,
    sourceSnapshotId: 'snap_new', sourceRunId: 'run_new', runHistory: twoChecks(),
  }
}

function pastAnswer(row: CitationInsightVm, answerText: string, location: string | null = null) {
  return {
    query: row.query, provider: row.provider, location, answerText,
    citationState: 'cited', answerMentioned: true, citedDomains: [], groundingSources: [], searchQueries: [],
  }
}

function renderDrawer(first: CitationInsightVm) {
  const { dashboard } = createDashboardFixture({})
  const project = dashboard.projects[0]!
  const client = new QueryClient()
  onTestFinished(() => client.clear())
  const drawer = (row: CitationInsightVm) => (
    <QueryClientProvider client={client}>
      <EvidenceDrawer projectName={null} evidenceId={row.id} loading={null} onClose={() => {}} onClosed={() => {}}
        dashboard={{ ...dashboard, projects: [{ ...project, visibilityEvidence: [row] }] }} />
    </QueryClientProvider>
  )
  const page = render(drawer(first))
  return (row: CitationInsightVm) => page.rerender(drawer(row))
}

function openEarlierChecksMenu() {
  const trigger = document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
  expect(trigger).toBeTruthy()
  fireEvent.click(trigger)
  return within(screen.getByRole('menu', { name: 'Earlier checks' }))
}

function selectEarlierCheck(labelPattern: RegExp) {
  const menu = openEarlierChecksMenu()
  fireEvent.click(menu.getByRole('menuitemradio', { name: labelPattern }))
}

function menuTriggerLabel(): string {
  return plain(document.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.textContent)
}

test('the drawer drops check history when a refreshed row belongs to another query', async () => {
  const { dashboard } = createDashboardFixture({})
  const project = dashboard.projects[0]!
  const first = { ...project.visibilityEvidence[0]!, runHistory: twoChecks(), answerMentioned: true }
  onTestFinished(mockFetch(() => jsonResponse({ snapshots: [{
    query: first.query, provider: first.provider, answerText: 'The earlier answer covered downtown offices.',
    citationState: 'not-cited', answerMentioned: false, citedDomains: [], groundingSources: [], searchQueries: [],
  }] })))
  const refresh = renderDrawer(first)
  selectEarlierCheck(/^Nov 5(?!\d)/)
  expect(await screen.findByText(/earlier answer covered/)).toBeTruthy()
  refresh({ ...first, summary: 'Updated project summary' })
  expect(screen.getByText(/earlier answer covered/)).toBeTruthy()
  refresh({ ...first, queryId: 'weekend', query: 'Weekend hours', answerSnippet: 'Open Saturdays by appointment.' })
  expect(screen.getByText(/Open Saturdays by appointment/)).toBeTruthy()
  expect(screen.queryByText(/earlier answer covered/)).toBeNull()
})

test('a sliding history window keeps the selected answer with its date until that check drops out', async () => {
  const checks = [
    { runId: 'run_first', createdAt: at(11, 3, 9, 0), citationState: 'not-cited' },
    ...twoChecks(),
    { runId: 'run_unfinished', createdAt: at(11, 8, 9, 0), citationState: 'not-cited', answerMentioned: false },
  ]
  const row = { ...savedAnswer(), runHistory: checks }
  onTestFinished(mockFetch(url => jsonResponse({
    snapshots: url.endsWith('/runs/run_old') ? [pastAnswer(row, 'Weekdays by appointment only.')] : [],
  })))
  const refresh = renderDrawer(row)
  selectEarlierCheck(/^Nov 5(?!\d)/)
  await screen.findByText('Weekdays by appointment only.')
  refresh({ ...row, runHistory: checks.slice(1) })
  expect(screen.getByText('Weekdays by appointment only.')).toBeTruthy()
  expect(plain(screen.getByText(/^Viewing /).textContent)).toContain('Viewing Nov 5, 10:00 AM')
  expect(menuTriggerLabel()).toBe('Nov 5')
  expect(screen.getAllByText('Gemini').length).toBeGreaterThanOrEqual(1)
  expect(screen.getByText('Mentions you')).toBeTruthy()

  refresh({ ...row, runHistory: checks.slice(2) })
  expect(screen.getByText(row.answerSnippet)).toBeTruthy()
  expect(menuTriggerLabel()).toBe('Nov 7')
  expect(screen.queryByText(/^Viewing /)).toBeNull()
  refresh(row)
  expect(screen.queryByText('Weekdays by appointment only.')).toBeNull()
})

test('a rescore updates the open check for the selected engine', async () => {
  const row = savedAnswer()
  const [old, latest] = twoChecks()
  const first = { ...old, runId: 'run_first', createdAt: at(11, 3, 9, 0) }
  const answer = pastAnswer(row, 'Citypoint offers weekend appointments.')
  let rescored = false
  onTestFinished(mockFetch(() => jsonResponse({ snapshots: [
    { ...answer, provider: 'openai', answerText: 'Another engine names Citypoint Dental.' },
    ...(!rescored ? [{ ...answer, answerMentioned: false, answerText: 'Other spelling of the merged query.' }] : []),
    { ...answer, answerMentioned: !rescored },
  ] })))
  const refresh = renderDrawer({ ...row, runHistory: [first, old, latest] })
  selectEarlierCheck(/^Nov 5(?!\d)/)
  await screen.findByText(answer.answerText)
  expect(screen.getByText('Mentions you')).toBeTruthy()

  rescored = true
  refresh({ ...row, runHistory: [first, { ...old, answerMentioned: false, mentionTransition: 'lost', visibilityTransition: 'lost' }, latest] })
  await screen.findByText('Doesn\u2019t mention you')
  expect(screen.getByText(answer.answerText)).toBeTruthy()
  const menu = openEarlierChecksMenu()
  expect(menu.getByRole('menuitemradio', { name: /^Nov 5(?!\d).*Not mentioned/, checked: true })).toBeTruthy()
})

test.each(['refresh', 'back to latest'])('a late answer cannot overwrite a new selection after %s', async reason => {
  const row = savedAnswer()
  const delayed = Promise.withResolvers<Response>()
  let startedOnce = false
  const started = Promise.withResolvers<void>()
  onTestFinished(mockFetch(() => {
    if (startedOnce) return jsonResponse({ snapshots: [pastAnswer(row, 'Now open every Saturday.')] })
    startedOnce = true
    started.resolve()
    return delayed.promise
  }))
  const refresh = renderDrawer(row)
  const openCheck = () => selectEarlierCheck(/^Nov 5(?!\d)/)
  openCheck()
  await started.promise
  expect(screen.getByText(/Loading this check/)).toBeTruthy()
  if (reason === 'refresh') refresh({ ...row, runHistory: row.runHistory.slice(1) })
  else fireEvent.click(screen.getByRole('button', { name: /Back to latest/ }))
  expect(screen.getByText(row.answerSnippet)).toBeTruthy()
  refresh(row)
  expect(menuTriggerLabel()).toBe('Nov 7')
  openCheck()
  await screen.findByText('Now open every Saturday.')
  await act(async () => delayed.resolve(jsonResponse({ snapshots: [pastAnswer(row, 'Closed on weekends.')] })))
  expect(screen.getByText('Now open every Saturday.')).toBeTruthy()
})

test('checks from one sweep keep separate answers by location', async () => {
  const [old, latest] = twoChecks()
  const places = ['Queens', 'Brooklyn']
  const row = {
    ...savedAnswer(), sourceSnapshotId: null, sourceRunId: null, answerSnippet: '', answerMentioned: false, matchedTerms: [],
    runHistory: [...places.map(location => ({ ...old, location })), { ...latest, location: 'Brooklyn', answerMentioned: false }],
  }
  onTestFinished(mockFetch(url => jsonResponse({
    snapshots: url.endsWith('/runs/run_new')
      ? [{ ...pastAnswer(row, 'Citypoint in Brooklyn now requires appointments.', 'Brooklyn'),
          answerMentioned: false, mentionIdentity: 'wrong-subject', matchedTerms: ['Citypoint'] }]
      : places.map(place => pastAnswer(row, `Walk-ins welcome in ${place}.`, place)),
  })))
  const refresh = renderDrawer(row)
  await screen.findByText(/in Brooklyn now requires appointments/)
  const differentSubject = screen.getByRole('button', { name: 'Different subject' })
  fireEvent.click(differentSubject)
  expect(screen.getByRole('tooltip').textContent).toMatch(/The answer uses your name/)
  // A newer assessment of that same check replaces the fetched explanation.
  refresh({
    ...row, answerSnippet: 'Citypoint in Brooklyn now requires appointments.', answerMentioned: true,
    runHistory: [...row.runHistory.slice(0, -1), { ...latest, location: 'Brooklyn', answerMentioned: true, mentionTransition: 'mentioned', visibilityTransition: 'lost' }],
  })
  expect(screen.getByText('Mentions you')).toBeTruthy()
  selectEarlierCheck(/^Nov 5\b.*· Brooklyn/)
  await screen.findByText('Walk-ins welcome in Brooklyn.')
  expect(menuTriggerLabel()).toBe('Nov 5, 10:00 AM EST · Brooklyn')
  selectEarlierCheck(/^Nov 5\b.*· Queens/)
  await screen.findByText('Walk-ins welcome in Queens.')
  expect(menuTriggerLabel()).toBe('Nov 5, 10:00 AM EST · Queens')
})

test('check chips name their day, and add the time when two checks share one', () => {
  const dialog = renderModal({
    answerMentioned: true,
    visibilityState: VisibilityStates.visible,
    runHistory: [
      { runId: 'run_a', createdAt: at(11, 5, 10, 0), citationState: 'cited', answerMentioned: true },
      { runId: 'run_b', createdAt: at(11, 7, 9, 15), citationState: 'cited', answerMentioned: false },
      { runId: 'run_c', createdAt: at(11, 7, 15, 40), citationState: 'cited', answerMentioned: true },
    ],
  })
  const menu = openEarlierChecksMenu()
  const items = menu.getAllByRole('menuitemradio')
  expect(items.map(item => plain(item.textContent))).toEqual([
    'Nov 7, 3:40 PM ESTMentioned · Latest',
    'Nov 7, 9:15 AM ESTNot mentioned',
    'Nov 5Mentioned',
  ])
  expect(plain(dialog.getByRole('button', { name: /Nov 7/ }).textContent)).toBe('Nov 7, 3:40 PM EST')
})

test('a mentioned answer states its verdict once, in mention wording', () => {
  const dialog = renderModal({
    answerSnippet: 'Citypoint Dental takes same-day emergency appointments.',
    answerMentioned: undefined,
    mentionState: 'mentioned',
    visibilityState: VisibilityStates['not-visible'],
    historyScope: 'provider',
    visibilityChangeLabel: 'Mentioned in the last 2 checks',
    // The summary the dashboard builds restates the verdict; the verdict row states it once.
    summary: 'Your brand or domain is mentioned in AI answers for "emergency dentist brooklyn".',
    runHistory: [],
  })
  expect(dialog.getAllByText('Mentions you').map(node => node.textContent)).toEqual(['Mentions you'])
  expect(dialog.getByText('Gemini')).toBeTruthy()
  expect(dialog.queryByText(/visible/i)).toBeNull()
})

test.each([
  {
    state: 'a recorded answer with no links',
    overrides: { answerSnippet: 'An answer that links nowhere.', answerMentioned: false, visibilityState: VisibilityStates['not-visible'] },
    copy: EVIDENCE_EMPTY_COPY.noSources,
  },
  {
    state: 'a check that recorded no answer',
    overrides: { answerSnippet: '', answerMentioned: false, visibilityState: VisibilityStates['not-visible'] },
    copy: EVIDENCE_EMPTY_COPY.sourcesNotRecorded,
  },
  {
    state: 'a query not checked yet',
    overrides: { answerSnippet: '', answerMentioned: undefined, visibilityState: 'pending' as const },
    copy: EVIDENCE_EMPTY_COPY.sourcesPending,
  },
])('the Sources tab is truthful and readable for $state', ({ overrides, copy }) => {
  const dialog = renderModal({ ...NO_SOURCES, ...overrides })
  const empty = dialog.getByText(copy)
  expect(empty.className).toContain('text-secondary')
  expect(empty.className).not.toContain('text-faint')
  expect(dialog.queryByText(/No source data/)).toBeNull()
})

test('an answer with neither a mention assessment nor sources says so plainly', () => {
  const dialog = renderModal({
    ...NO_SOURCES,
    answerSnippet: 'Recorded answer without an assessment.',
    answerMentioned: undefined,
    visibilityState: undefined,
    mentionedCompetitorDomains: [],
    recommendedCompetitors: [],
  })
  const empty = dialog.getByText(EVIDENCE_EMPTY_COPY.nothingRecorded)
  expect(empty.className).toContain('text-secondary')
  expect(dialog.queryByText(/visibility data/)).toBeNull()
})

test.each([
  { outcome: 'saved no answer', response: () => jsonResponse({ snapshots: [] }), note: 'This check saved no answer for this query.' },
  { outcome: 'cannot be loaded', response: () => jsonResponse({ error: { code: 'INTERNAL', message: 'boom' } }, 500), note: 'Could not load this check.' },
])('a past check that $outcome says so in place of its answer', async ({ response, note }) => {
  onTestFinished(mockFetch(response))
  const dialog = renderModal({ answerMentioned: true, visibilityState: VisibilityStates.visible, runHistory: twoChecks() })
  selectEarlierCheck(/^Nov 5(?!\d)/)
  const answer = await dialog.findByText(note)
  expect(answer.className).toContain('text-secondary')
  expect(dialog.queryByText('No answer text recorded for this check')).toBeNull()
  expect(plain(dialog.getByText(/^Viewing /).textContent)).toContain('Viewing Nov 5, 10:00 AM')
  expect(dialog.getByText('Mentions you')).toBeTruthy()
})
