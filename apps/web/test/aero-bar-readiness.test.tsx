import { MANAGED_SWEEPS_COPY } from '../src/components/project/ManagedSweepStatus.js'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { getApiV1ProjectsByNameAgentProvidersQueryKey, getApiV1ProjectsQueryKey } from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../src/api.js'
import * as api from '../src/api.js'
import { AeroBar, AeroBarHost, aeroDockWidth } from '../src/components/shared/AeroBar.js'
import { AccountProvider, type ApiKeyAccess } from '../src/contexts/account-context.js'
import * as aero from '../src/api-aero.js'
import type { AeroPreviewResponse, AgentProvidersResponse, ProjectDto } from '@canonry/canonry-contracts'

const PROJECT_NAME = 'citypoint'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete window.__CANONRY_CONFIG__
  try {
    window.localStorage.clear()
  } catch {
    // Some Node test workers expose no local storage implementation.
  }
})

async function renderWithProviderReadiness(data: AgentProvidersResponse | null, role: 'admin' | 'viewer' | null = null, apiKey?: ApiKeyAccess) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (data) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameAgentProvidersQueryKey({
        client: heyClient,
        path: { name: PROJECT_NAME },
      }),
      data,
    )
  }

  const rootRoute = createRootRoute({
    component: () => (
      <>
        <AeroBar projectName={PROJECT_NAME} />
        <Outlet />
      </>
    ),
  })
  const indexRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null })
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: 'settings', component: () => null })
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute, settingsRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()

  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={role ? { name: role, role } : null} apiKey={apiKey}>
        <RouterProvider router={router} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  return { ...rendered, router }
}

test('Aero stands beside the report wherever 720 px are left for it, and only a wide window gives it more than 400 px', () => {
  // The room right of the 248px side menu in windows of 1366, 1416, 1440, 1700 and 1920 px.
  expect([1118, 1168, 1192, 1452, 1672].map(aeroDockWidth)).toEqual([null, 400, 400, 400, 480])
  expect(aeroDockWidth(1600)).toBe(448)
})

test('the panel names the project and freezes each prompt’s scope while the report changes', async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(getApiV1ProjectsByNameAgentProvidersQueryKey({ client: heyClient, path: { name: PROJECT_NAME } }), {
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  } satisfies AgentProvidersResponse)
  queryClient.setQueryData(getApiV1ProjectsQueryKey({ client: heyClient }), [
    { id: 'project_citypoint', name: PROJECT_NAME, displayName: 'Citypoint Dental' },
  ] as ProjectDto[])
  const rootRoute = createRootRoute({ component: () => <><AeroBarHost /><Outlet /></> })
  const projectRoute = createRoute({ getParentRoute: () => rootRoute, path: 'projects/$name', component: () => null })
  const router = createRouter({
    routeTree: rootRoute.addChildren([projectRoute]),
    history: createMemoryHistory({ initialEntries: [`/projects/${PROJECT_NAME}`] }),
  })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={null}>
        <RouterProvider router={router} />
      </AccountProvider>
    </QueryClientProvider>,
  )

  const prompt = vi.spyOn(aero, 'promptAero').mockRejectedValue(new Error('Provider temporarily unavailable'))
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const trigger = await screen.findByRole('button', { name: 'Ask Aero about Citypoint Dental…' })
  await act(async () => { fireEvent.click(trigger) })
  const input = screen.getByRole('textbox', { name: 'Message Aero' }) as HTMLTextAreaElement
  fireEvent.click(screen.getByRole('button', { name: /Which queries lost citations/ }))
  expect(input.value).toContain('Which queries lost citations')
  expect(prompt).not.toHaveBeenCalled()
  fireEvent.change(input, { target: { value: 'Show the dates for this comparison' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await screen.findByRole('button', { name: 'Retry' })
  await act(async () => { await router.navigate({ to: '.', search: { queryClass: 'branded' } }) })
  expect(screen.getByText('Citypoint Dental · Whole site · Branded')).toBeTruthy()
  expect(screen.getByText('Whole site · All queries')).toBeTruthy()
  fireEvent.change(input, { target: { value: 'A different question for later' } })
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2))
  expect(input.value).toBe('A different question for later')
  expect(prompt.mock.lastCall?.[0]).toMatchObject({
    prompt: 'Show the dates for this comparison', scope: 'read-only',
    context: { view: 'visibility', selection: { scope: 'project', queryClass: 'all' } },
  })
  fireEvent.keyDown(input, { key: 'Escape' })
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})

test('does not advertise a working Aero prompt when no agent provider is configured', async () => {
  // The server lists every provider Aero can answer with, unconfigured ones
  // included. A Local or Perplexity engine connected for checks is not one,
  // so the help names these rather than "a supported answer engine".
  const unconfigured = (id: AgentProvidersResponse['providers'][number]['id'], label: string) => ({ id, label, defaultModel: 'model', configured: false, keySource: null })
  const { router } = await renderWithProviderReadiness({
    providers: [
      unconfigured('claude', 'Anthropic (Claude)'),
      unconfigured('openai', 'OpenAI'),
      unconfigured('gemini', 'Google (Gemini)'),
      unconfigured('zai', 'Z.ai (GLM)'),
      unconfigured('openrouter', 'OpenRouter'),
    ],
    defaultProvider: null,
  })

  fireEvent.click(screen.getByRole('button', { name: /Ask Aero/i }))
  const status = screen.getByRole('status')
  const help = 'Aero is the built-in analyst for answer engine optimization (AEO). Connect Anthropic (Claude), OpenAI, Google (Gemini), Z.ai (GLM), or OpenRouter to ask about these results. Other answer engines run AI Visibility checks only.'
  expect(within(status).getByText(help)).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Message Aero' })).toBeNull()

  fireEvent.click(screen.getByRole('link', { name: 'Set up Aero' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings'))
})

test('a credential that cannot change settings is told who can set up Aero', async () => {
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: false, keySource: null }],
    defaultProvider: null,
  }, null, { id: 'reader', scopes: ['read'], projectId: null, readOnly: true })

  fireEvent.click(screen.getByRole('button', { name: /Ask Aero/i }))
  const status = screen.getByRole('status')
  expect(within(status).getByText('Ask an administrator to set up Aero.')).toBeTruthy()
  expect(within(status).queryByRole('link', { name: 'Set up Aero' })).toBeNull()
  expect(within(status).getByText('Aero is the built-in analyst for answer engine optimization (AEO). Connect OpenAI to ask about these results. Other answer engines run AI Visibility checks only.')).toBeTruthy()
})

test('shows the prompt affordance only after provider readiness is confirmed', async () => {
  await renderWithProviderReadiness({
    providers: [{
      id: 'openai',
      label: 'OpenAI',
      defaultModel: 'gpt-5.4',
      configured: true,
      keySource: 'config',
    }],
    defaultProvider: 'openai',
  })

  expect(screen.getByRole('button', { name: /Ask Aero about citypoint/i })).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
})

test('names the missing key when the default provider is a pin with no key', async () => {
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: false, keySource: null }],
    defaultProvider: 'openai',
  }, 'admin')

  fireEvent.click(screen.getByRole('button', { name: /Ask Aero/i }))
  expect(screen.getByRole('status').textContent).toContain('Aero is set to OpenAI, which has no API key.')
  expect(screen.queryByRole('textbox', { name: 'Message Aero' })).toBeNull()
  // Settings cannot add every agent provider's key, so it is not offered.
  expect(screen.queryByRole('link', { name: 'Set up Aero' })).toBeNull()
})

test('does not show a view-only user provider state or administrator settings', async () => {
  await renderWithProviderReadiness({
    providers: [{
      id: 'openai',
      label: 'OpenAI',
      defaultModel: 'gpt-5.4',
      configured: false,
      keySource: null,
    }],
    defaultProvider: null,
  }, 'viewer')

  // Which providers exist is operator knowledge, so a viewer's bar never asks
  // and never shows provider state; the server answers each turn or says why not.
  expect(screen.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('link', { name: 'Set up Aero' })).toBeNull()
  expect(screen.getByRole('button', { name: /Ask Aero about citypoint/i })).toBeTruthy()
})

test('managed sweeps hides the Aero sweep shortcut while retaining read shortcuts', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedSweeps: true } }
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i })) })
  fireEvent.change(screen.getByPlaceholderText('Ask Aero, or / for commands…'), { target: { value: '/' } })
  expect(screen.getByText('/status')).toBeTruthy()
  expect(screen.queryByText('/run-sweep')).toBeNull()
  expect(screen.queryByText('Run check now')).toBeNull()
})

