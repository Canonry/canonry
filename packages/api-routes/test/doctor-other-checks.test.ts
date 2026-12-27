import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { projects } from '@canonry/canonry-db'
import * as google from '@canonry/canonry-integration-google'
import * as analytics from '@canonry/canonry-integration-google-analytics'
import { AGENT_PROVIDER_IDS } from '@canonry/canonry-contracts'
import { enablePage, GA4_DATA_API } from '../../contracts/test/fixtures/google-refusals.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { GA_AUTH_CHECKS } from '../src/doctor/checks/ga-auth.js'
import { PROVIDERS_CHECKS } from '../src/doctor/checks/providers.js'
import type { DoctorContext, ProjectInfo } from '../src/doctor/types.js'
import type { Ga4CredentialRecord, Ga4CredentialStore } from '../src/ga.js'
import type { GoogleConnectionRecord, GoogleConnectionStore } from '../src/google.js'

const verifyConnectionMock = vi.fn()
const verifyConnectionWithTokenMock = vi.fn()
const refreshAccessTokenMock = vi.fn()

beforeAll(() => {
  vi.spyOn(analytics, 'verifyConnection').mockImplementation((...args) => verifyConnectionMock(...args))
  vi.spyOn(analytics, 'verifyConnectionWithToken').mockImplementation((...args) => verifyConnectionWithTokenMock(...args))
  vi.spyOn(google, 'refreshAccessToken').mockImplementation((...args) => refreshAccessTokenMock(...args))
})
afterAll(() => { vi.restoreAllMocks() })

const project: ProjectInfo = {
  id: 'p1',
  name: 'demo',
  canonicalDomain: 'example.com',
  displayName: 'Demo',
}

/** A database in which project `p2` shares the domain, and with it the connection. */
function dbWithSibling() {
  const db = createTestDatabase()
  onTestFinished(() => { db.$client.close() })
  db.insert(projects).values({
    id: 'p2', name: 'sibling', displayName: 'Sibling', canonicalDomain: project.canonicalDomain, country: 'US', language: 'en',
    createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z',
  }).run()
  return db
}

function gaStore(record?: Ga4CredentialRecord | null): Ga4CredentialStore {
  return {
    getConnection: () => record ?? undefined,
    upsertConnection: (r) => r,
    deleteConnection: () => true,
  }
}

function googleStoreWithGa4(connection?: Partial<GoogleConnectionRecord>): GoogleConnectionStore {
  const conn: GoogleConnectionRecord | undefined = connection
    ? {
        domain: 'example.com',
        connectionType: 'ga4',
        propertyId: '987654321',
        accessToken: 'access',
        refreshToken: 'refresh',
        tokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
        scopes: ['https://www.googleapis.com/auth/analytics.readonly'],
        createdAt: '2026-04-01T00:00:00.000Z',
        updatedAt: '2026-04-01T00:00:00.000Z',
        ...connection,
      }
    : undefined
  return {
    listConnections: () => (conn ? [conn] : []),
    getConnection: () => conn,
    upsertConnection: (record) => record,
    updateConnection: () => conn,
    deleteConnection: () => true,
  }
}

beforeEach(() => {
  verifyConnectionMock.mockReset()
  verifyConnectionWithTokenMock.mockReset()
  refreshAccessTokenMock.mockReset()
})

const gaCheck = GA_AUTH_CHECKS[0]!

