import React, { type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'

import { ENGINE_SETTINGS_COPY, ProjectEngineSettingsSection } from '../src/components/project/ProjectEngineSettingsSection.js'
import { getToasts, resetToasts } from '../src/lib/toast-store.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { mockFetch, jsonResponse } from './mock-fetch.js'

vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return {
    ...actual,
    useRouter: () => ({}),
    Link: ({ children, to, hash, className }: { children: ReactNode; to: string; hash?: string; className?: string }) => (
      <a href={hash ? `${to}#${hash}` : to} className={className}>{children}</a>
    ),
  }
})

afterEach(() => { cleanup(); resetToasts() })

function rowTrigger(id: string): HTMLButtonElement {
  return document.getElementById(id)?.querySelector('button') as HTMLButtonElement
}

function rowPanel(id: string): HTMLElement {
  return document.getElementById(id)?.querySelector('[data-opened]') as HTMLElement
}

function openRow(id: string): HTMLElement {
  fireEvent.click(rowTrigger(id))
  return rowPanel(id)
}

test('retains unavailable selections when every connection is removed and allows returning to automatic selection', async () => {
  const onSave = renderSection(undefined, { name: 'demo', providers: ['gemini'], providerModels: {} }, { ...settings, providers: settings.providers.map(provider => ({ ...provider, configured: false })) })
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  expect(rowTrigger('g-gemini').textContent).toContain('Not configured, skipped')

  const geminiPanel = openRow('g-gemini')
  expect(within(geminiPanel).getByRole('link', { name: 'Manage connection' })).toBeTruthy()

  const allPanel = openRow('g-all')
  fireEvent.change(within(allPanel).getByRole('combobox', { name: 'AI checks ask' }), { target: { value: 'all' } })
  fireEvent.click(within(allPanel).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: [], providerModels: {} }))
})

test('an empty custom model draft must be corrected before saving', async () => {
  const onSave = renderSection(undefined, { name: 'demo', providers: ['gemini'], providerModels: {} })
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  const panel = openRow('g-gemini')
  fireEvent.change(within(panel).getByLabelText('Model'), { target: { value: '__custom__' } })
  fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
  expect(await within(panel).findByRole('alert')).toHaveProperty('textContent', 'Enter a custom model ID or use the instance setting.')
  expect(onSave).not.toHaveBeenCalled()
})

const settings = {
  providers: [{ name: 'gemini', displayName: 'Gemini', configured: true }, { name: 'openai', displayName: 'OpenAI', configured: false }],
  providerCatalog: [
    { name: 'gemini', displayName: 'Gemini', mode: 'api', modelConfigurable: true, defaultModel: 'gemini-2.5-flash', knownModels: [{ id: 'gemini-2.5-pro', displayName: 'Gemini 2.5 Pro', tier: 'flagship' }], modelValidationPattern: { source: '^gemini-', flags: '' }, modelValidationHint: 'Use a Gemini model ID.' },
    { name: 'cdp:chatgpt', displayName: 'ChatGPT (Browser)', mode: 'browser', modelConfigurable: false, defaultModel: 'chatgpt-web', knownModels: [], modelValidationPattern: { source: '.', flags: '' }, modelValidationHint: 'Detected from browser.' },
  ],
  google: { configured: false }, bing: { configured: false },
}

function renderSection(onSave = vi.fn().mockResolvedValue(undefined), project: Omit<React.ComponentProps<typeof ProjectEngineSettingsSection>['project'], 'configRevision'> = { name: 'demo', providers: [], providerModels: {} }, catalogue = settings, saved: { planVersion?: number; schedule?: Record<string, unknown>; scheduleWrites?: unknown[] } = {}) {
  const restore = mockFetch((url, init) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/settings')) return jsonResponse(catalogue)
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: saved.planVersion ? { plan: { schemaVersion: saved.planVersion } } : null })
    if (path.endsWith('/schedule') && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      saved.scheduleWrites?.push(body)
      return jsonResponse(body)
    }
    if (path.endsWith('/schedule')) return saved.schedule ? jsonResponse(saved.schedule) : jsonResponse({ error: { code: 'NOT_FOUND', message: 'No schedule' } }, 404)
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  function Harness() {
    const [current, setCurrent] = React.useState(project)
    return (
      <ProjectEngineSettingsSection
        project={{ ...current, configRevision: 4 }}
        onSave={async (next) => {
          await onSave(next)
          setCurrent(prev => ({ ...prev, providers: next.providers, providerModels: next.providerModels }))
        }}
      />
    )
  }
  render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>)
  return onSave
}