test('offers analysis starters, not failed-run or schedule shortcuts', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ messages: [], modelProvider: null, modelId: null, updatedAt: null })
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  })
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  for (const label of ['Status', 'What changed', 'Biggest gaps', 'Top insights']) {
    expect(await screen.findByRole('button', { name: label })).toBeTruthy()
  }
  expect(screen.queryByRole('button', { name: 'Last failed run' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Schedule' })).toBeNull()

  fireEvent.change(screen.getByPlaceholderText('Ask Aero, or / for commands…'), { target: { value: '/' } })
  expect(screen.getByText('/changes')).toBeTruthy()
  expect(screen.getByText('/gaps')).toBeTruthy()
  expect(screen.queryByText('/last-failed')).toBeNull()
  expect(screen.queryByText('/schedule')).toBeNull()
})

async function openAeroWithSavedWriteScope(managedSweeps: boolean) {
  window.__CANONRY_CONFIG__ = { dashboard: { managedSweeps } }
  vi.stubGlobal('localStorage', { getItem: (key: string) => key.includes(':scope:') ? 'all' : null, setItem: vi.fn(), clear: vi.fn() })
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ messages: [], modelProvider: null, modelId: null, updatedAt: null })
  const prompt = vi.spyOn(aero, 'promptAero').mockResolvedValue(undefined)
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  await waitFor(() => expect(transcript).toHaveBeenCalled())
  return { prompt, input: screen.getByPlaceholderText('Ask Aero, or / for commands…') }
}

test.each([
  ['enter', '/run-sweep'], ['submit', '/run-sweep'],
  ['enter', '  /RUN-SWEEP now'], ['submit', '/run-sweep '],
] as const)('managed Aero blocks the typed check command through %s (%s)', async (method, draft) => {
  const { prompt, input } = await openAeroWithSavedWriteScope(true)
  fireEvent.change(input, { target: { value: draft } })
  if (method === 'enter') fireEvent.keyDown(input, { key: 'Enter' })
  else fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  expect(await screen.findByText(MANAGED_SWEEPS_COPY)).toBeTruthy()
  expect(prompt).not.toHaveBeenCalled()
})

test.each([false, true])('managed=%s uses the effective Aero scope even with a saved write preference', async managed => {
  const { prompt, input } = await openAeroWithSavedWriteScope(managed)
  expect(screen.getByText('Read-only')).toBeTruthy()
  // Managed deployments additionally hide the provider picker, and with it the
  // title that named the exact model behind Aero.
  const picker = screen.queryByRole('button', { name: /^Aero model:/ })
  if (managed) {
    expect(picker).toBeNull()
    expect(screen.queryByTitle(/OpenAI/)).toBeNull()
  } else {
    expect(picker).toBeTruthy()
  }
  fireEvent.change(input, { target: { value: 'Show the latest check results' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ scope: 'read-only' })))
})

// react-markdown is CommonMark-only: without remark-gfm a piped table has no
// table node at all and renders as one run-on paragraph, which is what the
// styled table/thead/th/td overrides in AeroMarkdown were silently missing.
test('renders a markdown table in an Aero answer', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedSweeps: true } }
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({
    messages: [{
      role: 'assistant',
      timestamp: 1,
      content: [{
        type: 'text',
        text: '| Property | Mention |\n|---|---|\n| Harbor North | 100% |\n| Lakeside | 58% |',
      }],
    }],
    modelProvider: null,
    modelId: null,
    updatedAt: null,
  } as never)
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))

  expect(await screen.findByRole('table')).toBeTruthy()
  expect(screen.getByRole('columnheader', { name: 'Property' })).toBeTruthy()
  expect(screen.getByRole('cell', { name: 'Harbor North' })).toBeTruthy()
  expect(screen.getByRole('cell', { name: '58%' })).toBeTruthy()
})

async function openAeroWithSavedProvider(managedSweeps: boolean) {
  window.__CANONRY_CONFIG__ = { dashboard: { managedSweeps } }
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => key.includes(':provider:') ? 'openai' : null,
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
  })
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ messages: [], modelProvider: null, modelId: null, updatedAt: null })
  const prompt = vi.spyOn(aero, 'promptAero').mockResolvedValue(undefined)
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  await waitFor(() => expect(transcript).toHaveBeenCalled())
  return { prompt, input: screen.getByPlaceholderText('Ask Aero, or / for commands\u2026') }
}

// The managed dashboard hides the provider picker, so a preference saved
// before managed mode was turned on is one the operator can neither see nor
// clear. It must not keep steering the session: the server persists whatever
// provider a prompt carries.
test.each([false, true])('managed=%s honors a saved provider override only when the picker is visible', async managed => {
  const { prompt, input } = await openAeroWithSavedProvider(managed)
  expect(screen.queryByRole('button', { name: /^Aero model:/ }) === null).toBe(managed)
  fireEvent.change(input, { target: { value: 'Show the latest check results' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(prompt).toHaveBeenCalledWith(expect.objectContaining({
    provider: managed ? undefined : 'openai',
  })))
})

test('the operator sweep shortcut routes to project review even with a historical write preference', async () => {
  const { prompt, input } = await openAeroWithSavedWriteScope(false)
  fireEvent.change(input, { target: { value: '/run-sweep' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(screen.getByText('Entire project · citypoint')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Open AI Visibility' }).getAttribute('href')).toBe('/projects/citypoint')
  expect(prompt).not.toHaveBeenCalled()
})

const READY_AERO = {
  providers: [{ id: 'openai' as const, label: 'OpenAI', defaultModel: 'model', configured: true, keySource: 'config' as const }],
  defaultProvider: 'openai' as const,
}
const EMPTY_TRANSCRIPT = { messages: [], modelProvider: 'openai', modelId: 'model', updatedAt: null }

test.each([null, 'conversation-nyc'])('operator prompts wait for a successful transcript and send its exact identity (%s)', async conversationId => {
  const pending = gate()
  vi.spyOn(aero, 'fetchAeroTranscript')
    .mockImplementationOnce(async () => { await pending.wait; throw new Error('Conversation unavailable') })
    .mockResolvedValue({ ...EMPTY_TRANSCRIPT, conversationId })
  const prompt = vi.spyOn(aero, 'promptAero').mockResolvedValue(undefined)
  await openAero()
  const input = screen.getByRole('textbox', { name: 'Message Aero' })
  const send = screen.getByRole('button', { name: 'Send' })
  const draft = 'Which queries lost citations for Citypoint Dental?'
  fireEvent.change(input, { target: { value: draft } })
  expect(send.hasAttribute('disabled')).toBe(true)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(prompt).not.toHaveBeenCalled()

  await act(async () => { pending.open() })
  expect(await screen.findByText('Conversation unavailable')).toBeTruthy()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(send.hasAttribute('disabled')).toBe(true)
  expect(prompt).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('button', { name: 'Reload conversation' }))
  await waitFor(() => expect(send.hasAttribute('disabled')).toBe(false))
  expect(screen.queryByText('Conversation unavailable')).toBeNull()
  fireEvent.click(send)
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1))
  expect(prompt.mock.calls[0][0]).toMatchObject({ conversationId, prompt: draft })
})

test.each([null, 'replacement'])('stale operator prompt waits for the current conversation (%s) before resubmission', async conversationId => {
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript')
    .mockResolvedValueOnce({ ...EMPTY_TRANSCRIPT, conversationId: 'previous', updatedAt: SAVED_AT, messages: [finalAnswer('Earlier dental results.')] })
    .mockRejectedValueOnce(new Error('Could not refresh this conversation'))
    .mockResolvedValue({ ...EMPTY_TRANSCRIPT, conversationId, updatedAt: conversationId ? SAVED_AT : null, messages: conversationId ? [finalAnswer('New dental results.')] : [] })
  const prompt = vi.spyOn(aero, 'promptAero')
    .mockRejectedValueOnce(new api.ApiError('The active conversation changed. Reload the conversation before sending.', 400, 'VALIDATION_ERROR'))
    .mockResolvedValue(undefined)
  const draft = 'Which queries lost citations for Citypoint Dental?'
  await askAero(draft)
  await screen.findByText('Could not refresh this conversation')
  const input = screen.getByRole('textbox', { name: 'Message Aero' }) as HTMLTextAreaElement
  expect(input.value).toBe(draft)
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(prompt).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByRole('button', { name: 'Reload conversation' }))
  await waitFor(() => expect(screen.queryByText('Earlier dental results.')).toBeNull())
  if (conversationId) expect(screen.getByText('New dental results.')).toBeTruthy()
  expect(transcript).toHaveBeenCalledTimes(3)
  expect(prompt).toHaveBeenCalledTimes(1)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })) })
  expect(prompt.mock.calls.map(([turn]) => [turn.conversationId, turn.prompt])).toEqual([['previous', draft], [conversationId, draft]])
})