describe('ga.auth.connection', () => {
  it('skips when no GA store is configured', async () => {
    const result = await gaCheck.run({ db: {} as DoctorContext['db'], project })
    expect(result.status).toBe('skipped')
    expect(result.code).toBe('ga.auth.store-unavailable')
  })

  it('warns when no connection exists for project', async () => {
    const result = await gaCheck.run({ db: {} as DoctorContext['db'], project, ga4CredentialStore: gaStore() })
    expect(result.status).toBe('warn')
    expect(result.code).toBe('ga.auth.no-connection')
  })

  it('returns ok when verifyConnection succeeds', async () => {
    verifyConnectionMock.mockResolvedValue(true)
    const record: Ga4CredentialRecord = {
      projectName: 'demo',
      propertyId: '123456',
      clientEmail: 'svc@project.iam',
      privateKey: '-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    }
    const result = await gaCheck.run({ db: {} as DoctorContext['db'], project, ga4CredentialStore: gaStore(record) })
    expect(result.status).toBe('ok')
    expect(result.code).toBe('ga.auth.verified')
  })

  it('fails when verifyConnection throws', async () => {
    verifyConnectionMock.mockRejectedValue(new Error('PERMISSION_DENIED'))
    const record: Ga4CredentialRecord = {
      projectName: 'demo',
      propertyId: '123456',
      clientEmail: 'svc@project.iam',
      privateKey: 'key',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    }
    const result = await gaCheck.run({ db: {} as DoctorContext['db'], project, ga4CredentialStore: gaStore(record) })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.verify-failed')
    expect(result.details).toMatchObject({ propertyId: '123456' })
  })

  it('fails as verify-unreachable, not a rejected key, when Google cannot be reached', async () => {
    verifyConnectionMock.mockRejectedValue(new TypeError('fetch failed', {
      cause: Object.assign(new Error('getaddrinfo ENOTFOUND oauth2.googleapis.com'), { code: 'ENOTFOUND', syscall: 'getaddrinfo', hostname: 'oauth2.googleapis.com' }),
    }))
    const record: Ga4CredentialRecord = {
      projectName: 'demo',
      propertyId: '123456',
      clientEmail: 'svc@project.iam',
      privateKey: 'key',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    }
    const result = await gaCheck.run({ db: {} as DoctorContext['db'], project, ga4CredentialStore: gaStore(record) })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.verify-unreachable')
    expect(result.summary).toBe('Could not reach Google to verify the GA4 service account: fetch failed (ENOTFOUND resolving oauth2.googleapis.com)')
    expect(result.details).toMatchObject({ propertyId: '123456', authMethod: 'service-account' })
  })

  it('fails when service account is incomplete', async () => {
    const record: Ga4CredentialRecord = {
      projectName: 'demo',
      propertyId: '123456',
      clientEmail: '',
      privateKey: '',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    }
    const result = await gaCheck.run({ db: {} as DoctorContext['db'], project, ga4CredentialStore: gaStore(record) })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.service-account-incomplete')
  })

  it('returns ok via OAuth when service account is absent', async () => {
    refreshAccessTokenMock.mockResolvedValue({ access_token: 'tok', expires_in: 3600 })
    verifyConnectionWithTokenMock.mockResolvedValue(true)
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      ga4CredentialStore: gaStore(),
      googleConnectionStore: googleStoreWithGa4({}),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(result.status).toBe('ok')
    expect(result.code).toBe('ga.auth.verified')
    expect(result.details).toMatchObject({ propertyId: '987654321', authMethod: 'oauth' })
  })

  it.each([
    {
      cause: 'a sign-in that ended', madeBy: 'p1', status: 400, code: 'invalid_grant',
      summary: 'The Google sign-in ended.',
      remediation: 'Reconnect Google Analytics 4 from the project. From the CLI: `canonry google connect demo --type ga4`. The saved data and property stay.',
    },
    {
      cause: 'a sign-in that ended and another project made', madeBy: 'p2', status: 400, code: 'invalid_grant',
      summary: 'The Google sign-in ended.',
      remediation: 'Reconnect Google Analytics 4 from the project that made the connection, which is another project with this domain. '
        + 'From the CLI: `canonry google connect <project> --type ga4`. The saved data and property stay.',
    },
  ])('reports refresh-failed with the repair for $cause', async ({ madeBy, status, code, summary, remediation }) => {
    const error = `Token refresh failed (${status}): ${code}`
    refreshAccessTokenMock.mockRejectedValue(new google.GoogleAuthError(error, undefined, code))
    expect(await gaCheck.run({
      db: dbWithSibling(),
      project,
      googleConnectionStore: googleStoreWithGa4({ createdByProjectId: madeBy }),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })).toEqual({
      status: 'fail', code: 'ga.auth.refresh-failed', summary, remediation, details: { propertyId: '987654321', authMethod: 'oauth', error },
    })
  })

  it('reports refresh-unreachable when the OAuth token host cannot be reached', async () => {
    refreshAccessTokenMock.mockRejectedValue(new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ECONNREFUSED 0.0.0.0:443'), { code: 'ECONNREFUSED', syscall: 'connect', address: '0.0.0.0', port: 443 }),
    }))
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      googleConnectionStore: googleStoreWithGa4({}),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.refresh-unreachable')
    expect(result.summary).toBe('Could not reach Google to refresh the GA4 token: fetch failed (ECONNREFUSED connecting to oauth2.googleapis.com at 0.0.0.0:443)')
    expect(result.details).toMatchObject({ authMethod: 'oauth' })
  })

  it('reports refresh-unreachable, with no step to reconnect, when Google has an outage', async () => {
    refreshAccessTokenMock.mockRejectedValue(new google.GoogleAuthError('Token refresh failed (503): backend error'))
    expect(await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      googleConnectionStore: googleStoreWithGa4({}),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })).toMatchObject({
      status: 'fail',
      code: 'ga.auth.refresh-unreachable',
      summary: 'Google could not refresh the GA4 token just now: Token refresh failed (503): backend error',
      remediation: 'Try again later. The sign-in was not tested.',
      details: { propertyId: '987654321', authMethod: 'oauth' },
    })
  })

  it('reports verify-unreachable when the GA4 Data API cannot be reached', async () => {
    refreshAccessTokenMock.mockResolvedValue({ access_token: 'tok', expires_in: 3600 })
    verifyConnectionWithTokenMock.mockRejectedValue(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      googleConnectionStore: googleStoreWithGa4({}),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.verify-unreachable')
    expect(result.summary).toBe('Could not reach Google to verify GA4 property access: The operation was aborted due to timeout')
  })

  it('reports verify-failed when OAuth token cannot reach property', async () => {
    refreshAccessTokenMock.mockResolvedValue({ access_token: 'tok', expires_in: 3600 })
    verifyConnectionWithTokenMock.mockRejectedValue(new Error('PERMISSION_DENIED'))
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      googleConnectionStore: googleStoreWithGa4({}),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.verify-failed')
    expect(result.details).toMatchObject({ authMethod: 'oauth' })
  })

  it.each([
    { authMethod: 'service-account', propertyId: '123456' },
    { authMethod: 'oauth', propertyId: '987654321' },
  ])('reports api-disabled, not a rejected account, when the Analytics Data API is off: $authMethod', async ({ authMethod, propertyId }) => {
    const api = { ...GA4_DATA_API, projectNumber: '123456789', enableUrl: enablePage(GA4_DATA_API.service) }
    const off = new analytics.GA4ApiError('The Google Analytics Data API is not enabled.', 403, undefined, api)
    refreshAccessTokenMock.mockResolvedValue({ access_token: 'tok', expires_in: 3600 })
    verifyConnectionMock.mockRejectedValue(off)
    verifyConnectionWithTokenMock.mockRejectedValue(off)
    const key: Ga4CredentialRecord = {
      projectName: 'demo', propertyId: '123456', clientEmail: 'svc@project.iam', privateKey: 'key',
      createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z',
    }
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      ga4CredentialStore: gaStore(authMethod === 'service-account' ? key : null),
      googleConnectionStore: googleStoreWithGa4({}),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(result).toEqual({
      status: 'fail',
      code: 'ga.auth.api-disabled',
      summary: 'The Google Analytics Data API is not enabled for your Google Cloud project (project 123456789).',
      remediation: `Enable it on this page, wait a few minutes, then try again: ${api.enableUrl}`,
      details: { propertyId, authMethod, ...api },
      alert: {
        label: 'Google API is off',
        line: "The Google Analytics Data API is off, so GA4 data didn't refresh.",
        next: `Enable it on this page: ${api.enableUrl}`,
      },
    })
  })

  it('reports no-property-selected for OAuth connection without propertyId', async () => {
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      googleConnectionStore: googleStoreWithGa4({ propertyId: null }),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.no-property-selected')
  })

  it('reports no-refresh-token for OAuth connection missing refreshToken', async () => {
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      googleConnectionStore: googleStoreWithGa4({ refreshToken: null }),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.no-refresh-token')
  })

  it('reports oauth-not-configured when client credentials are missing', async () => {
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      googleConnectionStore: googleStoreWithGa4({}),
      getGoogleAuthConfig: () => ({}),
    })
    expect(result.status).toBe('fail')
    expect(result.code).toBe('ga.auth.oauth-not-configured')

    // A built-in sign-in needs Canonry's service instead, and cannot borrow the saved app.
    const builtIn = (googleSignInService?: string) => gaCheck.run({
      db: {} as DoctorContext['db'], project, googleSignInService,
      googleConnectionStore: googleStoreWithGa4({ googleApp: 'canonry' }),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(await builtIn()).toMatchObject({ status: 'fail', code: 'ga.auth.oauth-not-configured', remediation: expect.stringMatching(/^Remove CANONRY_GOOGLE_SIGN_IN_SERVICE=off/) })
    refreshAccessTokenMock.mockResolvedValue({ access_token: 'tok', expires_in: 3600 })
    verifyConnectionWithTokenMock.mockResolvedValue(true)
    expect(await builtIn('https://sign-in.example')).toMatchObject({ status: 'ok' })
    expect(refreshAccessTokenMock).toHaveBeenCalledWith({ signInService: 'https://sign-in.example' }, 'refresh')
  })

  it('prefers service account over OAuth when both connections exist', async () => {
    verifyConnectionMock.mockResolvedValue(true)
    const record: Ga4CredentialRecord = {
      projectName: 'demo',
      propertyId: '123456',
      clientEmail: 'svc@project.iam',
      privateKey: 'key',
      createdAt: '2026-04-01T00:00:00.000Z',
      updatedAt: '2026-04-01T00:00:00.000Z',
    }
    const result = await gaCheck.run({
      db: {} as DoctorContext['db'],
      project,
      ga4CredentialStore: gaStore(record),
      googleConnectionStore: googleStoreWithGa4({}),
      getGoogleAuthConfig: () => ({ clientId: 'client', clientSecret: 'secret' }),
    })
    expect(result.status).toBe('ok')
    expect(result.details).toMatchObject({ authMethod: 'service-account', propertyId: '123456' })
    expect(refreshAccessTokenMock).not.toHaveBeenCalled()
  })
})

