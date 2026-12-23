import { useState } from 'react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  ONBOARDING_FLOW_VERSION,
  onboardingTelemetryEventSchema,
  uiTelemetryEventSchema,
  WILDCARD_SCOPE,
  type OnboardingSurface,
  type UiTelemetryEvent,
} from '@canonry/canonry-contracts'

import { NextSteps, type LocalAgentWorkflows } from '../src/components/shared/NextSteps.js'
import { AccountProvider, type ApiKeyAccess } from '../src/contexts/account-context.js'
import { LOCAL_MCP_COMMAND, LOCAL_PLUGIN_COMMANDS } from '../src/lib/agent-setup-request.js'
import { configureUiTelemetry, resetUiTelemetryForTests, setUiPageFromRoute } from '../src/lib/ui-telemetry.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

const dashboardHost = vi.hoisted(() => ({ remote: false }))
vi.mock('../src/api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.js')>()
  return { ...actual, isLoopbackHostname: (hostname: string) => !dashboardHost.remote && actual.isLoopbackHostname(hostname) }
})

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  window.sessionStorage.clear()
  resetUiTelemetryForTests()
  dashboardHost.remote = false
})

function setClipboard(clipboard: { writeText: (text: string) => Promise<void> } | undefined) {
  const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard })
  onTestFinished(() => {
    if (descriptor) Object.defineProperty(navigator, 'clipboard', descriptor)
    else Reflect.deleteProperty(navigator, 'clipboard')
  })
}

async function renderNextSteps(
  projectName: string,
  options?: OnboardingSurface | {
    onboardingSurface?: OnboardingSurface
    scheduleKind?: 'answer-visibility' | 'site-audit'
    canWrite?: boolean
    canSchedule?: boolean
    inlineAgent?: LocalAgentWorkflows
    /** Signs the page in with this key; without one, an install with no accounts has full access. */
    apiKey?: ApiKeyAccess
  },
) {
  const { apiKey, ...props } = typeof options === 'string' ? { onboardingSurface: options } : (options ?? {})
  const requests: Array<{ path: string; method?: string; body?: RequestInit['body'] }> = []
  const restore = mockFetch(async (url, init) => {
    const path = pathOf(url)
    requests.push({ path, method: init?.method, body: init?.body })
    if (path === '/api/v1/telemetry/onboarding') return jsonResponse({ accepted: true }, 202)
    return jsonResponse({})
  })
  onTestFinished(restore)

  let setOffered: (next: LocalAgentWorkflows) => void = () => {}
  function Page() {
    const [inlineAgent, setInlineAgent] = useState(props.inlineAgent)
    setOffered = setInlineAgent
    return (
      <AccountProvider account={null} apiKey={apiKey}>
        <NextSteps projectName={projectName} {...props} inlineAgent={inlineAgent} />
        <Outlet />
      </AccountProvider>
    )
  }
  const rootRoute = createRootRoute({ component: Page })
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: '/', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/traffic', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/seo-data', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/search-console', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/activity', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/settings', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'projects/$projectName/local', component: () => null }),
      createRoute({ getParentRoute: () => rootRoute, path: 'agent-setup', component: () => null }),
    ]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await router.load()
  const { container, unmount } = render(<RouterProvider router={router} />)
  /** What the setup page does when a poll finds a track changed: same panel, new prompts. */
  const offer = (next: LocalAgentWorkflows) => act(() => setOffered(next))
  return { container, requests, unmount, offer }
}

/** The state most new installs reach first: the audit scan finished, and no check or queries exist. */
const SCAN_ONLY: LocalAgentWorkflows = { audit: 'inspect', visibility: 'suggest-queries' }

/** What the open agent panel offers to copy, in order. */
function copyNames(): string[] {
  return screen.getAllByRole('button', { name: /^Copy / }).map(button => button.getAttribute('aria-label') ?? '')
}

/** The action link's accessible name: its visible verb plus its sr-only row. */
function linkNames(container: HTMLElement): string[] {
  return [...container.querySelectorAll('a')].map(a => a.textContent?.replace(/\s+/g, ' ').trim() ?? '')
}

/** The onboarding events the component sent, as the collector would validate them. */
function onboardingEvents(requests: Array<{ path: string; body?: RequestInit['body'] }>) {
  return requests
    .filter(request => request.path === '/api/v1/telemetry/onboarding')
    .map(request => onboardingTelemetryEventSchema.parse(JSON.parse(String(request.body))))
}