const openRouterSettings = {
  ...settings,
  providers: [...settings.providers, { name: 'openrouter', displayName: 'OpenRouter', configured: true }],
  providerCatalog: [...settings.providerCatalog, {
    name: 'openrouter', displayName: 'OpenRouter', mode: 'api', modelConfigurable: true,
    defaultModel: '', knownModels: [
      { id: 'google/gemini-model', displayName: 'Gemini Model', tier: 'standard' },
      { id: 'anthropic/claude-model', displayName: 'Claude Model', tier: 'flagship' },
    ], modelValidationPattern: { source: '^[a-z0-9._-]+/[a-z0-9._:-]+$', flags: '' }, modelValidationHint: 'Use a vendor/model ID.',
  }],
}

test.each([
  { label: 'without OpenRouter', catalogue: settings },
  { label: 'with OpenRouter beside a direct engine', catalogue: openRouterSettings },
])('explains future connections in Which engines help copy, $label', async ({ catalogue }) => {
  renderSection(undefined, undefined, catalogue)
  await waitFor(() => expect(rowTrigger('g-all')).toBeTruthy())
  expect(screen.getByRole('heading', { name: 'AI engines' })).toBeTruthy()
  expect(rowTrigger('g-all').textContent).toContain('All connected')

  const panel = openRow('g-all')
  expect(within(panel).getByRole('combobox', { name: 'AI checks ask' })).toBeTruthy()
  expect(within(panel).getByText('Every connected engine includes ones you connect later. OpenRouter models and search answers run only where you turn them on')).toBeTruthy()
})

test('leads with choosing models when OpenRouter is the only connection', async () => {
  const openRouterOnly = { ...openRouterSettings, providers: [{ name: 'openrouter', displayName: 'OpenRouter', configured: true }] }
  const onSave = renderSection(undefined, undefined, openRouterOnly)
  await waitFor(() => expect(rowTrigger('g-all')).toBeTruthy())
  expect(rowTrigger('g-all').textContent).toContain('0 picked')

  const panel = openRow('g-all')
  expect(within(panel).getByText('Search answer services and OpenRouter models run only where you turn them on. A direct engine connected later in Settings can run too.')).toBeTruthy()
  expect(within(panel).queryByRole('combobox', { name: 'AI checks ask' })).toBeNull()
  expect((within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)

  fireEvent.click(within(panel).getByRole('button', { name: 'Choose OpenRouter models' }))
  fireEvent.click(within(panel).getByRole('checkbox', { name: 'Claude Model' }))
  fireEvent.click(within(panel).getByRole('button', { name: 'Add 1 model' }))

  await waitFor(() => expect(rowTrigger('g-openrouter:anthropic/claude-model')).toBeTruthy())
  expect(within(panel).getByRole('button', { name: 'Add OpenRouter models' })).toBeTruthy()
  fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['openrouter:anthropic/claude-model'], providerModels: {} }))
})

test('shows only the saved OpenRouter models, with Add OpenRouter models, once some are chosen', async () => {
  const openRouterOnly = { ...openRouterSettings, providers: [{ name: 'openrouter', displayName: 'OpenRouter', configured: true }] }
  renderSection(undefined, { name: 'demo', providers: ['openrouter:google/gemini-model'], providerModels: {} }, openRouterOnly)
  await waitFor(() => expect(rowTrigger('g-openrouter:google/gemini-model')).toBeTruthy())
  expect(rowTrigger('g-openrouter:google/gemini-model').textContent).toContain('Gemini Model via OpenRouter')
  expect(rowTrigger('g-all').textContent).toContain('1 picked')
  const panel = openRow('g-all')
  expect(within(panel).getByRole('button', { name: 'Add OpenRouter models' })).toBeTruthy()
})

test('adds several concrete OpenRouter models beside direct Gemini, without selecting the connection', async () => {
  const onSave = renderSection(undefined, { name: 'demo', providers: [], providerModels: {} }, openRouterSettings)
  await waitFor(() => expect(rowTrigger('g-all')).toBeTruthy())
  const panel = openRow('g-all')
  fireEvent.click(within(panel).getByRole('button', { name: 'Choose OpenRouter models' }))
  fireEvent.click(within(panel).getByRole('checkbox', { name: 'Gemini Model' }))
  fireEvent.change(within(panel).getByRole('searchbox', { name: 'Search OpenRouter models' }), { target: { value: 'claude' } })
  fireEvent.click(within(panel).getByRole('checkbox', { name: 'Claude Model' }))

  const save = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.click(within(panel).getByRole('button', { name: 'Add 2 models' }))
  await waitFor(() => expect(rowTrigger('g-openrouter:google/gemini-model')).toBeTruthy())
  expect(rowTrigger('g-openrouter:anthropic/claude-model')).toBeTruthy()
  expect(save.disabled).toBe(false)

  fireEvent.click(save)
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({
    expectedConfigRevision: 4,
    providers: ['gemini', 'openrouter:google/gemini-model', 'openrouter:anthropic/claude-model'],
    providerModels: {},
  }))
  expect(getToasts().map(t => t.title)).toContain(ENGINE_SETTINGS_COPY.saved)
})

