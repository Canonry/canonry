import { type FormEvent, useEffect, useRef, useState } from 'react'
import { QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { CHATGPT_SIGN_IN_ERROR_MESSAGES } from '@canonry/canonry-contracts'

import {
  ApiError,
  clearDashboardSession,
  fetchAccountSession,
  fetchCurrentApiKey,
  fetchSession,
  hasExplicitBrowserApiKey,
  isEmbed,
  loginWithApiKey,
  loginWithPassword,
  openLocalSession,
  setupDashboardPassword,
  setupWithToken,
  setOnAuthExpired,
  signInWithAccount,
  chatGptStartUrl,
  type ApiAccountSession,
  type ApiSessionState,
} from '../../api.js'
import { AccountProvider, type ApiKeyAccess, type SignedInAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { consumeChatGptReturn, currentReturnPath } from '../../lib/chatgpt-return.js'
import { createQueryClient } from '../../queries/query-client.js'
import { createAppRouter } from '../../router/router.js'
import { attachUiTelemetryRouter } from '../../lib/ui-telemetry-install.js'
import { BrandMarkImage } from '../shared/BrandLockup.js'
import { ChatGptButton } from '../shared/ChatGptPlan.js'
import { Button } from '../ui/button.js'
import { Card, CardContent, CardDescription, CardHeader } from '../ui/card.js'

const SESSION_RECHECK_MS = 60_000

/**
 * A local session lasts twelve hours. One that ends sooner was taken by another
 * Canonry server on this machine: browsers share a cookie across ports. Two
 * dashboards renewing at once would sign each other out without end, so an
 * early loss waits for the person.
 */
const LOCAL_RENEWAL_MIN_AGE_MS = 60 * 60_000

/**
 * The setup card's description. The password signs in from any browser that
 * reaches the server, also when setup ran from another machine with the root
 * key, so the copy ties it to no machine.
 */
export const SETUP_DESCRIPTION = 'Anyone with this password can sign in to this dashboard.'

/** Shown when the server refuses a keyless first-run setup from this address. */
export const SETUP_ROOT_KEY_COPY = {
  label: 'Root API key',
  help: 'To create the password from here, enter the root API key (apiKey in config.yaml). It is used once and not saved.',
  missing: 'Enter the root API key.',
  rejected: 'That is not the root API key for this install.',
  show: 'Show passwords and key',
} as const

/**
 * `account-login` is the named-account sign-in. `setup` and `login` are the
 * older shared-password screens, which apply only to an install that has no
 * accounts at all — and which the server refuses once any account exists.
 */
type AuthState = 'checking' | 'ready' | 'setup' | 'login' | 'account-login' | 'api-key-error' | 'local-signed-out'
type SharedLoginMethod = 'password' | 'api-key'

/** The access an embedded dashboard has: the Embed proxy's read-only project key. */
const EMBED_SESSION_KEY: ApiKeyAccess = { id: 'embed', scopes: ['read', 'embed'], projectId: 'embed', readOnly: true }

export function AuthGate() {
  const explicitBrowserApiKey = useRef(hasExplicitBrowserApiKey()).current
  const [authState, setAuthState] = useState<AuthState>(
    explicitBrowserApiKey ? 'ready' : 'checking',
  )
  const [account, setAccount] = useState<SignedInAccount | null>(null)
  const [apiKey, setApiKey] = useState<ApiKeyAccess | null>(null)
  const [apiKeyPending, setApiKeyPending] = useState(explicitBrowserApiKey)
  const [accountsInUse, setAccountsInUse] = useState(false)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [sharedLoginMethod, setSharedLoginMethod] = useState<SharedLoginMethod>('password')
  // A proxied or network-reachable server refuses a keyless first-run setup.
  // The root key then rides that setup request only; it is never stored.
  const [setupNeedsRootKey, setSetupNeedsRootKey] = useState(false)
  // The one-time token from the setup URL `canonry serve` prints (#1176),
  // read once: it is spent by the first mint attempt, so a second render
  // must not retry it.
  const [setupToken] = useState(() => new URLSearchParams(window.location.search).get('token'))
  const setupTokenAttemptedRef = useRef(false)
  // Whether the last session answer let this browser in without a password.
  const localAccessRef = useRef(false)
  const localOpenedAtRef = useRef(0)
  const [setupRootKey, setSetupRootKey] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [sessionExpired, setSessionExpired] = useState(false)
  // Sign in with ChatGPT, when the install offers it: the main action, with the
  // name-and-password form behind a disclosure for administrators.
  const [chatgptSignIn, setChatgptSignIn] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  // Why a ChatGPT sign-in came back without signing anyone in, read once.
  const [chatgptError] = useState(() => consumeChatGptReturn().error)

  // Lazy-initialize router + query client only when needed for rendering.
  //
  // Both are rebuilt whenever the person changes. The cache holds whatever the
  // PREVIOUS account was allowed to read — an administrator's provider settings,
  // for instance — and a cache that outlives a sign-out hands that straight to
  // whoever signs in next on the same tab. Keying it to the principal makes the
  // cache's lifetime the session's lifetime.
  const routerRef = useRef<ReturnType<typeof createAppRouter> | null>(null)
  const queryClientRef = useRef<ReturnType<typeof createQueryClient> | null>(null)
  const cachedForPrincipalRef = useRef<string | null>(null)
  const getRouter = () => {
    // An injected browser key is ONE principal for the life of the page: it
    // cannot change without a reload. Keying it by id meant the key moved from
    // `api-key:pending` to `api-key:<id>` when `/keys/self` resolved, clearing
    // the cache and rebuilding the router a moment after first paint, which
    // discards in-flight queries and every piece of local component state.
    const principalKey = account
      ? `${account.name}:${account.role}`
      : explicitBrowserApiKey
        ? 'api-key:explicit'
        : apiKey
          ? `api-key:${apiKey.id}`
          : 'no-accounts'
    if (!routerRef.current || cachedForPrincipalRef.current !== principalKey) {
      queryClientRef.current?.clear()
      const qc = createQueryClient()
      queryClientRef.current = qc
      routerRef.current = createAppRouter(qc)
      cachedForPrincipalRef.current = principalKey
    }
    return { queryClient: queryClientRef.current!, router: routerRef.current! }
  }

  const activeRouter = authState === 'ready' ? getRouter().router : null
  useEffect(() => {
    if (activeRouter) return attachUiTelemetryRouter(activeRouter)
  }, [activeRouter])

  const applyAccountSession = (session: ApiAccountSession): boolean => {
    if (!session.authRequired) return false
    setAccountsInUse(true)
    setChatgptSignIn(session.signInMethods?.chatgpt === true)
    setAccount(session.user)
    setApiKey(null)
    setApiKeyPending(false)
    setAuthState(session.user ? 'ready' : 'account-login')
    return true
  }

  // The token leaves the browser history as soon as the page reads it
  // (#1176) — including when this browser already has a session and no
  // mint runs at all. The token itself lives in state, so stripping the
  // URL loses nothing the mint needs.
  useEffect(() => {
    if (!setupToken) return
    const url = new URL(window.location.href)
    url.searchParams.delete('token')
    window.history.replaceState(null, '', url)
  }, [])

  // Initial session check.
  //
  // Both questions go out together rather than one after the other: asking the
  // account-aware one first and only then the older one would put a second
  // round trip in front of every page load, on an install where the answer to
  // the first is almost always "no accounts". The account answer WINS when it
  // says accounts are in use; otherwise the older shared-password answer
  // decides, exactly as it always did.
  useEffect(() => {
    let cancelled = false
    // What a FAILED hydration means depends on who asked, so the caller says.
    // `apiKeyPending` is deliberately NOT cleared on failure: with no key and no
    // account the provider falls through to NO_ACCOUNTS, which grants FULL
    // access, so clearing it would turn a fail-closed state into a fail-open
    // one. It stays pending and the new state makes that visible and retryable.
    const hydrateApiKey = async (onFailure: AuthState, clearInvalidSession = false) => {
      try {
        const key = await fetchCurrentApiKey()
        if (cancelled) return
        setApiKey(key)
        setApiKeyPending(false)
        setAuthState('ready')
      } catch (err) {
        if (cancelled) return

        // `/session` knows that the cookie is still present, but `/keys/self`
        // is authoritative about whether its bound key still exists and is
        // usable. End a stale shared session before returning to sign-in so a
        // reload cannot rediscover the same invalid cookie forever.
        if (clearInvalidSession && err instanceof ApiError && err.statusCode === 401) {
          return clearDashboardSession()
            .then(() => {
              if (cancelled) return
              setError(null)
              setApiKey(null)
              setApiKeyPending(false)
              setSessionExpired(true)
              setAuthState('login')
            })
            .catch((clearError: unknown) => {
              if (cancelled) return
              setError(clearError instanceof Error ? clearError.message : 'Could not clear the invalid session')
              setAuthState(onFailure)
            })
        }

        setError(err instanceof Error ? err.message : 'Could not verify API key access')
        setAuthState(onFailure)
      }
    }

    if (explicitBrowserApiKey) {
      void hydrateApiKey('api-key-error')
      return () => { cancelled = true }
    }

    void Promise.allSettled([fetchAccountSession(), fetchSession()])
      .then(([accountResult, legacyResult]) => {
        if (cancelled) return

        if (accountResult.status === 'fulfilled' && applyAccountSession(accountResult.value)) {
          return
        }

        if (legacyResult.status === 'rejected') {
          const err: unknown = legacyResult.reason
          setError(err instanceof Error ? err.message : 'Failed to reach the Canonry API')
          setAuthState('login')
          return
        }

        const session = legacyResult.value
        localAccessRef.current = session.localAccess === true
        if (session.authenticated && isEmbed()) {
          // An embedded dashboard reaches the engine only through the Embed proxy,
          // which injects a project-scoped read-only key the browser never sees
          // and does not forward `/keys`. Asking `/keys/self` would always fail
          // here, so the session is that read-only key: never full access.
          setApiKey(EMBED_SESSION_KEY)
          setApiKeyPending(false)
          setAuthState('ready')
          return
        }
        if (session.authenticated) {
          // A shared-password session may have been created with an API key,
          // including a read-only or project-scoped one. Keep the dashboard
          // locked until the exact key metadata resolves: falling through with
          // no key and no account grants the install's full-access default.
          setApiKeyPending(true)
          void hydrateApiKey('api-key-error', true)
        } else if (session.localAccess && !setupToken) {
          void openLocally()
        } else if (session.setupRequired && setupToken && !setupTokenAttemptedRef.current) {
          // A setup link with a one-time token signs in without the password
          // form (#1176). The gate stays on "Connecting…" until the mint
          // answers, then shows the dashboard or the form.
          setupTokenAttemptedRef.current = true
          void trySetupToken(setupToken)
        } else {
          setApiKey(null)
          setApiKeyPending(false)
          setAuthState(session.setupRequired ? 'setup' : 'login')
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  // Periodic session re-check + auth expiry callback while authenticated.
  // Skipped in explicit-API-key mode — those users have no login form to fall
  // back to, so kicking them out of the dashboard would strand them.
  useEffect(() => {
    if (authState !== 'ready') return
    if (explicitBrowserApiKey) return

    // Periodic re-check. Only kick on a confirmed signed-out response —
    // transient network errors should not silently log the user out. A real
    // session loss will surface through the apiFetch 401 interceptor below the
    // next time any request fires.
    const interval = setInterval(() => {
      if (accountsInUse) {
        fetchAccountSession()
          .then((session) => {
            if (session.authRequired && !session.user) {
              setSessionExpired(true)
              setAccount(null)
              setApiKey(null)
              setAuthState('account-login')
            }
          })
          .catch(() => {
            // Leave the user where they are; the next real request will catch it.
          })
        return
      }
      fetchSession()
        .then((session) => {
          localAccessRef.current = session.localAccess === true
          if (!session.authenticated && session.localAccess) {
            renewLocally()
          } else if (!session.authenticated) {
            setSessionExpired(true)
            setApiKey(null)
            setAuthState(session.setupRequired ? 'setup' : 'login')
          }
        })
        .catch(() => {
          // Network error or transient failure — leave the user on the
          // dashboard; the next real API call will catch a 401/403.
        })
    }, SESSION_RECHECK_MS)

    const showSignIn = () => {
      setSessionExpired(true)
      setAccount(null)
      setApiKey(null)
      setApiKeyPending(false)
      setAuthState(accountsInUse ? 'account-login' : 'login')
    }
    // Immediate auth expiry handler (triggered by apiFetch on 401/403)
    setOnAuthExpired(() => {
      if (!localAccessRef.current) {
        showSignIn()
        return
      }
      // Ask again first: a password or named accounts may have been set since.
      setAuthState('checking')
      Promise.all([fetchAccountSession(), fetchSession()])
        .then(([accounts, session]) => {
          if (applyAccountSession(accounts)) return
          localAccessRef.current = session.localAccess === true
          if (!session.localAccess) showSignIn()
          // A session the server still calls valid is not renewed, so a refused key cannot loop.
          else if (session.authenticated) setAuthState('local-signed-out')
          else renewLocally()
        })
        // There is no password to ask for, so offer another try.
        .catch(() => { setAuthState('local-signed-out') })
    })

    return () => {
      clearInterval(interval)
      setOnAuthExpired(null)
    }
  }, [authState, accountsInUse, explicitBrowserApiKey])

  // Sign in without the password form, then verify access as every other
  // sign-in does. When the server refuses, the form is still the way in.
  const signInWithoutPassword = async (mint: () => Promise<ApiSessionState>, onRefused: (err: unknown) => void) => {
    setAuthState('checking')
    setApiKey(null)
    try {
      const session = await mint()
      if (!session.authenticated) throw new Error('Setup failed')
    } catch (err) {
      setApiKeyPending(false)
      onRefused(err)
      return
    }
    setSessionExpired(false)
    setApiKeyPending(true)
    try {
      setApiKey(await fetchCurrentApiKey())
      setApiKeyPending(false)
      setAuthState('ready')
    } catch (err) {
      // Stay fail-closed. The existing retry reloads the authenticated
      // session and verifies access.
      setError(err instanceof Error ? err.message : 'Could not verify API key access')
      setAuthState('api-key-error')
    }
  }

  // The dashboard on this computer, while no password is set.
  const openLocally = () => {
    localOpenedAtRef.current = Date.now()
    return signInWithoutPassword(openLocalSession, err => {
      setError(err instanceof Error ? err.message : 'Setup failed')
      setAuthState('setup')
    })
  }

  const renewLocally = () => {
    if (Date.now() - localOpenedAtRef.current < LOCAL_RENEWAL_MIN_AGE_MS) setAuthState('local-signed-out')
    else void openLocally()
  }

  // The first-run setup token from the URL, if one was printed there (#1176).
  const trySetupToken = (token: string) => signInWithoutPassword(() => setupWithToken(token), err => {
    // A used or old link still opens the dashboard where no password is needed.
    if (localAccessRef.current) {
      void openLocally()
      return
    }
    setError(err instanceof ApiError && err.statusCode === 401
      ? 'This setup link has already been used or is no longer valid. Create a dashboard password to continue.'
      : err instanceof Error ? err.message : 'Setup failed')
    setAuthState('setup')
  })

  const handleSetup = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!password.trim() || password.trim().length < 8) {
      setError('Password must be at least 8 characters')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match')
      return
    }
    const rootKey = setupRootKey.trim()
    if (setupNeedsRootKey && !rootKey) {
      setError(SETUP_ROOT_KEY_COPY.missing)
      return
    }

    setSubmitting(true)
    setError(null)
    try {
      const session = await setupDashboardPassword(password.trim(), setupNeedsRootKey ? rootKey : undefined)
      if (!session.authenticated) {
        setError('Setup failed')
        return
      }
      // Password creation is committed. Hide its fields before the separate
      // access read, and never offer the one-time setup mutation as its retry.
      setPassword('')
      setConfirmPassword('')
      setSetupRootKey('')
      setSetupNeedsRootKey(false)
      setShowPassword(false)
      setSessionExpired(false)
      setApiKey(null)
      setApiKeyPending(true)
      setAuthState('checking')
      try {
        const currentApiKey = await fetchCurrentApiKey()
        setApiKey(currentApiKey)
        setApiKeyPending(false)
        setAuthState('ready')
      } catch (err) {
        // Stay fail-closed. The existing retry reloads the authenticated
        // session and verifies access without creating another password.
        setError(err instanceof Error ? err.message : 'Could not verify API key access')
        setAuthState('api-key-error')
      }
    } catch (err) {
      if (err instanceof ApiError && err.statusCode === 401 && err.code === 'AUTH_REQUIRED') {
        // The server will not take a keyless setup from this address. Ask for
        // the root key; a refusal with a key means it is not the root key.
        setError(setupNeedsRootKey ? SETUP_ROOT_KEY_COPY.rejected : null)
        setSetupNeedsRootKey(true)
        return
      }
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Setup failed')
    } finally {
      setSubmitting(false)
    }
  }

  const updatePassword = (value: string) => {
    setPassword(value)
    setError(null)
  }

  const updateSetupRootKey = (value: string) => {
    setSetupRootKey(value)
    setError(null)
  }

  const updateConfirmPassword = (value: string) => {
    setConfirmPassword(value)
    setError(null)
  }

  const handleLogin = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!password.trim()) return

    setSubmitting(true)
    setError(null)
    try {
      const session = sharedLoginMethod === 'api-key'
        ? await loginWithApiKey(password.trim())
        : await loginWithPassword(password.trim())
      if (!session.authenticated) {
        setError(sharedLoginMethod === 'api-key' ? 'Invalid API key' : 'Incorrect password')
        return
      }
      const currentApiKey = await fetchCurrentApiKey()
      setApiKey(currentApiKey)
      setApiKeyPending(false)
      setPassword('')
      setShowPassword(false)
      setSessionExpired(false)
      setAuthState('ready')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Authentication failed')
    } finally {
      setSubmitting(false)
    }
  }

  const changeSharedLoginMethod = (method: SharedLoginMethod) => {
    setSharedLoginMethod(method)
    setPassword('')
    setShowPassword(false)
    setError(null)
  }

  const handleAccountSignIn = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!name.trim() || !password) return

    setSubmitting(true)
    setError(null)
    try {
      const session = await signInWithAccount(name.trim(), password)
      if (!session.user) {
        setError('Incorrect name or password.')
        return
      }
      setPassword('')
      setSessionExpired(false)
      setAccount(session.user)
      setApiKey(null)
      setApiKeyPending(false)
      setAuthState('ready')
    } catch (err) {
      // The server answers the same way for every failure, so whatever it says
      // is what the person is shown.
      setError(err instanceof ApiError ? err.message : 'Incorrect name or password.')
    } finally {
      setSubmitting(false)
    }
  }

  if (authState === 'ready') {
    const { queryClient, router } = getRouter()
    return (
      <AccountProvider account={account} apiKey={apiKey} apiKeyPending={apiKeyPending}>
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </AccountProvider>
    )
  }

  const trimmedPassword = password.trim()
  const setupPasswordIsShort = password.length > 0 && trimmedPassword.length < 8
  const setupConfirmationMismatch = confirmPassword.length > 0 && password !== confirmPassword
  const setupFormIsValid = trimmedPassword.length >= 8 && password === confirmPassword
    && (!setupNeedsRootKey || setupRootKey.trim().length > 0)

  /** The name-and-password form; secondary when ChatGPT is the main way in. */
  const renderAccountForm = (options: { secondary: boolean; formId?: string }) => (
    <form id={options.formId} className="space-y-4" onSubmit={asyncHandler(handleAccountSignIn)}>
      <label className="block space-y-1.5" htmlFor="account-name">
        <span className="text-label-12-strong text-secondary">Name</span>
        <input
          autoFocus
          id="account-name"
          className="w-full rounded-md border border-base bg-bg px-3 py-2 text-label-14 text-heading outline-none transition focus:border-mono-600"
          type="text"
          name="username"
          autoComplete="username"
          value={name}
          onChange={(event) => {
            setName(event.target.value)
            setError(null)
          }}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'account-login-error' : undefined}
        />
      </label>
      <label className="block space-y-1.5" htmlFor="account-password">
        <span className="text-label-12-strong text-secondary">Password</span>
        <input
          id="account-password"
          className="w-full rounded-md border border-base bg-bg px-3 py-2 text-label-14 text-heading outline-none transition focus:border-mono-600"
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => updatePassword(event.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? 'account-login-error' : undefined}
        />
      </label>
      {error ? <p id="account-login-error" role="alert" className="text-copy-14 text-negative-400">{error}</p> : null}
      <Button type="submit" variant={options.secondary ? 'secondary' : 'default'} disabled={submitting || !name.trim() || !password}>
        {submitting ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  )

  return (
    <div className="min-h-screen bg-bg px-4 py-8">
      <div className="mx-auto flex min-h-[calc(100vh-4rem)] max-w-md flex-col items-center justify-center gap-5">
        {/* The first screen a client ever sees, often before they know what
            the product is. Plain markup rather than <BrandLockup>, which is
            built on router <Link>s — this gate renders before the router. */}
        <div data-testid="auth-brand" className="flex items-center gap-2.5">
          <BrandMarkImage className="size-7" />
          <span className="text-label-18-strong text-heading">Canonry</span>
        </div>
        <Card className="surface-card w-full">
          {authState === 'checking' ? (
            <CardContent className="py-8">
              <p className="supporting-copy text-center">Connecting to Canonry…</p>
            </CardContent>
          ) : authState === 'api-key-error' ? (
            <>
              <CardHeader>
                <h1 className="text-heading-24 text-primary">Could not verify API key access</h1>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="supporting-copy">
                  {error ?? 'Canonry could not verify this session’s access, so the dashboard stayed locked.'}
                </p>
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => { window.location.reload() }}
                >
                  Try again
                </Button>
              </CardContent>
            </>
          ) : authState === 'local-signed-out' ? (
            <>
              <CardHeader>
                <h1 className="text-heading-24 text-primary">You were signed out</h1>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="supporting-copy">Another Canonry dashboard may be open in this browser.</p>
                <Button type="button" className="w-full" onClick={() => { void openLocally() }}>Open dashboard</Button>
              </CardContent>
            </>
          ) : authState === 'account-login' ? (
            <>
              <CardHeader>
                <h1 className="text-heading-24 text-primary">Sign in to Canonry</h1>
              </CardHeader>
              {chatgptSignIn ? (
                <CardContent className="space-y-4">
                  {sessionExpired ? (
                    <p className="rounded-md border border-caution bg-caution-soft px-3 py-2 text-copy-14 text-caution">
                      You were signed out. Sign in again.
                    </p>
                  ) : chatgptError ? (
                    <p role="alert" className="rounded-md border border-caution bg-caution-soft px-3 py-2 text-copy-14 text-caution">
                      {CHATGPT_SIGN_IN_ERROR_MESSAGES[chatgptError]}
                    </p>
                  ) : null}
                  <ChatGptButton href={chatGptStartUrl('login', currentReturnPath())} className="w-full" />
                  <button
                    type="button"
                    aria-expanded={passwordOpen}
                    aria-controls="account-password-form"
                    onClick={() => setPasswordOpen(open => !open)}
                    className="flex items-center gap-1 rounded-md text-label-14 text-secondary transition hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
                  >
                    {passwordOpen
                      ? <ChevronDown className="h-4 w-4" aria-hidden="true" />
                      : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                    Sign in with a password
                  </button>
                  {passwordOpen ? renderAccountForm({ secondary: true, formId: 'account-password-form' }) : null}
                </CardContent>
              ) : (
                <CardContent>
                  {sessionExpired ? (
                    <p className="mb-4 rounded-md border border-caution bg-caution-soft px-3 py-2 text-copy-14 text-caution">
                      You were signed out. Sign in again.
                    </p>
                  ) : null}
                  {renderAccountForm({ secondary: false })}
                </CardContent>
              )}
            </>
          ) : authState === 'setup' ? (
            <>
              <CardHeader>
                <h1 className="text-heading-24 text-primary">Create a dashboard password</h1>
                <CardDescription>{SETUP_DESCRIPTION}</CardDescription>
              </CardHeader>
              <CardContent>
                <form className="space-y-4" onSubmit={asyncHandler(handleSetup)}>
                  <div className="space-y-1.5">
                    <label className="block text-label-12-strong text-secondary" htmlFor="dashboard-password-new">
                      Password
                    </label>
                    <input
                      autoFocus
                      id="dashboard-password-new"
                      className="w-full rounded-md border border-base bg-bg px-3 py-2 text-label-14 text-heading outline-none transition focus:border-mono-600"
                      type={showPassword ? 'text' : 'password'}
                      name="new-password"
                      autoComplete="new-password"
                      minLength={8}
                      required
                      value={password}
                      onChange={(event) => updatePassword(event.target.value)}
                      aria-invalid={setupPasswordIsShort}
                      aria-describedby="dashboard-password-new-help"
                    />
                    <span
                      id="dashboard-password-new-help"
                      aria-live="polite"
                      className={setupPasswordIsShort ? 'block text-label-14 text-negative-400' : 'block text-label-14 text-secondary'}
                    >
                      {setupPasswordIsShort ? 'Enter at least 8 characters.' : 'Use at least 8 characters.'}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    <label className="block text-label-12-strong text-secondary" htmlFor="dashboard-password-confirm">
                      Confirm password
                    </label>
                    <input
                      id="dashboard-password-confirm"
                      className="w-full rounded-md border border-base bg-bg px-3 py-2 text-label-14 text-heading outline-none transition focus:border-mono-600"
                      type={showPassword ? 'text' : 'password'}
                      name="confirm-password"
                      autoComplete="new-password"
                      minLength={8}
                      required
                      value={confirmPassword}
                      onChange={(event) => updateConfirmPassword(event.target.value)}
                      aria-invalid={setupConfirmationMismatch}
                      aria-describedby="dashboard-password-confirm-help"
                    />
                    <span
                      id="dashboard-password-confirm-help"
                      aria-live="polite"
                      className={setupConfirmationMismatch ? 'block text-label-14 text-negative-400' : 'block text-label-14 text-secondary'}
                    >
                      {setupConfirmationMismatch ? 'Passwords do not match.' : 'Enter the same password again.'}
                    </span>
                  </div>
                  {setupNeedsRootKey ? (
                    <div className="space-y-1.5">
                      <label className="block text-label-12-strong text-secondary" htmlFor="dashboard-setup-root-key">
                        {SETUP_ROOT_KEY_COPY.label}
                      </label>
                      <input
                        autoFocus
                        id="dashboard-setup-root-key"
                        className="w-full rounded-md border border-base bg-bg px-3 py-2 text-label-14 text-heading outline-none transition focus:border-mono-600"
                        type={showPassword ? 'text' : 'password'}
                        name="apiKey"
                        autoComplete="off"
                        spellCheck={false}
                        required
                        value={setupRootKey}
                        onChange={(event) => updateSetupRootKey(event.target.value)}
                        aria-invalid={error === SETUP_ROOT_KEY_COPY.rejected}
                        aria-describedby="dashboard-setup-root-key-help"
                      />
                      <span id="dashboard-setup-root-key-help" aria-live="polite" className="block text-label-14 text-secondary">
                        {SETUP_ROOT_KEY_COPY.help}
                      </span>
                    </div>
                  ) : null}
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 text-label-14 text-secondary" htmlFor="dashboard-password-show">
                    <input
                      id="dashboard-password-show"
                      type="checkbox"
                      checked={showPassword}
                      onChange={(event) => setShowPassword(event.target.checked)}
                    />
                    {setupNeedsRootKey ? SETUP_ROOT_KEY_COPY.show : 'Show passwords'}
                  </label>
                  {error ? <p id="dashboard-password-setup-error" role="alert" className="text-copy-14 text-negative-400">{error}</p> : null}
                  <Button type="submit" disabled={submitting || !setupFormIsValid}>
                    {submitting ? 'Creating password…' : 'Create password and continue'}
                  </Button>
                </form>
              </CardContent>
            </>
          ) : (
            <>
              <CardHeader>
                <h1 className="text-heading-24 text-primary">Sign in to Canonry</h1>
                <CardDescription>
                  {sharedLoginMethod === 'api-key'
                    ? 'Enter an API key from this Canonry install. This opens the dashboard with that key’s access and does not change the password.'
                    : 'Enter your dashboard password to continue.'}
                </CardDescription>
              </CardHeader>
              <CardContent>
                {sessionExpired ? (
                  <p className="mb-4 rounded-md border border-caution bg-caution-soft px-3 py-2 text-copy-14 text-caution">
                    Your session expired. Sign in again.
                  </p>
                ) : null}
                <form className="space-y-4" onSubmit={asyncHandler(handleLogin)}>
                  <label className="block space-y-1.5" htmlFor="dashboard-password-current">
                    <span className="text-label-12-strong text-secondary">
                      {sharedLoginMethod === 'api-key' ? 'Canonry API key' : 'Password'}
                    </span>
                    <input
                      autoFocus
                      id="dashboard-password-current"
                      className="w-full rounded-md border border-base bg-bg px-3 py-2 text-label-14 text-heading outline-none transition focus:border-mono-600"
                      type={showPassword ? 'text' : 'password'}
                      name={sharedLoginMethod === 'api-key' ? 'apiKey' : 'password'}
                      autoComplete={sharedLoginMethod === 'api-key' ? 'off' : 'current-password'}
                      spellCheck={false}
                      required
                      value={password}
                      onChange={(event) => updatePassword(event.target.value)}
                      aria-invalid={Boolean(error)}
                      aria-describedby={error ? 'dashboard-password-login-error' : undefined}
                    />
                  </label>
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 text-label-14 text-secondary" htmlFor="dashboard-login-password-show">
                    <input
                      id="dashboard-login-password-show"
                      type="checkbox"
                      checked={showPassword}
                      onChange={(event) => setShowPassword(event.target.checked)}
                    />
                    {sharedLoginMethod === 'api-key' ? 'Show API key' : 'Show password'}
                  </label>
                  {error ? <p id="dashboard-password-login-error" role="alert" className="text-copy-14 text-negative-400">{error}</p> : null}
                  <Button type="submit" disabled={submitting || !password.trim()}>
                    {submitting ? 'Signing in…' : 'Open dashboard'}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => changeSharedLoginMethod(sharedLoginMethod === 'api-key' ? 'password' : 'api-key')}
                  >
                    {sharedLoginMethod === 'api-key' ? 'Use dashboard password instead' : 'Forgot password? Use API key'}
                  </Button>
                </form>
              </CardContent>
            </>
          )}
        </Card>
      </div>
    </div>
  )
}
