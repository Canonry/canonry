import { test, expect, onTestFinished, describe, vi, afterEach } from 'vitest'

import React from 'react'
import { render, screen, act, cleanup, fireEvent, waitFor } from '@testing-library/react'

import { handleAuthExpired } from '../src/api.js'
import { AuthGate, EMBED_RELOAD_COPY, SETUP_DESCRIPTION, SETUP_ROOT_KEY_COPY } from '../src/components/auth/AuthGate.js'
import { resetFeatureTour } from '../src/lib/feature-tour.js'
import { mockFetch as installMockFetch, jsonResponse } from './mock-fetch.js'

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const restore = installMockFetch(handler)
  onTestFinished(restore)
}

const API_SESSION = '/api/v1/session'

/** Time that only `waitThrough` moves, besides the short waits of a `findBy`. */
function useSteppedTime() {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  onTestFinished(() => { vi.useRealTimers() })
}

async function waitThrough(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
}

/** Time that only `waitThrough` moves, for a test that counts single milliseconds. */
function useExactTime() {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
}

/** The dashboard after `useExactTime`: a `findBy` waits by a clock that stands still. */
async function openedDashboard() {
  for (let turns = 0; turns < 5_000 && !screen.queryByRole('heading', { name: 'Overview' }); turns += 1) await waitThrough(1)
  return screen.getByRole('heading', { name: 'Overview' })
}

const dashboardProject = {
  id: 'project_auth_gate',
  name: 'auth-gate-project',
  displayName: 'Auth gate project',
  canonicalDomain: 'auth-gate.example',
  ownedDomains: [],
  aliases: [],
  country: 'US',
  language: 'en',
  tags: [],
  labels: {},
  providers: [],
  providerModels: {},
  locations: [],
  defaultLocation: null,
  measurement: { marketingHosts: [], brandTerms: [], leadEventNames: [] },
  autoExtractBacklinks: false,
  configSource: 'api',
  configRevision: 1,
}

function dashboardFallback(urlStr: string) {
  if (urlStr.endsWith('/google/connections')) return jsonResponse([])
  if (urlStr.includes('/api/v1/keys/self')) {
    return jsonResponse({
      id: 'key-root',
      name: 'Default key',
      keyPrefix: 'cnry_root',
      scopes: ['*'],
      projectId: null,
      projectName: null,
      readOnly: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      lastUsedAt: null,
      revokedAt: null,
    })
  }
  if (/\/api\/v1\/projects(?:\?|$)/.test(urlStr)) return jsonResponse([dashboardProject])
  // A first-run setup link lands on the project's setup tracker, which reads
  // the setup DTO: both tracks untouched, so the page opens on its start
  // buttons and runs nothing.
  const setupMatch = urlStr.match(/\/api\/v1\/projects\/([^/?]+)\/setup/)
  if (setupMatch) {
    const name = decodeURIComponent(setupMatch[1])
    return jsonResponse({
      project: { name, displayName: name, canonicalDomain: `${name}.example` },
      complete: false,
      firstResultAt: null,
      nextAction: 'run_agent_readiness',
      tracks: {
        agentReadiness: { state: 'not_started', runId: null, startedAt: null, finishedAt: null, progress: null, result: null, error: null },
        aiVisibility: { state: 'not_started', runId: null, runIds: [], startedAt: null, finishedAt: null, baselineRunId: null, blockedBy: 'no_queries', engines: [], queries: { total: 0, nonBrand: 0, branded: 0, unclassified: 0 }, progress: null, providerFailures: null, result: null, error: null, failedEngines: null },
      },
    })
  }
  const projectMatch = urlStr.match(/\/api\/v1\/projects\/([^/?]+)$/)
  if (projectMatch) {
    const name = decodeURIComponent(projectMatch[1])
    return jsonResponse({ ...dashboardProject, name, displayName: name, canonicalDomain: `${name}.example` })
  }
  if (urlStr.includes('/api/v1/status')) return jsonResponse({ projects: [] })
  if (urlStr.includes('/ga/overview')) return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404)
  if (urlStr.includes('/projects/') && urlStr.endsWith('/overview')) return jsonResponse({}, 404)
  if (urlStr.includes('/run-admission')) return jsonResponse({ refused: false, retryAfter: null, providers: {} })
  if (urlStr.includes('/runs/attention')) return jsonResponse({ since: '2026-01-01T00:00:00.000Z', items: [] })
  if (urlStr.includes('/runs') || urlStr.endsWith('/schedules')) return jsonResponse([])
  return jsonResponse({})
}

afterEach(() => {
  cleanup()
})

