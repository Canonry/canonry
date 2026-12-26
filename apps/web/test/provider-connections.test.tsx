import type { ComponentProps, ReactElement } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, Link, RouterProvider } from '@tanstack/react-router'
import { ProviderConnectionsUnavailableReasons, ProviderConnectionUsageSources, ProviderKinds, type ProviderConnectionSettingsDto, type ProviderConnectionTestResultDto } from '@canonry/canonry-contracts'

import { PROVIDER_CONNECTIONS_COPY, ProviderConfigForm, ProviderConnectionsSection } from '../src/components/settings/ProviderConfigForm.js'
import { PROVIDER_CONNECTION_TEST_COPY } from '../src/components/settings/ProviderConnectionTest.js'
import { CdpConfigCard } from '../src/components/settings/CdpConfigCard.js'
import { connectionFixture, settingsFixture } from './provider-settings-fixtures.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'
import { getToasts } from '../src/lib/toast-store.js'

afterEach(cleanup)

function renderConnections(initial: ProviderConnectionSettingsDto[], options: {
  rejectDelete?: boolean
  router?: boolean
  test?: (name: string) => Response
  afterSave?: () => Response | Promise<Response>
  projects?: ComponentProps<typeof ProviderConnectionsSection>['projects']
  hash?: string
} = {}) {
  let connections = initial
  const writes: { method: string; body: unknown; path: string }[] = []
  const restore = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return writes.length && options.afterSave ? options.afterSave() : jsonResponse(settingsFixture(connections))
    if (path === '/api/v1/cdp/status' && (!init?.method || init.method === 'GET')) {
      return jsonResponse({ connected: false, endpoint: 'http://localhost:9222', targets: [] })
    }
    const tested = path.match(/^\/api\/v1\/settings\/providers\/([^/]+)\/test$/)
    if (tested && init?.method === 'POST' && options.test) return options.test(decodeURIComponent(tested[1]!))
    const name = path.split('/').at(-1)
    const current = connections.find(connection => connection.name === name)
    if (!current) throw new Error(`Unexpected fetch ${path}`)
    if (init?.method === 'GET') return jsonResponse(current)
    writes.push({ path, method: init?.method ?? '', body: JSON.parse(String(init?.body)) })
    if (init?.method === 'DELETE') {
      if (options.rejectDelete) return jsonResponse({ error: { code: 'CONFLICT', message: 'Connection usage changed. Refresh the impact before disconnecting.' } }, 409)
      connections = connections.map(connection => connection === current ? { ...connection, configured: false, apiKeyConfigured: false } : connection)
      return jsonResponse(connections.find(connection => connection.name === name))
    }
    if (init?.method === 'PUT') {
      connections = connections.map(connection => connection === current ? { ...connection, configured: true, lastTest: undefined, revision: 'new-revision' } : connection)
    }
    return jsonResponse({ name, configured: current.configured })
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const editor = <ProviderConnectionsSection projects={options.projects ?? []} hash={options.hash} />
  if (options.router) {
    const root = createRootRoute()
    const settings = createRoute({ getParentRoute: () => root, path: '/settings', component: () => <>{editor}<Link to="/other">Leave settings</Link></> })
    const other = createRoute({ getParentRoute: () => root, path: '/other', component: () => <p>Other page</p> })
    const router = createRouter({ routeTree: root.addChildren([settings, other]), history: createMemoryHistory({ initialEntries: ['/settings'] }) })
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>)
  } else render(<QueryClientProvider client={client}>{editor}</QueryClientProvider>)
  return writes
}

async function connectionRow(name: string) {
  return waitFor(() => {
    const row = document.getElementById(`e-${name}`)
    if (!row) throw new Error(`No ${name} row yet`)
    return row
  })
}

async function openRow(name = 'openai') {
  const row = await connectionRow(name)
  fireEvent.click(row.querySelector('button')!)
  return await within(row).findByRole('region')
}