test('chooses an Aero OpenRouter model independently and includes it in the copied CLI command', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const prompt = vi.spyOn(aero, 'promptAero').mockRejectedValue(new Error('Provider temporarily unavailable'))
  const writeText = vi.fn().mockResolvedValue(undefined)
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  onTestFinished(() => { if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor); else Reflect.deleteProperty(navigator, 'clipboard') })
  await renderWithProviderReadiness({ providers: [{ id: 'openrouter', label: 'OpenRouter', defaultModel: 'anthropic/claude-default', configured: true, keySource: 'config' }], defaultProvider: 'openrouter' }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  fireEvent.click(await screen.findByRole('button', { name: /^Aero model:/ }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Other model…' }))
  const model = screen.getByRole('textbox', { name: 'Other model ID' })
  // A typed ID is checked before it is saved, and nothing is stored while it is wrong.
  fireEvent.change(model, { target: { value: 'claude custom' } })
  fireEvent.submit(model)
  expect(screen.getByRole('alert').textContent).toBe('Model IDs have no spaces.')
  expect(window.localStorage.getItem('canonry:aero:model:citypoint:openrouter')).toBeNull()
  fireEvent.change(model, { target: { value: 'anthropic/claude-custom' } })
  fireEvent.submit(model)
  expect(screen.queryByRole('menu', { name: 'Aero model' })).toBeNull()
  expect(window.localStorage.getItem('canonry:aero:model:citypoint:openrouter')).toBe('anthropic/claude-custom')
  fireEvent.change(screen.getByPlaceholderText('Ask Aero, or / for commands…'), { target: { value: 'Explain my saved results' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ provider: 'openrouter', modelId: 'anthropic/claude-custom' })))
  fireEvent.click(await screen.findByRole('button', { name: 'Copy as CLI command' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("canonry agent ask citypoint 'Explain my saved results' --provider openrouter --model anthropic/claude-custom --scope read-only"))
})

test('offers a short model list for a direct provider and sends the picked model, the default included', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const prompt = vi.spyOn(aero, 'promptAero').mockRejectedValue(new Error('Provider temporarily unavailable'))
  await renderWithProviderReadiness({
    providers: [{
      id: 'openai', label: 'OpenAI', defaultModel: 'gpt-cheap', configured: true, keySource: 'config',
      models: [{ id: 'gpt-cheap', displayName: 'GPT Cheap' }, { id: 'gpt-strong', displayName: 'GPT Strong' }],
    }],
    defaultProvider: 'openai',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  const picker = await screen.findByRole('button', { name: /^Aero model:/ })
  expect(picker.textContent).toContain('OpenAI · GPT Cheap')
  // With no pick, nothing is sent and the conversation keeps its model.
  const input = screen.getByPlaceholderText('Ask Aero, or / for commands…')
  fireEvent.change(input, { target: { value: 'Unpicked question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1))
  expect(prompt.mock.lastCall?.[0]).toMatchObject({ provider: undefined, modelId: undefined })

  fireEvent.click(picker)
  const list = screen.getByRole('group', { name: 'Model' })
  expect(within(list).getAllByRole('menuitemradio').map(option => option.textContent)).toEqual(['GPT CheapDefault', 'GPT Strong'])
  expect(within(list).getByRole('menuitemradio', { name: /GPT Cheap/ }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(within(list).getByRole('menuitemradio', { name: /GPT Strong/ }))
  expect(window.localStorage.getItem('canonry:aero:model:citypoint:openai')).toBe('gpt-strong')
  expect(picker.textContent).toContain('OpenAI · GPT Strong')
  fireEvent.change(input, { target: { value: 'First question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(prompt).toHaveBeenLastCalledWith(expect.objectContaining({ provider: 'openai', modelId: 'gpt-strong' })))

  // Picking the default is a pick too: it is sent, so the server moves the
  // conversation off GPT Strong instead of keeping it while the bar shows Cheap.
  fireEvent.click(picker)
  fireEvent.click(within(screen.getByRole('group', { name: 'Model' })).getByRole('menuitemradio', { name: /GPT Cheap/ }))
  expect(window.localStorage.getItem('canonry:aero:model:citypoint:openai')).toBe('gpt-cheap')
  expect(picker.textContent).toContain('OpenAI · GPT Cheap')
  fireEvent.change(input, { target: { value: 'Second question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(3))
  expect(prompt.mock.lastCall?.[0]).toMatchObject({ provider: 'openai', modelId: 'gpt-cheap' })
})

test('shows a resumed conversation\'s own model when nothing is picked, and keeps it', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ ...EMPTY_TRANSCRIPT, modelProvider: 'openai', modelId: 'gpt-strong', nextTurn: { provider: 'openai', modelId: 'gpt-strong' } })
  const prompt = vi.spyOn(aero, 'promptAero').mockRejectedValue(new Error('Provider temporarily unavailable'))
  await renderWithProviderReadiness({
    providers: [{
      id: 'openai', label: 'OpenAI', defaultModel: 'gpt-cheap', configured: true, keySource: 'config',
      models: [{ id: 'gpt-cheap', displayName: 'GPT Cheap' }, { id: 'gpt-strong', displayName: 'GPT Strong' }],
    }],
    defaultProvider: 'openai',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  const picker = await screen.findByRole('button', { name: /^Aero model:/ })
  // The conversation runs on Strong, so the bar shows Strong, not the default.
  await waitFor(() => expect(picker.textContent).toContain('OpenAI · GPT Strong'))
  fireEvent.click(picker)
  const list = screen.getByRole('group', { name: 'Model' })
  expect(within(list).getByRole('menuitemradio', { name: /GPT Strong/ }).getAttribute('aria-checked')).toBe('true')
  expect(within(list).getByRole('menuitemradio', { name: /GPT Cheap/ }).getAttribute('aria-checked')).toBe('false')
  fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
  // Nothing is sent, so the server keeps the model the bar shows.
  fireEvent.change(screen.getByPlaceholderText('Ask Aero, or / for commands…'), { target: { value: 'Next question' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(prompt).toHaveBeenCalledTimes(1))
  expect(prompt.mock.lastCall?.[0]).toMatchObject({ provider: undefined, modelId: undefined })
  expect(window.localStorage.getItem('canonry:aero:model:citypoint:openai')).toBeNull()
})

test('shows the provider a resumed conversation runs on, not the default provider', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ ...EMPTY_TRANSCRIPT, modelProvider: 'openai', modelId: 'gpt-strong', nextTurn: { provider: 'openai', modelId: 'gpt-strong' } })
  await renderWithProviderReadiness({
    providers: [
      { id: 'claude', label: 'Anthropic (Claude)', defaultModel: 'claude-cheap', configured: true, keySource: 'config' },
      { id: 'openai', label: 'OpenAI', defaultModel: 'gpt-cheap', configured: true, keySource: 'config' },
    ],
    defaultProvider: 'claude',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  const picker = await screen.findByRole('button', { name: /^Aero model:/ })
  await waitFor(() => expect(picker.textContent).toContain('OpenAI · gpt-strong'))
})

test('lists only providers with a key, moves by arrow keys, and Escape closes the menu but not Aero', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  await renderWithProviderReadiness({
    providers: [
      { id: 'claude', label: 'Anthropic (Claude)', defaultModel: 'claude-cheap', configured: false, keySource: null },
      {
        id: 'openai', label: 'OpenAI', defaultModel: 'gpt-cheap', configured: true, keySource: 'config',
        models: [{ id: 'gpt-cheap', displayName: 'GPT Cheap' }, { id: 'gpt-strong', displayName: 'GPT Strong' }],
      },
    ],
    defaultProvider: 'openai',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  const picker = await screen.findByRole('button', { name: /^Aero model:/ })
  expect(picker.getAttribute('aria-haspopup')).toBe('menu')
  fireEvent.click(picker)
  const menu = screen.getByRole('menu', { name: 'Aero model' })
  const providers = within(screen.getByRole('group', { name: 'Provider' })).getAllByRole('menuitemradio')
  expect(providers.map(item => item.textContent)).toEqual(['OpenAI'])
  expect(within(menu).getByRole('menuitem', { name: 'Connect another provider' }).getAttribute('href')).toBe('/settings')

  // The checked model has focus; arrow keys move through the items and wrap.
  const cheap = within(menu).getByRole('menuitemradio', { name: /GPT Cheap/ })
  await waitFor(() => expect(document.activeElement).toBe(cheap))
  fireEvent.keyDown(cheap, { key: 'ArrowDown' })
  expect(document.activeElement).toBe(within(menu).getByRole('menuitemradio', { name: /GPT Strong/ }))
  fireEvent.keyDown(document.activeElement as Element, { key: 'Home' })
  expect(document.activeElement).toBe(providers[0])

  fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' })
  expect(screen.queryByRole('menu', { name: 'Aero model' })).toBeNull()
  expect(document.activeElement).toBe(picker)
  expect(screen.getByRole('button', { name: 'Close Aero' })).toBeTruthy()
})

test('keeps an OpenRouter model chosen before every provider had a model list', async () => {
  window.localStorage.setItem('canonry:aero:openrouter-model:citypoint', 'anthropic/claude-saved')
  onTestFinished(() => window.localStorage.clear())
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const prompt = vi.spyOn(aero, 'promptAero').mockRejectedValue(new Error('Provider temporarily unavailable'))
  await renderWithProviderReadiness({ providers: [{ id: 'openrouter', label: 'OpenRouter', defaultModel: 'openai/gpt-default', configured: true, keySource: 'config' }], defaultProvider: 'openrouter' }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  fireEvent.change(await screen.findByPlaceholderText('Ask Aero, or / for commands…'), { target: { value: 'Explain my saved results' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
  await waitFor(() => expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ provider: 'openrouter', modelId: 'anthropic/claude-saved' })))
})

test('keeps intermediate responses and renders a completed tool call once, behind its run header', async () => {
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  vi.spyOn(aero, 'promptAero').mockImplementation(async ({ onEvent }) => {
    const assistant: aero.AeroAssistantMessage = { role: 'assistant', timestamp: 1, content: [
      { type: 'text', text: 'Checking the selected market.' },
      { type: 'toolCall', id: 'call-1', name: 'canonry_insights_list', arguments: {} },
    ] }
    const tool: aero.AeroToolResultMessage = { role: 'toolResult', timestamp: 2, toolCallId: 'call-1', content: [{ type: 'text', text: '[]' }] }
    const answer: aero.AeroAssistantMessage = { role: 'assistant', timestamp: 3, content: [{ type: 'text', text: 'No active insights.' }] }
    onEvent({ type: 'message_end', message: assistant })
    onEvent({ type: 'tool_execution_start', toolCallId: 'call-1', toolName: 'canonry_insights_list', label: 'Read insights', args: {} })
    onEvent({ type: 'tool_execution_end', toolCallId: 'call-1', toolName: 'canonry_insights_list', isError: false, result: [] })
    onEvent({ type: 'message_end', message: tool })
    onEvent({ type: 'message_end', message: answer })
    onEvent({ type: 'aero_turn_status', status: { reason: 'completed', toolCalls: 1, modelCalls: 2, durationMs: 2 } })
    transcript.mockResolvedValue({ ...EMPTY_TRANSCRIPT, messages: [assistant, tool, answer] })
  })
  await askAero('Check this market')
  await screen.findByText('No active insights.')
  expect(screen.getByText('Checking the selected market.')).toBeTruthy()
  // The live event and the persisted call are one step, collapsed under one header.
  const header = screen.getByRole('button', { name: /^1 step/ })
  expect(header.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('Read insights')).toBeNull()
  fireEvent.click(header)
  expect(screen.getAllByText('Read insights')).toHaveLength(1)
})

// ── Tool runs ────────────────────────────────────────────────────────
// A run is the tool calls of consecutive assistant messages with no text
// between them. Its header counts real steps; toolkit setup is not one.

interface ScriptedCall {
  id: string
  name: string
  label: string
  durationMs: number
  isError?: boolean
  /** The live start event names no label, as for a tool whose toolkit is not loaded yet. */
  startUnlabelled?: boolean
}
interface ScriptedRound { text?: string; calls: ScriptedCall[] }
type OnAeroEvent = (event: aero.AeroEvent) => void

const LIST_TOOLKITS: ScriptedCall = { id: 'setup-1', name: 'aero_list_toolkits', label: 'Find relevant tools', durationMs: 5 }
const LOAD_TOOLKIT: ScriptedCall = { id: 'setup-2', name: 'aero_load_toolkit', label: 'Load relevant tools', durationMs: 7 }

function readInsights(id: string, durationMs: number, extra: Partial<ScriptedCall> = {}): ScriptedCall {
  return { id, name: 'canonry_insights_list', label: 'Read insights', durationMs, ...extra }
}

function readSentiment(id: string, durationMs: number, extra: Partial<ScriptedCall> = {}): ScriptedCall {
  return { id, name: 'canonry_sentiment_evidence', label: 'Read sentiment evidence', durationMs, ...extra }
}

/**
 * Toolkit setup, then insights, sentiment and insights again, one round each:
 * 3 steps in 120 + 900 + 180 = 1200ms. Setup's 5 + 7ms is not a step's time.
 */
const MULTI_ROUND_RUN: ScriptedRound[] = [
  { calls: [LIST_TOOLKITS] },
  { calls: [LOAD_TOOLKIT] },
  { calls: [readInsights('step-1', 120)] },
  { calls: [readSentiment('step-2', 900)] },
  { calls: [readInsights('step-3', 180)] },
]
const MULTI_ROUND_ANSWER = 'Two insights need attention.'
const MULTI_ROUND_HEADER = '3 steps1.2s'
const SAVED_AT = '2026-10-07T10:00:00.000Z'

function scriptedAssistant(round: ScriptedRound, timestamp: number): aero.AeroAssistantMessage {
  return { role: 'assistant', timestamp, stopReason: 'toolUse', content: [
    ...(round.text ? [{ type: 'text' as const, text: round.text }] : []),
    ...round.calls.map((call) => ({ type: 'toolCall' as const, id: call.id, name: call.name, arguments: {} })),
  ] }
}

function scriptedResult(call: ScriptedCall, timestamp: number): aero.AeroToolResultMessage {
  return {
    role: 'toolResult', timestamp, toolCallId: call.id, isError: call.isError ?? false,
    aeroToolLabel: call.label, aeroDurationMs: call.durationMs, content: [{ type: 'text', text: '{}' }],
  }
}

function finalAnswer(text: string, timestamp = 99): aero.AeroAssistantMessage {
  return { role: 'assistant', timestamp, stopReason: 'stop', content: [{ type: 'text', text }] }
}

function partialAnswer(text: string): aero.AeroEvent {
  return { type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text }] }, assistantMessageEvent: {} }
}

/** The transcript the server saves for a scripted turn. */
function scriptedMessages(rounds: ScriptedRound[], answer: string): aero.AeroMessage[] {
  const messages: aero.AeroMessage[] = [{ role: 'user', content: 'Which insights need attention?', timestamp: 1 }]
  rounds.forEach((round, index) => {
    messages.push(scriptedAssistant(round, 10 + index * 10))
    round.calls.forEach((call, offset) => messages.push(scriptedResult(call, 11 + index * 10 + offset)))
  })
  messages.push(finalAnswer(answer))
  return messages
}

function startCall(onEvent: OnAeroEvent, call: ScriptedCall) {
  onEvent({ type: 'tool_execution_start', toolCallId: call.id, toolName: call.name, label: call.startUnlabelled ? undefined : call.label, args: {} })
}

function endCall(onEvent: OnAeroEvent, call: ScriptedCall, timestamp: number) {
  onEvent({ type: 'tool_execution_end', toolCallId: call.id, toolName: call.name, isError: call.isError ?? false, result: {} })
  onEvent({ type: 'message_end', message: scriptedResult(call, timestamp) })
}

/** One round's live events: the message asking for its calls, then each call's start, end and result. */
function emitRound(onEvent: OnAeroEvent, round: ScriptedRound, index: number) {
  onEvent({ type: 'message_end', message: scriptedAssistant(round, 10 + index * 10) })
  for (const call of round.calls) startCall(onEvent, call)
  round.calls.forEach((call, offset) => endCall(onEvent, call, 11 + index * 10 + offset))
}

function gate() {
  let open!: () => void
  const wait = new Promise<void>((resolve) => { open = resolve })
  return { wait, open }
}

/**
 * Stream a scripted turn through the live events, then hold it open after the
 * answer so a test reads the live render before the saved transcript replaces
 * it. `finish` releases the turn and waits for the saved transcript's reload.
 */
function streamScriptedTurn(rounds: ScriptedRound[], answer: string) {
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const held = gate()
  vi.spyOn(aero, 'promptAero').mockImplementation(async ({ onEvent }) => {
    rounds.forEach((round, index) => emitRound(onEvent, round, index))
    onEvent({ type: 'message_end', message: finalAnswer(answer) })
    onEvent({ type: 'aero_turn_status', status: { reason: 'completed', toolCalls: 5, modelCalls: rounds.length + 1, durationMs: 1300 } })
    await held.wait
    transcript.mockResolvedValue({ ...EMPTY_TRANSCRIPT, messages: scriptedMessages(rounds, answer), updatedAt: SAVED_AT })
  })
  return {
    async finish() {
      // Still the live turn: nothing has been reloaded yet.
      expect(screen.getByRole('button', { name: 'Stop Aero' })).toBeTruthy()
      const reloads = transcript.mock.calls.length
      await act(async () => { held.open() })
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop Aero' })).toBeNull())
      expect(transcript.mock.calls.length).toBeGreaterThan(reloads)
    },
  }
}

async function openAero() {
  await renderWithProviderReadiness(READY_AERO)
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Ask Aero/ })) })
}

function sendPrompt(prompt: string) {
  fireEvent.change(screen.getByRole('textbox', { name: 'Message Aero' }), { target: { value: prompt } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
}

async function askAero(prompt = 'Which insights need attention?') {
  await openAero()
  sendPrompt(prompt)
}

/** Run headers only: "3 steps…" when done, "Reading insights…" or "Working…" while running. */
function runHeaders() {
  return screen.getAllByRole('button', { name: /^(\d+ (setup )?steps?|[A-Z][a-z]+ing\b[^…]*…)/ })
}

function runPanel(header: HTMLElement) {
  const panel = document.getElementById(header.getAttribute('aria-controls') ?? '')
  expect(panel).not.toBeNull()
  return within(panel as HTMLElement)
}

test('collapses a multi-round tool run into one header that counts real steps, live and saved', async () => {
  const turn = streamScriptedTurn(MULTI_ROUND_RUN, MULTI_ROUND_ANSWER)
  await askAero()
  await screen.findByText(MULTI_ROUND_ANSWER)

  const expectOneCollapsedRun = () => {
    const headers = runHeaders()
    expect(headers).toHaveLength(1)
    expect(headers[0].textContent).toBe(MULTI_ROUND_HEADER)
    expect(headers[0].getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('Read insights')).toBeNull()
    expect(screen.queryByText('Find relevant tools')).toBeNull()
  }
  // The live render of the finished turn, before any reload.
  expectOneCollapsedRun()
  await turn.finish()
  // The saved transcript renders the same run.
  expectOneCollapsedRun()
})

test('an expanded run merges same-label calls in first-seen order and folds toolkit setup out of the step count', async () => {
  const turn = streamScriptedTurn(MULTI_ROUND_RUN, MULTI_ROUND_ANSWER)
  await askAero()
  await screen.findByText(MULTI_ROUND_ANSWER)

  fireEvent.click(runHeaders()[0])
  // One row per label, in the order each label first ran: both insight reads
  // (×2, 120 + 180ms) come before sentiment, which ran between them. Setup is
  // one muted row (5 + 7ms) after the steps.
  const expectRows = () => {
    const [header] = runHeaders()
    expect(header.getAttribute('aria-expanded')).toBe('true')
    expect(runPanel(header).getAllByRole('button').map((row) => row.textContent)).toEqual([
      'Read insights×2done300ms',
      'Read sentiment evidencedone900ms',
      '+ 2 setup stepsdone12ms',
    ])
  }
  expectRows()
  await turn.finish()
  // The reload keeps the run open, with the same rows.
  expectRows()

  const steps = runPanel(runHeaders()[0])
  expect(steps.queryByText('Find relevant tools')).toBeNull()
  fireEvent.click(steps.getByRole('button', { name: /setup steps/ }))
  expect(steps.getByText('Find relevant tools')).toBeTruthy()
  expect(steps.getByText('Load relevant tools')).toBeTruthy()
  fireEvent.click(steps.getByRole('button', { name: /^Read insights/ }))
  // The merged row's title plus each call's own card.
  expect(steps.getAllByText('Read insights')).toHaveLength(3)
})

test('the run header names each phase without duplicating progress or losing its open state', async () => {
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const thinking = gate()
  const loading = gate()
  const between = gate()
  const reading = gate()
  const reviewing = gate()
  const nextReading = gate()
  const answering = gate()
  const saving = gate()
  const read = readSentiment('step-1', 900)
  const nextRead = readInsights('step-2', 100)
  // Whitespace ahead of a message's calls is not text: it neither closes the run nor ends it.
  const rounds: ScriptedRound[] = [{ calls: [LOAD_TOOLKIT] }, { text: '\n\n', calls: [read] }, { calls: [nextRead] }]
  vi.spyOn(aero, 'promptAero').mockImplementation(async ({ onEvent }) => {
    await thinking.wait
    onEvent({ type: 'message_end', message: scriptedAssistant(rounds[0], 10) })
    startCall(onEvent, LOAD_TOOLKIT)
    await loading.wait
    endCall(onEvent, LOAD_TOOLKIT, 11)
    onEvent(partialAnswer('\n\n'))
    await between.wait
    onEvent({ type: 'message_end', message: scriptedAssistant(rounds[1], 20) })
    startCall(onEvent, read)
    await reading.wait
    endCall(onEvent, read, 21)
    await reviewing.wait
    onEvent({ type: 'message_end', message: scriptedAssistant(rounds[2], 30) })
    startCall(onEvent, nextRead)
    await nextReading.wait
    endCall(onEvent, nextRead, 31)
    onEvent(partialAnswer('Two insights'))
    await answering.wait
    onEvent({ type: 'message_end', message: finalAnswer(MULTI_ROUND_ANSWER) })
    transcript.mockImplementation(async () => {
      await saving.wait
      return { ...EMPTY_TRANSCRIPT, messages: scriptedMessages(rounds, MULTI_ROUND_ANSWER), updatedAt: SAVED_AT }
    })
  })
  await askAero()
  const expectProgress = (text: string) => {
    expect(screen.queryByLabelText('Aero is thinking')).toBeNull()
    const statuses = screen.getAllByRole('status')
    expect(statuses).toHaveLength(1)
    expect(statuses[0].textContent).toContain(text)
    return statuses[0]
  }
  expectProgress('Thinking…')

  // Only toolkit setup is running: no step yet.
  await act(async () => { thinking.open() })
  const header = await screen.findByRole('button', { name: /^Loading tools…/ })
  const progress = expectProgress('Loading tools…')
  expect(header.getAttribute('aria-expanded')).toBe('false')
  expect(within(header).queryByText(/^step/)).toBeNull()

  // Whitespace and gaps keep one progress owner, without a second typing row.
  await act(async () => { loading.open() })
  expect(expectProgress('Preparing next step…')).toBe(progress)
  fireEvent.click(header)
  expect(header.getAttribute('aria-expanded')).toBe('true')

  await act(async () => { between.open() })
  expect(expectProgress('Reading sentiment evidence…')).toBe(progress)
  // The ticking clock is shown but kept out of the button's name.
  expect(screen.getByRole('button', { name: /^Reading sentiment evidence…\s*step 1$/ })).toBe(header)
  expect(within(header).getByText(/^\d+s$/)).toBeTruthy()
  expect(runHeaders()).toHaveLength(1)
  expect(header.getAttribute('aria-expanded')).toBe('true')
  expect(runPanel(header).getByText('running…')).toBeTruthy()

  await act(async () => { reading.open() })
  expect(expectProgress('Reviewing results…')).toBe(progress)
  await act(async () => { reviewing.open() })
  expect(expectProgress('Reading insights…')).toBe(progress)
  expect(header.getAttribute('aria-expanded')).toBe('true')

  // Once the answer streams, the run before it is done.
  await act(async () => { nextReading.open() })
  await screen.findByText('Two insights')
  expect(screen.queryAllByRole('status')).toHaveLength(0)
  expect(header.textContent).toBe('2 steps1.0s')
  expect(header.getAttribute('aria-expanded')).toBe('true')

  const reloads = transcript.mock.calls.length
  await act(async () => { answering.open() })
  await screen.findByText(MULTI_ROUND_ANSWER)
  await waitFor(() => expect(transcript.mock.calls.length).toBeGreaterThan(reloads))
  // A final message must not restart progress while its saved transcript is loading.
  expect(screen.getByRole('button', { name: 'Stop Aero' })).toBeTruthy()
  expect(screen.queryAllByRole('status')).toHaveLength(0)
  await act(async () => { saving.open() })
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop Aero' })).toBeNull())
  // The saved transcript's reload keeps the same run, still open.
  const [saved] = runHeaders()
  expect(saved.textContent).toBe('2 steps1.0s')
  expect(saved.getAttribute('aria-expanded')).toBe('true')
})

test('a two-verb tool label reads as working rather than half a sentence', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const clearing = gate()
  const clear: ScriptedCall = { id: 'step-1', name: 'canonry_results_clear', label: 'Preview or clear saved results', durationMs: 30 }
  vi.spyOn(aero, 'promptAero').mockImplementation(async ({ onEvent }) => {
    onEvent({ type: 'message_end', message: scriptedAssistant({ calls: [clear] }, 10) })
    startCall(onEvent, clear)
    await clearing.wait
    endCall(onEvent, clear, 11)
    onEvent({ type: 'message_end', message: finalAnswer('Nothing was cleared.') })
  })
  await askAero()

  expect(await screen.findByRole('button', { name: /^Working…\s*step 1$/ })).toBeTruthy()
  expect(screen.queryByText(/^Previewing or clear/)).toBeNull()
  await act(async () => { clearing.open() })
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop Aero' })).toBeNull())
})

test('a failed step stays visible on the collapsed run header; a failed setup call is not a failed step', async () => {
  const turn = streamScriptedTurn([
    { calls: [{ ...LOAD_TOOLKIT, isError: true }] },
    { calls: [readInsights('step-1', 100), readSentiment('step-2', 50, { isError: true })] },
  ], 'Sentiment could not be read.')
  await askAero()
  await screen.findByText('Sentiment could not be read.')

  const expectFailedRun = () => {
    const [header] = runHeaders()
    expect(header.getAttribute('aria-expanded')).toBe('false')
    // One of two steps failed, in 100 + 50ms. The failed toolkit load adds
    // neither a failure nor time to the steps.
    expect(header.textContent).toBe('2 steps1 failed150ms')
    // The failing call's own card stays folded until the run opens.
    expect(screen.queryByText('Read sentiment evidence')).toBeNull()
    expect(screen.queryByText('failed')).toBeNull()
  }
  expectFailedRun()
  await turn.finish()
  expectFailedRun()

  // The setup row keeps its own failure.
  const [header] = runHeaders()
  fireEvent.click(header)
  expect(runPanel(header).getByRole('button', { name: /setup step/ }).textContent).toBe('+ 1 setup step1 failed7ms')
})

test('a call that streams with no label takes its saved label, so live and saved rows match', async () => {
  // Called before its toolkit loaded: the live start event has no label, the saved result does.
  const turn = streamScriptedTurn([
    { calls: [readInsights('step-1', 5, { isError: true, startUnlabelled: true })] },
    { calls: [LOAD_TOOLKIT] },
    { calls: [readInsights('step-2', 50)] },
  ], MULTI_ROUND_ANSWER)
  await askAero()
  await screen.findByText(MULTI_ROUND_ANSWER)

  fireEvent.click(runHeaders()[0])
  const expectRows = () => {
    const [header] = runHeaders()
    expect(header.textContent).toBe('2 steps1 failed55ms')
    expect(runPanel(header).getAllByRole('button').map((row) => row.textContent)).toEqual([
      'Read insights×21 failed55ms',
      '+ 1 setup stepdone7ms',
    ])
  }
  expectRows()
  await turn.finish()
  expectRows()
})

test('a step row keeps its place, open and focused, when a same-label call joins it', async () => {
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const firstDone = gate()
  const held = gate()
  const rounds: ScriptedRound[] = [{ calls: [readInsights('step-1', 120)] }, { calls: [readInsights('step-2', 180)] }]
  vi.spyOn(aero, 'promptAero').mockImplementation(async ({ onEvent }) => {
    emitRound(onEvent, rounds[0], 0)
    await firstDone.wait
    emitRound(onEvent, rounds[1], 1)
    await held.wait
    onEvent({ type: 'message_end', message: finalAnswer(MULTI_ROUND_ANSWER) })
    transcript.mockResolvedValue({ ...EMPTY_TRANSCRIPT, messages: scriptedMessages(rounds, MULTI_ROUND_ANSWER), updatedAt: SAVED_AT })
  })
  await askAero()

  const header = await screen.findByRole('button', { name: /^Reviewing results…/ })
  fireEvent.click(header)
  // One call so far: its own card, opened and focused to read its inputs.
  const card = runPanel(header).getByRole('button', { name: /^Read insights/ })
  act(() => { card.focus() })
  fireEvent.click(card)
  expect(card.getAttribute('aria-expanded')).toBe('true')
  expect(runPanel(header).getByText('Inputs')).toBeTruthy()

  await act(async () => { firstDone.open() })
  await waitFor(() => expect(runPanel(header).getAllByRole('button')).toHaveLength(3))
  const [fold, first, second] = runPanel(header).getAllByRole('button')
  // The fold header joins above the same card, which stays mounted, open and focused.
  expect(fold.textContent).toBe('Read insights×2done300ms')
  expect(fold.getAttribute('aria-expanded')).toBe('true')
  expect(first).toBe(card)
  expect(card.isConnected).toBe(true)
  expect(document.activeElement).toBe(card)
  expect(card.getAttribute('aria-expanded')).toBe('true')
  expect(second.getAttribute('aria-expanded')).toBe('false')

  await act(async () => { held.open() })
  await screen.findByText(MULTI_ROUND_ANSWER)
})

test('a saved transcript renders the same collapsed run header as the live turn', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({
    ...EMPTY_TRANSCRIPT,
    messages: scriptedMessages(MULTI_ROUND_RUN, MULTI_ROUND_ANSWER),
    updatedAt: SAVED_AT,
  })
  await openAero()
  await screen.findByText(MULTI_ROUND_ANSWER)

  const headers = runHeaders()
  expect(headers).toHaveLength(1)
  expect(headers[0].textContent).toBe(MULTI_ROUND_HEADER)
  expect(headers[0].getAttribute('aria-expanded')).toBe('false')
  // Nothing is streaming, so nothing in the saved run is running or interrupted.
  expect(screen.queryByText('interrupted')).toBeNull()
})

test('assistant text between tool calls closes one run and starts the next', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({
    ...EMPTY_TRANSCRIPT,
    messages: scriptedMessages([
      { calls: [readInsights('step-1', 100)] },
      { text: 'Two insights are open. Checking sentiment next.', calls: [readSentiment('step-2', 200)] },
    ], MULTI_ROUND_ANSWER),
    updatedAt: SAVED_AT,
  })
  await openAero()
  await screen.findByText(MULTI_ROUND_ANSWER)

  const headers = runHeaders()
  expect(headers.map((header) => header.textContent)).toEqual(['1 step100ms', '1 step200ms'])
  const interim = screen.getByText('Two insights are open. Checking sentiment next.')
  // The interim text sits between the two runs, above the calls it introduced.
  expect(headers[0].compareDocumentPosition(interim) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(interim.compareDocumentPosition(headers[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('a new prompt closes the run before it, even when that turn ended on tool calls', async () => {
  const first = readInsights('step-1', 100)
  const second = readSentiment('step-2', 200)
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({
    ...EMPTY_TRANSCRIPT,
    // The first turn hit its tool limit: calls, no text.
    messages: [
      { role: 'user', content: 'Which insights need attention?', timestamp: 1 },
      scriptedAssistant({ calls: [first] }, 10),
      scriptedResult(first, 11),
      { role: 'user', content: 'And sentiment?', timestamp: 20 },
      scriptedAssistant({ calls: [second] }, 30),
      scriptedResult(second, 31),
      finalAnswer(MULTI_ROUND_ANSWER),
    ],
    updatedAt: SAVED_AT,
  })
  await openAero()
  await screen.findByText(MULTI_ROUND_ANSWER)

  const headers = runHeaders()
  expect(headers.map((header) => header.textContent)).toEqual(['1 step100ms', '1 step200ms'])
  const secondPrompt = screen.getByText('And sentiment?')
  expect(headers[0].compareDocumentPosition(secondPrompt) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(secondPrompt.compareDocumentPosition(headers[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('runs from earlier turns stay settled while a new turn streams', async () => {
  const cutOff = readInsights('cut-1', 0)
  const earlier = readSentiment('done-1', 100)
  const current = readInsights('live-1', 40)
  const savedEarlier: aero.AeroMessage[] = [
    { role: 'user', content: 'Which insights need attention?', timestamp: 1 },
    // Stopped while the model was still asking for a call: no result was saved.
    { role: 'assistant', timestamp: 10, stopReason: 'aborted', content: [
      { type: 'text', text: 'Looking.' },
      { type: 'toolCall', id: cutOff.id, name: cutOff.name, arguments: {} },
    ] },
    { role: 'user', content: 'And sentiment?', timestamp: 20 },
    scriptedAssistant({ calls: [earlier] }, 30),
    scriptedResult(earlier, 31),
    finalAnswer('Sentiment is steady.', 40),
  ]
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ ...EMPTY_TRANSCRIPT, messages: savedEarlier, updatedAt: SAVED_AT })
  const inFlight = gate()
  const between = gate()
  vi.spyOn(aero, 'promptAero').mockImplementation(async ({ onEvent }) => {
    onEvent({ type: 'message_end', message: scriptedAssistant({ calls: [current] }, 50) })
    startCall(onEvent, current)
    await inFlight.wait
    endCall(onEvent, current, 51)
    await between.wait
    onEvent({ type: 'message_end', message: finalAnswer('The market held.', 60) })
    transcript.mockResolvedValue({ ...EMPTY_TRANSCRIPT, messages: [
      ...savedEarlier,
      { role: 'user', content: 'And the market?', timestamp: 45 },
      scriptedAssistant({ calls: [current] }, 50),
      scriptedResult(current, 51),
      finalAnswer('The market held.', 60),
    ], updatedAt: '2026-10-07T10:05:00.000Z' })
  })
  await openAero()
  await screen.findByText('Sentiment is steady.')
  expect(runHeaders().map((header) => header.textContent)).toEqual(['1 stepinterrupted', '1 step100ms'])

  sendPrompt('And the market?')
  // The cut-off call is not running again, and the finished run is not waiting on a step.
  const expectEarlierRunsSettled = () => {
    const headers = runHeaders()
    expect(headers).toHaveLength(3)
    expect(headers[0].textContent).toBe('1 stepinterrupted')
    expect(headers[1].textContent).toBe('1 step100ms')
    return headers[2]
  }
  await screen.findByRole('button', { name: /^Reading insights…/ })
  expect(expectEarlierRunsSettled().textContent).toMatch(/^Reading insights…step 1\d+s$/)

  await act(async () => { inFlight.open() })
  await waitFor(() => expect(expectEarlierRunsSettled().textContent).toMatch(/^Reviewing results…\d+s$/))

  await act(async () => { between.open() })
  await screen.findByText('The market held.')
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop Aero' })).toBeNull())
  expect(runHeaders().map((header) => header.textContent)).toEqual(['1 stepinterrupted', '1 step100ms', '1 step40ms'])
})

test('shows an error when a turn ends with an error status and no error event', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue(EMPTY_TRANSCRIPT)
  const settling = gate()
  vi.spyOn(aero, 'promptAero').mockImplementation(async ({ onEvent }) => {
    // A wrap-up request that threw: its failure message is filtered, only the status arrives.
    onEvent({ type: 'aero_turn_status', status: { reason: 'error', toolCalls: 30, modelCalls: 12, durationMs: 9 } })
    await settling.wait
  })
  await askAero('Which Properties are most criticized?')
  await screen.findByText('Aero could not finish this answer. Retry to ask again.')
  expect(screen.queryByText(/Tool-call limit reached/)).toBeNull()
  expect(screen.queryAllByRole('status')).toHaveLength(0)
  await act(async () => { settling.open() })
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop Aero' })).toBeNull())
})

test('Stop keeps Retry only for the original conversation and polling preserves a new draft', async () => {
  const transcript = vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ ...EMPTY_TRANSCRIPT, conversationId: 'original' })
  const prompt = vi.spyOn(aero, 'promptAero').mockImplementation(async ({ onEvent, signal }) => {
    onEvent({ type: 'message_update', message: { role: 'assistant', content: [{ type: 'text', text: 'The measured change is' }] }, assistantMessageEvent: {} })
    await new Promise<void>((_resolve, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true }))
  })
  await askAero('Explain this change')
  await screen.findByText('The measured change is')
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  onTestFinished(() => { vi.useRealTimers() })
  fireEvent.click(screen.getByRole('button', { name: 'Stop Aero' }))
  await screen.findByText(/Stopped. Partial response preserved/)
  expect(screen.getByText('The measured change is')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  const input = screen.getByRole('textbox', { name: 'Message Aero' }) as HTMLTextAreaElement
  fireEvent.change(input, { target: { value: 'Show the new market' } })
  transcript.mockResolvedValue({ ...EMPTY_TRANSCRIPT, conversationId: 'replacement', messages: [finalAnswer('Another saved conversation')] })
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
  expect(screen.getByText('Another saved conversation')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expect(screen.queryByText(/Stopped. Partial response preserved/)).toBeNull()
  expect(input.value).toBe('Show the new market')
  expect(prompt).toHaveBeenCalledTimes(1)
})

test('new conversation preserves history; reopen and explicit delete use distinct controls', async () => {
  const { input } = await openAeroWithSavedWriteScope(true)
  const archived = { id: 'old', title: 'London Property diagnosis', active: false, modelProvider: 'openai', modelId: 'test', createdAt: '2026-09-21T10:00:00Z', updatedAt: '2026-09-21T10:00:00Z' }
  const create = vi.spyOn(api, 'createAgentConversation').mockResolvedValue({ ...archived, id: 'new', active: true, messages: [], isStreaming: false })
  const list = vi.spyOn(api, 'listAgentConversations').mockResolvedValue({ conversations: [archived], currentConversationId: 'new', nextOffset: null })
  const resume = vi.spyOn(api, 'resumeAgentConversation').mockResolvedValue({ ...archived, active: true, messages: [], isStreaming: false })
  const remove = vi.spyOn(api, 'deleteAgentConversation').mockResolvedValue({ id: 'old', status: 'deleted' })
  expect(screen.queryByRole('button', { name: 'Reset conversation' })).toBeNull()
  fireEvent.change(input, { target: { value: 'Unsent draft' } })
  fireEvent.click(screen.getByRole('button', { name: 'New conversation' }))
  await waitFor(() => expect(create).toHaveBeenCalledWith(PROJECT_NAME, expect.stringMatching(/^[a-f0-9-]{36}$/)))
  await waitFor(() => expect(screen.getByRole('button', { name: 'History' }).hasAttribute('disabled')).toBe(false))
  expect((input as HTMLTextAreaElement).value).toBe('Unsent draft')
  fireEvent.click(screen.getByRole('button', { name: 'History' }))
  await screen.findByRole('button', { name: /London Property diagnosis.*Sep 21/ })
  expect(screen.getByLabelText('Message Aero').hasAttribute('disabled')).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: /London Property diagnosis.*Sep 21/ }))
  await waitFor(() => expect(resume).toHaveBeenCalledWith(PROJECT_NAME, 'old'))
  await waitFor(() => expect(screen.getByRole('button', { name: 'History' }).hasAttribute('disabled')).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'History' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Delete conversation: London Property diagnosis' }))
  expect(remove).not.toHaveBeenCalled()
  expect(screen.getByText('Delete this conversation permanently? Shared project notes will be kept.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Delete conversation: London Property diagnosis' }))
  fireEvent.click(screen.getByRole('button', { name: 'Delete conversation' }))
  await waitFor(() => expect(remove).toHaveBeenCalledWith(PROJECT_NAME, 'old'))
  expect(list).toHaveBeenCalled()
})

test('history failures remain visible', async () => {
  await openAeroWithSavedWriteScope(true)
  vi.spyOn(api, 'listAgentConversations').mockRejectedValue(new Error('History unavailable'))
  fireEvent.click(screen.getByRole('button', { name: 'History' }))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'History unavailable')
})

// A conversation's stored provider is provenance. Saving it as the dashboard's
// choice would make every later prompt name it, which outranks the server pin.
test('reopening a conversation does not save its provider as the dashboard choice', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedSweeps: false } }
  const setItem = vi.fn()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem, removeItem: vi.fn(), clear: vi.fn() })
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ messages: [], modelProvider: null, modelId: null, updatedAt: null })
  const archived = { id: 'old', title: 'London Property diagnosis', active: false, modelProvider: 'openai', modelId: 'test', createdAt: '2026-09-21T10:00:00Z', updatedAt: '2026-09-21T10:00:00Z' }
  vi.spyOn(api, 'listAgentConversations').mockResolvedValue({ conversations: [archived], currentConversationId: 'new', nextOffset: null })
  const resume = vi.spyOn(api, 'resumeAgentConversation').mockResolvedValue({ ...archived, active: true, messages: [], isStreaming: false })
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  fireEvent.click(await screen.findByRole('button', { name: 'History' }))
  fireEvent.click(await screen.findByRole('button', { name: /London Property diagnosis.*Sep 21/ }))
  await waitFor(() => expect(resume).toHaveBeenCalledWith(PROJECT_NAME, 'old'))
  await waitFor(() => expect(screen.getByRole('button', { name: 'History' }).hasAttribute('disabled')).toBe(false))
  expect(setItem.mock.calls.filter(([key]) => String(key).includes(':provider:'))).toEqual([])
})

test('fits the slash palette to the room above the composer so no command is cut off', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ messages: [], modelProvider: null, modelId: null, updatedAt: null })
  // Panel top at 100px, composer at 300px, palette header 20px: 300 - 100 - 16 - 20 = 164px of list.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const top = this.hasAttribute('data-aero-panel') ? 100 : this.querySelector(':scope > form') ? 300 : 0
    const height = this.textContent === 'Commands' ? 20 : 0
    return { top, height, bottom: top + height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect
  })
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  }, 'admin')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i })) })
  fireEvent.change(screen.getByPlaceholderText('Ask Aero, or / for commands…'), { target: { value: '/' } })

  const list = screen.getByRole('listbox')
  expect(list.style.maxHeight).toBe('164px')
  expect(screen.getByText('/status')).toBeTruthy()
})