describe('AuthGate', () => {
  describe('initial auth state', () => {
    test('blocks embedded access to settings without asking for key metadata', async () => {
      window.history.pushState({}, '', '/settings?report=engines')
      onTestFinished(() => { window.history.pushState({}, '', '/') })
      window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
      onTestFinished(() => { delete window.__CANONRY_CONFIG__ })
      const requested: string[] = []
      mockFetch((url) => {
        const urlStr = String(url)
        requested.push(urlStr)
        if (urlStr.includes(API_SESSION)) return jsonResponse({ authenticated: true, setupRequired: false })
        // The Embed proxy never forwards /keys, so the request must not be made.
        if (urlStr.includes('/api/v1/keys/self')) return jsonResponse({ error: { code: 'FORBIDDEN', message: 'Forbidden' } }, 403)
        return dashboardFallback(urlStr)
      })

      render(<AuthGate />)
      await screen.findByText('Settings is for administrators')
      expect(screen.queryByText('Could not verify API key access')).toBeNull()
      expect(requested.some(url => url.includes('/api/v1/keys/self'))).toBe(false)
    })

    test('keeps password setup disabled until both fields are valid and matching', async () => {
      mockFetch((url) => {
        if (String(url).includes(API_SESSION)) return jsonResponse({ authenticated: false, setupRequired: true })
        return jsonResponse({})
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Create a dashboard password' })
      expect(screen.getByText(SETUP_DESCRIPTION)).toBeTruthy()
      expect(screen.queryByText(/this computer/i)).toBeNull()
      expect(screen.queryByText(/cannot recover/i)).toBeNull()
      expect(screen.queryByText(/API key/)).toBeNull()

      const password = screen.getByLabelText('Password') as HTMLInputElement
      const confirmation = screen.getByLabelText('Confirm password') as HTMLInputElement
      const submit = screen.getByRole('button', { name: 'Create password and continue' }) as HTMLButtonElement

      expect(password.name).toBe('new-password')
      expect(password.autocomplete).toBe('new-password')
      expect(password.minLength).toBe(8)
      expect(confirmation.autocomplete).toBe('new-password')
      expect(submit.disabled).toBe(true)

      fireEvent.change(password, { target: { value: 'short' } })
      expect(screen.getByText('Enter at least 8 characters.')).toBeTruthy()
      expect(password.getAttribute('aria-invalid')).toBe('true')

      fireEvent.change(password, { target: { value: 'long-enough' } })
      fireEvent.change(confirmation, { target: { value: 'different' } })
      expect(screen.getByText('Passwords do not match.')).toBeTruthy()
      expect(confirmation.getAttribute('aria-invalid')).toBe('true')
      expect(submit.disabled).toBe(true)

      fireEvent.change(confirmation, { target: { value: 'long-enough' } })
      expect(submit.disabled).toBe(false)
      expect(confirmation.getAttribute('aria-invalid')).toBe('false')

      fireEvent.click(screen.getByLabelText('Show passwords'))
      expect(password.type).toBe('text')
      expect(confirmation.type).toBe('text')
    })

    test('signs in with the first-run setup token from the URL', async () => {
      const token = '0123456789abcdef'.repeat(4)
      let tokenRequests = 0
      window.history.pushState({}, '', `/setup?project=acme&token=${token}&onboarding=first-run`)
      onTestFinished(() => { window.history.pushState({}, '', '/') })
      mockFetch((url, init) => {
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session/setup-token') && init?.method === 'POST') {
          tokenRequests += 1
          expect(JSON.parse(String(init?.body)).token).toBe(token)
          return jsonResponse({ authenticated: true })
        }
        if (url.endsWith('/session')) return jsonResponse({ authenticated: false, setupRequired: true })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      // The link lands on the project's first-run setup tracker (#1503
      // consolidated onboarding onto it): the token flow is what this test
      // owns, the tracker page is just where it lands.
      await screen.findByRole('heading', { name: 'Set up your first project' })
      expect(tokenRequests).toBe(1)
      // The token is spent: only it is stripped, the other params stay.
      expect(window.location.search).toBe('?project=acme&onboarding=first-run')
      expect(screen.queryByText('Create a dashboard password')).toBeNull()
    })

    test('clears the setup token from the URL when the browser already has a session', async () => {
      const token = '0123456789abcdef'.repeat(4)
      let tokenRequests = 0
      window.history.pushState({}, '', `/?token=${token}`)
      onTestFinished(() => { window.history.pushState({}, '', '/') })
      mockFetch((url, init) => {
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session/setup-token') && init?.method === 'POST') {
          tokenRequests += 1
          return jsonResponse({ authenticated: true })
        }
        if (url.endsWith('/session')) return jsonResponse({ authenticated: true, setupRequired: false })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Overview' })
      // No mint runs — the session already exists — but the token still
      // leaves the URL as soon as the page reads it.
      expect(tokenRequests).toBe(0)
      expect(window.location.search).toBe('')
    })

    test('falls back to the password form when the setup token is refused', async () => {
      const token = '0123456789abcdef'.repeat(4)
      let tokenRequests = 0
      window.history.pushState({}, '', `/setup?token=${token}`)
      onTestFinished(() => { window.history.pushState({}, '', '/') })
      mockFetch((url, init) => {
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session/setup-token') && init?.method === 'POST') {
          tokenRequests += 1
          return jsonResponse({ error: { code: 'AUTH_INVALID', message: 'Invalid or expired setup token' } }, 401)
        }
        if (url.endsWith('/session')) return jsonResponse({ authenticated: false, setupRequired: true })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      expect(await screen.findByText('Create a dashboard password')).toBeTruthy()
      expect(screen.getByText('This setup link has already been used or is no longer valid. Create a dashboard password to continue.')).toBeTruthy()
      expect(tokenRequests).toBe(1)
      expect(window.location.search).toBe('')
    })

    describe('on this computer, with no password set', () => {
      function serveLocal() {
        const server = { authenticated: false, passwordSet: false, opened: 0 }
        mockFetch((url, init) => {
          if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
          if (url.endsWith('/session/setup-token')) return jsonResponse({ error: { code: 'AUTH_INVALID', message: 'Invalid or expired setup token' } }, 401)
          if (url.endsWith('/session/local') && init?.method === 'POST') {
            server.opened += 1
            server.authenticated = true
            return jsonResponse({ authenticated: true })
          }
          if (url.endsWith('/session')) return jsonResponse({ authenticated: server.authenticated, setupRequired: !server.passwordSet, ...(server.passwordSet ? {} : { localAccess: true }) })
          return dashboardFallback(url)
        })
        return server
      }
      const dashboard = () => screen.findByRole('heading', { name: 'Overview' })
      const later = (ms: number) => {
        const now = Date.now()
        const clock = vi.spyOn(Date, 'now').mockReturnValue(now + ms)
        onTestFinished(() => { clock.mockRestore() })
      }

      test('opens straight away, and again when the session runs out', async () => {
        const server = serveLocal()
        render(<AuthGate />)
        expect(await dashboard()).toBeTruthy()
        expect(server.opened).toBe(1)

        server.authenticated = false
        later(12 * 60 * 60_000)
        act(() => { handleAuthExpired() })
        await waitFor(() => expect(server.opened).toBe(2))
        expect(await dashboard()).toBeTruthy()
      })

      test('waits for the person when another dashboard took its session', async () => {
        const server = serveLocal()
        render(<AuthGate />)
        await dashboard()
        server.authenticated = false
        act(() => { handleAuthExpired() })
        expect(await screen.findByRole('heading', { name: 'You were signed out' })).toBeTruthy()
        expect(server.opened).toBe(1)
        fireEvent.click(screen.getByRole('button', { name: 'Open dashboard' }))
        expect(await dashboard()).toBeTruthy()
        expect(server.opened).toBe(2)
      })

      test('asks for the password once another browser has set one', async () => {
        const server = serveLocal()
        render(<AuthGate />)
        await dashboard()
        Object.assign(server, { authenticated: false, passwordSet: true })
        act(() => { handleAuthExpired() })
        expect(await screen.findByText('Enter your dashboard password to continue.')).toBeTruthy()
        expect(server.opened).toBe(1)
      })

      test('a used setup link still opens it', async () => {
        window.history.pushState({}, '', '/?token=' + 'a'.repeat(64))
        onTestFinished(() => { window.history.pushState({}, '', '/') })
        const server = serveLocal()
        render(<AuthGate />)
        expect(await dashboard()).toBeTruthy()
        expect(server.opened).toBe(1)
      })

      test('leaving setup shows the feature tour over the project', async () => {
        window.history.pushState({}, '', '/setup?project=auth-gate-project')
        onTestFinished(() => {
          window.history.pushState({}, '', '/')
          window.localStorage.removeItem('canonry:featureTourSeen')
          act(() => { resetFeatureTour() })
        })
        serveLocal()
        render(<AuthGate />)
        fireEvent.click(await screen.findByRole('link', { name: 'Open project' }))
        expect(await screen.findByRole('dialog', { name: 'What you can do with Canonry' })).toBeTruthy()
      })
    })

    test('shows the password form when the server refuses to open without one', async () => {
      mockFetch((url, init) => {
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session/local') && init?.method === 'POST') {
          return jsonResponse({ error: { code: 'AUTH_INVALID', message: 'Server API key not found — run canonry bootstrap' } }, 401)
        }
        if (url.endsWith('/session')) return jsonResponse({ authenticated: false, setupRequired: true, localAccess: true })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      expect(await screen.findByText('Create a dashboard password')).toBeTruthy()
      expect(screen.getByText('Server API key not found — run canonry bootstrap')).toBeTruthy()
    })

    test('recovers failed access verification without creating the dashboard password twice', async () => {
      useSteppedTime()
      let setupRequests = 0
      let metadataReads = 0
      let passwordCreated = false
      let metadataUnavailable = true
      mockFetch((url, init) => {
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session/setup') && init?.method === 'POST') {
          setupRequests += 1
          if (passwordCreated) {
            return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Dashboard password is already configured' } }, 400)
          }
          passwordCreated = true
          return jsonResponse({ authenticated: true })
        }
        if (url.endsWith('/session')) {
          return jsonResponse({ authenticated: passwordCreated, setupRequired: !passwordCreated })
        }
        if (url.includes('/keys/self')) {
          metadataReads += 1
          if (metadataUnavailable) {
            return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Temporary metadata failure' } }, 503)
          }
        }
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Create a dashboard password' })
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long-enough' } })
      fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'long-enough' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Create password and continue' }))
      })

      await waitThrough(1_000)
      await waitThrough(2_000)
      expect(screen.getByRole('heading', { name: 'Canonry is not answering' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Create password and continue' })).toBeNull()
      expect(screen.queryByLabelText('Password')).toBeNull()
      expect(screen.queryByLabelText('Confirm password')).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
      expect(setupRequests).toBe(1)
      expect(metadataReads).toBe(3)

      // Asking again reads the real post-setup session: the cookie is valid,
      // setup is closed.
      metadataUnavailable = false
      await waitThrough(4_000)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(setupRequests).toBe(1)
      expect(metadataReads).toBe(4)
    })

    test('asks for the root API key when the server refuses a keyless setup and sends it only with setup', async () => {
      const ROOT_KEY = 'cnry_root_key'
      const setupAuthorizations: Array<string | null> = []
      const otherAuthorizations: Array<string | null> = []
      let passwordCreated = false
      mockFetch((url, init) => {
        const authorization = new Headers(init?.headers).get('authorization')
        if (url.endsWith('/session/setup') && init?.method === 'POST') {
          setupAuthorizations.push(authorization)
          if (authorization !== `Bearer ${ROOT_KEY}`) {
            return jsonResponse({ error: { code: 'AUTH_REQUIRED', message: 'Root API key required' } }, 401)
          }
          passwordCreated = true
          return jsonResponse({ authenticated: true })
        }
        otherAuthorizations.push(authorization)
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session')) return jsonResponse({ authenticated: passwordCreated, setupRequired: !passwordCreated })
        return dashboardFallback(url)
      })
      const stored = vi.spyOn(Storage.prototype, 'setItem')
      onTestFinished(() => { stored.mockRestore() })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Create a dashboard password' })
      expect(screen.queryByLabelText(SETUP_ROOT_KEY_COPY.label)).toBeNull()
      const password = screen.getByLabelText('Password') as HTMLInputElement
      fireEvent.change(password, { target: { value: 'long-enough' } })
      fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'long-enough' } })
      const submit = screen.getByRole('button', { name: 'Create password and continue' }) as HTMLButtonElement
      await act(async () => { fireEvent.click(submit) })

      // The keyless attempt was refused: the key field appears, the password stays.
      const rootKey = await screen.findByLabelText(SETUP_ROOT_KEY_COPY.label) as HTMLInputElement
      expect(rootKey.type).toBe('password')
      expect(rootKey.autocomplete).toBe('off')
      expect(document.activeElement).toBe(rootKey)
      expect(screen.getByText(SETUP_ROOT_KEY_COPY.help)).toBeTruthy()
      expect(screen.queryByRole('alert')).toBeNull()
      expect(password.value).toBe('long-enough')
      expect(submit.disabled).toBe(true)

      // A submit that bypasses the disabled button does not send an empty key.
      await act(async () => { fireEvent.submit(submit.form!) })
      expect((await screen.findByRole('alert')).textContent).toBe(SETUP_ROOT_KEY_COPY.missing)
      expect(setupAuthorizations).toEqual([null])

      fireEvent.change(rootKey, { target: { value: 'cnry_not_the_root_key' } })
      expect(submit.disabled).toBe(false)
      await act(async () => { fireEvent.click(submit) })
      expect((await screen.findByRole('alert')).textContent).toBe(SETUP_ROOT_KEY_COPY.rejected)
      expect(rootKey.getAttribute('aria-invalid')).toBe('true')

      fireEvent.change(rootKey, { target: { value: ` ${ROOT_KEY} ` } })
      await act(async () => { fireEvent.click(submit) })

      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(setupAuthorizations).toEqual([null, 'Bearer cnry_not_the_root_key', `Bearer ${ROOT_KEY}`])
      // Every other request, before and after setup, rides the cookie only.
      expect(otherAuthorizations.length).toBeGreaterThan(0)
      expect(otherAuthorizations.filter(value => value !== null)).toEqual([])
      expect(stored.mock.calls.filter(call => call.some(arg => String(arg).includes(ROOT_KEY)))).toEqual([])
    })

    test('keeps the root API key field hidden for setup errors other than a missing key', async () => {
      mockFetch((url, init) => {
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session/setup') && init?.method === 'POST') {
          return jsonResponse({ error: { code: 'AUTH_INVALID', message: 'Server API key not found' } }, 401)
        }
        if (url.endsWith('/session')) return jsonResponse({ authenticated: false, setupRequired: true })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Create a dashboard password' })
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long-enough' } })
      fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'long-enough' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Create password and continue' }))
      })

      expect((await screen.findByRole('alert')).textContent).toBe('Server API key not found')
      expect(screen.queryByLabelText(SETUP_ROOT_KEY_COPY.label)).toBeNull()
    })

    test('reveals the root API key with the passwords so a pasted key can be checked', async () => {
      mockFetch((url, init) => {
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session/setup') && init?.method === 'POST') {
          return jsonResponse({ error: { code: 'AUTH_REQUIRED', message: 'Root API key required' } }, 401)
        }
        if (url.endsWith('/session')) return jsonResponse({ authenticated: false, setupRequired: true })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Create a dashboard password' })
      const password = screen.getByLabelText('Password') as HTMLInputElement
      fireEvent.change(password, { target: { value: 'long-enough' } })
      fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'long-enough' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Create password and continue' }))
      })

      const rootKey = await screen.findByLabelText(SETUP_ROOT_KEY_COPY.label) as HTMLInputElement
      expect(screen.queryByLabelText('Show passwords')).toBeNull()
      const show = screen.getByLabelText(SETUP_ROOT_KEY_COPY.show) as HTMLInputElement
      expect(rootKey.type).toBe('password')

      fireEvent.click(show)
      expect(rootKey.type).toBe('text')
      expect(password.type).toBe('text')

      fireEvent.click(show)
      expect(rootKey.type).toBe('password')
      expect(password.type).toBe('password')
    })

    test('hides the saved password and dashboard while initial access verification is pending', async () => {
      let resolveMetadata: (response: Response) => void = () => { throw new Error('Metadata was not requested') }
      mockFetch((url, init) => {
        if (url.includes('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith('/session/setup') && init?.method === 'POST') return jsonResponse({ authenticated: true })
        if (url.endsWith('/session')) return jsonResponse({ authenticated: false, setupRequired: true })
        if (url.includes('/keys/self')) return new Promise<Response>(resolve => { resolveMetadata = resolve })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Create a dashboard password' })
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'long-enough' } })
      fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'long-enough' } })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Create password and continue' }))
      })

      expect(screen.getByText('Connecting to Canonry…')).toBeTruthy()
      expect(screen.queryByLabelText('Password')).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
      await act(async () => { resolveMetadata(dashboardFallback('/api/v1/keys/self')) })
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
    })

    test('gives the shared-password login browser metadata and an accessible error', async () => {
      mockFetch((url, init) => {
        const urlStr = String(url)
        if (urlStr.includes(API_SESSION) && init?.method === 'POST') {
          return jsonResponse({ error: { code: 'AUTH_REQUIRED', message: 'Incorrect password' } }, 401)
        }
        if (urlStr.includes(API_SESSION)) return jsonResponse({ authenticated: false })
        return jsonResponse({})
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Sign in to Canonry' })

      const password = screen.getByLabelText('Password') as HTMLInputElement
      expect(password.name).toBe('password')
      expect(password.autocomplete).toBe('current-password')

      fireEvent.change(password, { target: { value: 'incorrect-password' } })
      await act(async () => {
        fireEvent.submit(screen.getByRole('button', { name: 'Open dashboard' }))
      })

      expect(await screen.findByRole('alert')).toBeTruthy()
      expect(password.getAttribute('aria-invalid')).toBe('true')

      fireEvent.change(password, { target: { value: 'try-again-password' } })
      expect(screen.queryByRole('alert')).toBeNull()
      expect(password.getAttribute('aria-invalid')).toBe('false')
    })

    test('offers the server-supported API key recovery without claiming to reset the password', async () => {
      const requestBodies: unknown[] = []
      mockFetch((url, init) => {
        const urlStr = String(url)
        if (urlStr.includes(API_SESSION) && init?.method === 'POST') {
          requestBodies.push(JSON.parse(String(init.body)))
          return jsonResponse({ error: { code: 'AUTH_INVALID', message: 'Invalid API key' } }, 401)
        }
        if (urlStr.includes(API_SESSION)) return jsonResponse({ authenticated: false })
        return jsonResponse({})
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Sign in to Canonry' })

      fireEvent.click(screen.getByRole('button', { name: 'Forgot password? Use API key' }))
      expect(screen.getByText('Enter an API key from this Canonry install. This opens the dashboard with that key’s access and does not change the password.')).toBeTruthy()

      const apiKey = screen.getByLabelText('Canonry API key') as HTMLInputElement
      expect(apiKey.name).toBe('apiKey')
      expect(apiKey.autocomplete).toBe('off')
      expect(apiKey.type).toBe('password')

      fireEvent.change(apiKey, { target: { value: 'cnry_recovery_key' } })
      await act(async () => {
        fireEvent.submit(screen.getByRole('button', { name: 'Open dashboard' }))
      })

      expect(requestBodies).toContainEqual({ apiKey: 'cnry_recovery_key' })
      expect((await screen.findByRole('alert')).textContent).toBe('Invalid API key')
      expect(screen.getByRole('button', { name: 'Use dashboard password instead' })).toBeTruthy()
    })

    test('hydrates recovered API-key access before exposing dashboard controls', async () => {
      const requested: string[] = []
      mockFetch((url, init) => {
        const urlStr = String(url)
        requested.push(urlStr)
        if (urlStr.includes('/api/v1/keys/self')) {
          return jsonResponse({
            id: 'key-read-only',
            name: 'Recovery key',
            keyPrefix: 'cnry_read',
            scopes: ['read'],
            projectId: 'project_auth_gate',
            projectName: 'auth-gate-project',
            readOnly: true,
            createdAt: '2026-01-01T00:00:00.000Z',
            lastUsedAt: null,
            revokedAt: null,
          })
        }
        if (urlStr.includes(API_SESSION) && init?.method === 'POST') {
          return jsonResponse({ authenticated: true })
        }
        if (urlStr.includes(API_SESSION)) {
          return jsonResponse({ authenticated: false, setupRequired: false })
        }
        return dashboardFallback(urlStr)
      })

      render(<AuthGate />)
      await screen.findByRole('heading', { name: 'Sign in to Canonry' })
      fireEvent.click(screen.getByRole('button', { name: 'Forgot password? Use API key' }))
      fireEvent.change(screen.getByLabelText('Canonry API key'), {
        target: { value: 'cnry_recovery_key' },
      })
      await act(async () => {
        fireEvent.submit(screen.getByRole('button', { name: 'Open dashboard' }))
      })

      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(screen.queryByText('Settings')).toBeNull()
      expect(requested.some(url => url.includes('/api/v1/settings'))).toBe(false)
    })

    test('renders dashboard when session is authenticated', async () => {
      mockFetch((url) => {
        const urlStr = String(url)
        if (urlStr.includes(API_SESSION)) return jsonResponse({ authenticated: true })
        return dashboardFallback(urlStr)
      })

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
    })

    test('keeps a restored session locked when its API-key access is refused', async () => {
      mockFetch((url) => {
        const urlStr = String(url)
        if (urlStr.includes(API_SESSION)) return jsonResponse({ authenticated: true })
        if (urlStr.includes('/api/v1/keys/self')) {
          return jsonResponse({ error: { code: 'FORBIDDEN', message: 'This key may not read itself.' } }, 403)
        }
        return dashboardFallback(urlStr)
      })

      render(<AuthGate />)

      expect(await screen.findByRole('heading', { name: 'Could not verify API key access' })).toBeTruthy()
      expect(screen.getByText('This key may not read itself.')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
    })

    test('clears a restored session whose bound API key is no longer valid', async () => {
      const sessionMethods: string[] = []
      mockFetch((url, init) => {
        const urlStr = String(url)
        if (urlStr.includes('/api/v1/keys/self')) {
          return jsonResponse({
            error: { code: 'AUTH_REQUIRED', message: 'Authentication required' },
          }, 401)
        }
        if (urlStr.includes(API_SESSION)) {
          const method = init?.method ?? 'GET'
          sessionMethods.push(method)
          if (method === 'DELETE') return new Response(null, { status: 204 })
          return jsonResponse({ authenticated: true })
        }
        return dashboardFallback(urlStr)
      })

      render(<AuthGate />)

      expect(await screen.findByRole('heading', { name: 'Sign in to Canonry' })).toBeTruthy()
      // DESIGN.md: no em dashes in UI copy.
      expect(screen.getByText(/Your session expired/i).textContent).toBe('Your session expired. Sign in again.')
      expect(screen.queryByRole('heading', { name: 'Could not verify API key access' })).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
      expect(sessionMethods).toContain('DELETE')
    })

    test('shows connecting state while session check is pending', async () => {
      let resolveSession: (value: Response) => void
      mockFetch((url) => {
        if (String(url).includes(API_SESSION)) {
          return new Promise((resolve) => { resolveSession = resolve })
        }
        return jsonResponse({})
      })

      render(<AuthGate />)
      expect(screen.getByText('Connecting to Canonry…')).toBeTruthy()

      await act(async () => {
        resolveSession!(jsonResponse({ authenticated: false }))
      })

      expect(await screen.findByText('Sign in to Canonry')).toBeTruthy()
    })
  })

  // A read the server could not answer says nothing about who is signed in.
  describe('a server that gives no answer', () => {
    const TOO_MANY = { statusCode: 429, error: 'Too Many Requests', message: 'Rate limit exceeded, retry in 1 minute' }
    const busy = (seconds: number) => new Response(JSON.stringify(TOO_MANY), {
      status: 429,
      headers: { 'content-type': 'application/json', 'retry-after': String(seconds) },
    })
    const unreachable = (): Response => { throw new TypeError('Failed to fetch') }

    /** An install without accounts or a password, like the public demo, whose first reads `refuse` answers while it can. */
    function serve(refuse: (read: 'account' | 'session' | 'key') => Response | Promise<Response> | null) {
      const reads = { account: 0, session: 0, key: 0 }
      mockFetch((url) => {
        const read = url.endsWith('/auth/session') ? 'account' : url.endsWith(API_SESSION) ? 'session' : url.includes('/keys/self') ? 'key' : null
        if (!read) return dashboardFallback(url)
        reads[read] += 1
        const refused = refuse(read)
        if (refused) return refused
        if (read === 'account') return jsonResponse({ authRequired: false, user: null })
        return read === 'session' ? jsonResponse({ authenticated: true, setupRequired: false }) : dashboardFallback(url)
      })
      return reads
    }

    function expectNoForm() {
      expect(document.body.querySelector('form, input')).toBeNull()
      expect(screen.queryByText('Sign in to Canonry')).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
    }

    test('a busy server gets the pause it asks for, and then the page opens by itself', async () => {
      useSteppedTime()
      let open = false
      const reads = serve(() => open ? null : busy(60))

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { level: 1, name: 'Canonry is busy' })).toBeTruthy()
      expect(screen.getByText('Too many pages were opened in a short time. This page opens by itself.')).toBeTruthy()
      expect(screen.getByText('Next try in 60 seconds')).toBeTruthy()
      expectNoForm()

      await waitThrough(59_000)
      expect(screen.getByText('Next try in 1 second')).toBeTruthy()
      expect(reads).toEqual({ account: 1, session: 1, key: 0 })

      open = true
      await waitThrough(1_000)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(reads).toEqual({ account: 2, session: 2, key: 1 })
    })

    test('"Try again" asks at once, and only once while the answer is out', async () => {
      useSteppedTime()
      let answer: ((response: Response) => void) | null = null
      let waited = false
      const reads = { session: 0 }
      mockFetch((url) => {
        if (url.endsWith('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (!url.endsWith(API_SESSION)) return dashboardFallback(url)
        reads.session += 1
        if (!waited) return busy(60)
        return new Promise<Response>((resolve) => { answer = resolve })
      })

      render(<AuthGate />)
      const again = await screen.findByRole<HTMLButtonElement>('button', { name: 'Try again' })
      waited = true
      fireEvent.click(again)
      await waitThrough(1)
      expect(reads.session).toBe(2)
      expect(screen.getByText('Trying again…')).toBeTruthy()
      expect(again.disabled).toBe(true)

      // A short pause does not hide what the page already said.
      await act(async () => { answer?.(busy(1)) })
      expect(screen.getByText('Next try in 1 second')).toBeTruthy()
      expect(again.disabled).toBe(false)
      expectNoForm()
    })

    test('a short interruption passes without a word, a longer one is named, and the pauses grow', async () => {
      useExactTime()
      let down = true
      // It takes a moment until a request fails, and every pause begins after that.
      const FAILS_AFTER_MS = 100
      const failing = () => new Promise<Response>((_, fail) => { setTimeout(() => fail(new TypeError('Failed to fetch')), FAILS_AFTER_MS) })
      const reads = serve(() => down ? failing() : null)

      render(<AuthGate />)
      await waitThrough(FAILS_AFTER_MS)
      let tries = 1
      const waitForPause = async (seconds: number) => {
        await waitThrough(seconds * 1_000 - 1)
        expect(reads.session).toBe(tries)
        await waitThrough(1)
        tries += 1
        expect(reads.session).toBe(tries)
        expectNoForm()
        await waitThrough(FAILS_AFTER_MS)
      }
      for (const seconds of [1, 2]) {
        expect(screen.getByText('Connecting to Canonry…')).toBeTruthy()
        await waitForPause(seconds)
      }
      expect(screen.getByRole('heading', { level: 1, name: 'Canonry is not answering' })).toBeTruthy()
      expect(screen.getByText('The server may be restarting, or the connection may be down. This page opens by itself.')).toBeTruthy()
      for (const seconds of [4, 8, 16, 30, 30]) {
        expect(screen.getByText(`Next try in ${seconds} seconds`)).toBeTruthy()
        await waitForPause(seconds)
      }

      down = false
      await waitThrough(30_000)
      expect(await openedDashboard()).toBeTruthy()
      // An answer ends it: nothing goes on counting behind the open page.
      const settled = { ...reads }
      await waitThrough(45_000)
      expect(reads).toEqual(settled)
    })

    test.each([1, 2, 3])('a server that asks for a pause of %i s again and again is named after about three seconds', async (seconds) => {
      useSteppedTime()
      serve(() => busy(seconds))
      render(<AuthGate />)
      await waitThrough(0)
      expect(screen.getByText('Connecting to Canonry…')).toBeTruthy()
      for (let passed = 0; passed < 3; passed += seconds) await waitThrough(seconds * 1_000)
      expect(screen.getByRole('heading', { level: 1, name: 'Canonry is busy' })).toBeTruthy()
    })

    // A proxy or a network sign-in answers 200 with a page of its own.
    test.each([
      ['the server', ['account', 'session', 'key']],
      ['the access check', ['key']],
    ])('a page that answers in place of %s is named, and never opens a form', async (_place, taken) => {
      useSteppedTime()
      let inTheWay = true
      serve(read => inTheWay && taken.includes(read) ? new Response('<!doctype html><title>Sign in to the network</title>', { headers: { 'content-type': 'text/html' } }) : null)
      render(<AuthGate />)
      await waitThrough(0)
      await waitThrough(1_000)
      await waitThrough(2_000)
      expect(screen.getByRole('heading', { level: 1, name: 'Canonry is not answering' })).toBeTruthy()
      expect(screen.getByText('Another page answered in its place, such as a network sign-in or a proxy with a wrong path. This page opens by itself once Canonry answers.')).toBeTruthy()
      expectNoForm()

      inTheWay = false
      await waitThrough(4_000)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
    })

    test('a server that asks for no pause, or for an hour, is asked again after a second or a minute', async () => {
      useExactTime()
      let seconds = 0
      const reads = serve(() => busy(seconds))
      render(<AuthGate />)
      await waitThrough(0)
      await waitThrough(999)
      expect(reads.session).toBe(1)
      seconds = 3_600
      await waitThrough(1)
      expect(reads.session).toBe(2)
      expect(screen.getByText('Next try in 60 seconds')).toBeTruthy()
    })

    test('while the access check goes unanswered, the dashboard stays locked and then opens', async () => {
      useSteppedTime()
      let open = false
      const reads = serve(read => read === 'key' && !open ? busy(20) : null)

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { level: 1, name: 'Canonry is busy' })).toBeTruthy()
      expect(screen.queryByText('Could not verify API key access')).toBeNull()
      expectNoForm()

      open = true
      await waitThrough(20_000)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(reads.key).toBe(2)
    })

    /** An install with a shared password, whose access check `check` answers after the sign-in. */
    async function signIn(check: () => Response | null) {
      const calls = { signIn: 0, key: 0 }
      mockFetch((url, init) => {
        if (url.endsWith('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        if (url.endsWith(API_SESSION) && init?.method === 'POST') {
          calls.signIn += 1
          return jsonResponse({ authenticated: true })
        }
        if (url.endsWith(API_SESSION)) return jsonResponse({ authenticated: calls.signIn > 0, setupRequired: false })
        if (!url.includes('/keys/self')) return dashboardFallback(url)
        calls.key += 1
        return check() ?? dashboardFallback(url)
      })
      render(<AuthGate />)
      fireEvent.change(await screen.findByLabelText('Password'), { target: { value: 'the-right-password' } })
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open dashboard' })) })
      return calls
    }

    test('after the right password, a busy server is asked again and nobody types it twice', async () => {
      useSteppedTime()
      let open = false
      const calls = await signIn(() => open ? null : busy(10))
      expect(screen.getByRole('heading', { level: 1, name: 'Canonry is busy' })).toBeTruthy()
      expectNoForm()

      open = true
      await waitThrough(10_000)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(calls).toEqual({ signIn: 1, key: 2 })
    })

    // What was typed stays, so one more press is enough.
    test.each([
      { form: 'account', account: true, setupRequired: false, fields: { Name: 'owner', Password: 'a-long-password' }, submit: 'Sign in' },
      { form: 'shared password', account: false, setupRequired: false, fields: { Password: 'a-long-password' }, submit: 'Open dashboard' },
      { form: 'first password', account: false, setupRequired: true, fields: { Password: 'a-long-password', 'Confirm password': 'a-long-password' }, submit: 'Create password and continue' },
    ])('the $form form blames nothing that was typed when no answer comes', async ({ account, setupRequired, fields, submit }) => {
      const restarting = () => new Response('<html><title>502 Bad Gateway</title></html>', { status: 502, statusText: 'Bad Gateway', headers: { 'content-type': 'text/html' } })
      let answer: () => Response = unreachable
      mockFetch((url, init) => {
        if (init?.method === 'POST') return answer()
        if (url.endsWith('/auth/session')) return jsonResponse({ authRequired: account, user: null })
        return url.endsWith(API_SESSION) ? jsonResponse({ authenticated: false, setupRequired }) : dashboardFallback(url)
      })
      render(<AuthGate />)
      const press = await screen.findByRole('button', { name: submit })
      for (const [label, value] of Object.entries(fields)) fireEvent.change(screen.getByLabelText(label), { target: { value } })
      const said = async () => {
        await act(async () => { fireEvent.click(press) })
        return screen.getByRole('alert').textContent
      }
      expect(await said()).toBe('Canonry did not answer. Check your connection, or try again in a moment.')
      answer = restarting
      expect(await said()).toBe('Canonry did not answer. Check your connection, or try again in a moment.')
      for (const [label, value] of Object.entries(fields)) expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe(value)

      // The server's own words stay as they are, also when it asks for a pause.
      answer = () => jsonResponse({ error: { code: 'QUOTA_EXCEEDED', message: 'Too many tries. Wait a minute.' } }, 429)
      expect(await said()).toBe('Too many tries. Wait a minute.')
    })

    test('after the right password, a refused access check is named in the form', async () => {
      await signIn(() => jsonResponse({ error: { code: 'FORBIDDEN', message: 'This key may not open the dashboard.' } }, 403))
      expect(screen.getByRole('alert').textContent).toBe('This key may not open the dashboard.')
      expect(screen.getByLabelText('Password')).toBeTruthy()
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
    })

    // The server spends the token only together with the session it answers with.
    test.each([
      { read: 'the link', busyAt: '/session/setup-token', mints: 2, checks: 1 },
      { read: 'the access check', busyAt: '/keys/self', mints: 1, checks: 2 },
    ])('a setup link waits while $read gets no answer, and then signs in', async ({ busyAt, mints, checks }) => {
      useSteppedTime()
      const token = '0123456789abcdef'.repeat(4)
      window.history.pushState({}, '', `/?token=${token}`)
      onTestFinished(() => { window.history.pushState({}, '', '/') })
      let open = false
      let signedIn = false
      const calls = { mints: 0, checks: 0 }
      mockFetch((url, init) => {
        if (url.endsWith('/auth/session')) return jsonResponse({ authRequired: false, user: null })
        const mint = url.endsWith('/session/setup-token')
        if (mint) calls.mints += 1
        if (url.includes('/keys/self')) calls.checks += 1
        if (!open && url.includes(busyAt)) return busy(10)
        if (mint) {
          expect(JSON.parse(String(init?.body))).toEqual({ token })
          signedIn = true
          return jsonResponse({ authenticated: true })
        }
        if (url.endsWith(API_SESSION)) return jsonResponse({ authenticated: signedIn, setupRequired: true })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { level: 1, name: 'Canonry is busy' })).toBeTruthy()
      expectNoForm()

      open = true
      await waitThrough(10_000)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(calls).toEqual({ mints, checks })
      expect(window.location.search).toBe('')
    })

    // With accounts in use, the older read answers "signed out" to everyone.
    test('no password form stands in for the account one while the account read goes unanswered', async () => {
      useSteppedTime()
      let open = false
      mockFetch((url) => {
        if (url.endsWith('/auth/session')) return open ? jsonResponse({ authRequired: true, user: null }) : busy(10)
        if (url.endsWith(API_SESSION)) return jsonResponse({ authenticated: false, setupRequired: false })
        return dashboardFallback(url)
      })

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { level: 1, name: 'Canonry is busy' })).toBeTruthy()
      expectNoForm()

      open = true
      await waitThrough(10_000)
      expect(await screen.findByLabelText('Name')).toBeTruthy()
    })

    test('an older answer that needs no account settles it without the account read', async () => {
      const reads = serve(read => read === 'account' ? unreachable() : null)
      render(<AuthGate />)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(reads.session).toBe(1)
    })

    test('a refusal is an answer: the sign-in form shows it', async () => {
      mockFetch((url) => url.endsWith(API_SESSION)
        ? jsonResponse({ error: { code: 'FORBIDDEN', message: 'This address may not connect.' } }, 403)
        : dashboardFallback(url))
      render(<AuthGate />)
      expect(await screen.findByRole('heading', { level: 1, name: 'Sign in to Canonry' })).toBeTruthy()
      expect(screen.getByRole('alert').textContent).toBe('This address may not connect.')
    })
  })

  describe('auth expiry callback', () => {
    test('transitions to login immediately when handleAuthExpired fires', async () => {
      mockFetch((url) => {
        const urlStr = String(url)
        if (urlStr.includes(API_SESSION)) return jsonResponse({ authenticated: true })
        return dashboardFallback(urlStr)
      })

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()

      await act(async () => {
        handleAuthExpired()
      })

      expect(await screen.findByText('Sign in to Canonry')).toBeTruthy()
      expect(await screen.findByText(/Your session expired/i)).toBeTruthy()
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
    })

  })

  describe('periodic session re-check', () => {
    test('transitions to login when interval check returns unauthenticated', async () => {
      // Use a mutable object for session so we can change responses mid-test
      const sessionState = { authenticated: true, setupRequired: false }

      mockFetch((url) => {
        const urlStr = String(url)
        if (urlStr.includes(API_SESSION)) return jsonResponse(sessionState)
        return dashboardFallback(urlStr)
      })

      vi.useFakeTimers({ shouldAdvanceTime: true })

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()

      // Change the session state to unauthenticated
      sessionState.authenticated = false

      // Advance time past the re-check interval (60s)
      await act(async () => {
        vi.advanceTimersByTime(65_000)
      })

      expect(await screen.findByText('Sign in to Canonry')).toBeTruthy()

      vi.useRealTimers()
    })

    test('stays on dashboard when interval check fails with a network error', async () => {
      // Transient network errors during the periodic re-check must NOT log
      // the user out — they'll be kicked by the apiFetch 401 interceptor
      // the next time a real request fails. A brief Wi-Fi blip shouldn't
      // strand the user on a login form.
      const sessionState = { authenticated: true, setupRequired: false }
      let shouldThrow = false

      mockFetch((url) => {
        const urlStr = String(url)
        if (urlStr.includes(API_SESSION)) {
          if (shouldThrow) throw new Error('Network error')
          return jsonResponse(sessionState)
        }
        return dashboardFallback(urlStr)
      })

      vi.useFakeTimers({ shouldAdvanceTime: true })

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()

      shouldThrow = true

      await act(async () => {
        vi.advanceTimersByTime(65_000)
      })

      // User is still on the dashboard, not kicked to login
      expect(screen.queryByText('Sign in to Canonry')).toBeNull()
      expect(screen.getAllByText('Overview').length).toBeGreaterThan(0)

      vi.useRealTimers()
    })
  })

  // An embedded dashboard is an agency's client on the agency's own site. Every
  // way its session can be refused shows the reload message there, never
  // Canonry's sign-in, setup or account form. The same input outside an embed
  // still shows that form.
  describe('embedded dashboard', () => {
    const CLIENT = { name: 'client', role: 'viewer' as const }

    type Server = {
      /** `/auth/session`; the hosted Embed proxy answers 403 because it never forwards it. */
      account: { authRequired: boolean; user: typeof CLIENT | null } | 'proxy-403'
      /** `/session`. */
      session: { authenticated: boolean; setupRequired?: boolean }
      /**
       * Every other read. `refused` is the engine's 401 for a revoked or unknown
       * key, which the proxy passes through. A hosted engine needs no dashboard
       * password, so its `/session` still says signed in.
       */
      data?: 'refused'
    }

    type Refusal = {
      event: string
      server: Server
      /** After the dashboard shows: what the server says next, and what asks it. */
      then?: { server?: Partial<Server>; via: '401' | 're-check' }
      /** What the same input shows outside an embed. */
      form: { heading: string; field: 'Password' | 'Name' }
    }

    const REFUSALS: Refusal[] = [
      {
        event: 'the first session read says nobody is signed in',
        server: { account: 'proxy-403', session: { authenticated: false, setupRequired: false } },
        form: { heading: 'Sign in to Canonry', field: 'Password' },
      },
      {
        event: 'the first session read asks for a first password',
        server: { account: 'proxy-403', session: { authenticated: false, setupRequired: true } },
        form: { heading: 'Create a dashboard password', field: 'Password' },
      },
      {
        event: 'accounts are in use and nobody is signed in',
        server: { account: { authRequired: true, user: null }, session: { authenticated: false } },
        form: { heading: 'Sign in to Canonry', field: 'Name' },
      },
      {
        event: 'the engine refuses the key behind the embed',
        server: { account: 'proxy-403', session: { authenticated: true }, data: 'refused' },
        form: { heading: 'Sign in to Canonry', field: 'Password' },
      },
      {
        event: 'a request answers 401',
        server: { account: 'proxy-403', session: { authenticated: true } },
        then: { via: '401' },
        form: { heading: 'Sign in to Canonry', field: 'Password' },
      },
      {
        event: 'the re-check says the session ended',
        server: { account: 'proxy-403', session: { authenticated: true } },
        then: { server: { session: { authenticated: false } }, via: 're-check' },
        form: { heading: 'Sign in to Canonry', field: 'Password' },
      },
      {
        event: 'the re-check says the account was signed out',
        server: { account: { authRequired: true, user: CLIENT }, session: { authenticated: false } },
        then: { server: { account: { authRequired: true, user: null } }, via: 're-check' },
        form: { heading: 'Sign in to Canonry', field: 'Name' },
      },
    ]

    /** A host page's theme: dark, with its own background color. */
    const HOST_THEME = { mode: 'dark', bg: '#0f172a' }
    const ROUND_TRIP_MS = 5

    function openEmbed() {
      window.__CANONRY_CONFIG__ = { embed: { enabled: true, theme: HOST_THEME } }
      onTestFinished(() => { delete window.__CANONRY_CONFIG__ })
    }

    async function expectReloadMessage() {
      const heading = await screen.findByRole('heading', { level: 1, name: EMBED_RELOAD_COPY.heading })
      // In a status box, like the embed's other messages.
      expect(heading.closest('[role="status"]')).not.toBeNull()
      // The page shows the heading and nothing else. No cause: whatever brings
      // a hosted frame here, it is never a link that ran out (the proxy answers
      // those reads with 403).
      expect(document.body.textContent).toBe(EMBED_RELOAD_COPY.heading)
      // Nothing to sign in with, press or follow, and no logo or other image.
      expect(document.body.querySelector(
        'form, input, textarea, select, button, a, [role="button"], [role="link"], img, svg, [role="img"]',
      )).toBeNull()
      expect(screen.queryByTestId('auth-brand')).toBeNull()
      // The host's theme, like the dashboard it replaces: its mode and its colors.
      const shell = heading.closest<HTMLElement>('.app-shell-embed')
      expect(shell?.getAttribute('data-theme')).toBe(HOST_THEME.mode)
      expect(shell?.style.getPropertyValue('--canonry-embed-bg')).toBe(HOST_THEME.bg)
    }

    /** Opens the gate against `server`, ends the session the way `then` says, and returns a count of reads. */
    async function refuse({ server: start, then }: Refusal) {
      const server = { ...start }
      let reads = 0
      const readCount = () => reads
      mockFetch((url) => {
        reads += 1
        if (url.includes('/api/v1/auth/session')) {
          return server.account === 'proxy-403'
            ? jsonResponse({ error: { code: 'FORBIDDEN' } }, 403)
            : jsonResponse(server.account)
        }
        if (url.includes(API_SESSION)) return jsonResponse(server.session)
        if (server.data === 'refused') {
          // After a round trip, as over a network: an answer that lands before
          // the gate has finished opening would test React's scheduling instead.
          const refused = jsonResponse({ error: { code: 'AUTH_INVALID', message: 'Invalid API key' } }, 401)
          return new Promise<Response>((resolve) => { setTimeout(() => resolve(refused), ROUND_TRIP_MS) })
        }
        return dashboardFallback(url)
      })
      // Re-checks run on the minute timer, and a refused key's first reads
      // retry on a timer a second later. Fake time keeps both inside the test:
      // a timer still pending when it ends never fires into the next one.
      if (then?.via === 're-check' || server.data === 'refused') {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        onTestFinished(() => { vi.useRealTimers() })
      }

      render(<AuthGate />)
      if (!then) return readCount

      // The dashboard shows first; then its session ends.
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      Object.assign(server, then.server)
      await act(async () => {
        if (then.via === '401') handleAuthExpired()
        else vi.advanceTimersByTime(65_000)
      })
      return readCount
    }

    test.each(REFUSALS)('in an embed, when $event, it asks for a reload and shows no form', async (refusal) => {
      openEmbed()
      await refuse(refusal)
      await expectReloadMessage()
    })

    test.each(REFUSALS)('outside an embed, when $event, it shows the sign-in form', async (refusal) => {
      await refuse(refusal)

      expect(await screen.findByRole('heading', { level: 1, name: refusal.form.heading })).toBeTruthy()
      expect(screen.getByLabelText(refusal.form.field)).toBeTruthy()
      expect(screen.queryByText(EMBED_RELOAD_COPY.heading)).toBeNull()
    })

    test('in an embed, once the engine refuses the key, the frame stops reading', async () => {
      const refusedKey = REFUSALS.find((refusal) => refusal.server.data === 'refused')
      if (!refusedKey) throw new Error('REFUSALS needs a refused-key row')
      openEmbed()
      const reads = await refuse(refusedKey)
      await expectReloadMessage()

      // Its first reads retry once, a second later. After that it asks
      // nothing more, however long the message stays up.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000)
      })
      const readsAfterRetry = reads()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5 * 60_000)
      })
      expect(reads()).toBe(readsAfterRetry)
    })

    // The proxy answers 502 while the engine restarts.
    test('in an embed, while the engine does not answer, it asks for a reload and opens by itself', async () => {
      openEmbed()
      useSteppedTime()
      let restarting = true
      mockFetch((url) => {
        if (url.includes('/api/v1/auth/session')) return jsonResponse({ error: { code: 'FORBIDDEN' } }, 403)
        if (!url.includes(API_SESSION)) return dashboardFallback(url)
        return restarting
          ? jsonResponse({ error: { code: 'UPSTREAM_UNREACHABLE', message: 'dashboard is unavailable' } }, 502)
          : jsonResponse({ authenticated: true })
      })

      render(<AuthGate />)
      await waitThrough(0)
      // A short interruption asks for nothing.
      expect(screen.queryByText(EMBED_RELOAD_COPY.heading)).toBeNull()
      await waitThrough(1_000)
      await waitThrough(2_000)
      await expectReloadMessage()

      restarting = false
      await waitThrough(4_000)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(screen.queryByText(EMBED_RELOAD_COPY.heading)).toBeNull()
    })

    test('in an embed, an engine that asks for one second again and again gets the message after about three', async () => {
      openEmbed()
      useSteppedTime()
      mockFetch(() => new Response('{}', { status: 503, headers: { 'content-type': 'application/json', 'retry-after': '1' } }))
      render(<AuthGate />)
      await waitThrough(0)
      await waitThrough(1_000)
      await waitThrough(1_000)
      expect(screen.queryByText(EMBED_RELOAD_COPY.heading)).toBeNull()
      await waitThrough(1_000)
      await expectReloadMessage()
    })

    test('in an embed, it does not ask for a reload while the first session read is pending', async () => {
      openEmbed()
      let answer!: (response: Response) => void
      mockFetch((url) => {
        if (url.includes(API_SESSION)) return new Promise<Response>((resolve) => { answer = resolve })
        return jsonResponse({ error: { code: 'FORBIDDEN' } }, 403)
      })

      render(<AuthGate />)
      expect(screen.queryByText(EMBED_RELOAD_COPY.heading)).toBeNull()

      await act(async () => {
        answer(jsonResponse({ authenticated: false }))
      })
      await expectReloadMessage()
    })

    test.each([
      { check: 'session', accounts: false },
      { check: 'account', accounts: true },
    ])('in an embed, when the $check re-check fails to answer, the dashboard stays open', async ({ accounts }) => {
      openEmbed()
      let offline = false
      mockFetch((url) => {
        if (url.includes('/api/v1/auth/session')) {
          if (!accounts) return jsonResponse({ error: { code: 'FORBIDDEN' } }, 403)
          if (offline) throw new TypeError('Failed to fetch')
          return jsonResponse({ authRequired: true, user: CLIENT })
        }
        if (url.includes(API_SESSION)) {
          if (accounts) return jsonResponse({ authenticated: false })
          if (offline) throw new TypeError('Failed to fetch')
          return jsonResponse({ authenticated: true })
        }
        return dashboardFallback(url)
      })
      vi.useFakeTimers({ shouldAdvanceTime: true })
      onTestFinished(() => { vi.useRealTimers() })

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()

      offline = true
      await act(async () => {
        vi.advanceTimersByTime(65_000)
      })

      expect(screen.queryByText(EMBED_RELOAD_COPY.heading)).toBeNull()
      expect(screen.getByRole('heading', { name: 'Overview' })).toBeTruthy()
    })

    test('in an embed, once the message shows, the frame stops reading the session', async () => {
      openEmbed()
      let sessionReads = 0
      mockFetch((url) => {
        if (url.includes('/api/v1/auth/session')) return jsonResponse({ error: { code: 'FORBIDDEN' } }, 403)
        if (url.includes(API_SESSION)) {
          sessionReads += 1
          return jsonResponse({ authenticated: true })
        }
        return dashboardFallback(url)
      })
      vi.useFakeTimers({ shouldAdvanceTime: true })
      onTestFinished(() => { vi.useRealTimers() })

      render(<AuthGate />)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      // While the dashboard is open, the re-check reads the session every minute.
      const readsWhileOpen = sessionReads
      await act(async () => {
        vi.advanceTimersByTime(65_000)
      })
      expect(sessionReads).toBe(readsWhileOpen + 1)

      await act(async () => {
        handleAuthExpired()
      })
      await expectReloadMessage()
      // Nothing in the frame can bring the dashboard back, so it asks nothing more.
      const readsAtMessage = sessionReads
      await act(async () => {
        vi.advanceTimersByTime(3 * 65_000)
      })
      expect(sessionReads).toBe(readsAtMessage)
    })

    // No hosted embed reaches the access error: the engine mints a first-run
    // session only for a direct request on its own machine, and the hosted
    // proxy refuses the mint. These tests drive the gate there anyway, with a
    // first-run link whose `/keys/self` check is refused, so the guard is
    // pinned for every state the gate has.
    function firstRunLinkWithoutAccess() {
      window.history.pushState({}, '', `/setup?token=${'0123456789abcdef'.repeat(4)}`)
      onTestFinished(() => { window.history.pushState({}, '', '/') })
      mockFetch((url, init) => {
        if (url.includes('/api/v1/auth/session')) return jsonResponse({ error: { code: 'FORBIDDEN' } }, 403)
        if (url.endsWith('/session/setup-token') && init?.method === 'POST') return jsonResponse({ authenticated: true })
        if (url.endsWith('/session')) return jsonResponse({ authenticated: false, setupRequired: true })
        if (url.includes('/api/v1/keys/self')) return jsonResponse({ error: { code: 'FORBIDDEN' } }, 403)
        return dashboardFallback(url)
      })
    }

    test('in an embed, when a first-run link cannot check its access, it asks for a reload', async () => {
      openEmbed()
      firstRunLinkWithoutAccess()
      render(<AuthGate />)
      await expectReloadMessage()
    })

    test('outside an embed, when a first-run link cannot check its access, it shows the access error', async () => {
      firstRunLinkWithoutAccess()
      render(<AuthGate />)
      expect(await screen.findByRole('heading', { level: 1, name: 'Could not verify API key access' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
      expect(screen.queryByText(EMBED_RELOAD_COPY.heading)).toBeNull()
    })
  })
})