test('each named action links to the encoded project or the shared agent setup page', async () => {
  const { container } = await renderNextSteps('my project/v2')
  const links = [...container.querySelectorAll('a')]
  expect(links.map(link => link.getAttribute('href'))).toEqual([
    '/agent-setup',
    '/projects/my%20project%2Fv2/traffic',
    '/projects/my%20project%2Fv2/seo-data',
    '/projects/my%20project%2Fv2/search-console',
    '/projects/my%20project%2Fv2/activity',
    '/projects/my%20project%2Fv2/settings#scheduled-runs',
    '/projects/my%20project%2Fv2/settings#notifications',
    '/projects/my%20project%2Fv2/local',
  ])
  expect(links.every(link => !link.hasAttribute('target'))).toBe(true)
  const rows = [...container.querySelectorAll('li')]
  expect(rows).toHaveLength(8)
  expect(rows[0]?.textContent).toContain('Your agent')
  expect(rows[1]?.textContent).toContain('Server traffic')
  expect(rows[1]?.textContent).toContain('See AI crawlers and fetches from Cloudflare, Vercel, Cloud Run, WordPress, or logs.')
  expect(rows[2]?.textContent).toContain('SEO data')
  expect(rows[2]?.textContent).toContain('Add an SEO data provider like DataForSEO for search demand and rankings.')
  expect(rows[5]?.textContent).toContain('Scheduled checks')
  expect(rows[5]?.textContent).toContain('Re-measure on a schedule instead of by hand.')

  // Each action link carries its row name in sr-only text, so "Set up" and "Connect"
  // stay unambiguous when read out of context.
  expect(linkNames(container)).toEqual([
    'Set up Your agent',
    'Connect Server traffic',
    'Set up SEO data',
    'Connect Search Console',
    'Connect Google Analytics',
    'Set up Scheduled checks',
    'Set up Notifications',
    'Open Local presence',
  ])

  const headings = [...container.querySelectorAll('h1, h2, h3, h4')]
  expect(headings).toHaveLength(1)
  expect(headings[0]?.tagName).toBe('H2')
  expect(headings[0]?.textContent).toBe('What else this project can do')

  // Viewers omit Settings write rows (which would land on "Project settings unavailable")
  // and read Open instead of Connect on read-only tabs.
  cleanup()
  const viewer = await renderNextSteps('my project/v2', { canWrite: false })
  expect(linkNames(viewer.container)).toEqual([
    'Set up Your agent',
    'Open Server traffic',
    'Open SEO data',
    'Open Search Console',
    'Open Google Analytics',
    'Open Local presence',
  ])

  // Only an administrator can add an SEO source or connect Search Console, so another
  // writer opens those pages and never reads an instruction they cannot follow.
  cleanup()
  const writer = await renderNextSteps('my project/v2', {
    apiKey: { id: 'key-1', scopes: [WILDCARD_SCOPE], projectId: 'project-1', readOnly: false },
  })
  expect(linkNames(writer.container).slice(1, 5)).toEqual([
    'Connect Server traffic',
    'Open SEO data',
    'Open Search Console',
    'Connect Google Analytics',
  ])
  expect(screen.getByText('See search demand, ranked searches, and market rankings.')).toBeTruthy()

  // Managed read-only scheduling hides Scheduled checks independently of Notifications,
  // and a hosted operator owns the SEO source, so even an administrator only opens it.
  cleanup()
  window.__CANONRY_CONFIG__ = { dashboard: { managedInstance: true } }
  const managedWriter = await renderNextSteps('my project/v2', { canWrite: true, canSchedule: false })
  expect(linkNames(managedWriter.container)).toEqual([
    'Set up Your agent',
    'Connect Server traffic',
    'Open SEO data',
    'Connect Search Console',
    'Connect Google Analytics',
    'Set up Notifications',
    'Open Local presence',
  ])
  expect(screen.queryByText(/DataForSEO/i)).toBeNull()
})

test('rendering reports the finish step once per session on the platform surface', async () => {
  const first = await renderNextSteps('my project/v2', 'platform')
  await waitFor(() => expect(onboardingEvents(first.requests)).toHaveLength(1))
  expect(onboardingEvents(first.requests)[0]).toMatchObject({
    event: 'onboarding.started',
    step: 'finish',
    resumed: false,
    surface: 'platform',
    flowVersion: ONBOARDING_FLOW_VERSION,
  })
  // Remounting in the same browser session must not double-count finish starts.
  first.unmount()
  const second = await renderNextSteps('my project/v2', 'platform')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(onboardingEvents(second.requests)).toEqual([])
  // Each project finishes its own setup.
  second.unmount()
  const other = await renderNextSteps('acme', 'platform')
  await waitFor(() => expect(onboardingEvents(other.requests).map(event => event.event)).toEqual(['onboarding.started']))
})