// ── Public demo preview ──────────────────────────────────────────────
// The demo has no agent routes and no model. Its bar plays the demo server's
// scripted answers, and must never reach a live Aero endpoint.

const DEMO_KEY: ApiKeyAccess = { id: 'public-demo-viewer', scopes: ['read'], projectId: null, readOnly: false }
const PREVIEW_URL = `/api/v1/projects/${PROJECT_NAME}/agent/preview`
const STATUS_PROMPT = 'Give me a quick status: the latest check, which engines answered, and anything that needs attention.'
const PREVIEW: AeroPreviewResponse = {
  project: PROJECT_NAME,
  seededAt: '2026-09-23T12:00:00.000Z',
  starters: [
    {
      id: 'status',
      steps: [{
        text: 'Checking the latest check.',
        tool: {
          name: 'canonry_project_overview',
          label: 'Get project overview (composite)',
          arguments: { project: PROJECT_NAME },
          result: { latestRun: { status: 'completed' } },
          durationMs: 640,
        },
      }],
      answer: 'The latest check completed on all three engines.',
    },
    { id: 'changes', steps: [], answer: 'Nothing moved beyond normal run-to-run noise.' },
    { id: 'gaps', steps: [], answer: 'Two tracked queries have no mention from any engine.' },
    { id: 'insights', steps: [], answer: 'Three medium insights lead the list.' },
  ],
}