const providersCheck = PROVIDERS_CHECKS[0]!

describe('config.providers', () => {
  it('returns ok when at least one provider is configured', () => {
    const result = providersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      providerSummary: [
        { name: 'gemini', configured: true },
        { name: 'openai', configured: false },
      ],
    })
    expect(result.status).toBe('ok')
    expect(result.code).toBe('providers.configured')
    expect(result.details).toMatchObject({ configured: ['gemini'] })
  })

  it('warns that AI Visibility is optional when no providers are configured', () => {
    const result = providersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      providerSummary: [
        { name: 'gemini', configured: false },
        { name: 'openai', configured: false },
      ],
    })
    expect(result.status).toBe('warn')
    expect(result.code).toBe('providers.none-configured')
    expect(result.summary).toContain('Agent Readiness remains available')
    expect(result.remediation).toContain('canonry bootstrap')
    expect(result.remediation).toContain('canonry settings provider <name> --api-key <key>')
  })

  it('skips when summary is unavailable', () => {
    const result = providersCheck.run({ db: {} as DoctorContext['db'], project: null })
    expect(result.status).toBe('skipped')
  })

  it('never counts a search answer service toward AI Visibility, and names it separately', () => {
    // An answer service runs only where a project picks one of its profiles,
    // so a key for one alone leaves "all configured engines" with nothing to run.
    const onlyService = providersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      providerSummary: [
        { name: 'gemini', configured: false },
        { name: 'exa', configured: true, kind: 'answer-service' },
      ],
    })
    expect(onlyService.status).toBe('warn')
    expect(onlyService.code).toBe('providers.none-configured')
    expect(onlyService.summary).toBe('No answer-engine provider is configured. Agent Readiness remains available; AI Visibility is disabled. Search answer services configured (used only where a project picks one of their profiles): exa.')
    expect(onlyService.details).toEqual({ available: ['gemini'], answerServices: ['exa'] })

    const withEngine = providersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      providerSummary: [
        { name: 'gemini', configured: true },
        { name: 'openai', configured: false },
        { name: 'exa', configured: true, kind: 'answer-service' },
        { name: 'parallel', configured: false, kind: 'answer-service' },
      ],
    })
    expect(withEngine.status).toBe('ok')
    expect(withEngine.summary).toBe('1 of 2 providers configured: gemini. Search answer services configured (used only where a project picks one of their profiles): exa.')
    expect(withEngine.details).toEqual({ configured: ['gemini'], total: 2, answerServices: ['exa'] })
  })
})