test('saving an engine model updates the row, confirms with toast, and keeps future edits saveable', async () => {
  const onSave = renderSection(undefined, { name: 'demo', providers: ['gemini'], providerModels: {} })
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  const panel = openRow('g-gemini')
  fireEvent.change(within(panel).getByLabelText('Model'), { target: { value: 'gemini-2.5-pro' } })
  fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))

  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['gemini'], providerModels: { gemini: 'gemini-2.5-pro' } }))
  await waitFor(() => expect(rowTrigger('g-gemini').getAttribute('aria-expanded')).toBe('false'))
  expect(rowTrigger('g-gemini').textContent).toContain('gemini-2.5-pro')
  expect(getToasts().map(t => t.title)).toContain(ENGINE_SETTINGS_COPY.saved)

  const reopened = openRow('g-gemini')
  fireEvent.change(within(reopened).getByLabelText('Model'), { target: { value: '__inherit__' } })
  expect((within(reopened).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false)
})

test('a failed save shows the error and no confirmation', async () => {
  const onSave = renderSection(vi.fn().mockRejectedValue(new Error('Project update refused')), { name: 'demo', providers: ['gemini'], providerModels: {} })
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  const panel = openRow('g-gemini')
  fireEvent.change(within(panel).getByLabelText('Model'), { target: { value: 'gemini-2.5-pro' } })
  fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))

  expect((await within(panel).findByRole('alert')).textContent).toBe('Project update refused')
  expect(onSave).toHaveBeenCalledTimes(1)
  expect(getToasts()).toEqual([])
})

test('Sentiment says where answers go before it is turned on, and rates a past check only once its cost is confirmed', async () => {
  const disclosure = 'Enabling sends the text of each stored answer to TypeSafe.'
  const writes: Array<{ path: string; body: unknown }> = []
  let enabled = false
  let administrator = false
  let refused = true
  onTestFinished(mockFetch((url, init) => {
    const { pathname, searchParams } = new URL(url)
    const path = pathname.replace(/^\/api\/v1(\/projects\/demo)?/, '')
    if (init?.method !== 'GET') writes.push({ path, body: JSON.parse(String(init?.body)) })
    switch (path) {
      case '/settings': return jsonResponse(settings)
      case '/measurement-setup': case '/measurement-plan': return jsonResponse({ active: null, draft: null })
      case '/sentiment/settings':
        if (init?.method === 'PUT') enabled = true
        return jsonResponse({ enabled, installEnabled: true, ready: true, readinessReasons: [], disclosure, actions: { configure: administrator, backfill: administrator && enabled } })
      case '/runs': return jsonResponse([
        { id: 'check-9', status: 'completed', finishedAt: '2026-12-09T15:00:00.000Z' },
        { id: 'check-8', status: 'failed', finishedAt: '2026-12-08T15:00:00.000Z' },
      ])
      case '/sentiment/backfill-preview':
        expect(Object.fromEntries(searchParams)).toEqual({ mode: 'auto', scope: 'project', queryClass: 'branded', runId: 'check-9' })
        return jsonResponse({ previewToken: 'token-1', eligibleAssessments: 24, alreadyClassified: 6, estimatedCostUsd: 0.18 })
      case '/sentiment/backfills':
        if (refused) return jsonResponse({ error: { code: 'CONFLICT', message: 'The check changed. Review it again.' } }, 409)
        return jsonResponse({ id: 'job-1' })
      default: throw new Error(`Unexpected request: ${path}`)
    }
  }))
  const open = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    onTestFinished(() => client.clear())
    render(<QueryClientProvider client={client}><ProjectEngineSettingsSection showMeasuring project={{ name: 'demo', providers: [], providerModels: {}, configRevision: 4 }} onSave={vi.fn()} /></QueryClientProvider>)
  }

  // Someone who cannot turn it on reads what it does, with no button and no notice.
  open()
  await waitFor(() => expect(rowTrigger('m-tone').textContent).toContain('Off'))
  expect(within(openRow('m-tone')).queryByText(disclosure)).toBeNull()
  expect(within(rowPanel('m-tone')).queryByRole('button', { name: 'Turn on' })).toBeNull()
  cleanup()

  administrator = true
  open()
  await waitFor(() => expect(rowTrigger('m-tone').textContent).toContain('Off'))
  const row = within(openRow('m-tone'))
  expect(row.getByText(disclosure)).toBeTruthy()
  fireEvent.click(row.getByRole('button', { name: 'Turn on' }))
  fireEvent.click(await row.findByRole('button', { name: 'Rate past checks' }))
  const checks = row.getByRole<HTMLSelectElement>('combobox', { name: 'Saved check' })
  await waitFor(() => expect([...checks.options].map(option => option.value)).toEqual(['', 'check-9']))
  fireEvent.change(checks, { target: { value: 'check-9' } })
  fireEvent.click(row.getByRole('button', { name: 'Review past check' }))
  expect((await row.findByText(/24 answers to rate/)).textContent).toBe('24 answers to rate (6 already rated) · estimated cost $0.18.')
  expect(writes).toEqual([{ path: '/sentiment/settings', body: { enabled: true } }])

  // A refusal keeps the review and its request key, so a second Confirm is the same request.
  fireEvent.click(row.getByRole('button', { name: 'Confirm' }))
  expect(await row.findByText('The check changed. Review it again.')).toBeTruthy()
  expect(getToasts()).toEqual([])
  refused = false
  fireEvent.click(row.getByRole('button', { name: 'Confirm' }))
  await waitFor(() => expect(getToasts()).toEqual([expect.objectContaining({ title: 'Rating past checks started', detail: 'Each rating is saved when it is done.' })]))
  const [first, second] = writes.slice(1)
  expect(first).toEqual({ path: '/sentiment/backfills', body: { previewToken: 'token-1', idempotencyKey: expect.any(String) } })
  expect(second).toEqual(first)
  expect(writes).toHaveLength(3)
})

