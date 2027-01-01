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

async function renderSettings(fixture: ReturnType<typeof createDashboardFixture>, workspaceProject?: string, { liveDashboard = false }: { liveDashboard?: boolean } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const root = createRootRoute()
  const settings = createRoute({ getParentRoute: () => root, path: '/settings', component: SettingsPage })
  const projectSettings = createRoute({ getParentRoute: () => root, path: '/projects/$projectName/settings', component: () => null })
  const setup = createRoute({ getParentRoute: () => root, path: '/setup', component: () => null })
  const router = createRouter({ routeTree: root.addChildren([settings, projectSettings, setup]), history: createMemoryHistory({ initialEntries: ['/settings'] }) })
  await router.load()
  const content = <WorkspaceProjectName value={workspaceProject}><RouterProvider router={router} /></WorkspaceProjectName>
  render(
    <QueryClientProvider client={client}>
      {liveDashboard ? content : <DashboardProvider value={fixture}>{content}</DashboardProvider>}
    </QueryClientProvider>,
  )
  return router
}

async function openEngineRow(name: string) {
  const row = await waitFor(() => {
    const el = document.getElementById(`e-${name}`)
    if (!el) throw new Error(`No row e-${name}`)
    return el
  })
  fireEvent.click(row.querySelector('button')!)
  return row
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
  const row = await openEngineRow('openrouter')
  expect(within(row).queryByRole('textbox', { name: 'Model (optional)' })).toBeNull()
  fireEvent.change(await within(row).findByLabelText('API key'), { target: { value: 'openrouter-test-key' } })
  expect(within(row).queryByText('Instance model')).toBeNull()
  fireEvent.click(within(row).getByRole('button', { name: 'Connect', exact: true }))
  await waitFor(() => expect(writes).toEqual([{ path: '/api/v1/settings/providers/openrouter', method: 'PUT', body: { apiKey: 'openrouter-test-key' } }]))
  await waitFor(() => expect(document.getElementById('e-openrouter')?.querySelector('button')?.getAttribute('aria-expanded')).toBe('false'))
  const connectedRow = await openEngineRow('openrouter')
  const destination = await within(connectedRow).findByRole('link', { name: 'Project settings' })
  expect(destination.getAttribute('href')).toBe(`/projects/${encodeURIComponent(fixture.dashboard.projects[0]!.project.name)}/settings#answer-engines`)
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
  const row = await openEngineRow('openrouter')
  expect(await within(row).findByText('Gemini 2.5 Flash via OpenRouter')).toBeTruthy()
  expect(within(row).getByText('Claude Sonnet 4 via OpenRouter')).toBeTruthy()
  const project = within(row).getByRole('combobox', { name: 'Project' })
  fireEvent.change(project, { target: { value: second.name } })
  expect(within(row).getByText('Gemini 2.5 Flash via OpenRouter')).toBeTruthy()
  expect(within(row).queryByText(/Claude Sonnet 4 via OpenRouter/)).toBeNull()
  expect(within(row).getByRole('link', { name: 'Project settings' }).getAttribute('href')).toBe(`/projects/${encodeURIComponent(second.name)}/settings#answer-engines`)
  if (lifecycle) {
    fireEvent.change(await within(row).findByLabelText('API key'), { target: { value: 'replacement-openrouter-key' } })
    fireEvent.click(within(row).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(within(row).getByLabelText('API key')).toHaveProperty('value', ''))
    expect(within(row).getByRole('combobox', { name: 'Project' })).toHaveProperty('value', second.name)
  }
  fireEvent.change(within(row).getByRole('combobox', { name: 'Project' }), { target: { value: third.name } })
  expect(within(row).getByText('No models selected')).toBeTruthy()
  expect(within(row).queryByText('Gemini 2.5 Flash via OpenRouter')).toBeNull()
})