async function renderPreview({ reducedMotion = true } = {}) {
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true }, dashboard: { showAgentBar: false } }
  if (reducedMotion) vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }))
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (url.endsWith(PREVIEW_URL)) return new Response(JSON.stringify(PREVIEW), { status: 200, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify({ error: { code: 'DEMO_READ_ONLY', message: 'unavailable in the view-only demo' } }), { status: 403 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const live = [
    vi.spyOn(aero, 'fetchAeroTranscript'),
    vi.spyOn(aero, 'fetchAgentProviders'),
    vi.spyOn(aero, 'promptAero'),
    vi.spyOn(aero, 'resetAeroTranscript'),
    vi.spyOn(api, 'listAgentConversations'),
    vi.spyOn(api, 'createAgentConversation'),
    vi.spyOn(api, 'resumeAgentConversation'),
  ]
  // No provider readiness is seeded: the preview must not wait on that check.
  const rendered = await renderWithProviderReadiness(null, null, DEMO_KEY)
  const requestedUrls = () => fetchMock.mock.calls.map(([input]) => (typeof input === 'string' ? input : input instanceof URL ? input.href : input.url))
  const expectNoLiveCalls = () => {
    for (const spy of live) expect(spy).not.toHaveBeenCalled()
    for (const url of requestedUrls()) expect(url).toMatch(/\/agent\/preview$/)
  }
  return { ...rendered, fetchMock, requestedUrls, expectNoLiveCalls }
}

test('demo conversations load once, play locally and reset without operator requests', async () => {
  const { requestedUrls, expectNoLiveCalls } = await renderPreview()
  expect(screen.queryByRole('status')).toBeNull()
  expect(requestedUrls()).toEqual([])

  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  await waitFor(() => expect(requestedUrls()).toEqual([PREVIEW_URL]))
  expect(screen.getByRole('button', { name: /New conversation/i })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /History/i })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Aero model:/ })).toBeNull()
  expect(screen.getByPlaceholderText('Type / for a starting point')).toBeTruthy()

  expect(screen.getByText(/Sample answers on demo data\./)).toBeTruthy()
  const site = screen.getByRole('link', { name: /Aero answers from your own Canonry data\./ })
  expect(site.getAttribute('href')).toBe('https://canonry.ai')
  expect(site.getAttribute('target')).toBe('_blank')
  expect(site.getAttribute('rel')).toBe('noopener noreferrer')
  fireEvent.click(await screen.findByRole('button', { name: 'Status' }))

  await screen.findByText('The latest check completed on all three engines.')
  expect(screen.getByText(STATUS_PROMPT)).toBeTruthy()
  expect(screen.getByText('Checking the latest check.')).toBeTruthy()
  const header = screen.getByRole('button', { name: /^1 step/ })
  expect(header.textContent).toBe('1 step640ms')
  expect(screen.queryByText('interrupted')).toBeNull()
  fireEvent.click(header)
  expect(screen.getAllByText('Get project overview (composite)')).toHaveLength(1)
  expect(screen.getByText('done')).toBeTruthy()
  // Nothing an operator would run elsewhere: the demo has no CLI to paste into.
  expect(screen.queryByRole('button', { name: 'Copy as CLI command' })).toBeNull()
  // The starters stay in reach once an answer is in.
  for (const label of ['Status', 'What changed', 'Biggest gaps', 'Top insights']) {
    expect(screen.getByRole('button', { name: label })).toBeTruthy()
  }

  fireEvent.click(screen.getByRole('button', { name: 'Top insights' }))
  await screen.findByText('Three medium insights lead the list.')
  expect(requestedUrls()).toEqual([PREVIEW_URL])
  fireEvent.click(screen.getByRole('button', { name: /New conversation/i }))
  expect(screen.queryByText('The latest check completed on all three engines.')).toBeNull()
  expect(screen.queryByText('Three medium insights lead the list.')).toBeNull()
  expect(screen.getByText(/See how Aero answers about/)).toBeTruthy()
  expectNoLiveCalls()
})