test('each action reports the finish step once with its next action', async () => {
  const { requests } = await renderNextSteps('my project/v2', 'platform')
  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(1))

  const expectedActions: Array<[name: RegExp, nextAction: string]> = [
    [/Your agent/, 'copy_agent_command'],
    [/Server traffic/, 'connect_server_traffic'],
    [/SEO data/, 'connect_seo_data'],
    [/Search Console/, 'connect_search_console'],
    [/Google Analytics/, 'connect_analytics'],
    [/Scheduled checks/, 'set_schedule'],
    [/Notifications/, 'add_notification'],
    [/Local presence/, 'connect_business_profile'],
  ]
  for (const [name] of expectedActions) fireEvent.click(screen.getByRole('link', { name }))

  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(1 + expectedActions.length))
  const completed = onboardingEvents(requests).flatMap(event => event.event === 'onboarding.step_completed' ? [event] : [])
  expect(completed).toHaveLength(expectedActions.length)
  for (const event of completed) {
    expect(event).toMatchObject({
      event: 'onboarding.step_completed',
      step: 'finish',
      method: 'manual',
      surface: 'platform',
      flowVersion: ONBOARDING_FLOW_VERSION,
    })
  }
  expect(completed.map(event => event.nextAction)).toEqual(expectedActions.map(([, nextAction]) => nextAction))
})

test('without an onboarding surface no telemetry is sent', async () => {
  const { requests } = await renderNextSteps('my project/v2')
  fireEvent.click(screen.getByRole('link', { name: /Scheduled checks/ }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(onboardingEvents(requests)).toEqual([])
})

test('clicking the same action twice reports it once', async () => {
  const { requests } = await renderNextSteps('my project/v2', 'platform')
  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(1))
  fireEvent.click(screen.getByRole('link', { name: /Scheduled checks/ }))
  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(2))
  fireEvent.click(screen.getByRole('link', { name: /Scheduled checks/ }))
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(onboardingEvents(requests)).toHaveLength(2)
  const completed = onboardingEvents(requests).filter(event => event.event === 'onboarding.step_completed')
  expect(completed).toHaveLength(1)
  expect(completed[0]).toMatchObject({ nextAction: 'set_schedule' })
})

