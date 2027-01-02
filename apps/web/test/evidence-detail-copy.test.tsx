import { afterEach, expect, onTestFinished, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { VisibilityStates } from '@canonry/canonry-contracts'

import { EVIDENCE_EMPTY_COPY, EvidenceDetailModal, EvidenceDrawer } from '../src/components/layout/EvidenceDetailModal.js'
import { createDashboardFixture } from '../src/mock-data.js'
import type { CitationInsightVm, RunHistoryPoint } from '../src/view-models.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(cleanup)

// Some ICU builds put a narrow no-break space before AM/PM.
const plain = (text: string | null | undefined) => (text ?? '').replace(/\u202f/g, ' ')

/** A local wall-clock instant this year, so labels read the same in any test time zone. */
const at = (month: number, day: number, hour: number, minute: number) =>
  new Date(new Date().getFullYear(), month - 1, day, hour, minute).toISOString()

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

test('the drawer drops check history when a refreshed row belongs to another query', async () => {
  const { dashboard } = createDashboardFixture({})
  const project = dashboard.projects[0]!
  const first = { ...project.visibilityEvidence[0]!, runHistory: twoChecks(), answerMentioned: true }
  onTestFinished(mockFetch(() => jsonResponse({ snapshots: [{
    query: first.query, provider: first.provider, answerText: 'The earlier answer covered downtown offices.',
    citationState: 'not-cited', answerMentioned: false, citedDomains: [], groundingSources: [], searchQueries: [],
  }] })))
  const refresh = renderDrawer(first)
  fireEvent.click(screen.getAllByRole('button', { name: /^Check / })[0]!)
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
  fireEvent.click(screen.getByRole('button', { name: /^Check Nov 5/ }))
  await screen.findByText('Weekdays by appointment only.')
  refresh({ ...row, runHistory: checks.slice(1) })
  expect(screen.getByText('Weekdays by appointment only.')).toBeTruthy()
  expect(plain(screen.getByText(/^Viewing the check from/).textContent)).toContain('Nov 5, 10:00 AM · Mentioned')
  expect(screen.getByRole('button', { name: /^Check Nov 5/, pressed: true })).toBeTruthy()
  expect(screen.getByText(/Gemini · mentioned in this check/)).toBeTruthy()

  refresh({ ...row, runHistory: checks.slice(2) })
  expect(screen.getByText(row.answerSnippet)).toBeTruthy()
  expect(screen.getByRole('button', { name: /^Check Nov 7/, pressed: true })).toBeTruthy()
  expect(screen.queryByText(/^Viewing the check from/)).toBeNull()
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
  fireEvent.click(screen.getByRole('button', { name: /^Check Nov 5/ }))
  await screen.findByText(answer.answerText)
  expect(screen.getByText('Your brand or domain is mentioned in this answer')).toBeTruthy()

  rescored = true
  refresh({ ...row, runHistory: [first, { ...old, answerMentioned: false, mentionTransition: 'lost', visibilityTransition: 'lost' }, latest] })
  await screen.findByText('Your brand no longer appears in this answer')
  expect(screen.getByText(answer.answerText)).toBeTruthy()
  expect(screen.getByRole('button', { name: /^Check Nov 5: Not mentioned/, pressed: true })).toBeTruthy()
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
  const openCheck = () => fireEvent.click(screen.getByRole('button', { name: /^Check Nov 5/ }))
  openCheck()
  await started.promise
  expect(screen.getByText(/Loading this check/)).toBeTruthy()
  if (reason === 'refresh') refresh({ ...row, runHistory: row.runHistory.slice(1) })
  else fireEvent.click(screen.getByRole('button', { name: /Back to latest/ }))
  expect(screen.getByText(row.answerSnippet)).toBeTruthy()
  refresh(row)
  expect(screen.getByRole('button', { name: /^Check Nov 7/, pressed: true })).toBeTruthy()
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
  expect(screen.getByText('Matched in answer')).toBeTruthy()
  expect(screen.getByText(/The answer uses your name/)).toBeTruthy()
  // A newer assessment of that same check replaces the fetched explanation.
  refresh({
    ...row, answerSnippet: 'Citypoint in Brooklyn now requires appointments.', answerMentioned: true,
    runHistory: [...row.runHistory.slice(0, -1), { ...latest, location: 'Brooklyn', answerMentioned: true, mentionTransition: 'mentioned', visibilityTransition: 'lost' }],
  })
  expect(screen.getByText('Your brand or domain is mentioned in this answer')).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: /^Check Nov 5/ })[1]!)
  await screen.findByText('Walk-ins welcome in Brooklyn.')
  expect(screen.getByRole('button', { name: /Check .*Brooklyn/, pressed: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Check .*Queens/ }))
  await screen.findByText('Walk-ins welcome in Queens.')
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
  expect(dialog.getByText('Check history')).toBeTruthy()
  const chips = dialog.getAllByRole('button', { name: /^Check / })
  expect(chips.map(chip => plain(chip.textContent))).toEqual(['Nov 5', 'Nov 7, 9:15 AM', 'Nov 7, 3:40 PM'])
  expect(chips.map(chip => plain(chip.getAttribute('aria-label')))).toEqual([
    'Check Nov 5: Mentioned',
    'Check Nov 7, 9:15 AM: Not mentioned',
    'Check Nov 7, 3:40 PM: Mentioned',
  ])
})

test('a mentioned answer states its verdict once, in mention wording', () => {
  const dialog = renderModal({
    answerSnippet: 'Citypoint Dental takes same-day emergency appointments.',
    answerMentioned: undefined,
    mentionState: 'mentioned',
    visibilityState: VisibilityStates['not-visible'],
    historyScope: 'provider',
    visibilityChangeLabel: 'Mentioned in the last 2 checks',
    // The summary the dashboard builds restates the verdict; the hero already says it.
    summary: 'Your brand or domain is mentioned in AI answers for "emergency dentist brooklyn".',
    runHistory: [],
  })
  expect(dialog.getAllByText(/Your brand or domain is mentioned/).map(node => node.textContent)).toEqual([
    'Your brand or domain is mentioned in this answer',
  ])
  expect(dialog.getByText('Gemini · mentioned in the last 2 checks')).toBeTruthy()
  expect(dialog.getByText('Why you\'re mentioned')).toBeTruthy()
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
  fireEvent.click(dialog.getByRole('button', { name: 'Sources', exact: true }))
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
  fireEvent.click(dialog.getAllByRole('button', { name: /^Check / })[0]!)
  const answer = await dialog.findByText(note)
  expect(answer.className).toContain('text-secondary')
  expect(dialog.queryByText('No answer text recorded for this check')).toBeNull()
  expect(plain(dialog.getByText(/^Viewing the check from/).textContent)).toContain('Viewing the check from Nov 5, 10:00 AM · Mentioned')
})
