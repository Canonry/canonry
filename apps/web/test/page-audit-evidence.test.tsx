import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { PageAuditEvidence } from '../src/components/project/PageAuditEvidence.js'

afterEach(cleanup)

test('connects a page score to its exact audit findings and fixes', () => {
  render(
    <PageAuditEvidence
      audit={{
        state: 'ready',
        project: 'citypoint',
        runId: 'run_1',
        complete: true,
        termination: null,
        nodeKey: 'page_services',
        url: 'https://citypoint.example/services',
        auditState: 'complete',
        auditScore: 42,
        evidenceState: 'complete',
        factors: [
          {
            id: 'content-depth',
            name: 'Content depth',
            weight: 12,
            score: 20,
            status: 'fail',
            applicable: true,
            findings: [{ type: 'missing', code: 'content-depth.word-count.low', message: 'Only 120 words were found.' }],
            recommendations: ['Answer the key questions visitors ask on this page.'],
          },
          {
            id: 'structured-data',
            name: 'Structured data',
            weight: 10,
            score: 90,
            status: 'pass',
            applicable: true,
            findings: [{ type: 'found', code: 'structured-data.present', message: 'Valid schema was found.' }],
            recommendations: [],
          },
        ],
        criticalDefects: [{
          id: 'missing-h1',
          severity: 'critical',
          detail: 'No H1 tag was found.',
          recommendation: 'Add one descriptive H1.',
        }],
      }}
      isLoading={false}
      error={null}
      onRetry={vi.fn()}
    />,
  )

  expect(screen.getByText('Critical problem')).not.toBeNull()
  expect(screen.getByText('Not part of the score')).not.toBeNull()
  expect(screen.getByText('No H1 tag was found.')).not.toBeNull()
  expect(screen.getByText('Add one descriptive H1.')).not.toBeNull()
  const factorHeading = screen.getByText('Enough detail')
  expect(factorHeading.getAttribute('title')).toBe('Content depth')
  const factorRow = factorHeading.closest('li')!
  expect(within(factorRow).getByText('20 of 100')).not.toBeNull()
  expect(within(factorRow).getByText('Only 120 words were found.')).not.toBeNull()
  expect(within(factorRow).getByText('Answer the key questions visitors ask on this page.')).not.toBeNull()
  expect(screen.queryByText('Structured data')).toBeNull()
  expect(screen.getByRole('link', { name: 'Open the page' }).getAttribute('href')).toBe('https://citypoint.example/services')
})

test('a critical defect stays visible without expanding anything', () => {
  // Critical defects render first in the .fixes list, even when weak checks
  // are truncated behind "Show all N checks".
  render(
    <PageAuditEvidence
      audit={{
        state: 'ready', project: 'citypoint', runId: 'run_1', complete: true, termination: null,
        nodeKey: 'page_home', url: 'https://citypoint.example/',
        auditState: 'complete', auditScore: 42, evidenceState: 'complete',
        factors: [
          {
            id: 'structured-data', name: 'Structured data', weight: 10, score: 50,
            status: 'partial', applicable: true, findings: [], recommendations: [],
          },
          {
            id: 'content-depth', name: 'Content depth', weight: 12, score: 20,
            status: 'fail', applicable: true, findings: [], recommendations: [],
          },
          {
            id: 'faq-content', name: 'FAQ Content', weight: 8, score: 40,
            status: 'partial', applicable: true, findings: [], recommendations: [],
          },
          {
            id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 4, score: 30,
            status: 'fail', applicable: true, findings: [], recommendations: [],
          },
        ],
        criticalDefects: [{
          id: 'missing-h1', severity: 'critical',
          detail: 'No H1 tag was found.', recommendation: 'Add one descriptive H1.',
        }],
      }}
      isLoading={false}
      error={null}
      onRetry={vi.fn()}
    />,
  )

  expect(screen.getByText('Critical problem')).not.toBeNull()
  expect(screen.getByText('No H1 tag was found.')).not.toBeNull()
  expect(screen.getByText('Add one descriptive H1.')).not.toBeNull()
  // Weak checks sort weakest first and show 3 initially.
  expect(screen.getByText('Enough detail')).not.toBeNull()
  expect(screen.getByText('AI crawlers let in')).not.toBeNull()
  expect(screen.getByText('FAQ section')).not.toBeNull()
  expect(screen.queryByText('Structured data')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show all 4 checks' }))
  expect(screen.getByText('Structured data')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'Show fewer' })).not.toBeNull()
})

test('labels legacy page evidence as scores-only instead of claiming there were no findings', () => {
  render(
    <PageAuditEvidence
      audit={{
        state: 'ready',
        project: 'citypoint',
        runId: 'run_old',
        complete: true,
        termination: null,
        nodeKey: 'page_home',
        url: 'https://citypoint.example/',
        auditState: 'complete',
        auditScore: 61,
        evidenceState: 'scores-only',
        factors: [{
          id: 'content-depth',
          name: 'Content depth',
          weight: 12,
          score: 35,
          status: 'fail',
          applicable: null,
          findings: [],
          recommendations: [],
        }],
        criticalDefects: [],
      }}
      isLoading={false}
      error={null}
      onRetry={vi.fn()}
    />,
  )

  expect(screen.getByText(/saved only the scores, not the findings/i)).not.toBeNull()
  expect(screen.getByText('Enough detail').getAttribute('title')).toBe('Content depth')
  expect(screen.getByText('This scan did not save the findings here.')).not.toBeNull()
  expect(screen.queryByText(/Every check passes/)).toBeNull()
})