const agentProvidersCheck = PROVIDERS_CHECKS.find((c) => c.id === 'config.agent-providers')!

function agentEntry(id: string, configured: boolean, keySource: 'config' | 'env' | null = null) {
  return { id, label: id, defaultModel: 'm', configured, keySource }
}

describe('config.agent-providers', () => {
  it('returns ok and reports the configured agent providers', async () => {
    const result = await agentProvidersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      getAgentProviderSummary: () => [
        agentEntry('claude', true, 'env'),
        agentEntry('zai', true, 'config'),
        agentEntry('gemini', false),
      ],
    })
    expect(result.status).toBe('ok')
    expect(result.code).toBe('agent-providers.configured')
    expect(result.summary).toContain('zai')
    expect(result.details).toMatchObject({ configured: ['claude', 'zai'] })
  })

  it('warns (not fails) when no agent provider has a key', async () => {
    const result = await agentProvidersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      getAgentProviderSummary: () => [agentEntry('claude', false), agentEntry('zai', false)],
    })
    expect(result.status).toBe('warn')
    expect(result.code).toBe('agent-providers.none-configured')
    // The remediation names every agent provider an operator can add a key for.
    for (const id of AGENT_PROVIDER_IDS) expect(result.remediation).toContain(id)
    expect(result.remediation).toMatch(/ANTHROPIC_API_KEY/)
    expect(result.remediation).toMatch(/OPENROUTER_API_KEY/)
  })

  it('warns on an agent.provider pin with no key, even while other providers are configured', async () => {
    const result = await agentProvidersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      getAgentProviderSummary: () => [agentEntry('claude', true, 'config'), agentEntry('zai', false)],
      getAgentPin: () => ({ provider: 'zai', model: 'glm-5.2', configured: false, envVar: 'ZAI_API_KEY', modelError: null }),
    })
    expect(result.status).toBe('warn')
    expect(result.code).toBe('agent-providers.pin-unconfigured')
    expect(result.remediation).toMatch(/ZAI_API_KEY/)
    expect(result.details).toMatchObject({ pin: { provider: 'zai' } })
  })

  it('warns when the pinned agent.model does not resolve', async () => {
    const result = await agentProvidersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      getAgentProviderSummary: () => [agentEntry('claude', true, 'config')],
      // The host may load a live model list first, so the pin can arrive later.
      getAgentPin: async () => ({ provider: 'claude', model: 'not-a-model', configured: true, envVar: 'ANTHROPIC_API_KEY', modelError: 'unknown model' }),
    })
    expect(result.status).toBe('warn')
    expect(result.code).toBe('agent-providers.pin-model-invalid')
    expect(result.summary).toContain('not-a-model')
  })

  it('names a healthy pin on the ok result', async () => {
    const result = await agentProvidersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      getAgentProviderSummary: () => [agentEntry('claude', true, 'config'), agentEntry('zai', true, 'config')],
      getAgentPin: () => ({ provider: 'zai', model: 'glm-5-turbo', configured: true, envVar: 'ZAI_API_KEY', modelError: null }),
    })
    expect(result.status).toBe('ok')
    expect(result.summary).toContain('pinned to zai (glm-5-turbo)')
  })

  it('skips when the agent provider summary is unavailable (e.g. cloud)', async () => {
    const result = await agentProvidersCheck.run({ db: {} as DoctorContext['db'], project: null })
    expect(result.status).toBe('skipped')
    expect(result.code).toBe('agent-providers.summary-unavailable')
  })

  it('tells a caller who is not an install administrator nothing', async () => {
    const result = await agentProvidersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      callerIsInstanceAdministrator: false,
      getAgentProviderSummary: () => [
        agentEntry('claude', false),
        agentEntry('zai', true, 'config'),
      ],
    })
    expect(result.status).toBe('skipped')
    expect(result.code).toBe('agent-providers.restricted')
    // Which providers exist and that one is configured is most of the answer,
    // so a count is as disclosing as a name.
    expect(result.summary).not.toContain('zai')
    expect(result.summary).not.toMatch(/\d+ of \d+/)
    expect(result.details).toBeUndefined()
  })

  it('treats an unwired caller as the operator, so the CLI doctor is unchanged', async () => {
    const result = await agentProvidersCheck.run({
      db: {} as DoctorContext['db'],
      project: null,
      getAgentProviderSummary: () => [agentEntry('zai', true, 'config')],
    })
    expect(result.status).toBe('ok')
    expect(result.summary).toContain('zai')
  })
})