test('manual OpenRouter models remain selectable after saving and classifier-only routes are refused', async () => {
  const onSave = renderSection(undefined, { name: 'demo', providers: ['openrouter:vendor/saved-model'], providerModels: {} }, {
    ...settings, providers: [...settings.providers, { name: 'openrouter', displayName: 'OpenRouter', configured: true }],
    providerCatalog: [...settings.providerCatalog, { name: 'openrouter', displayName: 'OpenRouter', mode: 'api', modelConfigurable: true, defaultModel: '', knownModels: [], modelValidationPattern: { source: '^[a-z0-9._-]+/[a-z0-9._:-]+$', flags: '' }, modelValidationHint: 'Use a vendor/model ID.' }],
  })
  await waitFor(() => expect(rowTrigger('g-openrouter:vendor/saved-model')).toBeTruthy())
  const allPanel = openRow('g-all')
  fireEvent.click(within(allPanel).getByRole('button', { name: 'Add OpenRouter models' }))
  expect(within(allPanel).getByText(/^Couldn't load OpenRouter's model list\./).textContent)
    .toBe("Couldn't load OpenRouter's model list. Check the OpenRouter key in Settings, or enter a model ID below.")
  expect(within(allPanel).queryByText(/No models match/)).toBeNull()
  fireEvent.change(within(allPanel).getByRole('textbox', { name: 'Model ID' }), { target: { value: 'typesafe/jev-1.13' } })
  fireEvent.click(within(allPanel).getByRole('button', { name: 'Add ID' }))
  expect(within(allPanel).getByRole('alert').textContent).toContain('fixed vendor/model slug')
  fireEvent.change(within(allPanel).getByRole('textbox', { name: 'Model ID' }), { target: { value: 'vendor/new-model' } })
  fireEvent.click(within(allPanel).getByRole('button', { name: 'Add ID' }))
  fireEvent.click(within(allPanel).getByRole('button', { name: 'Add 1 model' }))
  fireEvent.click(within(allPanel).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['openrouter:vendor/saved-model', 'openrouter:vendor/new-model'], providerModels: {} }))
})

test('automatic providers serialize as an empty list and choose mode materializes configured engines', async () => {
  const onSave = renderSection()
  await waitFor(() => expect(rowTrigger('g-all')).toBeTruthy())
  const panel = openRow('g-all')
  const mode = within(panel).getByRole('combobox', { name: 'AI checks ask' }) as HTMLSelectElement
  expect(mode.value).toBe('all')
  act(() => { fireEvent.change(mode, { target: { value: 'picked' } }) })
  act(() => { fireEvent.click(within(panel).getByRole('button', { name: 'Save' })) })
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['gemini'], providerModels: {} }))
})

