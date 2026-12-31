import { test, expect, onTestFinished, describe, vi, afterEach } from 'vitest'

import React from 'react'
import { render, screen, act, cleanup, fireEvent, waitFor } from '@testing-library/react'

import { handleAuthExpired } from '../src/api.js'
import { AuthGate, SETUP_DESCRIPTION, SETUP_ROOT_KEY_COPY } from '../src/components/auth/AuthGate.js'
import { resetFeatureTour } from '../src/lib/feature-tour.js'
import { mockFetch as installMockFetch, jsonResponse } from './mock-fetch.js'

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const restore = installMockFetch(handler)
  onTestFinished(restore)
}

const API_SESSION = '/api/v1/session'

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
  if (urlStr.includes('/projects/') && urlStr.endsWith('/overview')) return jsonResponse({}, 404)
  if (urlStr.includes('/runs/attention')) return jsonResponse({ since: '2026-01-01T00:00:00.000Z', items: [] })
  if (urlStr.includes('/runs')) return jsonResponse([])
  return jsonResponse({})
}

afterEach(() => {
  cleanup()
})

describe('AuthGate', () => {
  describe('initial auth state', () => {
    test('blocks embedded access to settings without asking for key metadata', async () => {
      window.history.pushState({}, '', '/settings')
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

      expect(await screen.findByRole('heading', { name: 'Could not verify API key access' })).toBeTruthy()
      expect(screen.getByText('Temporary metadata failure')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Create password and continue' })).toBeNull()
      expect(screen.queryByLabelText('Password')).toBeNull()
      expect(screen.queryByLabelText('Confirm password')).toBeNull()
      expect(screen.queryByRole('heading', { name: 'Overview' })).toBeNull()
      expect(setupRequests).toBe(1)
      expect(metadataReads).toBe(1)

      // The existing access-recovery action reloads the page. Remount with the
      // real post-setup session contract: the cookie is valid, setup is closed.
      cleanup()
      metadataUnavailable = false
      render(<AuthGate />)
      expect(await screen.findByRole('heading', { name: 'Overview' })).toBeTruthy()
      expect(setupRequests).toBe(1)
      expect(metadataReads).toBe(2)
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

    test('keeps a restored session locked when its API-key access cannot be verified', async () => {
      mockFetch((url) => {
        const urlStr = String(url)
        if (urlStr.includes(API_SESSION)) return jsonResponse({ authenticated: true })
        if (urlStr.includes('/api/v1/keys/self')) {
          return jsonResponse({
            error: { code: 'INTERNAL_ERROR', message: 'API-key metadata is temporarily unavailable.' },
          }, 503)
        }
        return dashboardFallback(urlStr)
      })

      render(<AuthGate />)

      expect(await screen.findByRole('heading', { name: 'Could not verify API key access' })).toBeTruthy()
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
})