test('inline local agent panel leads with workflows, switches to plugins and MCP, copies with fallback, and dedupes telemetry', async () => {
  const sentUi: UiTelemetryEvent[] = []
  configureUiTelemetry({ send: async event => { sentUi.push(event); return { accepted: true } } })
  setUiPageFromRoute('/setup')
  const writeText = vi.fn<(text: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error('Permission denied'))
    .mockResolvedValue(undefined)
  setClipboard({ writeText })

  const { container, requests } = await renderNextSteps('my project/v2', {
    onboardingSurface: 'platform',
    inlineAgent: SCAN_ONLY,
  })
  await waitFor(() => expect(onboardingEvents(requests)).toHaveLength(1))

  // Single h2 hierarchy stays intact even with the expanded inline panel.
  expect([...container.querySelectorAll('h1, h2, h3, h4')]).toHaveLength(1)
  expect(screen.getByRole('radio', { name: 'Local workflow' }).getAttribute('aria-checked')).toBe('true')
  expect(copyNames()).toEqual(['Copy Fix audit prompt', 'Copy Agent Readiness CLI command', 'Copy AI Visibility prompt'])
  expect(screen.getByText("cnry agent-readiness issues 'my project/v2' --format json")).toBeTruthy()
  expect(screen.getByText("Use cnry to suggest queries for 'my project/v2', then run an AI Visibility check once I approve, or say what blocks it.")).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Full Agent setup' }).getAttribute('href')).toBe('/agent-setup')

  // Clipboard denial shows selectable fallback text and records no copy or finish telemetry.
  fireEvent.click(screen.getByRole('button', { name: /Copy Agent Readiness CLI command/ }))
  const fallback = await screen.findByRole('textbox', { name: 'Agent Readiness CLI command text' }) as HTMLTextAreaElement
  expect(screen.getByRole('alert').textContent).toBe('Copy unavailable. Select the text below.')
  expect(fallback.readOnly).toBe(true)
  expect(fallback.value).toBe("cnry agent-readiness issues 'my project/v2' --format json")
  expect(sentUi.filter(event => event.event === 'ui.action')).toEqual([])
  expect(onboardingEvents(requests).filter(event => event.event === 'onboarding.step_completed')).toEqual([])

  // Successful copy records both ui.action and finish copy_agent_command once across tabs.
  fireEvent.click(screen.getByRole('button', { name: /Copy Fix audit prompt/ }))
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2))
  expect(writeText.mock.calls[1]![0]).toBe("Use cnry to inspect 'my project/v2' Agent Readiness issues and propose the top fixes.")
  await waitFor(() => expect(onboardingEvents(requests).filter(event => event.event === 'onboarding.step_completed')).toHaveLength(1))
  expect(onboardingEvents(requests).filter(event => event.event === 'onboarding.step_completed')[0]).toMatchObject({ nextAction: 'copy_agent_command' })
  await waitFor(() => expect(sentUi.filter(event => event.event === 'ui.action')).toHaveLength(1))
  for (const event of sentUi) expect(uiTelemetryEventSchema.safeParse(event).success).toBe(true)

  // Plugins tab exposes exact README commands; copying again does not duplicate onboarding finish completion.
  fireEvent.click(screen.getByRole('radio', { name: 'Plugins' }))
  fireEvent.click(screen.getByRole('button', { name: /Copy Claude Code commands/ }))
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3))
  expect(writeText.mock.calls[2]![0]).toBe(LOCAL_PLUGIN_COMMANDS[0].command)
  expect(screen.getByText(/codex plugin add canonry@canonry/)).toBeTruthy()

  // MCP & hosted tab exposes stdio canonry-mcp and links to /agent-setup.
  fireEvent.click(screen.getByRole('radio', { name: 'MCP & hosted' }))
  fireEvent.click(screen.getByRole('button', { name: /Copy MCP command/ }))
  await waitFor(() => expect(writeText).toHaveBeenCalledTimes(4))
  expect(writeText.mock.calls[3]![0]).toBe(LOCAL_MCP_COMMAND)
  expect(screen.getByRole('link', { name: 'Open Agent setup' }).getAttribute('href')).toBe('/agent-setup')
  expect(onboardingEvents(requests).filter(event => event.event === 'onboarding.step_completed')).toHaveLength(1)

  // Toggle collapses and reopens the inline panel.
  const toggle = screen.getByRole('button', { name: /Hide Your agent/ })
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(toggle)
  expect(screen.queryByRole('radiogroup', { name: 'Agent connection path' })).toBeNull()
  const reopen = screen.getByRole('button', { name: /Set up Your agent/ })
  expect(reopen.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(reopen)
  expect(screen.getByRole('radiogroup', { name: 'Agent connection path' })).toBeTruthy()

  // Opening the full guide finishes the step too, for someone who copies nothing here.
  for (const [tab, link] of [['Local workflow', 'Full Agent setup'], ['MCP & hosted', 'Open Agent setup']] as const) {
    cleanup()
    const visit = await renderNextSteps('acme', { onboardingSurface: 'platform', inlineAgent: SCAN_ONLY })
    fireEvent.click(screen.getByRole('radio', { name: tab }))
    fireEvent.click(screen.getByRole('link', { name: link }))
    await waitFor(() => expect(onboardingEvents(visit.requests).filter(event => event.event === 'onboarding.step_completed'), link)
      .toMatchObject([{ nextAction: 'copy_agent_command' }]))
  }
})