test('inherit deletes only the selected provider override and custom models remain editable', async () => {
  const onSave = renderSection(undefined, { name: 'demo', providers: ['gemini'], providerModels: { gemini: 'gemini-custom' } })
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  const panel = openRow('g-gemini')
  const input = await within(panel).findByLabelText('Custom model ID') as HTMLInputElement
  act(() => { fireEvent.change(input, { target: { value: 'gemini-next' } }) })
  act(() => { fireEvent.click(within(panel).getByRole('button', { name: 'Save' })) })
  await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ expectedConfigRevision: 4, providers: ['gemini'], providerModels: { gemini: 'gemini-next' } }))

  const reopened = openRow('g-gemini')
  const select = within(reopened).getByLabelText('Model')
  act(() => { fireEvent.change(select, { target: { value: '__inherit__' } }) })
  act(() => { fireEvent.click(within(reopened).getByRole('button', { name: 'Save' })) })
  await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ expectedConfigRevision: 4, providers: ['gemini'], providerModels: {} }))
})

test('choosing Custom for a known-model override enters custom mode with an empty draft', async () => {
  renderSection(undefined, { name: 'demo', providers: ['gemini'], providerModels: { gemini: 'gemini-2.5-pro' } })
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  const panel = openRow('g-gemini')
  const select = within(panel).getByLabelText('Model') as HTMLSelectElement
  expect(select.value).toBe('gemini-2.5-pro')
  expect(within(panel).queryByLabelText('Custom model ID')).toBeNull()
  act(() => { fireEvent.change(select, { target: { value: '__custom__' } }) })
  const input = await within(panel).findByLabelText('Custom model ID') as HTMLInputElement
  expect(input.value).toBe('')
})

test('save drops overrides for engines that are not selected', async () => {
  const onSave = renderSection(undefined, { name: 'demo', providers: ['gemini'], providerModels: { gemini: 'gemini-2.5-pro', openai: 'gpt-5-mini' } })
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  const panel = openRow('g-gemini')
  act(() => { fireEvent.change(within(panel).getByLabelText('Model'), { target: { value: '__custom__' } }) })
  act(() => { fireEvent.change(within(panel).getByLabelText('Custom model ID'), { target: { value: 'gemini-2.5-flash-latest' } }) })
  act(() => { fireEvent.click(within(panel).getByRole('button', { name: 'Save' })) })
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({
    expectedConfigRevision: 4,
    providers: ['gemini'],
    providerModels: { gemini: 'gemini-2.5-flash-latest' },
  }))
})

test('a background project refetch does not clobber in-progress edits', async () => {
  const onSave = vi.fn().mockResolvedValue(undefined)
  const restore = mockFetch(url => {
    if (url.split('?')[0]!.endsWith('/settings')) return jsonResponse(settings)
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const { rerender } = render(
    <QueryClientProvider client={client}><ProjectEngineSettingsSection project={{ name: 'demo', configRevision: 4, providers: [], providerModels: {} }} onSave={onSave} /></QueryClientProvider>,
  )
  await waitFor(() => expect(rowTrigger('g-all')).toBeTruthy())
  const panel = openRow('g-all')
  act(() => { fireEvent.change(within(panel).getByRole('combobox', { name: 'AI checks ask' }), { target: { value: 'picked' } }) })

  rerender(
    <QueryClientProvider client={client}><ProjectEngineSettingsSection project={{ name: 'demo', configRevision: 5, providers: [], providerModels: {} }} onSave={onSave} /></QueryClientProvider>,
  )
  expect((within(panel).getByRole('combobox', { name: 'AI checks ask' }) as HTMLSelectElement).value).toBe('picked')
  fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['gemini'], providerModels: {} }))
})

test.each([
  { label: 'project-scoped writer', apiKey: { id: 'project-writer', scopes: ['*'], projectId: 'project-1', readOnly: false }, embed: false },
  { label: 'embed', apiKey: undefined, embed: true },
])('does not render or request the administrator provider catalogue for $label', async ({ apiKey, embed }) => {
  const requests: string[] = []
  const restore = mockFetch(url => {
    requests.push(url)
    throw new Error(`The provider catalogue must not be requested: ${url}`)
  })
  onTestFinished(restore)
  if (embed) window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  onTestFinished(() => { delete window.__CANONRY_CONFIG__ })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(
    <QueryClientProvider client={client}>
      <AccountProvider account={null} apiKey={apiKey}>
        <ProjectEngineSettingsSection project={{ name: 'demo', configRevision: 4, providers: [], providerModels: {} }} onSave={vi.fn().mockResolvedValue(undefined)} />
      </AccountProvider>
    </QueryClientProvider>,
  )

  expect(screen.queryByRole('heading', { name: 'AI engines' })).toBeNull()
  expect(requests).toEqual([])
})

