import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test } from 'vitest'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'

import { DashboardProvider, WorkspaceProjectName } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { SettingsPage } from '../src/pages/SettingsPage.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'
import { connectionFixture, settingsFixture } from './provider-settings-fixtures.js'

afterEach(cleanup)

async function renderSettings(fixture: ReturnType<typeof createDashboardFixture>, workspaceProject?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const root = createRootRoute()
  const settings = createRoute({ getParentRoute: () => root, path: '/settings', component: SettingsPage })
  const projectSettings = createRoute({ getParentRoute: () => root, path: '/projects/$projectName/settings', component: () => null })
  const setup = createRoute({ getParentRoute: () => root, path: '/setup', component: () => null })
  const router = createRouter({ routeTree: root.addChildren([settings, projectSettings, setup]), history: createMemoryHistory({ initialEntries: ['/settings'] }) })
  await router.load()
  render(<QueryClientProvider client={client}><DashboardProvider value={fixture}><WorkspaceProjectName value={workspaceProject}><RouterProvider router={router} /></WorkspaceProjectName></DashboardProvider></QueryClientProvider>)
  return router
}

test('saving the OpenRouter key offers project model selection without choosing a sweep model', async () => {
  const fixture = createDashboardFixture()
  fixture.dashboard.settings.providerStatuses = [{ name: 'openrouter', displayName: 'OpenRouter', state: 'needs-config', detail: 'Connect OpenRouter.' }]
  const writes: { path: string; method?: string; body: unknown }[] = []
  let connection = connectionFixture({ name: 'openrouter', displayName: 'OpenRouter', kind: 'model-gateway', configured: false, apiKeyConfigured: false, defaultModel: null, effectiveModel: null, capabilities: { apiKey: true, clearApiKey: false, baseUrl: true, resetBaseUrl: true, model: false, quota: true, disconnect: true, reload: true } })
  const restore = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return jsonResponse(settingsFixture([connection]))
    if (path === '/api/v1/cdp/status' && init?.method === 'GET') return jsonResponse({ connected: false, targets: [] })
    if (path === '/api/v1/settings/providers/openrouter' && init?.method === 'GET') return jsonResponse(connection)
    if (path === '/api/v1/settings/providers/openrouter' && init?.method === 'PUT') {
      writes.push({ path, method: init.method, body: init.body ? JSON.parse(String(init.body)) : null })
      connection = { ...connection, configured: true, apiKeyConfigured: true }
      return jsonResponse({ name: 'openrouter', configured: true })
    }
    throw new Error(`Unexpected fetch: ${init?.method} ${path}`)
  })
  onTestFinished(restore)
  await renderSettings(fixture)
  const router = await screen.findByRole('button', { name: 'Configure OpenRouter' })
  fireEvent.click(router)
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Selected setting' })))
  expect(screen.queryByRole('textbox', { name: 'Model (optional)' })).toBeNull()
  fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'openrouter-test-key' } })
  expect(screen.queryByText('Instance model')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Save connection', exact: true }))
  const destination = await screen.findByRole('link', { name: 'Project settings' })
  expect(destination.getAttribute('href')).toBe(`/projects/${encodeURIComponent(fixture.dashboard.projects[0]!.project.name)}/settings#answer-engines`)
  await waitFor(() => expect(writes).toEqual([{ path: '/api/v1/settings/providers/openrouter', method: 'PUT', body: { apiKey: 'openrouter-test-key', expectedRevision: 'saved-revision' } }]))
})