test('does not infer a clean page from a legacy scan with only passing scores', () => {
  render(
    <PageAuditEvidence
      audit={{
        state: 'ready', project: 'citypoint', runId: 'run_old', complete: true, termination: null,
        nodeKey: 'page_home', url: 'https://citypoint.example/', auditState: 'complete', auditScore: 90,
        evidenceState: 'scores-only', criticalDefects: [],
        factors: [{
          id: 'structured-data', name: 'Structured data', weight: 10, score: 90,
          status: 'pass', applicable: null, findings: [], recommendations: [],
        }],
      }}
      isLoading={false}
      error={null}
      onRetry={vi.fn()}
    />,
  )

  expect(screen.getByText(/saved only the score\. Scan again to see findings\./i)).not.toBeNull()
  expect(screen.queryByText(/Every check passes or does not apply/)).toBeNull()
})

test('announces loading findings without claiming the page has none', () => {
  render(<PageAuditEvidence audit={undefined} isLoading error={null} onRetry={vi.fn()} />)

  expect(screen.getByRole('status').textContent).toBe('Loading findings…')
  expect(screen.queryByText('No findings are available for this page.')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
})

test('shows a truthful retry state when page audit evidence cannot be loaded', () => {
  const onRetry = vi.fn()
  render(<PageAuditEvidence audit={undefined} isLoading={false} error={new Error('offline')} onRetry={onRetry} />)

  expect(screen.getByRole('alert').textContent).toContain('Findings could not be loaded.')
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(onRetry).toHaveBeenCalledOnce()
})

test('renders repeated finding codes as distinct occurrences without duplicate React keys', () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)

  render(
    <PageAuditEvidence
      audit={{
        state: 'ready', project: 'citypoint', runId: 'run_1', complete: true, termination: null,
        nodeKey: 'page_home', url: 'https://citypoint.example/', auditState: 'complete', auditScore: 20,
        evidenceState: 'complete', criticalDefects: [],
        factors: [{
          id: 'ai-crawler-access', name: 'AI crawler access', weight: 20, score: 20,
          status: 'fail', applicable: true, recommendations: [],
          findings: [
            { type: 'missing', code: 'ai-crawler-access.crawler.blocked', message: 'GPTBot is blocked.' },
            { type: 'missing', code: 'ai-crawler-access.crawler.blocked', message: 'ClaudeBot is blocked.' },
          ],
        }],
      }}
      isLoading={false}
      error={null}
      onRetry={vi.fn()}
    />,
  )

  expect(screen.getByText('GPTBot is blocked.')).not.toBeNull()
  expect(screen.getByText('ClaudeBot is blocked.')).not.toBeNull()
  expect(consoleError.mock.calls.flat().join(' ')).not.toContain('same key')
  consoleError.mockRestore()
})

test('quotes each place a page names another Property, between the problem and its fix', () => {
  render(
    <PageAuditEvidence
      audit={{
        state: 'ready', project: 'portfolio', runId: 'run_1', complete: true, termination: null,
        nodeKey: 'page_ridge', url: 'https://apartments.example.com/ridge/', auditState: 'complete', auditScore: 41,
        evidenceState: 'complete', factors: [],
        criticalDefects: [{
          id: 'names-another-entity',
          severity: 'critical',
          detail: 'The FAQ names Westshore, another Property.',
          recommendation: 'Name only this Property in its FAQ, title and H1.',
          evidence: [
            { field: 'faq-answer', question: 'Is there a shuttle?', entityKey: 'westshore', entityName: 'Westshore', snippet: 'Residents of Westshore ride free.' },
            { field: 'faq-question', entityKey: 'westshore', entityName: 'Westshore', snippet: 'Can Westshore residents use the gym?' },
            { field: 'title', entityKey: 'westshore', entityName: 'Westshore', snippet: 'Ridge and Westshore apartments' },
            { field: 'meta-keywords', entityKey: 'westshore', entityName: 'Westshore', snippet: 'westshore' },
          ],
        }],
      }}
      isLoading={false}
      error={null}
      onRetry={vi.fn()}
    />,
  )

  const defect = screen.getByText('The FAQ names Westshore, another Property.').closest('li')!
  const places = Array.from(defect.querySelectorAll('small[data-quote]')).map(item => item.textContent)
  expect(places).toEqual([
    'FAQ answer to “Is there a shuttle?” “Residents of Westshore ride free.”',
    'FAQ “Can Westshore residents use the gym?”',
    'Title “Ridge and Westshore apartments”',
    // A place a newer engine reports is still shown, in plain words.
    'Page text “westshore”',
  ])
  expect(within(defect).getByText('Name only this Property in its FAQ, title and H1.')).not.toBeNull()
})