test('the inherited model label uses the configured instance model, even when absent from discovery', async () => {
  const restore = mockFetch(url => {
    if (url.split('?')[0]!.endsWith('/settings')) return jsonResponse({
      ...settings, providers: [{ name: 'gemini', configured: true, model: 'gemini-configured-alias' }],
    })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ProjectEngineSettingsSection
    project={{ name: 'demo', configRevision: 4, providers: ['gemini'], providerModels: {} }} onSave={vi.fn().mockResolvedValue(undefined)}
  /></QueryClientProvider>)
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  expect(rowTrigger('g-gemini').textContent).toContain('gemini-configured-alias')
  const panel = openRow('g-gemini')
  const option = within(panel).getByRole('option', { name: 'Use instance setting: gemini-configured-alias' })
  expect((option as HTMLOptionElement).selected).toBe(true)
})

test('a connected answer service never joins automatic choices and offers its sweep profiles as opt-in rows', async () => {
  const profile = (id: string, displayName: string, workflows: string[], relationships: string[]) => ({
    id, route: `fake-answers:${id}`, displayName, description: `${displayName} profile.`, product: 'answer', execution: 'sync', workflows,
    evidence: { relationships, citationBasis: relationships.includes('explicit-citation') ? 'explicit-citation' : 'none', citationMeasurable: relationships.includes('explicit-citation'), spans: false, retrievalObservability: 'sources' },
    costBasis: 'unknown', locationGranularity: 'none', disclosedModelKind: 'unknown', maxQueryChars: null,
  })
  const cited = profile('cited', 'Cited', ['research', 'snapshot', 'visibility-sweep'], ['explicit-citation'])
  const results = profile('results', 'Results only', ['research'], ['search-result'])
  const base = { mode: 'api', modelConfigurable: false, knownModels: [], modelValidationPattern: { source: '.', flags: '' }, modelValidationHint: 'Pinned.', kind: 'answer-service', connection: 'fake-answers' }
  const onSave = renderSection(undefined, { name: 'demo', providers: [], providerModels: {} }, {
    ...settings,
    providers: [...settings.providers, { name: 'fake-answers', displayName: 'Fake Answers', configured: true, kind: 'answer-service' }],
    providerCatalog: [
      ...settings.providerCatalog,
      { ...base, name: 'fake-answers', displayName: 'Fake Answers', defaultModel: '', selectionKind: 'profile', profiles: [cited, results], workflows: [] },
      { ...base, name: 'fake-answers:cited', displayName: 'Cited · Fake Answers', defaultModel: 'cited', selectionKind: null, profiles: [cited], workflows: cited.workflows },
      { ...base, name: 'fake-answers:results', displayName: 'Results only · Fake Answers', defaultModel: 'results', selectionKind: null, profiles: [results], workflows: results.workflows },
    ],
  } as typeof settings)

  await waitFor(() => expect(rowTrigger('g-fake-answers:cited')).toBeTruthy())
  expect(rowTrigger('g-gemini').textContent).toContain('gemini-2.5-flash')
  expect(rowTrigger('g-fake-answers:cited').textContent).toContain('Off')
  expect(screen.queryByRole('button', { name: /^Fake Answers/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Results only/ })).toBeNull()

  const panel = openRow('g-fake-answers:cited')
  expect(within(panel).getByText('Cited profile.')).toBeTruthy()
  act(() => { fireEvent.click(within(panel).getByRole('button', { name: 'Turn on' })) })
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['gemini', 'fake-answers:cited'], providerModels: {} }))
})

test('moves an engine to another connected provider in one step, and offers only ones that read the same answers', async () => {
  const profile = { id: 'gemini', route: 'cloro:gemini', displayName: 'Gemini', description: 'The Gemini app.', product: 'gemini', execution: 'sync', workflows: ['visibility-sweep'] }
  const base = { mode: 'api', modelConfigurable: false, knownModels: [], modelValidationPattern: { source: '.', flags: '' }, modelValidationHint: 'Pinned.', kind: 'answer-service' }
  const service = (connection: string, displayName: string) => [
    { ...base, connection, name: connection, displayName, defaultModel: '', selectionKind: 'profile', profiles: [{ ...profile, route: `${connection}:gemini` }], workflows: [] },
    { ...base, connection, name: `${connection}:gemini`, displayName: `Gemini · ${displayName}`, defaultModel: 'gemini', selectionKind: null, profiles: [{ ...profile, route: `${connection}:gemini` }], workflows: profile.workflows },
  ]
  const onSave = renderSection(undefined, { name: 'demo', providers: [], providerModels: { gemini: 'gemini-2.5-pro' } }, {
    ...settings,
    providers: [
      ...settings.providers, { name: 'cdp:chatgpt', displayName: 'ChatGPT (Browser)', configured: true },
      { name: 'cloro', displayName: 'cloro', configured: true }, { name: 'dataforseo', displayName: 'DataForSEO', configured: false },
    ],
    providerCatalog: [...settings.providerCatalog, ...service('cloro', 'cloro'), ...service('dataforseo', 'DataForSEO')],
  } as typeof settings)
  await waitFor(() => expect(rowTrigger('g-gemini')).toBeTruthy())
  // Nothing else connected reads ChatGPT, and an engine that is off has nothing to move.
  expect(within(openRow('g-cdp:chatgpt')).queryByLabelText('Read through')).toBeNull()
  expect(within(openRow('g-cloro:gemini')).queryByLabelText('Read through')).toBeNull()

  const reader = within(openRow('g-gemini')).getByLabelText<HTMLSelectElement>('Read through')
  expect([...reader.options].map(option => option.text)).toEqual(['Gemini', 'Gemini · cloro'])
  fireEvent.change(reader, { target: { value: 'cloro:gemini' } })
  // Nothing is saved before the person has read what changes.
  const move = screen.getByRole('group', { name: 'Move to Gemini · cloro' })
  await within(move).findAllByRole('listitem')
  expect(within(move).getAllByRole('listitem').map(item => item.textContent)).toEqual([
    'The next AI check asks Gemini · cloro and no longer asks Gemini.',
    'Engines you connect later stay off here until you turn them on.',
    'New answers start their own history. Earlier ones stay, and the two are not compared.',
  ])
  expect(onSave).not.toHaveBeenCalled()
  fireEvent.click(within(move).getByRole('button', { name: 'Move engine' }))
  // It takes the engine's place, and the model picked for the old one goes with it.
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['cloro:gemini', 'cdp:chatgpt'], providerModels: {} }))
  await waitFor(() => expect(rowTrigger('g-gemini').textContent).toContain('Off'))
})