test('the demo palette lists only the four starters and plays the one picked', async () => {
  const { expectNoLiveCalls } = await renderPreview()
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  fireEvent.change(screen.getByPlaceholderText('Type / for a starting point'), { target: { value: '/' } })

  const options = screen.getAllByRole('option').map((option) => option.textContent)
  expect(options).toEqual(['Status/status', 'What changed/changes', 'Biggest gaps/gaps', 'Top insights/insights'])
  expect(screen.getByText('Starting points')).toBeTruthy()
  for (const hidden of ['/last-run', '/run-sweep', '/queries', '/competitors', '/new']) {
    expect(screen.queryByText(hidden)).toBeNull()
  }

  fireEvent.click(screen.getByRole('option', { name: /What changed/ }))
  await screen.findByText('Nothing moved beyond normal run-to-run noise.')

  // A command typed in full plays its starter too.
  const input = screen.getByPlaceholderText('Type / for a starting point')
  fireEvent.change(input, { target: { value: '/gaps ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await screen.findByText('Two tracked queries have no mention from any engine.')
  expectNoLiveCalls()
})

test('the demo never sends free text', async () => {
  const { expectNoLiveCalls } = await renderPreview()
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  const input = screen.getByPlaceholderText('Type / for a starting point')
  fireEvent.change(input, { target: { value: 'How are we doing on roof repair?' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))

  expect(await screen.findByText('This demo plays sample answers only. Pick a starting point, or type / to choose one.')).toBeTruthy()
  expect(screen.queryByText('You')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  expectNoLiveCalls()
})

// Load the preview through the real query client before controlling the
// scripted thinking, tool and typing delays. Keep the network on real timers.
async function startDemoTool() {
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  const starter = await screen.findByRole('button', { name: 'Status' })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(() => { vi.useRealTimers() })
  await act(async () => { fireEvent.click(starter) })
  await act(async () => { await vi.advanceTimersByTimeAsync(500) })
  expect(screen.getByText('Checking the latest check.')).toBeTruthy()
  expect(screen.getByText('Getting project overview (composite)…')).toBeTruthy()
}

test('Stop in the demo keeps the partial answer and says nothing was left running', async () => {
  const { expectNoLiveCalls } = await renderPreview({ reducedMotion: false })
  await startDemoTool()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stop Aero' })) })
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
  expect(screen.getByText('Stopped. The sample answer so far is kept.')).toBeTruthy()
  expect(screen.queryByText(/dispatched/)).toBeNull()
  expect(screen.getByText('Checking the latest check.')).toBeTruthy()
  // The pill stays on the collapsed header.
  expect(screen.getByRole('button', { name: /^1 step/ }).textContent).toBe('1 stepinterrupted')
  expect(screen.queryByText('The latest check completed on all three engines.')).toBeNull()
  expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
  expectNoLiveCalls()
})

test('with motion the demo shows the tool running, then types the answer to completion', async () => {
  await renderPreview({ reducedMotion: false })
  await startDemoTool()
  expect(screen.getByText('step 1')).toBeTruthy()
  expect(screen.queryByText('The latest check completed on all three engines.')).toBeNull()
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000) })
  expect(screen.getByText('The latest check completed on all three engines.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Stop Aero' })).toBeNull()
  const header = screen.getByRole('button', { name: /^1 step/ })
  expect(header.textContent).toBe('1 step640ms')
  fireEvent.click(header)
  expect(screen.getByText('done')).toBeTruthy()
  expect(screen.getAllByText('Get project overview (composite)')).toHaveLength(1)
})

test('unmounting the demo bar stops playback', async () => {
  const { unmount } = await renderPreview({ reducedMotion: false })
  await startDemoTool()
  const abort = vi.spyOn(AbortController.prototype, 'abort')
  unmount()
  expect(abort).toHaveBeenCalled()
})

test('grows the composer with a multi-line message up to a cap, so its first lines stay in view', async () => {
  vi.spyOn(aero, 'fetchAeroTranscript').mockResolvedValue({ messages: [], modelProvider: null, modelId: null, updatedAt: null })
  let contentHeight = 72
  vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(() => contentHeight)
  await renderWithProviderReadiness({
    providers: [{ id: 'openai', label: 'OpenAI', defaultModel: 'gpt-5.4', configured: true, keySource: 'config' }],
    defaultProvider: 'openai',
  }, 'admin')
  fireEvent.click(screen.getByRole('button', { name: /Ask Aero about citypoint/i }))
  const input = screen.getByRole('textbox', { name: 'Message Aero' }) as HTMLTextAreaElement

  fireEvent.change(input, { target: { value: 'line one\nline two\nline three' } })
  expect(input.style.height).toBe('72px')

  contentHeight = 600
  fireEvent.change(input, { target: { value: 'a much longer message\n'.repeat(20) } })
  expect(input.style.height).toBe('144px')
})
