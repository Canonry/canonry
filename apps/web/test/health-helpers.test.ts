import { onboardingSystemBlockReason } from '../src/lib/onboarding-telemetry.js'
import { describe, it, expect } from 'vitest'
import { buildSystemHealthCards, getLaunchBlockedReason, buildSetupModel, serviceStatusTooltip, systemHealthNeedingAttention } from '../src/lib/health-helpers.js'
import type { HealthSnapshot, SettingsVm, SetupWizardVm } from '../src/view-models.js'

function makeHealth(overrides?: Partial<HealthSnapshot>): HealthSnapshot {
  return {
    apiStatus: { label: 'API', state: 'ok', detail: 'v1.0.0', databaseConfigured: true },
    workerStatus: { label: 'Worker', state: 'ok', detail: 'healthy' },
    ...overrides,
  }
}

function makeSettings(overrides?: Partial<SettingsVm>): SettingsVm {
  return {
    providerStatuses: [{ name: 'gemini', state: 'ready', detail: 'configured' }],
    googleOAuth: { clientId: '', clientSecret: '', configured: false },
    ...overrides,
  } as SettingsVm
}

describe('serviceStatusTooltip', () => {
  it('combines detail and troubleshooting hint for failed checks', () => {
    expect(serviceStatusTooltip({
      label: 'API',
      state: 'error',
      detail: 'API 404: Not Found',
      hint: 'Check basePath configuration.',
    })).toBe('API 404: Not Found\nCheck basePath configuration.')
  })
})

describe('buildSetupModel', () => {
  const baseModel: SetupWizardVm = {
    healthChecks: [
      { id: 'api', label: 'API', detail: '', state: 'attention', guidance: '' },
      { id: 'worker', label: 'Worker', detail: '', state: 'attention', guidance: '' },
      { id: 'providers', label: 'Providers', detail: '', state: 'attention', guidance: '' },
    ],
    projectDraft: { name: 'acme', canonicalDomain: 'acme.com', country: 'US', language: 'en' },
    queryImportState: { mode: 'paste', queryCount: 0, preview: [] },
    competitorDraft: { domains: [], notes: '' },
    launchState: {
      ctaLabel: 'Launch',
      enabled: false,
      blockedReason: undefined,
      summary: '',
    },
  }

  it('gives the wizard and telemetry the same first actionable blocker across every service state', () => {
    const original = structuredClone(baseModel)
    const states = [true, false]
    for (const apiReady of states) for (const databaseConfigured of [...states, undefined]) {
      for (const workerReady of states) for (const providerReady of states) {
        const health = makeHealth()
        health.apiStatus.state = apiReady ? 'ok' : 'error'
        health.apiStatus.databaseConfigured = databaseConfigured
        health.workerStatus.state = workerReady ? 'ok' : 'error'
        const settings = makeSettings()
        if (!providerReady) settings.providerStatuses[0]!.state = 'needs-config'
        const first = [
          { blocked: !apiReady, label: 'API', code: 'api_unavailable' },
          { blocked: databaseConfigured === false, label: 'database', code: 'database_unavailable' },
          { blocked: !workerReady, label: 'worker', code: 'worker_unavailable' },
          { blocked: !providerReady, label: 'provider', code: 'no_provider' },
        ].find(step => step.blocked)
        const input = { apiReady, databaseConfigured, workerReady, providerReady }
        const result = buildSetupModel(baseModel, health, settings)
        expect(onboardingSystemBlockReason(input)).toBe(first?.code)
        expect(result.launchState.enabled).toBe(!first)
        if (first) expect(result.launchState.blockedReason).toContain(first.label)
        else expect(result.launchState.blockedReason).toBeUndefined()
        expect(result.healthChecks.map(check => [check.id, check.state])).toEqual([
          ['api', apiReady ? 'ready' : 'attention'],
          ['worker', workerReady ? 'ready' : 'attention'],
          ['providers', providerReady ? 'ready' : 'attention'],
        ])
      }
    }
    expect(baseModel).toEqual(original)
  })
})

describe('MCP system health', () => {
  it.each([
    ['available', 'Available', 'positive'],
    ['unavailable', 'Unavailable', 'negative'],
    ['not-supported', 'Not enabled', 'neutral'],
    [undefined, 'Unknown', 'neutral'],
  ] as const)('reports %s independently of a healthy API', (status, detail, tone) => {
    const health = makeHealth()
    health.apiStatus.mcp = status ? { status } : undefined
    const cards = buildSystemHealthCards([
      { id: 'api', label: 'API', tone: 'neutral', detail: '', meta: '' },
    ], health, makeSettings())
    expect(cards.map(card => card.id)).toEqual(['api', 'mcp'])
    expect(cards[0]?.detail).toBe('Healthy')
    expect(cards[1]).toMatchObject({ label: 'MCP', detail, tone })
    expect(getLaunchBlockedReason(health, makeSettings())).toBeUndefined()
  })

  it('does not claim MCP is available when the health request failed', () => {
    const health = makeHealth()
    health.apiStatus.state = 'error'
    health.apiStatus.mcp = { status: 'available' }
    expect(buildSystemHealthCards([], health, makeSettings())[0]).toMatchObject({ id: 'mcp', detail: 'Unknown' })
  })
})

describe('systemHealthNeedingAttention', () => {
  const cards = [
    { id: 'api', label: 'API', tone: 'neutral' as const, detail: '', meta: '' },
    { id: 'worker', label: 'Worker', tone: 'neutral' as const, detail: '', meta: '' },
    { id: 'provider', label: 'Gemini', tone: 'positive' as const, detail: 'Configured', meta: '' },
  ]
  const attention = (health: HealthSnapshot, settings: SettingsVm) =>
    systemHealthNeedingAttention(buildSystemHealthCards(cards, health, settings), health)
      .map(({ card, serviceStatus }) => [card.label, card.detail, serviceStatus?.state ?? null])

  it('lists nothing while every service is healthy and a provider is ready', () => {
    expect(attention(makeHealth(), makeSettings())).toEqual([])
  })

  it('lists a service that is not healthy, but never one still being checked', () => {
    const health = makeHealth({
      apiStatus: { label: 'API', state: 'checking', detail: 'Checking service health' },
      workerStatus: { label: 'Worker', state: 'error', detail: 'heartbeat stale' },
    })
    expect(attention(health, makeSettings())).toEqual([['Worker', 'Needs attention', 'error']])
    expect(attention(makeHealth({ workerStatus: { label: 'Worker', state: 'disabled', detail: 'off' } }), makeSettings()))
      .toEqual([['Worker', 'Disabled', 'disabled']])
  })

  it('lists unavailable MCP, but not an MCP status the server does not report', () => {
    const unavailable = makeHealth()
    unavailable.apiStatus.mcp = { status: 'unavailable' }
    expect(attention(unavailable, makeSettings())).toEqual([['MCP', 'Unavailable', null]])
    expect(attention(makeHealth(), makeSettings())).toEqual([])
  })

  // Settings still loading (or refused) list no providers: that is unknown, never "none configured".
  it('lists missing providers only once provider settings have loaded', () => {
    expect(attention(makeHealth(), makeSettings({ providerStatuses: [] }))).toEqual([['Providers', '0 of 0 configured', null]])
    expect(attention(makeHealth(), makeSettings({ providerStatuses: [], providersKnown: false }))).toEqual([])
    expect(buildSystemHealthCards(cards, makeHealth(), makeSettings({ providerStatuses: [], providersKnown: false })).find(card => card.id === 'provider'))
      .toMatchObject({ label: 'Providers', tone: 'neutral', detail: 'Unknown' })
  })
})