test('moves ChatGPT from OpenAI to OpenRouter and back, on the model in use where OpenRouter has it', async () => {
  const openai = { name: 'openai', displayName: 'OpenAI', mode: 'api', modelConfigurable: true, defaultModel: 'gpt-5.4', knownModels: [], modelValidationPattern: { source: '^gpt-', flags: '' }, modelValidationHint: 'Use a GPT model ID.' }
  const [gemini, cdp, openrouter] = openRouterSettings.providerCatalog
  const schedule = { kind: 'answer-visibility', preset: 'daily', cronExpr: '0 6 * * *', recurrence: null, timezone: 'UTC', enabled: true, providers: ['openai', 'gemini'], updatedAt: '2026-12-01T00:00:00.000Z' }
  const scheduleWrites: unknown[] = []
  const saved = { schedule, scheduleWrites, planVersion: undefined as number | undefined }
  const onSave = renderSection(undefined, { name: 'demo', providers: ['openai'], providerModels: {}, locations: [{ label: 'Austin', city: 'Austin', region: 'TX', country: 'US' }] }, {
    ...settings,
    providers: [{ name: 'openai', displayName: 'OpenAI', configured: true }, { name: 'openrouter', displayName: 'OpenRouter', configured: true }],
    providerCatalog: [gemini, cdp, openai, { ...openrouter, knownModels: [
      { id: 'openai/gpt-5.4', displayName: 'GPT-5.4', tier: 'standard' }, { id: 'openai/gpt-6-luna', displayName: 'GPT-6 Luna', tier: 'flagship' },
    ] }],
  } as typeof settings, saved)
  await waitFor(() => expect(rowTrigger('g-openai')).toBeTruthy())
  const pick = (row: string, value: string) => {
    const reader = within(openRow(row)).getByLabelText<HTMLSelectElement>('Read through')
    fireEvent.change(reader, { target: { value } })
    return reader
  }
  const reader = pick('g-openai', 'openrouter:openai/gpt-5.4')
  expect([...reader.options].map(option => option.text)).toEqual(['OpenAI', 'GPT-5.4 via OpenRouter'])
  const notes = async () => (await screen.findAllByRole('listitem')).map(item => item.textContent)
  expect(await notes()).toEqual([
    'The next AI check asks GPT-5.4 via OpenRouter and no longer asks OpenAI.',
    'The schedule names its own engines, so it moves too.',
    'New answers start their own history. Earlier ones stay, and the two are not compared.',
    'GPT-5.4 via OpenRouter does not use the places you check from.',
    'Each answer uses one web search and up to five results, so it can cite fewer sources.',
    'OpenRouter bills you for these answers.',
  ])
  // Dropping the choice leaves everything as it was.
  fireEvent.click(within(screen.getByRole('group', { name: 'Move to GPT-5.4 via OpenRouter' })).getByRole('button', { name: 'Cancel' }))
  expect(reader.value).toBe('openai')
  fireEvent.change(reader, { target: { value: 'openrouter:openai/gpt-5.4' } })
  fireEvent.click(screen.getByRole('button', { name: 'Move engine' }))
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['openrouter:openai/gpt-5.4'], providerModels: {} }))

  // The schedule keeps its time and its other engine.
  await waitFor(() => expect(scheduleWrites).toEqual([{ kind: 'answer-visibility', preset: 'daily', timezone: 'UTC', enabled: true, providers: ['openrouter:openai/gpt-5.4', 'gemini'], expectedUpdatedAt: schedule.updatedAt }]))

  await waitFor(() => expect(rowTrigger('g-openai').textContent).toContain('Off'))
  saved.schedule = { ...schedule, providers: [] }
  pick('g-openrouter:openai/gpt-5.4', 'openai')
  await waitFor(async () => expect(await notes()).toHaveLength(2))
  fireEvent.click(screen.getByRole('button', { name: 'Move engine' }))
  await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ expectedConfigRevision: 4, providers: ['openai'], providerModels: {} }))
  expect(scheduleWrites).toHaveLength(1)
})