test.each(['ok', 'error'] as const)('opens %s service health, Data sources, and the Chrome editor from Settings tabs', async state => {
  const fixture = createDashboardFixture()
  fixture.health.workerStatus = { label: 'Worker', state, detail: state === 'ok' ? 'Worker is healthy.' : 'Worker heartbeat has stopped.' }
  const browser = connectionFixture({ name: 'cdp:chatgpt', displayName: 'ChatGPT (Browser)', mode: 'browser' })
  const restore = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return jsonResponse(settingsFixture([browser]))
    if (path === '/api/v1/cdp/status' && init?.method === 'GET') return jsonResponse({ connected: false, targets: [] })
    if (path === '/api/v1/settings/providers/cdp%3Achatgpt' && init?.method === 'GET') return jsonResponse(browser)
    return jsonResponse({})
  })
  onTestFinished(restore)
  await renderSettings(fixture)

  const tabs = screen.getByRole('radiogroup', { name: 'Settings' })
  expect(within(tabs).getByRole('radio', { name: 'AI engines' })).toBeTruthy()
  fireEvent.click(within(tabs).getByRole('radio', { name: 'Data sources' }))
  expect(await screen.findByText('Google Search Console and Analytics')).toBeTruthy()
  expect(screen.getByText('Bing Webmaster Tools')).toBeTruthy()

  fireEvent.click(within(tabs).getByRole('radio', { name: 'System' }))
  const healthRow = document.getElementById('y-health')!
  fireEvent.click(healthRow.querySelector('button')!)
  if (state === 'error') expect(await within(healthRow).findByText('Worker heartbeat has stopped.')).toBeTruthy()
  else {
    expect(await within(healthRow).findByText('Both answered in the last minute')).toBeTruthy()
  }

  fireEvent.click(within(tabs).getByRole('radio', { name: 'AI engines' }))
  const chromeRow = await openEngineRow('cdp:chatgpt')
  expect(within(chromeRow).getByText('ChatGPT in Chrome')).toBeTruthy()
  expect(within(chromeRow).getByLabelText(/^Chrome address/)).toBeTruthy()
  expect(document.getElementById('y-health')).toBeNull()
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
  let projectsList = fixture.dashboard.projects.map(entry => entry.project)
  onTestFinished(mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return jsonResponse(settings)
    if (path === '/api/v1/settings/providers/openrouter') return jsonResponse(connection)
    if (path === '/api/v1/projects') return jsonResponse(projectsList)
    if (path.startsWith('/api/v1/runs')) return jsonResponse([])
    if (path === '/api/v1/cdp/status') return jsonResponse({ connected: false, targets: [] })
    if (path === '/health') return jsonResponse({ ok: true, version: '8.0.0' })
    if (path === `/api/v1/projects/${encodeURIComponent(project.name)}` && init?.method === 'PATCH') {
      writes.push(JSON.parse(String(init.body)))
      const updated = { ...project, configRevision: 9, providers: ['gemini', 'exa:standard', 'openrouter:anthropic/claude-sonnet-4', 'openrouter:openai/gpt-5-mini'] }
      projectsList = projectsList.map(item => item.name === project.name ? updated : item)
      return jsonResponse(updated)
    }
    throw new Error(`Unexpected fetch: ${init?.method} ${path}`)
  }))
  await renderSettings(fixture, project.name, { liveDashboard: true })
  const row = await openEngineRow('openrouter')
  const choose = await within(row).findByRole('button', { name: 'Choose models' })
  const picker = within(row).getByRole('combobox', { name: 'Project' }) as HTMLSelectElement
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
  await waitFor(() => expect(within(row).getByText('Claude Sonnet 4 via OpenRouter')).toBeTruthy())
  expect(within(row).getByText('GPT-5 Mini via OpenRouter')).toBeTruthy()
})

test('pinning automatic defaults keeps disconnected direct engines with preferences and requires explicit routes', async () => {
  const fixture = createDashboardFixture()
  const project = fixture.dashboard.projects[0]!.project
  project.providers = []
  project.providerModels = { openai: 'gpt-5-mini', 'openrouter:google/gemini-2.5-flash': 'google/gemini-2.5-flash' }
  project.providerDispatchModes = { claude: 'batch' }
  const openrouterConn = connectionFixture({ name: 'openrouter', displayName: 'OpenRouter', kind: 'model-gateway' })
  const settings = settingsFixture([
    openrouterConn,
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
    if (path === '/api/v1/settings/providers/openrouter') return jsonResponse(openrouterConn)
    if (path === `/api/v1/projects/${encodeURIComponent(project.name)}` && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body))
      writes.push(body)
      return jsonResponse({ ...project, configRevision: project.configRevision + 1, providers: body.providers })
    }
    throw new Error(`Unexpected fetch: ${init?.method} ${path}`)
  }))
  await renderSettings(fixture)
  const row = await openEngineRow('openrouter')
  fireEvent.click(await within(row).findByRole('button', { name: 'Choose models' }))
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