test.each([true, false])('shows saved models for the selected project with connection lifecycle metadata %s', async lifecycle => {
  const fixture = createDashboardFixture()
  const first = fixture.dashboard.projects[0]!.project
  const second = fixture.dashboard.projects[1]!.project
  const third = fixture.dashboard.projects[2]!.project
  first.providers = ['openrouter:google/gemini-2.5-flash', 'openrouter:anthropic/claude-sonnet-4', 'gemini']
  second.providers = ['openrouter:google/gemini-2.5-flash']
  third.providers = []
  const connection = connectionFixture({ name: 'openrouter', displayName: 'OpenRouter', kind: 'model-gateway', defaultModel: null, effectiveModel: null })
  const settings = settingsFixture([connection])
  settings.providerCatalog![0]!.knownModels = [
    { id: 'google/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', tier: 'standard' },
    { id: 'anthropic/claude-sonnet-4', displayName: 'Claude Sonnet 4', tier: 'standard' },
  ]
  if (!lifecycle) delete settings.providerConnections
  const restore = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return jsonResponse(settings)
    if (path === '/api/v1/settings/providers/openrouter') return jsonResponse(connection)
    if (path === '/api/v1/cdp/status' && init?.method === 'GET') return jsonResponse({ connected: false, targets: [] })
    throw new Error(`Unexpected fetch: ${init?.method} ${path}`)
  })
  onTestFinished(restore)
  await renderSettings(fixture)
  expect(await screen.findByText('Gemini 2.5 Flash via OpenRouter')).toBeTruthy()
  expect(screen.getByText('Claude Sonnet 4 via OpenRouter')).toBeTruthy()
  const project = screen.getByRole('combobox', { name: 'Project' })
  fireEvent.change(project, { target: { value: second.name } })
  expect(screen.getByText('Gemini 2.5 Flash via OpenRouter')).toBeTruthy()
  expect(screen.queryByText(/Claude Sonnet 4 via OpenRouter/)).toBeNull()
  expect(screen.getByRole('link', { name: 'Project settings' }).getAttribute('href')).toBe(`/projects/${encodeURIComponent(second.name)}/settings#answer-engines`)
  if (lifecycle) {
    fireEvent.change(await screen.findByLabelText('Replace API key'), { target: { value: 'replacement-openrouter-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))
    await waitFor(() => expect(screen.getByLabelText('Replace API key')).toHaveProperty('value', ''))
    expect(screen.getByRole('combobox', { name: 'Project' })).toHaveProperty('value', second.name)
  }
  fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: third.name } })
  expect(screen.getByText('No models selected')).toBeTruthy()
  expect(screen.queryByText('Gemini 2.5 Flash via OpenRouter')).toBeNull()
})

test.each(['ok', 'error'] as const)('opens %s service health and the Chrome editor from the same settings index', async state => {
  const fixture = createDashboardFixture()
  fixture.health.workerStatus = { label: 'Worker', state, detail: state === 'ok' ? 'Worker is healthy.' : 'Worker heartbeat has stopped.' }
  const browser = connectionFixture({ name: 'cdp:chatgpt', displayName: 'ChatGPT (Browser)', mode: 'browser' })
  const restore = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return jsonResponse(settingsFixture([browser]))
    if (path === '/api/v1/cdp/status' && init?.method === 'GET') return jsonResponse({ connected: false, targets: [] })
    throw new Error(`Unexpected fetch: ${init?.method} ${path}`)
  })
  onTestFinished(restore)
  const router = await renderSettings(fixture)
  const index = screen.getByRole('navigation', { name: 'Settings index' })
  expect(within(index).getByRole('button', { name: 'Google OAuth' })).toBeTruthy()
  expect(within(index).getByRole('button', { name: 'Bing Webmaster Tools' })).toBeTruthy()
  fireEvent.click(within(index).getByRole('button', { name: 'Service health' }))
  const health = await screen.findByRole('region', { name: 'Service health' })
  if (state === 'error') expect(within(health).getByText('Worker heartbeat has stopped.')).toBeTruthy()
  else {
    expect(within(health).getAllByText('Healthy')).toHaveLength(2)
    // A healthy service needs no explanation line under its name.
    expect(within(health).queryByText('Worker is healthy.')).toBeNull()
  }

  fireEvent.click(await screen.findByRole('link', { name: 'Browser settings' }))
  await waitFor(() => expect(router.state.location.hash).toBe('browser-connection'))
  const chrome = await screen.findByRole('heading', { name: 'ChatGPT in Chrome' })
  expect(chrome.closest('#browser-connection')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Configure' })).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Service health' })).toBeNull()
})