test('a portfolio whose published setup picks the engines is sent there instead of moved', async () => {
  const openai = { ...settings.providerCatalog[0]!, name: 'openai', displayName: 'OpenAI', defaultModel: 'gpt-5.4' }
  const onSave = renderSection(undefined, { name: 'demo', providers: ['openai'], providerModels: {} }, {
    ...settings, providers: [{ name: 'openai', displayName: 'OpenAI', configured: true }, { name: 'cdp:chatgpt', displayName: 'ChatGPT (Browser)', configured: true }],
    providerCatalog: [...settings.providerCatalog, openai],
  }, { planVersion: 2 })
  await waitFor(() => expect(rowTrigger('g-openai')).toBeTruthy())
  fireEvent.change(within(openRow('g-openai')).getByLabelText('Read through'), { target: { value: 'cdp:chatgpt' } })
  expect(await screen.findByText(/This portfolio’s published setup picks its engines/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Move engine' })).toBeNull()
  expect(onSave).not.toHaveBeenCalled()
})

test('groups connected services and keeps their profile order when choosing engines', async () => {
  const profile = (connection: string, id: string, displayName: string) => ({
    id, route: `${connection}:${id}`, displayName, description: `${displayName} profile.`, product: 'answer', execution: 'sync', workflows: ['research', 'snapshot', 'visibility-sweep'],
    evidence: { relationships: ['explicit-citation'], citationBasis: 'explicit-citation', citationMeasurable: true, spans: false, retrievalObservability: 'sources' },
    costBasis: 'unknown', locationGranularity: 'none', disclosedModelKind: 'unknown', maxQueryChars: null,
  })
  const services = [
    { name: 'fake-answers', displayName: 'Fake Answers', profiles: [profile('fake-answers', 'standard', 'Standard'), profile('fake-answers', 'advanced', 'Advanced')] },
    { name: 'other-answers', displayName: 'Other Answers', profiles: [profile('other-answers', 'low', 'Low'), profile('other-answers', 'high', 'High')] },
  ]
  const base = { mode: 'api', modelConfigurable: false, knownModels: [], modelValidationPattern: { source: '.', flags: '' }, modelValidationHint: 'Pinned.', kind: 'answer-service' }
  const onSave = renderSection(undefined, { name: 'demo', providers: [], providerModels: {} }, {
    ...settings,
    providers: services.map(service => ({ name: service.name, displayName: service.displayName, configured: true, kind: 'answer-service' })),
    providerCatalog: [
      ...settings.providerCatalog,
      ...services.flatMap(service => [
        { ...base, ...service, connection: service.name, defaultModel: '', selectionKind: 'profile', workflows: [] },
        ...service.profiles.map(item => ({ ...base, connection: service.name, name: item.route, displayName: `${item.displayName} · ${service.displayName}`, defaultModel: item.id, selectionKind: null, profiles: [item], workflows: item.workflows })),
      ]),
    ],
  } as typeof settings)

  await waitFor(() => expect(rowTrigger('g-fake-answers:standard')).toBeTruthy())
  const serviceRows = [...document.querySelectorAll('#answer-engines [id^="g-fake-answers:"] > button, #answer-engines [id^="g-other-answers:"] > button')]
  expect(serviceRows.map(btn => btn.querySelector(':scope > span > span:last-child')?.textContent?.trim())).toEqual([
    'Standard · Fake Answers', 'Advanced · Fake Answers', 'Low · Other Answers', 'High · Other Answers',
  ])
  expect(rowTrigger('g-all').textContent).toContain('0 picked')

  const panel = openRow('g-fake-answers:standard')
  act(() => { fireEvent.click(within(panel).getByRole('button', { name: 'Turn on' })) })
  await waitFor(() => expect(onSave).toHaveBeenCalledWith({ expectedConfigRevision: 4, providers: ['fake-answers:standard'], providerModels: {} }))
})
