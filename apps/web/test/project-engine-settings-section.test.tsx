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

function renderSection(onSave = vi.fn().mockResolvedValue(undefined), project = { name: 'demo', providers: [] as string[], providerModels: {} as Record<string, string> }, catalogue = settings) {
  const restore = mockFetch(url => {
    if (url.split('?')[0]!.endsWith('/settings')) return jsonResponse(catalogue)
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
