import { afterEach, expect, onTestFinished, test } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { CitationStates, VisibilityStates } from '@canonry/canonry-contracts'

import { EvidenceDetailModal } from '../src/components/layout/EvidenceDetailModal.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(cleanup)

const REASON = 'The answer uses your name, but sentiment found it is about something else, so it does not count as a mention.'

test('an answer whose name match sentiment judged wrong-subject reads as a different subject, with the reason', () => {
  const project = createDashboardFixture({}).dashboard.projects[0]!
  render(<EvidenceDetailModal project={project} onClose={() => {}} evidence={{
    ...project.visibilityEvidence[0]!,
    answerSnippet: 'Acme Hardware on Main Street sells lumber.',
    answerMentioned: false,
    visibilityState: 'not-visible',
    matchedTerms: ['Acme'],
    mentionIdentity: 'wrong-subject',
    runHistory: [],
  }} />)

  const dialog = within(screen.getByRole('dialog'))
  // The status says why the name does not count beside the mention status, with the reason behind its tooltip trigger.
  const trigger = dialog.getByRole('button', { name: 'Different subject' })
  expect(dialog.getAllByText('Different subject')).toHaveLength(1)
  fireEvent.click(trigger)
  expect(screen.getByRole('tooltip').textContent).toBe(REASON)
  expect(dialog.getByText('Doesn\u2019t mention you')).toBeTruthy()
  // The matched name stays visible as evidence in the highlighted answer prose.
  expect(dialog.getByText('Acme', { selector: 'mark.answer-highlight-brand' })).toBeTruthy()
})


test.each([
  { mode: 'current', citationState: CitationStates.cited },
  { mode: 'current', citationState: CitationStates['not-cited'] },
  { mode: 'auto-fetched', citationState: CitationStates.cited },
  { mode: 'historical', citationState: CitationStates.cited },
] as const)('$mode $citationState evidence without a mention assessment remains unmeasured', async ({ mode, citationState }) => {
  const project = createDashboardFixture().dashboard.projects[0]!
  const seed = project.visibilityEvidence[0]!
  const source = 'https://example.com/recorded-source'
  onTestFinished(mockFetch(() => jsonResponse({ snapshots: [{
    query: seed.query, provider: seed.provider,
    citationState,
    answerText: 'Recorded answer without a mention assessment.',
    citedDomains: ['example.com'], citedUrls: [source], groundingSources: [], searchQueries: [],
  }] })))
  render(<EvidenceDetailModal project={project} onClose={() => {}} evidence={{
    ...seed, citationState,
    answerSnippet: mode === 'auto-fetched' ? '' : mode === 'historical' ? 'Latest measured answer.' : 'Recorded answer without a mention assessment.',
    answerMentioned: mode === 'historical' ? true : undefined,
    visibilityState: mode === 'historical' ? VisibilityStates.visible : undefined,
    matchedTerms: [], mentionIdentity: null,
    citedDomains: ['example.com'], evidenceUrls: [source], groundingSources: [],
    runHistory: mode === 'current' ? [] : [
      { runId: 'earlier', createdAt: '2026-09-01T12:00:00Z', citationState },
      { runId: 'latest', createdAt: '2026-09-28T12:00:00Z', citationState },
    ],
  }} />)
  if (mode === 'historical') {
    fireEvent.click(screen.getByRole('button', { name: /Sep 28/ }))
    const history = screen.getAllByRole('menuitemradio', { name: /Mention not measured/ })
    expect(history).toHaveLength(2)
    fireEvent.click(screen.getByRole('menuitemradio', { name: /^Sep 1(?!\d)/ }))
  }
  await screen.findByText('Recorded answer without a mention assessment.')
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText('Mention not measured')).toBeTruthy()
  expect(dialog.queryByText('Doesn\u2019t mention you')).toBeNull()
  expect(dialog.queryByText('Mentions you')).toBeNull()
  expect(dialog.queryByText('None of these appear in the answer text.')).toBeNull()
  expect(dialog.getByRole('link', { name: '/recorded-source' }).getAttribute('href')).toBe(source)
})

test.each([
  { answerMentioned: false, visibilityState: VisibilityStates.visible, expected: 'Doesn\u2019t mention you', absent: 'Mentions you' },
  { answerMentioned: true, visibilityState: VisibilityStates['not-visible'], expected: 'Mentions you', absent: 'Doesn\u2019t mention you' },
])('the recorded boolean $answerMentioned wins over a stale legacy mention state', ({ answerMentioned, visibilityState, expected, absent }) => {
  const project = createDashboardFixture().dashboard.projects[0]!
  render(<EvidenceDetailModal project={project} onClose={() => {}} evidence={{
    ...project.visibilityEvidence[0]!, answerSnippet: 'An independently assessed answer.',
    citationState: answerMentioned ? CitationStates['not-cited'] : CitationStates.cited,
    answerMentioned, visibilityState, mentionIdentity: null, runHistory: [],
  }} />)
  const dialog = within(screen.getByRole('dialog'))
  expect(dialog.getByText(expected)).toBeTruthy()
  expect(dialog.queryByText(absent)).toBeNull()
})