test.each(['old-model', null])('edits model %s directly without resending credentials or pinning a default', async model => {
  const writes = renderConnections([connectionFixture({ baseUrl: 'https://proxy.example/v1', model, effectiveModel: model ?? 'gpt-default' })])
  const form = await openRow()
  expect(within(form).getByLabelText('API key')).toHaveProperty('value', '')
  expect(within(form).getByLabelText('Server address')).toHaveProperty('value', 'https://proxy.example/v1')
  expect(within(form).getByLabelText('Model')).toHaveProperty('value', model ?? '')
  expect(within(form).getByLabelText('Use the maker’s default: gpt-default')).toHaveProperty('checked', model === null)
  fireEvent.change(within(form).getByLabelText('Model'), { target: { value: 'custom-model' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(writes).toEqual([{ method: 'PUT', path: '/api/v1/settings/providers/openai', body: { expectedRevision: 'saved-revision', model: 'custom-model' } }]))
})

test('resets model, endpoint and quota overrides rather than pinning current defaults', async () => {
  const base = connectionFixture()
  const writes = renderConnections([{ ...base, model: 'custom-model', baseUrl: 'https://proxy.example/v1', quota: { ...base.quota, overrides: { maxConcurrency: 5 }, effective: { ...base.quota.effective, maxConcurrency: 5 } } }])
  const form = await openRow()
  fireEvent.click(within(form).getByLabelText('Use default server address'))
  fireEvent.click(within(form).getByLabelText('Use the maker’s default: gpt-default'))
  expect(within(form).getByLabelText('Answers at once')).toHaveProperty('value', '5')
  fireEvent.click(within(form).getByLabelText('Default (2)'))
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(writes[0]?.body).toEqual({ expectedRevision: 'saved-revision', reset: { model: true, baseUrl: true, quota: ['maxConcurrency'] } }))
})

test('with nothing connected all rows are under Not connected, and adding a local connection saves endpoint and an optional key', async () => {
  const local = connectionFixture({ name: 'local', displayName: 'Local', configured: false, apiKeyConfigured: false })
  local.capabilities.resetBaseUrl = false
  local.capabilities.clearApiKey = true
  const writes = renderConnections([local])
  expect(await screen.findByText(PROVIDER_CONNECTIONS_COPY.noneConnected)).toBeTruthy()
  const notConnected = screen.getByRole('heading', { name: 'Not connected' }).closest('section')!
  expect(within(notConnected).getByText('Local')).toBeTruthy()
  const form = await openRow('local')
  fireEvent.change(within(form).getByLabelText(/^Server address/), { target: { value: 'http://localhost:11434/v1' } })
  fireEvent.change(within(form).getByLabelText('API key (optional)'), { target: { value: 'local-test-key' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Connect' }))
  await waitFor(() => expect(writes[0]?.body).toEqual({ apiKey: 'local-test-key', baseUrl: 'http://localhost:11434/v1' }))
})

test('groups connected and unconfigured answer services into Connected and Not connected sections', async () => {
  const kind = ProviderKinds['answer-service']
  const writes = renderConnections([
    connectionFixture({ configured: false, apiKeyConfigured: false }),
    connectionFixture({ name: 'exa', displayName: 'Exa', kind, configured: false, apiKeyConfigured: false }),
    connectionFixture({ name: 'parallel', displayName: 'Parallel', kind }),
  ], { router: true })
  const connected = (await screen.findByRole('heading', { name: 'Connected' })).closest('section')!
  const notConnected = screen.getByRole('heading', { name: 'Not connected' }).closest('section')!
  expect(within(connected).getByText('Parallel')).toBeTruthy()
  expect(within(connected).queryByText('Exa')).toBeNull()
  expect(within(connected).queryByText('OpenAI')).toBeNull()
  expect(within(notConnected).getByText('OpenAI')).toBeTruthy()
  expect(within(notConnected).getByText('Exa')).toBeTruthy()

  fireEvent.click((await connectionRow('exa')).querySelector('button')!)
  const editor = await within(await connectionRow('exa')).findByRole('region')
  expect(within(editor).getByLabelText('API key')).toBeTruthy()
  expect(within(editor).getByRole('button', { name: 'Connect' })).toBeTruthy()
  expect(writes).toEqual([])
})

test('keeps an unsaved key until explicit discard and clears the draft after closing the editor', async () => {
  const writes = renderConnections([connectionFixture({ name: 'local', displayName: 'Local' })])
  const pristineForm = await openRow('local')
  fireEvent.click(within(pristineForm).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(pristineForm.isConnected).toBe(false)

  const form = await openRow('local')
  fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'unsaved-key' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }))
  expect(within(await connectionRow('local')).getByLabelText('API key')).toHaveProperty('value', 'unsaved-key')

  fireEvent.click(within(await connectionRow('local')).getByRole('button', { name: 'Cancel' }))
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(within(await connectionRow('local')).getByLabelText('API key')).toHaveProperty('value', 'unsaved-key')

  fireEvent.click(within(await connectionRow('local')).getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(within(await connectionRow('local')).queryByRole('form')).toBeNull()

  const reopened = await openRow('local')
  expect(within(reopened).getByLabelText('API key')).toHaveProperty('value', '')
  expect(writes).toEqual([])
})

test('blocks actual router navigation until the connection draft is discarded', async () => {
  renderConnections([connectionFixture()], { router: true })
  const form = await openRow()
  fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'unsaved-key' } })
  fireEvent.click(screen.getByRole('link', { name: 'Leave settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }))
  expect(screen.queryByText('Other page')).toBeNull()
  fireEvent.click(screen.getByRole('link', { name: 'Leave settings' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }))
  expect(await screen.findByText('Other page')).toBeTruthy()
})

test('browser connection opens via #browser-connection even when the document has a base URL', async () => {
  const base = document.createElement('base')
  base.href = '/'
  document.head.append(base)
  onTestFinished(() => base.remove())
  const browser = connectionFixture({ name: 'cdp:chatgpt', displayName: 'ChatGPT (Browser)', mode: 'browser' })
  renderConnections([browser], { router: true, hash: 'browser-connection' })
  const row = await connectionRow('cdp:chatgpt')
  expect(within(row).getByText('ChatGPT in Chrome')).toBeTruthy()
  expect(await within(row).findByLabelText(/^Chrome address/)).toBeTruthy()
})

test('disconnect previews project impact, including unreadable projects, and sends its reviewed revision', async () => {
  const connection = connectionFixture({ usage: {
    projectCount: 1,
    projects: [{ name: 'example', displayName: 'Example project', providers: ['openai'], sources: ['project', 'measurement-plan'] }],
    unknown: { projectCount: 1, projects: [{ name: 'drafted', displayName: 'Drafted project', sources: [ProviderConnectionUsageSources['measurement-draft']] }] },
  } })
  const writes = renderConnections([connection], { projects: [
    { id: 'id-other', name: 'other', displayName: 'Example project', canonicalDomain: 'other.example', providers: [], providerModels: {}, providerDispatchModes: {}, configRevision: 1 },
    { id: 'id-example', name: 'example', displayName: 'Example project', canonicalDomain: 'shop.example', providers: ['openai'], providerModels: {}, providerDispatchModes: {}, configRevision: 2 },
  ] })
  const row = await connectionRow('openai')
  expect(within(row).getByText(`1 project · ${PROVIDER_CONNECTIONS_COPY.usageUnknown(1)}`)).toBeTruthy()
  await openRow()
  fireEvent.click(within(row).getByRole('button', { name: 'Disconnect' }))
  expect(await within(row).findByText('Example project')).toBeTruthy()
  expect(within(row).getByText(PROVIDER_CONNECTIONS_COPY.usageUnknownDetail(1))).toBeTruthy()
  expect(within(row).getByText('Drafted project')).toBeTruthy()
  expect(within(row).getByText(/measurement-draft/)).toBeTruthy()
  expect(within(row).getByText(/Project selections and recorded history remain/)).toBeTruthy()
  fireEvent.click(within(row).getByRole('button', { name: 'Disconnect', exact: true }))
  await waitFor(() => expect(writes).toEqual([{ path: '/api/v1/settings/providers/openai', method: 'DELETE', body: { expectedImpactRevision: 'impact-revision' } }]))
  // Disconnecting the last connection leaves all rows under Not connected.
  expect(await screen.findByText(PROVIDER_CONNECTIONS_COPY.noneConnected)).toBeTruthy()
})

test('a stale disconnect preview stays open and requires a refreshed impact', async () => {
  const writes = renderConnections([connectionFixture()], { rejectDelete: true })
  const row = await connectionRow('openai')
  await openRow()
  fireEvent.click(within(row).getByRole('button', { name: 'Disconnect' }))
  await within(row).findByRole('button', { name: 'Keep it' })
  fireEvent.click(within(row).getByRole('button', { name: 'Disconnect', exact: true }))
  expect(await within(row).findByRole('alert')).toHaveProperty('textContent', 'Connection usage changed. Refresh the impact before disconnecting.')
  expect(within(row).getByRole('button', { name: 'Refresh impact' })).toBeTruthy()
  expect(writes).toHaveLength(1)
})

test('pending batches lock credentials while allowing a quota-only update', async () => {
  const writes = renderConnections([connectionFixture({ blockers: [{ code: 'outstanding-batches', message: 'Wait for the submitted batch to finish before changing credentials.', runIds: ['run-1'], batchIds: ['batch-1'] }], hostManaged: { vertex: null, batch: { enabled: true }, pricing: null } })])
  const form = await openRow()
  expect(within(form).getByLabelText('API key')).toHaveProperty('disabled', true)
  expect(within(form).getByLabelText('Use the maker’s default: gpt-default')).toHaveProperty('disabled', true)
  fireEvent.click(within(form).getByLabelText('Default (2)'))
  fireEvent.change(within(form).getByLabelText('Answers at once'), { target: { value: '3' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(writes[0]?.body).toEqual({ expectedRevision: 'saved-revision', quota: { maxConcurrency: 3 } }))
})

test('browser endpoint updates begin with the saved host and port', async () => {
  const writes: unknown[] = []
  const restore = mockFetch((url, init) => {
    if (pathOf(url) === '/api/v1/cdp/status') return jsonResponse({ connected: true, endpoint: 'http://browser.internal:9333', targets: [] })
    if (pathOf(url) === '/api/v1/settings/cdp') { writes.push(JSON.parse(String(init?.body))); return jsonResponse({ configured: true }) }
    throw new Error(`Unexpected fetch ${url}`)
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><CdpConfigCard /></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Update endpoint' }))
  expect(screen.getByLabelText('CDP host')).toHaveProperty('value', 'browser.internal')
  expect(screen.getByLabelText('CDP port')).toHaveProperty('value', '9333')
  fireEvent.change(screen.getByLabelText('CDP port'), { target: { value: '9444' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))
  await waitFor(() => expect(writes).toEqual([{ host: 'browser.internal', port: 9444 }]))
})

test('an unreadable host configuration shows the server reason, keeps configured providers visible and reloads from the host', async () => {
  const unreadable = {
    reason: ProviderConnectionsUnavailableReasons['config-unreadable'],
    message: 'Saved provider settings could not be read from config.yaml. Repair the file on the host, then reload provider connections.',
  }
  const connection = connectionFixture({ model: 'saved-model', effectiveModel: 'saved-model' })
  let settings = settingsFixture([connection])
  delete settings.providerConnections
  settings.providerConnectionsUnavailable = unreadable
  const writes: string[] = []
  const restore = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path === '/api/v1/settings') return jsonResponse(settings)
    if (path === '/api/v1/settings/providers/reload' && init?.method === 'POST') {
      writes.push(path)
      settings = settingsFixture([connection])
      return jsonResponse({ reloaded: true, providers: settings.providers })
    }
    throw new Error(`Unexpected fetch ${path}`)
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ProviderConnectionsSection projects={[]} /></QueryClientProvider>)
  const alert = await screen.findByRole('alert')
  expect(within(alert).getByText(PROVIDER_CONNECTIONS_COPY.configUnreadable)).toBeTruthy()
  expect(within(alert).getByText(unreadable.message)).toBeTruthy()
  // Nothing claims the host has no connections, or that it lacks lifecycle support.
  expect(screen.queryByText(PROVIDER_CONNECTIONS_COPY.noneConnected)).toBeNull()
  expect(screen.queryByRole('form')).toBeNull()
  expect(screen.queryByText(/This host supports connection setup/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  const configured = screen.getByRole('heading', { name: PROVIDER_CONNECTIONS_COPY.configuredOnServer }).parentElement!
  expect(within(configured).getByText('OpenAI')).toBeTruthy()
  expect(within(configured).getByText('saved-model')).toBeTruthy()
  expect(within(configured).getByText(PROVIDER_CONNECTION_TEST_COPY.savedNotVerified)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Read the file again' }))
  const connected = await screen.findByRole('heading', { name: 'Connected' })
  expect(within(connected.closest('section')!).getByText('OpenAI')).toBeTruthy()
  expect(writes).toEqual(['/api/v1/settings/providers/reload'])
  await waitFor(() => expect(getToasts().map(toast => toast.title)).toContain('Connections reloaded from the config file'))
  expect(screen.queryByRole('alert')).toBeNull()
})

test('hosts without lifecycle metadata keep the existing provider setup path', async () => {
  const writes: unknown[] = []
  const data = settingsFixture([
    connectionFixture({ configured: false, apiKeyConfigured: false }),
    connectionFixture({ name: 'exa', displayName: 'Exa', kind: ProviderKinds['answer-service'], configured: false, apiKeyConfigured: false }),
  ])
  delete data.providerConnections
  const restore = mockFetch((url, init) => {
    if (pathOf(url) === '/api/v1/settings') return jsonResponse(data)
    if (pathOf(url) === '/api/v1/settings/providers/openai' && init?.method === 'PUT') { writes.push(JSON.parse(String(init.body))); return jsonResponse({ name: 'openai', configured: true }) }
    throw new Error(`Unexpected fetch ${url}`)
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ProviderConnectionsSection projects={[]} /></QueryClientProvider>)
  const notConnected = (await screen.findByRole('heading', { name: 'Not connected' })).closest('section')!
  expect(within(notConnected).getByText('Exa')).toBeTruthy()
  const form = await openRow('openai')
  // A blank model still runs one, so the form names it from the provider list.
  expect(within(form).getByRole('textbox', { name: /^Model \(optional\)/ })).toBeTruthy()
  expect(within(form).getByText('Default: gpt-default')).toBeTruthy()
  fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'legacy-host-test-key' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Connect' }))
  await waitFor(() => expect(writes).toEqual([{ apiKey: 'legacy-host-test-key' }]))
  expect(screen.queryByRole('button', { name: /Disconnect/ })).toBeNull()
})

function renderNewConnection(form: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}>{form}</QueryClientProvider>)
}

test('a new local connection leads with its required Base URL and saves each quota under its own label', async () => {
  const writes: unknown[] = []
  onTestFinished(mockFetch((url, init) => {
    if (pathOf(url) === '/api/v1/settings/providers/local' && init?.method === 'PUT') {
      writes.push(JSON.parse(String(init.body)))
      return jsonResponse({ name: 'local', configured: true })
    }
    throw new Error(`Unexpected fetch ${pathOf(url)}`)
  }))
  const onSaved = vi.fn()
  renderNewConnection(<ProviderConfigForm
    compact
    providerName="local"
    defaultModel="llama3"
    leadingField={<div><label htmlFor="setup-provider">Provider to connect</label><select id="setup-provider" defaultValue="local"><option value="local">Local</option></select></div>}
    onSaved={onSaved}
  />)

  // Reading and keyboard order reach the field a local server needs before the key it rarely does.
  const provider = screen.getByRole('combobox', { name: 'Provider to connect' })
  const baseUrl = screen.getByRole('textbox', { name: 'Base URL' })
  const apiKey = screen.getByLabelText('API key (optional)')
  expect(provider.compareDocumentPosition(baseUrl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(baseUrl.compareDocumentPosition(apiKey) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

  fireEvent.click(screen.getByText('Advanced provider settings'))
  expect(screen.getByRole('textbox', { name: 'Model (optional)', description: 'Default model: llama3' })).toBeTruthy()
  const quota = screen.getByRole('group', { name: 'Quota (optional)' })
  fireEvent.change(baseUrl, { target: { value: 'http://localhost:11434/v1' } })
  fireEvent.change(within(quota).getByRole('spinbutton', { name: 'Max concurrent' }), { target: { value: '2' } })
  fireEvent.change(within(quota).getByRole('spinbutton', { name: 'Per minute' }), { target: { value: '30' } })
  fireEvent.change(within(quota).getByRole('spinbutton', { name: 'Per day' }), { target: { value: '500' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save connection' }))

  await waitFor(() => expect(writes).toEqual([{ baseUrl: 'http://localhost:11434/v1', quota: { maxConcurrency: 2, maxRequestsPerMinute: 30, maxRequestsPerDay: 500 } }]))
  expect(onSaved).toHaveBeenCalledTimes(1)
})

test('a provider with no known default model says the provider default applies', () => {
  renderNewConnection(<ProviderConfigForm compact providerName="perplexity" onSaved={vi.fn()} />)
  fireEvent.click(screen.getByText('Advanced provider settings'))
  expect(screen.getByRole('textbox', { name: 'Model (optional)', description: 'Leave blank to use the provider’s default model.' })).toBeTruthy()
})

function testResult(overrides: Partial<ProviderConnectionTestResultDto> = {}): ProviderConnectionTestResultDto {
  return { provider: 'openai', displayName: 'OpenAI', status: 'connected', ok: true, message: 'openai api key verified', model: 'old-model', checkedAt: '2026-11-08T10:00:00.000Z', durationMs: 900, ...overrides }
}

test('a passing test from the editor reads Connected on the connection until its settings are saved again', async () => {
  const tested = vi.fn((_name: string) => jsonResponse(testResult()))
  const writes = renderConnections([connectionFixture({ model: 'old-model', effectiveModel: 'old-model' })], { test: tested })
  const row = await connectionRow('openai')
  expect(within(row).queryByText('Test failed')).toBeNull()
  const form = await openRow()
  expect(within(form).queryByText(PROVIDER_CONNECTION_TEST_COPY.connectedLine)).toBeNull()
  fireEvent.click(within(form).getByRole('button', { name: 'Test it' }))
  expect(await within(form).findByText(PROVIDER_CONNECTION_TEST_COPY.connectedLine)).toBeTruthy()
  expect(tested).toHaveBeenCalledWith('openai')
  // New saved settings are unproven again, whatever the earlier test showed.
  fireEvent.change(within(form).getByLabelText('Model'), { target: { value: 'custom-model' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(writes).toHaveLength(1))
  await waitFor(async () => expect(within(await connectionRow('openai')).queryByText(PROVIDER_CONNECTION_TEST_COPY.connectedLine)).toBeNull())
})

test.each([
  {
    case: 'the provider refuses the saved key',
    response: () => jsonResponse(testResult({ status: 'failed', ok: false, message: '401 Incorrect API key provided' })),
    line: PROVIDER_CONNECTION_TEST_COPY.failed('401 Incorrect API key provided'),
    showsRowFailure: true,
  },
  {
    case: 'the host cannot run tests',
    response: () => jsonResponse({ error: { code: 'NOT_IMPLEMENTED', message: 'Provider connection tests are not supported in this deployment' } }, 501),
    line: PROVIDER_CONNECTION_TEST_COPY.notRun('Provider connection tests are not supported in this deployment'),
    showsRowFailure: false,
  },
])('reports $case inside the editor and keeps failed summary across close and reopen', async ({ response, line, showsRowFailure }) => {
  renderConnections([connectionFixture()], { test: response })
  const form = await openRow()
  fireEvent.click(within(form).getByRole('button', { name: 'Test it' }))
  expect(await within(form).findByText(line)).toBeTruthy()
  fireEvent.click(within(form).getByRole('button', { name: 'Cancel' }))
  const row = await connectionRow('openai')
  if (showsRowFailure) expect(within(row).getByText('Test failed')).toBeTruthy()
  else expect(within(row).queryByText('Test failed')).toBeNull()
  const reopened = await openRow()
  expect(within(reopened).getByText(line)).toBeTruthy()
})

test.each([
  { case: 'an answer engine names the request it sends', connection: connectionFixture(), notice: 'Sends one short request to OpenAI, using your provider account.' },
  { case: 'a search answer service, whose check is free or sends nothing, states no request', connection: connectionFixture({ name: 'exa', displayName: 'Exa', kind: 'answer-service' }), notice: null },
])('before a test, $case', async ({ connection, notice }) => {
  const tested = vi.fn((_name: string) => jsonResponse(testResult()))
  // Routed connections link to project settings, so they render inside a router.
  renderConnections([connection], { test: tested, router: true })
  const form = await openRow(connection.name)
  expect(within(form).getByRole('button', { name: 'Test it' })).toBeTruthy()
  if (notice) expect(within(form).getByText(notice)).toBeTruthy()
  else expect(within(form).queryByText(/^Sends one short request/)).toBeNull()
  expect(tested).not.toHaveBeenCalled()
})

test('tests only saved settings: an unsaved edit disables the test until it is saved', async () => {
  const tested = vi.fn((_name: string) => jsonResponse(testResult()))
  renderConnections([connectionFixture()], { test: tested })
  const form = await openRow()
  fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'unsaved-key' } })
  const button = within(form).getByRole('button', { name: 'Test it' }) as HTMLButtonElement
  expect(button.disabled).toBe(true)
  expect(within(form).getByText(PROVIDER_CONNECTION_TEST_COPY.saveFirst)).toBeTruthy()
  fireEvent.click(button)
  expect(tested).not.toHaveBeenCalled()
})

test('the editor reads a stored pass but requires a fresh connection after saving, including after a failed refresh', async () => {
  const tested = vi.fn((_name: string) => jsonResponse(testResult()))
  const stored = { status: 'connected' as const, ok: true, message: 'openai api key verified', model: 'gpt-default', checkedAt: '2026-01-05T09:30:00.000Z', durationMs: 700 }
  const refresh = Promise.withResolvers<Response>()
  const afterSave = vi.fn<() => Response | Promise<Response>>(() => jsonResponse(settingsFixture([connectionFixture({ revision: 'new-revision' })])))
    .mockReturnValueOnce(refresh.promise)
  renderConnections([connectionFixture({ lastTest: stored })], { test: tested, afterSave })
  const form = await openRow()
  await waitFor(() => expect(within(form).getByText(PROVIDER_CONNECTION_TEST_COPY.connectedLine)).toBeTruthy())
  expect(within(form).getByText(PROVIDER_CONNECTION_TEST_COPY.checkedAt(stored.checkedAt))).toBeTruthy()
  fireEvent.change(within(form).getByLabelText('API key'), { target: { value: 'replacement-test-key' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(afterSave).toHaveBeenCalled())
  const testControl = { name: 'Test it' }
  await waitFor(() => expect(screen.queryByText(PROVIDER_CONNECTION_TEST_COPY.connectedLine)).toBeNull())
  expect(screen.queryByRole('button', testControl)).toBeNull()
  refresh.resolve(jsonResponse({ error: { code: 'INTERNAL', message: 'Settings read failed.' } }, 500))
  const retry = await screen.findByRole('button', { name: 'Retry' })
  expect(screen.queryByText(PROVIDER_CONNECTION_TEST_COPY.connectedLine)).toBeNull()
  expect(screen.queryByRole('button', testControl)).toBeNull()
  fireEvent.click(retry)
  expect(await screen.findByRole('button', testControl)).toHaveProperty('disabled', false)
  expect(within(await connectionRow('openai')).queryByText(PROVIDER_CONNECTION_TEST_COPY.connectedLine)).toBeNull()
  expect(tested).not.toHaveBeenCalled()
})

test('a newer test in this tab replaces an older stored failure', async () => {
  const stored = { status: 'failed' as const, ok: false, message: '401 Incorrect API key provided', model: 'gpt-default', checkedAt: '2026-01-05T09:30:00.000Z', durationMs: 120 }
  renderConnections([connectionFixture({ lastTest: stored })], { test: () => jsonResponse(testResult({ checkedAt: '2026-01-05T10:00:00.000Z' })) })
  const row = await connectionRow('openai')
  await waitFor(() => expect(within(row).getByText('Test failed')).toBeTruthy())
  const form = await openRow()
  expect(within(form).getByText(PROVIDER_CONNECTION_TEST_COPY.failed(stored.message))).toBeTruthy()
  fireEvent.click(within(form).getByRole('button', { name: 'Test it' }))
  expect(await within(form).findByText(PROVIDER_CONNECTION_TEST_COPY.connectedLine)).toBeTruthy()
  expect(within(row).queryByText('Test failed')).toBeNull()
})

test('a refused test request is shown but never hides a stored pass', async () => {
  const stored = { status: 'connected' as const, ok: true, message: 'openai api key verified', model: 'gpt-default', checkedAt: '2026-01-05T09:30:00.000Z', durationMs: 700 }
  const refused = 'Provider connection tests are not supported in this deployment'
  renderConnections([connectionFixture({ lastTest: stored })], { test: () => jsonResponse({ error: { code: 'NOT_IMPLEMENTED', message: refused } }, 501) })
  const form = await openRow()
  fireEvent.click(within(form).getByRole('button', { name: 'Test it' }))
  expect(await within(form).findByText(PROVIDER_CONNECTION_TEST_COPY.notRun(refused))).toBeTruthy()
  // Refreshing or reopening without clearing the stored pass preserves it because 501 did not invalidate it.
  expect(within(await connectionRow('openai')).queryByText('Test failed')).toBeNull()
})