test('the prompts follow the project while the page is open, and a copy never carries over to a changed prompt', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error('Permission denied'))
    .mockResolvedValue(undefined)
  setClipboard({ writeText })
  const { offer } = await renderNextSteps('acme', { inlineAgent: { audit: 'run', visibility: 'review-gaps' } })

  // Without a finished scan there are no issues to inspect, so the audit rows run the first one.
  expect(copyNames()).toEqual(['Copy Run audit prompt', 'Copy Agent Readiness CLI command', 'Copy AI Visibility prompt'])
  expect(screen.getByText('Use cnry to run a 100-page Agent Readiness audit scan of acme and propose the top fixes.')).toBeTruthy()
  expect(screen.getByText('cnry agent-readiness run acme --max-pages 100 --wait')).toBeTruthy()
  expect(screen.getByText('Use cnry to review acme AI Visibility gaps and propose what to improve next.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Copy Run audit prompt' }))
  expect(await screen.findByRole('textbox', { name: 'Run audit prompt text' })).toBeTruthy()

  // While that scan runs, the text left to select by hand would start another one. If it is stopped,
  // the prompt returns, but not a warning about a copy nobody has just tried.
  offer({ audit: null, visibility: 'review-gaps' })
  expect(screen.queryByRole('textbox')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  offer({ audit: 'run', visibility: 'review-gaps' })
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Copy Agent Readiness CLI command' }))
  expect((await screen.findByRole('button', { name: 'Copied Agent Readiness CLI command' })).textContent).toBe('Copied')
  expect(screen.getByRole('status').textContent).toBe('Copied Agent Readiness CLI command.')

  // The finished scan puts another command in the same row under the same name. Nobody has copied it,
  // and copying it has to be announced again.
  offer({ audit: 'inspect', visibility: 'review-gaps' })
  expect(copyNames()).toEqual(['Copy Fix audit prompt', 'Copy Agent Readiness CLI command', 'Copy AI Visibility prompt'])
  expect(screen.getByRole('status').textContent).toBe('')

  // A rescan that scores no page has no issues to read, only a reason to find.
  offer({ audit: 'diagnose', visibility: 'review-gaps' })
  expect(copyNames()).toEqual(['Copy Fix scan prompt', 'Copy Project setup CLI command', 'Copy AI Visibility prompt'])
  expect(screen.getByText('Use cnry to find out why the last Agent Readiness audit scan of acme scored no pages and propose a fix.')).toBeTruthy()
  expect(screen.getByText('cnry project setup acme --format json')).toBeTruthy()

  // A track with nothing to offer leaves its rows out, and with no row left the panel is the plain link.
  offer({ audit: null, visibility: 'summarize' })
  expect(copyNames()).toEqual(['Copy AI Visibility prompt'])
  expect(screen.getByText('Use cnry to summarize acme AI Visibility stats and recent runs.')).toBeTruthy()
  offer({ audit: null, visibility: null })
  expect(screen.queryByRole('radiogroup', { name: 'Agent connection path' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Set up Your agent' }).getAttribute('href')).toBe('/agent-setup')
})

test.each([
  { mode: 'local-disabled', config: { dashboard: { showLocalAgentSetup: false } }, remote: false, expectedDetail: 'Connect ChatGPT or Claude Desktop to this instance.', expectsVendorHidden: true, expectsWrite: true },
  { mode: 'remote-host', config: undefined, remote: true, expectedDetail: 'Read this project from Claude Code, Codex, or any MCP client.', expectsVendorHidden: false, expectsWrite: true },
  { mode: 'embed', config: { embed: { enabled: true } }, remote: false, expectedDetail: 'Read this project from Claude Code, Codex, or any MCP client.', expectsVendorHidden: true, expectsWrite: false },
  { mode: 'demo', config: { demo: { enabled: true, readOnly: true, sampleData: true } }, remote: false, expectedDetail: 'Read this project from Claude Code, Codex, or any MCP client.', expectsVendorHidden: true, expectsWrite: false },
] as const)('keeps inline local agent commands hidden in $mode mode', async ({ config, remote, expectedDetail, expectsVendorHidden, expectsWrite }) => {
  if (config) window.__CANONRY_CONFIG__ = config
  dashboardHost.remote = remote
  await renderNextSteps('acme', { inlineAgent: SCAN_ONLY })

  expect(screen.queryByRole('radiogroup', { name: 'Agent connection path' })).toBeNull()
  expect(screen.queryByText(/cnry agent-readiness|claude plugin|codex plugin|canonry-mcp/)).toBeNull()
  expect(screen.getByText(expectedDetail)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Set up Your agent' }).getAttribute('href')).toBe('/agent-setup')
  if (expectsVendorHidden) expect(screen.queryByText(/DataForSEO/i)).toBeNull()
  else expect(screen.getByText(/DataForSEO/)).toBeTruthy()
  // Nobody can connect or schedule anything from an embed or a public demo, whatever account it runs as.
  expect(screen.getByRole('link', { name: /Server traffic/ }).textContent).toBe(expectsWrite ? 'Connect Server traffic' : 'Open Server traffic')
  expect(screen.queryAllByRole('link', { name: /Scheduled checks|Notifications/ })).toHaveLength(expectsWrite ? 2 : 0)
})