test('OpenRouter opens on the workspace project and saves its revision and engines even with duplicate display names', async () => {
  const fixture = createDashboardFixture()
  const project = fixture.dashboard.projects[1]!.project
  project.displayName = fixture.dashboard.projects[0]!.project.displayName
  project.configRevision = 8
  project.providers = ['gemini', 'openrouter:google/gemini-2.5-flash', 'exa:standard']
  const connection = connectionFixture({ name: 'openrouter', displayName: 'OpenRouter', kind: 'model-gateway', usage: {
    projectCount: 1, projects: [{ name: project.name, displayName: project.displayName ?? project.name, providers: ['openrouter:google/gemini-2.5-flash'], sources: ['project'] }],
  } })
  const settings = settingsFixture([connection])
  settings.providerCatalog[0]!.knownModels = [
    { id: 'google/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', tier: 'standard' },
    { id: 'anthropic/claude-sonnet-4', displayName: 'Claude Sonnet 4', tier: 'standard' },
    { id: 'openai/gpt-5-mini', displayName: 'GPT-5 Mini', tier: 'standard' },
  ]
  const writes: unknown[] = []
  onTestFinished(mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return jsonResponse(settings)
    if (path === `/api/v1/projects/${encodeURIComponent(project.name)}` && init?.method === 'PATCH') {
      writes.push(JSON.parse(String(init.body)))
      connection.usage.projects[0]!.providers = ['openrouter:anthropic/claude-sonnet-4', 'openrouter:openai/gpt-5-mini']
      return jsonResponse({ ...project, configRevision: 9, providers: ['gemini', 'exa:standard', 'openrouter:anthropic/claude-sonnet-4', 'openrouter:openai/gpt-5-mini'] })
    }
    throw new Error(`Unexpected fetch: ${init?.method} ${path}`)
  }))
  await renderSettings(fixture, project.name)
  const choose = await screen.findByRole('button', { name: 'Choose models' })
  const picker = screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement
  expect(picker.value).toBe(project.name)
  expect(picker.selectedOptions[0]?.textContent).toContain(project.name)
  fireEvent.click(choose)
  const drawer = within(await screen.findByRole('dialog', { name: 'Answer engines' }))
  expect(drawer.getByText(/Project defaults$/).textContent).toContain(project.name)
  fireEvent.click(drawer.getByRole('checkbox', { name: 'Gemini 2.5 Flash' }))
  fireEvent.click(drawer.getByRole('checkbox', { name: 'Claude Sonnet 4' }))
  fireEvent.change(drawer.getByRole('searchbox', { name: 'Search OpenRouter models' }), { target: { value: 'openai' } })
  fireEvent.click(drawer.getByRole('checkbox', { name: 'GPT-5 Mini' }))
  expect(drawer.getByText('Removing Gemini 2.5 Flash')).toBeTruthy()
  expect(writes).toEqual([])
  fireEvent.click(drawer.getByRole('button', { name: 'Save engines' }))
  await waitFor(() => expect(writes).toEqual([{ expectedConfigRevision: 8, providers: ['gemini', 'exa:standard', 'openrouter:anthropic/claude-sonnet-4', 'openrouter:openai/gpt-5-mini'] }]))
  fireEvent.click(screen.getByText('Shared account usage', { selector: 'summary' }))
  expect(await screen.findByText('Claude Sonnet 4 via OpenRouter · GPT-5 Mini via OpenRouter')).toBeTruthy()
})

test('pinning automatic defaults keeps disconnected direct engines with preferences and requires explicit routes', async () => {
  const fixture = createDashboardFixture()
  const project = fixture.dashboard.projects[0]!.project
  project.providers = []
  project.providerModels = { openai: 'gpt-5-mini', 'openrouter:google/gemini-2.5-flash': 'google/gemini-2.5-flash' }
  project.providerDispatchModes = { claude: 'batch' }
  const settings = settingsFixture([
    connectionFixture({ name: 'openrouter', displayName: 'OpenRouter', kind: 'model-gateway' }),
    connectionFixture({ name: 'gemini', displayName: 'Gemini' }),
    connectionFixture({ name: 'openai', displayName: 'OpenAI', configured: false, apiKeyConfigured: false }),
    connectionFixture({ name: 'claude', displayName: 'Claude', configured: false, apiKeyConfigured: false }),
    connectionFixture({ name: 'perplexity', displayName: 'Perplexity', configured: false, apiKeyConfigured: false }),
    connectionFixture({ name: 'exa', displayName: 'Exa', kind: 'answer-service' }),
  ])
  settings.providerCatalog[0]!.knownModels = [
    { id: 'google/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', tier: 'standard' },
    { id: 'openai/gpt-5-mini', displayName: 'GPT-5 Mini', tier: 'standard' },
  ]
  const writes: unknown[] = []
  onTestFinished(mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return jsonResponse(settings)
    if (path === `/api/v1/projects/${encodeURIComponent(project.name)}` && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body))
      writes.push(body)
      return jsonResponse({ ...project, configRevision: project.configRevision + 1, providers: body.providers })
    }
    throw new Error(`Unexpected fetch: ${init?.method} ${path}`)
  }))
  await renderSettings(fixture)
  fireEvent.click(await screen.findByRole('button', { name: 'Choose models' }))
  const drawer = within(await screen.findByRole('dialog', { name: 'Answer engines' }))
  expect(drawer.getByText(/OpenAI, Claude will resume when reconnected/)).toBeTruthy()
  fireEvent.click(drawer.getByRole('checkbox', { name: 'GPT-5 Mini' }))
  fireEvent.click(drawer.getByRole('button', { name: 'Save engines' }))
  expect((await drawer.findByRole('alert')).textContent).toBe('Saving would remove preferences for openrouter:google/gemini-2.5-flash. Review the engines in Project settings.')
  expect(writes).toEqual([])
  fireEvent.click(drawer.getByRole('checkbox', { name: 'Gemini 2.5 Flash' }))
  fireEvent.click(drawer.getByRole('button', { name: 'Save engines' }))
  await waitFor(() => expect(writes).toEqual([{
    expectedConfigRevision: project.configRevision,
    providers: ['gemini', 'openai', 'claude', 'openrouter:openai/gpt-5-mini', 'openrouter:google/gemini-2.5-flash'],
  }]))
})
