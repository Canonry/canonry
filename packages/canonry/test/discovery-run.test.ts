import { captureTelemetryEvents } from './helpers/capture-telemetry.js'
import crypto from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { createSchemaFixture } from '../../db/test/fixture.js'
import {
  competitors,
  createClient,
  discoverySessions,
  projects,
  runs,
} from '@canonry/canonry-db'
import { ProviderRegistry } from '../src/provider-registry.js'
import {
  executeDiscoveryRun,
} from '../src/discovery-run.js'
import { nativeDiscoveryFixture } from './discovery-native-fixture.js'

const trackEvent = captureTelemetryEvents()

function setup(): { db: ReturnType<typeof createClient>; projectId: string; sessionId: string; runId: string } {
  const db = createSchemaFixture()

  const projectId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: projectId,
    name: 'acme-iq',
    displayName: 'Acme IQ',
    canonicalDomain: 'acme-iq.example.com',
    country: 'US',
    language: 'en',
    ownedDomains: [],
    createdAt: now,
    updatedAt: now,
  }).run()
  db.insert(competitors).values({
    id: crypto.randomUUID(),
    projectId,
    domain: 'sunplanner.test',
    provenance: 'cli',
    createdAt: now,
  }).run()

  const sessionId = crypto.randomUUID()
  const runId = crypto.randomUUID()
  db.insert(discoverySessions).values({
    id: sessionId,
    projectId,
    status: 'queued',
    icpDescription: 'AEO test',
    competitorMap: [],
    createdAt: now,
  }).run()
  db.insert(runs).values({
    id: runId,
    projectId,
    kind: 'aeo-discover-probe',
    status: 'queued',
    trigger: 'manual',
    createdAt: now,
  }).run()

  return { db, projectId, sessionId, runId }
}

describe('executeDiscoveryRun', () => {
  it('throws when the Gemini provider is missing and no deps override is given', async () => {
    const { db, projectId, sessionId, runId } = setup()

    await executeDiscoveryRun({
      db,
      registry: new ProviderRegistry(), // empty
      runId,
      sessionId,
      projectId,
      icpDescription: 'AEO test',
    })

    const sessionRow = db.select().from(discoverySessions).get()!
    expect(sessionRow.status).toBe('failed')
    expect(sessionRow.error ?? '').toMatch(/Gemini provider/i)

    const runRow = db.select().from(runs).get()!
    expect(runRow.status).toBe('failed')
  })

})

describe('discovery run outcome telemetry', () => {
  const discovered = { operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'discovery', operation: 'run', trigger: 'manual', durationBucket: expect.any(String) }

  it('reports a finished session with the queries it seeded, the probes it saved and the competitor domains it found', async () => {
    const cited = { answerText: 'Acme IQ is a strong option.', citedDomains: ['acme-iq.example.com'] }
    const wasted = { answerText: 'Compare the market.', citedDomains: ['sunplanner.test'] }
    const h = nativeDiscoveryFixture({ providers: { gemini: {
      seed: { answerText: 'a q\nb q\nc q', citedDomains: [] },
      probes: { 'a q': cited, 'b q': wasted, 'c q': { answerText: 'Compare the market.', citedDomains: ['random.com'] } },
      classification: 'sunplanner.test => direct-competitor\nrandom.com => other',
    } } })
    await executeDiscoveryRun(h.runOptions)
    expect(trackEvent.mock.calls).toEqual([
      ['feature.completed', { ...discovered, provider: 'gemini', modelProvider: 'gemini', model: 'gemini-fixture', status: 'succeeded', counts: { queries: 3, snapshots: 3, domains: 2 } }, undefined],
    ])
  })

  it('reports a failed session by the provider failure, and an unconfigured Gemini as not connected', async () => {
    const h = nativeDiscoveryFixture({ providers: { gemini: { seed: new Error('[provider-gemini] 429 RESOURCE_EXHAUSTED for project acme-prod') } } })
    await executeDiscoveryRun(h.runOptions)
    const { db, projectId, sessionId, runId } = setup()
    await executeDiscoveryRun({ db, registry: new ProviderRegistry(), runId, sessionId, projectId, icpDescription: 'AEO test' })

    expect(trackEvent.mock.calls).toEqual([
      ['feature.completed', { ...discovered, status: 'failed', reasonCode: 'RATE_LIMITED', errorName: 'Error' }, { errorCode: 'RATE_LIMITED' }],
      ['feature.completed', { ...discovered, status: 'failed', reasonCode: 'NOT_CONNECTED', errorName: 'Error' }, { errorCode: 'NOT_CONNECTED' }],
    ])
    expect(JSON.stringify(trackEvent.mock.calls)).not.toContain('acme-prod')
  })

  it('reports the primary served model and omits an unusable model id', async () => {
    const served = nativeDiscoveryFixture({ providers: { gemini: {
      model: 'gemini-requested',
      servedModel: 'gemini-fixture-2026-03-01',
      seed: { answerText: 'a q\nb q', citedDomains: [] },
      probes: { 'a q': { answerText: 'Compare.', citedDomains: ['random.com'] }, 'b q': { answerText: 'Compare.', citedDomains: ['random.com'] } },
    } } })
    await executeDiscoveryRun(served.runOptions)
    const invalid = nativeDiscoveryFixture({ providers: { gemini: {
      model: 'https://models.example/gemini',
      seed: { answerText: 'a q', citedDomains: [] },
      probes: { 'a q': { answerText: 'Compare.', citedDomains: ['random.com'] } },
    } } })
    await executeDiscoveryRun(invalid.runOptions)
    const privateAlias = nativeDiscoveryFixture({ providers: { gemini: {
      model: 'gemini-fixture',
      servedModel: 'gemini-fixture-acme-merger-internal',
      seed: { answerText: 'a q', citedDomains: [] },
      probes: { 'a q': { answerText: 'Compare.', citedDomains: ['random.com'] } },
    } } })
    await executeDiscoveryRun(privateAlias.runOptions)

    expect(trackEvent.mock.calls.map(([, props]) => props)).toEqual([
      expect.objectContaining({ feature: 'discovery', operation: 'run', trigger: 'manual', provider: 'gemini', modelProvider: 'gemini', model: 'gemini-fixture-2026-03-01', status: 'succeeded', counts: { queries: 2, snapshots: 2, domains: 1 } }),
      expect.objectContaining({ feature: 'discovery', operation: 'run', trigger: 'manual', provider: 'gemini', modelProvider: 'gemini', status: 'succeeded', counts: { queries: 1, snapshots: 1, domains: 1 } }),
      expect.objectContaining({ feature: 'discovery', operation: 'run', trigger: 'manual', provider: 'gemini', modelProvider: 'gemini', status: 'succeeded', counts: { queries: 1, snapshots: 1, domains: 1 } }),
    ])
    expect(trackEvent.mock.calls[1]![1]).not.toHaveProperty('model')
    expect(trackEvent.mock.calls[2]![1]).not.toHaveProperty('model')
  })
})
