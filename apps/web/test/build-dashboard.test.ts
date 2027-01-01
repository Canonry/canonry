import { test, expect } from 'vitest'

import { buildDashboard, evidenceRowPlace, toRunListItem, type ProjectData } from '../src/build-dashboard.js'
import { buildProjectCommandCenter } from '../src/lib/project-evidence.js'
import type { ApiRun, ApiSettings } from '../src/api.js'
import { connectionFixture } from './provider-settings-fixtures.js'

test('unrecognized stored job kinds retain a readable type and their reported outcome', () => {
  const item = toRunListItem({
    id: 'legacy-run', projectId: 'project', kind: 'data-refresh' as ApiRun['kind'],
    status: 'completed', trigger: 'manual', createdAt: '2026-10-24T12:00:00.000Z',
  }, 'Sample project')

  expect(item.kindLabel).toBe('Unknown job type')
  expect(item.summary).toBe('Unknown job type completed')
  expect(item.status).toBe('completed')
})

// A scheduled SEO refresh that was never admitted has a reason but no SEO
// results; its link must open the run drawer, not an SEO page that 404s.
test('only an admitted SEO refresh opens the SEO workspace', () => {
  const run = (status: ApiRun['status'], startedAt?: string) => toRunListItem({
    id: `seo-${status}`, projectId: 'project', kind: 'seo-sync', status, trigger: 'scheduled',
    createdAt: '2026-11-02T07:00:00.000Z', ...(startedAt ? { startedAt } : {}),
    ...(status === 'failed' && !startedAt ? { error: { message: 'Scheduled SEO refresh for profile "main" did not start: SEO refresh is unavailable under the current policy.' } } : {}),
  }, 'Sample project')

  expect(run('queued').opensSeoWorkspace).toBe(true)
  expect(run('completed', '2026-11-02T07:00:01.000Z').opensSeoWorkspace).toBe(true)
  expect(run('failed', '2026-11-02T07:00:01.000Z').opensSeoWorkspace).toBe(true)
  const skipped = run('failed')
  expect(skipped.opensSeoWorkspace).toBe(false)
  expect(skipped.statusDetail).toContain('did not start: SEO refresh is unavailable under the current policy.')
  expect(toRunListItem({ id: 'sweep', projectId: 'project', kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: '2026-11-02T07:00:00.000Z' }, 'Sample project').opensSeoWorkspace).toBe(false)
})

test('buildProjectCommandCenter evidence summary uses canonical mention vocabulary, not legacy "visible"', () => {
  // AGENTS.md vocabulary rule: new UI labels for the answer-text-presence
  // signal must say "mentioned", not "visible". The visibilityEvidenceSummary
  // helper used to mix the two terms in the same function — "visible in AI
  // answers" for one branch and "was not mentioned in AI answers" for the
  // adjacent branch. The fix unifies on "mentioned".
  const baseRun = {
    id: 'run_1',
    projectId: 'proj_1',
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'manual',
    startedAt: '2026-03-15T00:00:00Z',
    finishedAt: '2026-03-15T00:00:10Z',
    error: null,
    createdAt: '2026-03-15T00:00:00Z',
  } as const

  const data: ProjectData = {
    project: {
      id: 'proj_1',
      name: 'mention-vocab',
      displayName: 'Mention Vocab',
      canonicalDomain: 'example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-03-10T00:00:00Z',
      updatedAt: '2026-03-15T00:00:00Z',
    },
    runs: [baseRun],
    queries: [{ id: 'q_1', query: 'best polyurea roof coating', createdAt: '2026-03-10T00:00:00Z' }],
    competitors: [],
    timeline: [{
      query: 'best polyurea roof coating',
      runs: [{
        runId: 'run_1',
        createdAt: '2026-03-15T00:00:00Z',
        citationState: 'cited',
        transition: 'new',
        answerMentioned: true,
        visibilityState: 'visible',
        visibilityTransition: 'new',
        mentionState: 'mentioned',
        mentionTransition: 'new',
      }],
    }],
    latestRunDetails: [{
      ...baseRun,
      snapshots: [{
        id: 'snap_1',
        runId: 'run_1',
        queryId: 'q_1',
        query: 'best polyurea roof coating',
        provider: 'gemini',
        citationState: 'cited',
        answerMentioned: true,
        visibilityState: 'visible',
        mentionState: 'mentioned',
        answerText: 'The brand is mentioned.',
        citedDomains: ['example.com', 'source-rival.example'],
        competitorOverlap: ['legacy-mixed.example'],
        citedCompetitorDomains: ['source-rival.example'],
        mentionedCompetitorDomains: ['answer-rival.example'],
        groundingSources: [],
        searchQueries: [],
        model: 'gemini-2.5-flash',
        location: null,
        createdAt: '2026-03-15T00:00:00Z',
      }],
    }],
    previousRunDetails: [],
  }

  const cc = buildProjectCommandCenter(data)
  const evidence = cc.visibilityEvidence[0]
  expect(evidence).toBeDefined()
  // Summary text must use the canonical "mentioned" vocabulary, not "visible".
  expect(evidence!.summary).toMatch(/mentioned/i)
  expect(evidence!.summary).not.toMatch(/\bvisible\b/i)
  expect(evidence!.citedCompetitorDomains).toEqual(['source-rival.example'])
  expect(evidence!.mentionedCompetitorDomains).toEqual(['answer-rival.example'])
  // The legacy mixed value survives only in the neutral filter union.
  expect(evidence!.competitorDomains).toEqual([
    'source-rival.example',
    'answer-rival.example',
    'legacy-mixed.example',
  ])
})

test('buildProjectCommandCenter carries the model web searches and captured source URLs into evidence', () => {
  // The search queries the model actually issued (snapshot.searchQueries, parsed
  // from the provider raw response) must reach the evidence view-model so the
  // detail modal can surface "Web searches the model ran". This is a pure
  // data-threading path: provider -> snapshot -> RunDetailDto -> evidence VM.
  const baseRun = {
    id: 'run_1',
    projectId: 'proj_1',
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'manual',
    startedAt: '2026-03-15T00:00:00Z',
    finishedAt: '2026-03-15T00:00:10Z',
    error: null,
    createdAt: '2026-03-15T00:00:00Z',
  } as const

  const data: ProjectData = {
    project: {
      id: 'proj_1',
      name: 'web-queries',
      displayName: 'Web Queries',
      canonicalDomain: 'example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-03-10T00:00:00Z',
      updatedAt: '2026-03-15T00:00:00Z',
    },
    runs: [baseRun],
    queries: [{ id: 'q_1', query: 'best polyurea roof coating', createdAt: '2026-03-10T00:00:00Z' }],
    competitors: [],
    timeline: [{
      query: 'best polyurea roof coating',
      runs: [{
        runId: 'run_1',
        createdAt: '2026-03-15T00:00:00Z',
        citationState: 'cited',
        transition: 'new',
        answerMentioned: true,
        visibilityState: 'visible',
        visibilityTransition: 'new',
        mentionState: 'mentioned',
        mentionTransition: 'new',
      }],
    }],
    latestRunDetails: [{
      ...baseRun,
      snapshots: [{
        id: 'snap_1',
        runId: 'run_1',
        queryId: 'q_1',
        query: 'best polyurea roof coating',
        provider: 'gemini',
        citationState: 'cited',
        answerMentioned: true,
        visibilityState: 'visible',
        mentionState: 'mentioned',
        answerText: 'The brand is mentioned.',
        citedDomains: ['example.com'],
        competitorOverlap: [],
        groundingSources: [],
        searchQueries: ['best polyurea roof coating brands', 'polyurea vs silicone roof coating'],
        citedUrls: ['https://example.com/roof-coatings?material=polyurea'],
        model: 'gemini-2.5-flash',
        location: null,
        createdAt: '2026-03-15T00:00:00Z',
      }],
    }],
    previousRunDetails: [],
  }

  const cc = buildProjectCommandCenter(data)
  const evidence = cc.visibilityEvidence[0]
  expect(evidence).toBeDefined()
  expect(evidence!.searchQueries).toEqual([
    'best polyurea roof coating brands',
    'polyurea vs silicone roof coating',
  ])
  expect(evidence!.evidenceUrls).toEqual(['https://example.com/roof-coatings?material=polyurea'])
})

test('buildProjectCommandCenter defaults searchQueries to empty for not-yet-run queries', () => {
  // A saved query with no run must still produce a well-formed evidence VM with
  // an empty searchQueries array (the modal renders nothing rather than crashing).
  const data: ProjectData = {
    project: {
      id: 'proj_1',
      name: 'pending-q',
      displayName: 'Pending Q',
      canonicalDomain: 'example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-03-10T00:00:00Z',
      updatedAt: '2026-03-15T00:00:00Z',
    },
    runs: [],
    queries: [{ id: 'q_1', query: 'not run yet', createdAt: '2026-03-10T00:00:00Z' }],
    competitors: [],
    timeline: [],
    latestRunDetails: [],
    previousRunDetails: [],
  }

  const cc = buildProjectCommandCenter(data)
  const evidence = cc.visibilityEvidence.find((e) => e.query === 'not run yet')
  expect(evidence).toBeDefined()
  expect(evidence!.searchQueries).toEqual([])
})

function queryClassProjectData(): ProjectData {
  const createdAt = '2026-09-05T00:00:00Z'
  const queryTexts = [
    'Is Acme Dental good?',
    'Smile House reviews',
    'Compare acmedental.com providers',
    'Do Bright Teeth accept insurance?',
    'best dentist near me',
    'Acme Dentalcare alternatives',
  ]
  const run = {
    id: 'run_query_classes',
    projectId: 'project_query_classes',
    kind: 'answer-visibility' as const,
    status: 'completed' as const,
    trigger: 'manual' as const,
    createdAt,
  }
  return {
    project: {
      id: run.projectId,
      name: 'query-classes',
      displayName: 'Acme Dental',
      canonicalDomain: 'acmedental.com',
      ownedDomains: ['brightteeth.co.uk'],
      aliases: ['Smile House'],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      providerModels: {},
      locations: [],
      measurement: { marketingHosts: [], brandTerms: [], leadEventNames: ['generate_lead'] },
      autoExtractBacklinks: false,
      configSource: 'api',
      configRevision: 1,
      createdAt,
      updatedAt: createdAt,
    },
    runs: [run],
    queries: queryTexts.map((query, index) => ({ id: `q_${index}`, query, createdAt })),
    competitors: [],
    timeline: queryTexts.map(query => ({
      query,
      runs: [{ runId: run.id, createdAt, citationState: 'not-cited', transition: 'not-cited' }],
    })),
    latestRunDetails: [{
      ...run,
      snapshots: queryTexts.map((query, index) => ({
        id: `snapshot_${index}`,
        runId: run.id,
        queryId: `q_${index}`,
        query,
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        citationState: 'not-cited',
        answerText: '',
        citedDomains: [],
        competitorOverlap: [],
        createdAt,
      })),
    }],
    previousRunDetails: [],
  }
}

test('project query evidence classifies display names, aliases, and owned domains with shared word matching', () => {
  const evidence = buildProjectCommandCenter(queryClassProjectData()).visibilityEvidence
  expect(evidence.map(row => [row.query, row.queryClass])).toEqual([
    ['Is Acme Dental good?', 'branded'],
    ['Smile House reviews', 'branded'],
    ['Compare acmedental.com providers', 'branded'],
    ['Do Bright Teeth accept insurance?', 'branded'],
    ['best dentist near me', 'non-brand'],
    ['Acme Dentalcare alternatives', 'non-brand'],
  ])
})

test('pending query evidence uses the same classification and reclassifies after approved alias changes', () => {
  const data = queryClassProjectData()
  data.timeline = []
  data.latestRunDetails = []
  data.runs = []
  const first = buildProjectCommandCenter(data).visibilityEvidence
  expect(first.every(row => row.citationState === 'pending')).toBe(true)
  expect(first.map(row => row.queryClass)).toEqual([
    'branded', 'branded', 'branded', 'branded', 'non-brand', 'non-brand',
  ])

  data.project.aliases = []
  expect(buildProjectCommandCenter(data).visibilityEvidence.find(row => row.query === 'Smile House reviews')?.queryClass)
    .toBe('non-brand')
})

test('query evidence leaves classification unavailable when there is no usable project identity', () => {
  const data = queryClassProjectData()
  data.project.displayName = ''
  data.project.canonicalDomain = ''
  data.project.ownedDomains = []
  data.project.aliases = []
  expect(buildProjectCommandCenter(data).visibilityEvidence.every(row => row.queryClass === null)).toBe(true)
  data.timeline = []
  data.latestRunDetails = []
  expect(buildProjectCommandCenter(data).visibilityEvidence.every(row => row.queryClass === null)).toBe(true)
})

test('buildDashboard maps Google settings into the dashboard view model', () => {
  const apiSettings: ApiSettings = {
    providers: [{
      name: 'gemini',
      configured: true,
      model: 'gemini-2.5-flash',
    }],
    google: {
      configured: true,
    },
  }

  const dashboard = buildDashboard([], apiSettings)

  expect(dashboard.settings.google.state).toBe('ready')
  expect(
    dashboard.settings.selfHostNotes.some((note) => note.includes('source of truth for authentication credentials')),
  ).toBeTruthy()
  expect(dashboard.settings.bootstrapNote).toMatch(/Authentication credentials persist to local config/)
})

test('buildDashboard surfaces both the model override and the adapter default model', () => {
  const apiSettings: ApiSettings = {
    providers: [
      { name: 'gemini', configured: true, model: 'gemini-2.5-flash', defaultModel: 'gemini-3-flash-preview' },
      { name: 'openai', configured: true, defaultModel: 'gpt-5.4' },
    ],
    google: { configured: false },
  }

  const statuses = buildDashboard([], apiSettings).settings.providerStatuses

  // Explicit override is preserved verbatim.
  const gemini = statuses.find((p) => p.name === 'gemini')
  expect(gemini?.model).toBe('gemini-2.5-flash')
  expect(gemini?.defaultModel).toBe('gemini-3-flash-preview')

  // No override: model stays undefined, but the adapter default is carried
  // through so the settings card can show the effective model instead of a blank.
  const openai = statuses.find((p) => p.name === 'openai')
  expect(openai?.model).toBeUndefined()
  expect(openai?.defaultModel).toBe('gpt-5.4')
})

test('buildDashboard carries each connection\'s stored last test to the provider statuses an administrator sees', () => {
  const passed = { status: 'connected' as const, ok: true, message: 'openai api key verified', model: 'gpt-5.4', checkedAt: '2026-11-08T10:00:00.000Z', durationMs: 900 }
  const apiSettings: ApiSettings = {
    providers: [
      { name: 'openai', configured: true },
      { name: 'gemini', configured: true },
      { name: 'claude', configured: true },
    ],
    providerConnections: [
      connectionFixture({ name: 'openai', revision: 'openai-r1', lastTest: passed }),
      connectionFixture({ name: 'gemini', displayName: 'Gemini', revision: 'gemini-r1', lastTest: null }),
    ],
    providerCatalog: [],
    google: { configured: false },
    bing: { configured: false },
  }

  const statuses = buildDashboard([], apiSettings).settings.providerStatuses

  expect(statuses.find(provider => provider.name === 'openai')).toMatchObject({ revision: 'openai-r1', lastTest: passed })
  expect(statuses.find(provider => provider.name === 'gemini')).toMatchObject({ revision: 'gemini-r1', lastTest: null })
  // Without connection details (a narrower credential), nothing is claimed either way.
  const claude = statuses.find(provider => provider.name === 'claude')
  expect(claude).not.toHaveProperty('lastTest')
  expect(claude).not.toHaveProperty('revision')
})

test('buildDashboard shows a shared Bing key as saved only when one is', () => {
  const state = (bing: ApiSettings['bing']) => buildDashboard([], { providers: [], google: { configured: false }, bing }).settings.bing.state

  // A project that signed in to Bing saved no shared key.
  expect(state({ configured: true, sharedKey: false })).toBe('needs-config')
  expect(state({ configured: true, sharedKey: true })).toBe('ready')
  // An older server does not tell them apart.
  expect(state({ configured: true })).toBe('ready')
})

test('buildDashboard names the missing local-provider requirement truthfully', () => {
  const apiSettings: ApiSettings = {
    providers: [
      { name: 'local', displayName: 'Local', configured: false },
      { name: 'openai', displayName: 'OpenAI', configured: false },
    ],
    google: { configured: false },
  }

  const statuses = buildDashboard([], apiSettings).settings.providerStatuses

  expect(statuses.find((provider) => provider.name === 'local')?.detail).toBe('Base URL is missing.')
  expect(statuses.find((provider) => provider.name === 'openai')?.detail).toBe('API key is missing.')
})

test('buildDashboard marks Google settings as needing config when OAuth is not configured', () => {
  const apiSettings: ApiSettings = {
    providers: [],
    google: {
      configured: false,
    },
  }

  const dashboard = buildDashboard([], apiSettings)

  expect(dashboard.settings.google.state).toBe('needs-config')
})

test('buildProjectCommandCenter preserves provider continuity while marking mixed-model history', () => {
  // One historical sweep used both a direct connection and a routed model.
  // The unlocated answer has no model, while London used one named "unknown".
  const unlocated = { runId: 'run_1', createdAt: '2026-03-14T00:00:00Z', citationState: 'cited', transition: 'new', location: null }
  const london = { ...unlocated, location: 'London', answerMentioned: true }
  const paris = { ...unlocated, location: 'Paris', answerMentioned: true }
  const recentParis = { ...paris, runId: 'run_2', createdAt: '2026-03-15T00:00:00Z', transition: 'cited', mentionTransition: 'mentioned' as const }
  // Two Advanced executions share a provider and location, with different models.
  const mixed = { ...unlocated, location: 'Madrid' }
  const literalUnknown = '%5B%22openrouter%22%2C%22unknown%22%5D'
  const data: ProjectData = {
    project: {
      id: 'proj_1',
      name: 'citypoint',
      displayName: 'Citypoint',
      canonicalDomain: 'citypoint.example',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['openai'],
      configSource: 'api',
      configRevision: 2,
      createdAt: '2026-03-10T00:00:00Z',
      updatedAt: '2026-03-15T00:00:00Z',
    },
    runs: [
      {
        id: 'run_2',
        projectId: 'proj_1',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        startedAt: '2026-03-15T00:00:00Z',
        finishedAt: '2026-03-15T00:00:10Z',
        error: null,
        createdAt: '2026-03-15T00:00:00Z',
      },
      {
        id: 'run_1',
        projectId: 'proj_1',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        startedAt: '2026-03-14T00:00:00Z',
        finishedAt: '2026-03-14T00:00:10Z',
        error: null,
        createdAt: '2026-03-14T00:00:00Z',
      },
    ],
    queries: [{ id: 'kw_1', query: 'best ai seo agency', createdAt: '2026-03-10T00:00:00Z' }],
    competitors: [],
    timeline: [{
      query: 'best ai seo agency',
      runs: [
        { runId: 'run_1', createdAt: '2026-03-14T00:00:00Z', citationState: 'cited', transition: 'new' },
        { runId: 'run_2', createdAt: '2026-03-15T00:00:00Z', citationState: 'cited', transition: 'cited' },
      ],
      providerRuns: {
        openai: [
          { runId: 'run_1', createdAt: '2026-03-14T00:00:00Z', citationState: 'cited', transition: 'new' },
          { runId: 'run_2', createdAt: '2026-03-15T00:00:00Z', citationState: 'cited', transition: 'cited' },
        ],
        openrouter: [london, paris, unlocated, mixed, recentParis],
        'openrouter:openai/gpt-4.1': [unlocated],
      },
      modelRuns: {
        'openai:gpt-4o': [
          { runId: 'run_1', createdAt: '2026-03-14T00:00:00Z', citationState: 'cited', transition: 'new' },
        ],
        'openai:gpt-4.1': [
          { runId: 'run_2', createdAt: '2026-03-15T00:00:00Z', citationState: 'cited', transition: 'new' },
        ],
        'openrouter:unknown': [unlocated],
        [literalUnknown]: [london],
        'openrouter:other': [paris, mixed, recentParis],
        'openrouter:another': [mixed],
        'openrouter:openai/gpt-4.1:openai/gpt-4.1': [unlocated],
      },
      modelRunIdentities: {
        [literalUnknown]: { provider: 'openrouter', model: 'unknown' },
        'openrouter:openai/gpt-4.1:openai/gpt-4.1': { provider: 'openrouter:openai/gpt-4.1', model: 'openai/gpt-4.1' },
      },
    }],
    latestRunDetails: [{
      id: 'run_2',
      projectId: 'proj_1',
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      startedAt: '2026-03-15T00:00:00Z',
      finishedAt: '2026-03-15T00:00:10Z',
      error: null,
      createdAt: '2026-03-15T00:00:00Z',
      snapshots: [{
        id: 'snap_2',
        runId: 'run_2',
        queryId: 'kw_1',
        query: 'best ai seo agency',
        provider: 'openai',
        model: 'gpt-4.1',
        citationState: 'cited',
        answerText: 'Citypoint is cited here.',
        citedDomains: ['citypoint.example'],
        competitorOverlap: [],
        groundingSources: [],
        searchQueries: [],
        createdAt: '2026-03-15T00:00:00Z',
      }],
    }],
    previousRunDetails: [{
      id: 'run_1',
      projectId: 'proj_1',
      kind: 'answer-visibility',
      status: 'completed',
      trigger: 'manual',
      startedAt: '2026-03-14T00:00:00Z',
      finishedAt: '2026-03-14T00:00:10Z',
      error: null,
      createdAt: '2026-03-14T00:00:00Z',
      snapshots: [{
        id: 'snap_1',
        runId: 'run_1',
        queryId: 'kw_1',
        query: 'best ai seo agency',
        provider: 'openai',
        model: 'gpt-4o',
        citationState: 'cited',
        answerText: 'Citypoint is cited here.',
        citedDomains: ['citypoint.example'],
        competitorOverlap: [],
        groundingSources: [],
        searchQueries: [],
        createdAt: '2026-03-14T00:00:00Z',
      }],
    }],
  }

  const rows = buildProjectCommandCenter(data).visibilityEvidence
  const evidence = rows.find(row => row.provider === 'openai')!
  const routed = rows.find(row => row.provider === 'openrouter')!
  expect(routed.runHistory).toMatchObject([
    { location: 'London', model: 'unknown' },
    { location: 'Paris', model: 'other' },
    { location: null, model: null },
    { location: 'Madrid', model: null },
    { location: 'Paris', model: 'other' },
  ])
  expect(routed.changeLabel).toBe('Cited in the last 2 checks')
  expect(routed.visibilityChangeLabel).toBe('Mentioned in the last 2 checks')
  expect(routed.modelTransitions).toEqual([])
  expect(rows.find(row => row.provider === 'openrouter:openai/gpt-4.1')?.modelsSeen).toEqual(['openai/gpt-4.1'])
  expect(evidence.changeLabel).toBe('Cited in the last 2 checks')
  expect(evidence.historyScope).toBe('provider')
  expect(evidence.modelsSeen).toEqual(['gpt-4o', 'gpt-4.1'])
  expect(
    evidence.runHistory.map(point => point.model),
  ).toEqual(['gpt-4o', 'gpt-4.1'])
  expect(evidence.modelTransitions).toEqual([{
    runId: 'run_2',
    createdAt: '2026-03-15T00:00:00Z',
    fromModel: 'gpt-4o',
    toModel: 'gpt-4.1',
  }])
})

test('buildProjectCommandCenter keeps historical-only provider badges on their own last known state', () => {
  const data: ProjectData = {
    project: {
      id: 'proj_history',
      name: 'history-demo',
      displayName: 'History Demo',
      canonicalDomain: 'history.example',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini', 'openai'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-03-20T00:00:00Z',
      updatedAt: '2026-03-22T00:00:00Z',
    },
    runs: [
      {
        id: 'run_1',
        projectId: 'proj_history',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        startedAt: '2026-03-21T00:00:00Z',
        finishedAt: '2026-03-21T00:00:10Z',
        error: null,
        createdAt: '2026-03-21T00:00:00Z',
      },
      {
        id: 'run_2',
        projectId: 'proj_history',
        kind: 'answer-visibility',
        status: 'partial',
        trigger: 'manual',
        startedAt: '2026-03-22T00:00:00Z',
        finishedAt: '2026-03-22T00:00:10Z',
        error: null,
        createdAt: '2026-03-22T00:00:00Z',
      },
    ],
    queries: [{ id: 'kw_1', query: 'best ai seo agency', createdAt: '2026-03-20T00:00:00Z' }],
    competitors: [],
    timeline: [{
      query: 'best ai seo agency',
      runs: [
        { runId: 'run_1', createdAt: '2026-03-21T00:00:00Z', citationState: 'cited', transition: 'new' },
        { runId: 'run_2', createdAt: '2026-03-22T00:00:00Z', citationState: 'not-cited', transition: 'lost' },
      ],
      providerRuns: {
        gemini: [
          { runId: 'run_1', createdAt: '2026-03-21T00:00:00Z', citationState: 'cited', transition: 'new' },
        ],
        openai: [
          { runId: 'run_1', createdAt: '2026-03-21T00:00:00Z', citationState: 'not-cited', transition: 'new' },
          { runId: 'run_2', createdAt: '2026-03-22T00:00:00Z', citationState: 'not-cited', transition: 'not-cited' },
        ],
      },
      modelRuns: {},
    }],
    latestRunDetails: [{
      id: 'run_2',
      projectId: 'proj_history',
      kind: 'answer-visibility',
      status: 'partial',
      trigger: 'manual',
      startedAt: '2026-03-22T00:00:00Z',
      finishedAt: '2026-03-22T00:00:10Z',
      error: null,
      createdAt: '2026-03-22T00:00:00Z',
      snapshots: [{
        id: 'snap_2',
        runId: 'run_2',
        queryId: 'kw_1',
        query: 'best ai seo agency',
        provider: 'openai',
        model: 'gpt-5.4',
        citationState: 'not-cited',
        answerMentioned: false,
        answerText: 'Local search agencies can help with regional SEO.',
        citedDomains: [],
        competitorOverlap: [],
        groundingSources: [],
        searchQueries: [],
        location: null,
        createdAt: '2026-03-22T00:00:00Z',
      }],
    }],
    previousRunDetails: [],
  }

  const evidence = buildProjectCommandCenter(data).visibilityEvidence
  const geminiEvidence = evidence.find(item => item.provider === 'gemini')
  const openaiEvidence = evidence.find(item => item.provider === 'openai')

  expect(geminiEvidence?.citationState).toBe('cited')
  expect(geminiEvidence?.changeLabel).toBe('First observation')
  expect(geminiEvidence?.runHistory).toHaveLength(1)
  expect(openaiEvidence?.citationState).toBe('not-cited')

  // A partial check omitted one engine and an entire query. Neither previous
  // result may count toward the latest check or offer an empty answer.
  data.queries.push({ id: 'kw_2', query: 'best local seo firm', createdAt: data.queries[0]!.createdAt })
  data.timeline.push({
    query: 'best local seo firm',
    runs: [data.timeline[0]!.runs[0]!],
    providerRuns: { gemini: data.timeline[0]!.providerRuns!.gemini! },
    modelRuns: {},
  })
  const embedded = buildProjectCommandCenter(data, 'latest').visibilityEvidence
  expect(embedded.map(row => [row.queryId, row.provider, row.sourceSnapshotId, row.citationState])).toEqual([
    ['kw_1', 'openai', 'snap_2', 'not-cited'],
    ['kw_2', '', null, 'pending'],
  ])

  // Each pending query says why it has no answer. The latest check (run_2) may
  // have asked any query that existed before it finished and got no answer:
  // kw_2 (answered before), kw_3 (never answered) and kw_4 (added while it ran)
  // all say no answer in the latest check. Only kw_5, added as it finished, has
  // not been checked yet.
  const add = (id: string, query: string, createdAt: string) => data.queries.push({ id, query, createdAt })
  add('kw_3', 'seo audit near me', data.queries[0]!.createdAt)
  add('kw_4', 'seo agency pricing', '2026-03-22T00:00:05Z')
  add('kw_5', 'seo agency reviews', '2026-03-22T00:00:10Z')
  const pending = (rows: typeof embedded) => rows.filter(row => row.citationState === 'pending' && !row.provider)
    .map(row => [row.queryId, row.pendingReason, row.changeLabel, row.summary])
  const noAnswer = (id: string, query: string) => [id, 'not-in-latest-check', 'No answer in the latest check', `No answer for "${query}" in the latest check.`]
  const notChecked = ['kw_5', 'not-asked-yet', 'Awaiting first check', '"seo agency reviews" has been added but not checked yet.']
  expect(pending(buildProjectCommandCenter(data, 'latest').visibilityEvidence)).toEqual([
    noAnswer('kw_2', 'best local seo firm'), noAnswer('kw_3', 'seo audit near me'), noAnswer('kw_4', 'seo agency pricing'), notChecked,
  ])
  expect(pending(buildProjectCommandCenter(data).visibilityEvidence)).toEqual([
    noAnswer('kw_3', 'seo audit near me'), noAnswer('kw_4', 'seo agency pricing'), notChecked,
  ])
  expect(pending(buildProjectCommandCenter({ ...data, latestRunDetails: [] }, 'latest').visibilityEvidence).map(row => row.slice(0, 2))).toEqual(
    ['kw_1', 'kw_2', 'kw_3', 'kw_4', 'kw_5'].map(id => [id, 'no-check-yet']))

  // A newer sweep that has not finished answered kw_5. The embed reads only the
  // latest finished check, so kw_5 still has not been checked there.
  data.timeline.push({
    query: 'seo agency reviews',
    runs: [{ runId: 'run_3', createdAt: '2026-03-23T00:00:00Z', citationState: 'cited', transition: 'new' }],
    providerRuns: {},
    modelRuns: {},
  })
  expect(pending(buildProjectCommandCenter(data, 'latest').visibilityEvidence).at(-1)).toEqual(notChecked)
})

test('buildProjectCommandCenter populates score gauges from the overview DTO when provided', () => {
  const data: ProjectData = {
    project: {
      id: 'proj_overview',
      name: 'overview-demo',
      displayName: 'Overview Demo',
      canonicalDomain: 'overview.example',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-04-01T00:00:00Z',
      updatedAt: '2026-04-01T00:00:00Z',
    },
    runs: [],
    queries: [],
    competitors: [],
    timeline: [],
    latestRunDetails: [],
    previousRunDetails: [],
    overview: {
      project: {
        id: 'proj_overview',
        name: 'overview-demo',
        displayName: 'Overview Demo',
        canonicalDomain: 'overview.example',
        ownedDomains: [],
        country: 'US',
        language: 'en',
        tags: [],
        labels: {},
        locations: [],
        defaultLocation: null,
        autoExtractBacklinks: false,
        configSource: 'api',
        configRevision: 1,
        createdAt: '2026-04-01T00:00:00Z',
        updatedAt: '2026-04-01T00:00:00Z',
      },
      latestRun: { totalRuns: 0, run: null },
      health: null,
      topInsights: [],
      queryCounts: { totalQueries: 4, citedQueries: 3, notCitedQueries: 1, citedRate: 0.75, citationNotMeasuredQueries: 0, mentionedQueries: 3, notMentionedQueries: 1, mentionRate: 0.75 },
      providers: [{ provider: 'gemini', cited: 3, total: 4, citedRate: 0.75 }],
      transitions: { since: null, gained: 0, lost: 0, emerging: 0 },
      scores: {
        visibility: { label: 'Answer Visibility', value: '75.0%', delta: '3 of 4 queries visible', tone: 'positive', description: '', tooltip: '', trend: [], progress: 75 },
        gapQueries: { label: 'Gap Queries', value: '0', delta: '0 of 4 queries', tone: 'positive', description: '', tooltip: '', trend: [] },
        mentionGaps: { label: 'Mention Gaps', value: '1', delta: '1 of 4 queries', tone: 'caution', description: '', tooltip: '', trend: [], progress: 25 },
        indexCoverage: { label: 'Index Coverage', value: 'No data', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
        competitorPressure: { label: 'Competitor Pressure', value: 'None', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
        runStatus: { label: 'Run Status', value: 'None', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
      },
      movementSummary: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      citationMovement: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      mentionMovement: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      movementComparison: {
        hasPreviousRun: false, comparable: false, querySetChanged: false, previousRunAt: null,
        currentQueryCount: 4, previousQueryCount: 0, comparableQueryCount: 0,
        addedQueryCount: 0, removedQueryCount: 0, addedQueries: [], removedQueries: [],
      },
      competitors: [],
      providerScores: [{ provider: 'gemini', model: 'flash', score: 75, cited: 3, total: 4 }],
      attentionItems: [],
      runHistory: [],
      dateRangeLabel: 'All time',
      contextLabel: 'US / EN',
    },
  }

  const vm = buildProjectCommandCenter(data)
  expect(vm.visibilitySummary.value).toBe('75.0%')
  expect(vm.visibilitySummary.tone).toBe('positive')
  expect(vm.queryCounts).toEqual({ cited: 3, total: 4, citationNotMeasured: 0 })
  expect(vm.movementComparison).toMatchObject({ hasPreviousRun: false, comparable: false })
  expect(vm.contextLabel).toBe('US / EN')
  // The per-model citation rates the By engine card lists (restored after the cleanup).
  expect(vm.providerScores).toEqual([{ provider: 'gemini', model: 'flash', score: 75, cited: 3, total: 4 }])
  expect(buildProjectCommandCenter({ ...data, overview: null }).providerScores).toEqual([])
  // The all-queries gap counts, also restored.
  expect(vm.gapQueries).toMatchObject({ value: '0', delta: '0 of 4 queries' })
  expect(vm.mentionGaps).toMatchObject({ value: '1', delta: '1 of 4 queries', progress: 25 })
  expect(buildProjectCommandCenter({ ...data, overview: null })).toMatchObject({
    gapQueries: { value: 'No data' },
    mentionGaps: { value: 'No data' },
  })
})

test('buildProjectCommandCenter surfaces synthesized attention items (e.g. stale_visibility) as project insights', () => {
  const data: ProjectData = {
    project: {
      id: 'proj_attention',
      name: 'attention-demo',
      displayName: 'Attention Demo',
      canonicalDomain: 'attention.example',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-04-01T00:00:00Z',
      updatedAt: '2026-04-01T00:00:00Z',
    },
    runs: [],
    queries: [],
    competitors: [],
    timeline: [],
    latestRunDetails: [],
    previousRunDetails: [],
    overview: {
      project: {
        id: 'proj_attention',
        name: 'attention-demo',
        displayName: 'Attention Demo',
        canonicalDomain: 'attention.example',
        ownedDomains: [],
        country: 'US',
        language: 'en',
        tags: [],
        labels: {},
        locations: [],
        defaultLocation: null,
        autoExtractBacklinks: false,
        configSource: 'api',
        configRevision: 1,
        createdAt: '2026-04-01T00:00:00Z',
        updatedAt: '2026-04-01T00:00:00Z',
      },
      latestRun: { totalRuns: 0, run: null },
      health: null,
      topInsights: [],
      queryCounts: { totalQueries: 0, citedQueries: 0, notCitedQueries: 0, citedRate: 0, citationNotMeasuredQueries: 0, mentionedQueries: 0, notMentionedQueries: 0, mentionRate: 0 },
      providers: [],
      transitions: { since: null, gained: 0, lost: 0, emerging: 0 },
      scores: {
        visibility: { label: 'Answer Visibility', value: 'No data', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
        gapQueries: { label: 'Gap Queries', value: 'No data', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
        indexCoverage: { label: 'Index Coverage', value: 'No data', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
        competitorPressure: { label: 'Competitor Pressure', value: 'None', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
        runStatus: { label: 'Run Status', value: 'None', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
      },
      movementSummary: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      citationMovement: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      mentionMovement: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      movementComparison: {
        hasPreviousRun: false, comparable: false, querySetChanged: false, previousRunAt: null,
        currentQueryCount: 0, previousQueryCount: 0, comparableQueryCount: 0,
        addedQueryCount: 0, removedQueryCount: 0, addedQueries: [], removedQueries: [],
      },
      competitors: [],
      providerScores: [],
      attentionItems: [
        // DB-echo (id starts with insight_) — already in topInsights, must be deduped
        { id: 'insight_abc', tone: 'negative', title: 'Lost citation', detail: 'on query: foo', actionLabel: 'Critical', href: '#insight-abc' },
        // Synthesized — no insight_ prefix, must surface as a project insight
        { id: 'stale_visibility', tone: 'caution', title: 'Stale visibility data', detail: 'Last visibility sweep is older than the latest sync.', actionLabel: 'Stale', href: '#runs' },
      ],
      runHistory: [],
      dateRangeLabel: 'All time',
      contextLabel: 'US / EN',
    },
  }

  const vm = buildProjectCommandCenter(data)
  const ids = vm.insights.map(i => i.id)
  expect(ids).toContain('stale_visibility')
  expect(ids).not.toContain('insight_abc') // DB echoes don't double up
  const stale = vm.insights.find(i => i.id === 'stale_visibility')!
  expect(stale.tone).toBe('caution')
  expect(stale.actionLabel).toBe('Stale')
})

test('buildProjectCommandCenter emits one evidence row per location when a multi-location sweep fans out', () => {
  // Regression test for issue #477. Two same-timestamp runs (one per location)
  // must both surface evidence rows; the latest-run aggregate previously
  // collapsed to one non-deterministic location and dropped the other.
  const sharedCreatedAt = '2026-05-13T17:23:20.060Z'
  const data: ProjectData = {
    project: {
      id: 'proj_multi',
      name: 'bluekettle',
      displayName: 'Blue Kettle',
      canonicalDomain: 'bluekettle.example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-05-10T00:00:00Z',
      updatedAt: '2026-05-13T00:00:00Z',
      locations: [
        { label: 'florida', city: 'Orlando', region: 'Florida', country: 'US' },
        { label: 'michigan', city: 'Detroit', region: 'Michigan', country: 'US' },
      ],
    },
    runs: [
      { id: 'run_fl', projectId: 'proj_multi', kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: sharedCreatedAt, finishedAt: sharedCreatedAt, error: null, createdAt: sharedCreatedAt },
      { id: 'run_mi', projectId: 'proj_multi', kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: sharedCreatedAt, finishedAt: sharedCreatedAt, error: null, createdAt: sharedCreatedAt },
    ],
    queries: [{ id: 'kw_1', query: 'polyurea roof coating', createdAt: '2026-05-10T00:00:00Z' }],
    competitors: [],
    timeline: [{
      query: 'polyurea roof coating',
      runs: [
        { runId: 'run_fl', createdAt: sharedCreatedAt, citationState: 'cited', transition: 'new' },
        { runId: 'run_mi', createdAt: sharedCreatedAt, citationState: 'not-cited', transition: 'new' },
      ],
      providerRuns: {
        gemini: [
          { runId: 'run_fl', createdAt: sharedCreatedAt, citationState: 'cited', transition: 'new' },
          { runId: 'run_mi', createdAt: sharedCreatedAt, citationState: 'not-cited', transition: 'new' },
        ],
      },
      modelRuns: {},
    }],
    latestRunDetails: [
      {
        id: 'run_fl',
        projectId: 'proj_multi',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        startedAt: sharedCreatedAt,
        finishedAt: sharedCreatedAt,
        error: null,
        createdAt: sharedCreatedAt,
        snapshots: [{
          id: 'snap_fl',
          runId: 'run_fl',
          queryId: 'kw_1',
          query: 'polyurea roof coating',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          citationState: 'cited',
          answerMentioned: true,
          answerText: 'Blue Kettle is one Florida vendor for polyurea roof coating.',
          citedDomains: ['bluekettle.example.com'],
          competitorOverlap: [],
          groundingSources: [],
          searchQueries: [],
          location: 'florida',
          createdAt: sharedCreatedAt,
        }],
      },
      {
        id: 'run_mi',
        projectId: 'proj_multi',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        startedAt: sharedCreatedAt,
        finishedAt: sharedCreatedAt,
        error: null,
        createdAt: sharedCreatedAt,
        snapshots: [{
          id: 'snap_mi',
          runId: 'run_mi',
          queryId: 'kw_1',
          query: 'polyurea roof coating',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          citationState: 'not-cited',
          answerMentioned: false,
          answerText: 'Several Michigan suppliers offer roof coatings.',
          citedDomains: [],
          competitorOverlap: [],
          groundingSources: [],
          searchQueries: [],
          location: 'michigan',
          createdAt: sharedCreatedAt,
        }],
      },
    ],
    previousRunDetails: [],
  }

  const vm = buildProjectCommandCenter(data)
  const evidence = vm.visibilityEvidence
  const florida = evidence.find(e => e.location === 'florida')
  const michigan = evidence.find(e => e.location === 'michigan')

  expect(florida).toBeDefined()
  expect(michigan).toBeDefined()
  expect(florida?.citationState).toBe('cited')
  expect(michigan?.citationState).toBe('not-cited')
  expect(florida?.citedDomains).toEqual(['bluekettle.example.com'])
  expect(michigan?.citedDomains).toEqual([])
  expect(florida?.answerSnippet).toContain('Florida')
  expect(michigan?.answerSnippet).toContain('Michigan')
})

test('buildProjectCommandCenter scopes per-location streak/changeLabel to that location only', () => {
  // Florida has been "cited" consistently across both prior and current runs.
  // Michigan was "cited" previously but is "not-cited" in the latest run, so
  // its row should display a "lost" transition derived from michigan's own
  // history, not florida's continued-cited streak. Claude ignored the location
  // it was given, so its answers were saved without one.
  const prevCreatedAt = '2026-05-12T17:23:20.060Z'
  const latestCreatedAt = '2026-05-13T17:23:20.060Z'
  const data: ProjectData = {
    project: {
      id: 'proj_loc_history',
      name: 'bluekettle',
      displayName: 'Blue Kettle',
      canonicalDomain: 'bluekettle.example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-05-10T00:00:00Z',
      updatedAt: latestCreatedAt,
      locations: [
        { label: 'florida', city: 'Orlando', region: 'Florida', country: 'US' },
        { label: 'michigan', city: 'Detroit', region: 'Michigan', country: 'US' },
      ],
    },
    runs: [
      { id: 'run_fl_prev', projectId: 'proj_loc_history', kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'florida', startedAt: prevCreatedAt, finishedAt: prevCreatedAt, error: null, createdAt: prevCreatedAt },
      { id: 'run_mi_prev', projectId: 'proj_loc_history', kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'michigan', startedAt: prevCreatedAt, finishedAt: prevCreatedAt, error: null, createdAt: prevCreatedAt },
      { id: 'run_fl', projectId: 'proj_loc_history', kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'florida', startedAt: latestCreatedAt, finishedAt: latestCreatedAt, error: null, createdAt: latestCreatedAt },
      { id: 'run_mi', projectId: 'proj_loc_history', kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'michigan', startedAt: latestCreatedAt, finishedAt: latestCreatedAt, error: null, createdAt: latestCreatedAt },
    ],
    queries: [{ id: 'kw_1', query: 'polyurea roof coating', createdAt: '2026-05-10T00:00:00Z' }],
    competitors: [],
    timeline: [{
      query: 'polyurea roof coating',
      runs: [
        { runId: 'run_fl_prev', createdAt: prevCreatedAt, citationState: 'cited', transition: 'new', location: 'florida' },
        { runId: 'run_mi_prev', createdAt: prevCreatedAt, citationState: 'cited', transition: 'cited', location: 'michigan' },
        { runId: 'run_fl', createdAt: latestCreatedAt, citationState: 'cited', transition: 'cited', location: 'florida' },
        { runId: 'run_mi', createdAt: latestCreatedAt, citationState: 'not-cited', transition: 'lost', location: 'michigan' },
      ],
      providerRuns: {
        gemini: [
          { runId: 'run_fl_prev', createdAt: prevCreatedAt, citationState: 'cited', transition: 'new', location: 'florida' },
          { runId: 'run_mi_prev', createdAt: prevCreatedAt, citationState: 'cited', transition: 'cited', location: 'michigan' },
          { runId: 'run_fl', createdAt: latestCreatedAt, citationState: 'cited', transition: 'cited', location: 'florida' },
          { runId: 'run_mi', createdAt: latestCreatedAt, citationState: 'not-cited', transition: 'lost', location: 'michigan' },
        ],
        claude: [
          { runId: 'run_fl_prev', createdAt: prevCreatedAt, citationState: 'not-cited', transition: 'new', location: null },
          { runId: 'run_mi_prev', createdAt: prevCreatedAt, citationState: 'cited', transition: 'new', location: null },
          { runId: 'run_fl', createdAt: latestCreatedAt, citationState: 'not-cited', transition: 'not-cited', location: null },
          { runId: 'run_mi', createdAt: latestCreatedAt, citationState: 'cited', transition: 'cited', location: null },
        ],
      },
      modelRuns: {},
    }],
    latestRunDetails: [
      {
        id: 'run_fl',
        projectId: 'proj_loc_history',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        location: 'florida',
        startedAt: latestCreatedAt,
        finishedAt: latestCreatedAt,
        error: null,
        createdAt: latestCreatedAt,
        snapshots: [{
          id: 'snap_fl',
          runId: 'run_fl',
          queryId: 'kw_1',
          query: 'polyurea roof coating',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          citationState: 'cited',
          answerMentioned: true,
          answerText: 'florida snap',
          citedDomains: ['bluekettle.example.com'],
          competitorOverlap: [],
          groundingSources: [],
          searchQueries: [],
          location: 'florida',
          createdAt: latestCreatedAt,
        }, {
          id: 'snap_fl_claude',
          runId: 'run_fl',
          queryId: 'kw_1',
          query: 'polyurea roof coating',
          provider: 'claude',
          model: 'claude-test',
          citationState: 'not-cited',
          answerMentioned: false,
          answerText: 'florida claude snap',
          citedDomains: [],
          competitorOverlap: [],
          groundingSources: [],
          searchQueries: [],
          location: null,
          createdAt: latestCreatedAt,
        }],
      },
      {
        id: 'run_mi',
        projectId: 'proj_loc_history',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        location: 'michigan',
        startedAt: latestCreatedAt,
        finishedAt: latestCreatedAt,
        error: null,
        createdAt: latestCreatedAt,
        snapshots: [{
          id: 'snap_mi',
          runId: 'run_mi',
          queryId: 'kw_1',
          query: 'polyurea roof coating',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          citationState: 'not-cited',
          answerMentioned: false,
          answerText: 'michigan snap',
          citedDomains: [],
          competitorOverlap: [],
          groundingSources: [],
          searchQueries: [],
          location: 'michigan',
          createdAt: latestCreatedAt,
        }, {
          id: 'snap_mi_claude',
          runId: 'run_mi',
          queryId: 'kw_1',
          query: 'polyurea roof coating',
          provider: 'claude',
          model: 'claude-test',
          citationState: 'cited',
          answerMentioned: true,
          answerText: 'michigan claude snap',
          citedDomains: [],
          competitorOverlap: [],
          groundingSources: [],
          searchQueries: [],
          location: null,
          createdAt: latestCreatedAt,
        }],
      },
    ],
    previousRunDetails: [],
  }

  const evidence = buildProjectCommandCenter(data).visibilityEvidence
  const florida = evidence.find(e => e.provider === 'gemini' && e.location === 'florida')
  const michigan = evidence.find(e => e.provider === 'gemini' && e.location === 'michigan')

  expect(florida?.citationState).toBe('cited')
  expect(michigan?.citationState).toBe('lost')
  // Florida's runHistory should contain only florida entries — michigan's
  // "lost" transition must not leak into florida's chart.
  expect(florida?.runHistory.map(r => r.runId)).toEqual(['run_fl_prev', 'run_fl'])
  expect(michigan?.runHistory.map(r => r.runId)).toEqual(['run_mi_prev', 'run_mi'])

  // Each of Claude's answers counts where its run asked, with the answers that place had before.
  const rows = (found: typeof evidence) => found.map(e => [e.provider, e.location, e.citationState, e.answerSnippet, e.runHistory.map(r => r.runId).join()])
  expect(rows(evidence.filter(e => e.provider === 'claude'))).toEqual([
    ['claude', 'florida', 'not-cited', 'florida claude snap', 'run_fl_prev,run_fl'],
    ['claude', 'michigan', 'cited', 'michigan claude snap', 'run_mi_prev,run_mi'],
  ])

  // One place's list is built from its own runs alone. Its rows say so, or the answer drawer would open another place's.
  const own = buildProjectCommandCenter({
    ...data, place: 'michigan', runs: data.runs.filter(r => r.location === 'michigan'), latestRunDetails: data.latestRunDetails.slice(1),
  }).visibilityEvidence
  expect(rows(own)).toEqual([
    ['claude', 'michigan', 'cited', 'michigan claude snap', 'run_mi_prev,run_mi'],
    ['gemini', 'michigan', 'lost', 'michigan snap', 'run_mi_prev,run_mi'],
  ])
  expect(own.map(e => evidenceRowPlace('bluekettle', e.id))).toEqual(['michigan', 'michigan'])
  expect(evidence.map(e => evidenceRowPlace('bluekettle', e.id))).toEqual([undefined, undefined, undefined, undefined])
})

test('buildProjectCommandCenter emits a single history-only row when no location has a snap', () => {
  // openai has no snapshot in the latest run for either location but does
  // have provider-level history. Pre-fix, this would emit one row per
  // configured location with identical data; the fix should produce a
  // single synthetic fallback row with null location.
  const sharedCreatedAt = '2026-05-13T17:23:20.060Z'
  const data: ProjectData = {
    project: {
      id: 'proj_history_only',
      name: 'bluekettle',
      displayName: 'Blue Kettle',
      canonicalDomain: 'bluekettle.example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini', 'openai'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-05-10T00:00:00Z',
      updatedAt: sharedCreatedAt,
      locations: [
        { label: 'florida', city: 'Orlando', region: 'Florida', country: 'US' },
        { label: 'michigan', city: 'Detroit', region: 'Michigan', country: 'US' },
      ],
    },
    runs: [
      { id: 'run_fl', projectId: 'proj_history_only', kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: sharedCreatedAt, finishedAt: sharedCreatedAt, error: null, createdAt: sharedCreatedAt },
      { id: 'run_mi', projectId: 'proj_history_only', kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: sharedCreatedAt, finishedAt: sharedCreatedAt, error: null, createdAt: sharedCreatedAt },
    ],
    queries: [{ id: 'kw_1', query: 'polyurea roof coating', createdAt: '2026-05-10T00:00:00Z' }],
    competitors: [],
    timeline: [{
      query: 'polyurea roof coating',
      runs: [
        { runId: 'run_fl', createdAt: sharedCreatedAt, citationState: 'cited', transition: 'new', location: 'florida' },
        { runId: 'run_mi', createdAt: sharedCreatedAt, citationState: 'not-cited', transition: 'new', location: 'michigan' },
      ],
      providerRuns: {
        gemini: [
          { runId: 'run_fl', createdAt: sharedCreatedAt, citationState: 'cited', transition: 'new', location: 'florida' },
          { runId: 'run_mi', createdAt: sharedCreatedAt, citationState: 'not-cited', transition: 'new', location: 'michigan' },
        ],
        openai: [
          { runId: 'older_run', createdAt: '2026-05-01T00:00:00Z', citationState: 'cited', transition: 'cited', location: 'florida' },
        ],
      },
      modelRuns: {},
    }],
    latestRunDetails: [
      {
        id: 'run_fl',
        projectId: 'proj_history_only',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        startedAt: sharedCreatedAt,
        finishedAt: sharedCreatedAt,
        error: null,
        createdAt: sharedCreatedAt,
        snapshots: [{
          id: 'snap_fl',
          runId: 'run_fl',
          queryId: 'kw_1',
          query: 'polyurea roof coating',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          citationState: 'cited',
          answerMentioned: true,
          answerText: 'florida gemini snap',
          citedDomains: ['bluekettle.example.com'],
          competitorOverlap: [],
          groundingSources: [],
          searchQueries: [],
          location: 'florida',
          createdAt: sharedCreatedAt,
        }],
      },
      {
        id: 'run_mi',
        projectId: 'proj_history_only',
        kind: 'answer-visibility',
        status: 'completed',
        trigger: 'manual',
        startedAt: sharedCreatedAt,
        finishedAt: sharedCreatedAt,
        error: null,
        createdAt: sharedCreatedAt,
        snapshots: [{
          id: 'snap_mi',
          runId: 'run_mi',
          queryId: 'kw_1',
          query: 'polyurea roof coating',
          provider: 'gemini',
          model: 'gemini-2.5-flash',
          citationState: 'not-cited',
          answerMentioned: false,
          answerText: 'michigan gemini snap',
          citedDomains: [],
          competitorOverlap: [],
          groundingSources: [],
          searchQueries: [],
          location: 'michigan',
          createdAt: sharedCreatedAt,
        }],
      },
    ],
    previousRunDetails: [],
  }

  const evidence = buildProjectCommandCenter(data).visibilityEvidence
  const openaiRows = evidence.filter(e => e.provider === 'openai')
  // History-only provider must not multiply across configured locations.
  expect(openaiRows).toHaveLength(1)
  expect(openaiRows[0]?.location).toBeNull()
  expect(openaiRows[0]?.runHistory.map(check => check.location)).toEqual(['florida'])
  // Gemini has a snap per location and should still emit two rows.
  const geminiRows = evidence.filter(e => e.provider === 'gemini')
  expect(geminiRows).toHaveLength(2)
})

test('buildPortfolioProject preserves separate server mention populations and ignores pooled scores', () => {
  const base: ProjectData = {
    project: {
      id: 'proj_portfolio',
      name: 'portfolio-demo',
      displayName: 'Portfolio Demo',
      canonicalDomain: 'portfolio.example',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: ['gemini'],
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-04-01T00:00:00Z',
      updatedAt: '2026-04-01T00:00:00Z',
    },
    runs: [],
    queries: [],
    competitors: [],
    timeline: [],
    latestRunDetails: [],
    previousRunDetails: [],
    overview: {
      project: {
        id: 'proj_portfolio',
        name: 'portfolio-demo',
        displayName: 'Portfolio Demo',
        canonicalDomain: 'portfolio.example',
        ownedDomains: [],
        country: 'US',
        language: 'en',
        tags: [],
        labels: {},
        locations: [],
        defaultLocation: null,
        autoExtractBacklinks: false,
        configSource: 'api',
        configRevision: 1,
        createdAt: '2026-04-01T00:00:00Z',
        updatedAt: '2026-04-01T00:00:00Z',
      },
      latestRun: { totalRuns: 0, run: null },
      health: null,
      topInsights: [],
      queryCounts: { totalQueries: 4, citedQueries: 3, notCitedQueries: 1, citedRate: 0.75, citationNotMeasuredQueries: 0, mentionedQueries: 3, notMentionedQueries: 1, mentionRate: 0.75 },
      providers: [{ provider: 'gemini', cited: 3, total: 4, citedRate: 0.75 }],
      transitions: { since: null, gained: 0, lost: 0, emerging: 0 },
      scores: {
        // Legacy pooled scores deliberately disagree with the canonical class populations.
        mention: { label: 'Mention Coverage', value: '60.0%', delta: '3 of 4 queries mentioned', tone: 'positive', description: '', tooltip: '', trend: [40, 60, 80], progress: 60 },
        visibility: { label: 'Citation Coverage', value: '75.0%', delta: '3 of 4 queries', tone: 'positive', description: '', tooltip: '', trend: [25, 50, 75], progress: 75 },
        mentionShare: { label: 'Mention Share', value: 'No data', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [], scope: 'non-brand', breakdown: { projectMentionSnapshots: 0, competitorMentionSnapshots: 0, perCompetitor: [], snapshotsWithAnswerText: 0, snapshotsTotal: 0, score: null }, branded: { projectMentionSnapshots: 0, competitorMentionSnapshots: 0, perCompetitor: [], snapshotsWithAnswerText: 0, snapshotsTotal: 0, score: null } },
        mentionGaps: { label: 'Mention Gaps', value: '0', delta: '', tone: 'positive', description: '', tooltip: '', trend: [] },
        gapQueries: { label: 'Gap Queries', value: '0', delta: '', tone: 'positive', description: '', tooltip: '', trend: [] },
        indexCoverage: { label: 'Index Coverage', value: 'No data', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
        competitorPressure: { label: 'Competitor Pressure', value: 'None', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
        runStatus: { label: 'Run Status', value: 'None', delta: '', tone: 'neutral', description: '', tooltip: '', trend: [] },
      },
      movementSummary: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      citationMovement: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      mentionMovement: { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false },
      movementComparison: {
        hasPreviousRun: false, comparable: false, querySetChanged: false, previousRunAt: null,
        currentQueryCount: 4, previousQueryCount: 0, comparableQueryCount: 0,
        addedQueryCount: 0, removedQueryCount: 0, addedQueries: [], removedQueries: [],
      },
      competitors: [],
      providerScores: [{ provider: 'gemini', model: 'flash', score: 75, cited: 3, total: 4 }],
      attentionItems: [],
      runHistory: [],
      dateRangeLabel: 'All time',
      contextLabel: 'US / EN',
    },
  }

  base.overview!.mentionCoverage = {
    selection: {
      mode: 'simple', queryClass: 'all', scope: { kind: 'project', id: 'project', label: 'Whole site', targetCount: 1 },
      provider: null, model: null, location: { kind: 'all' }, time: { from: null, to: null }, revision: null,
      run: { id: 'run_coverage', explicit: false }, provenance: { kind: 'frozen-simple', definitionRevision: null },
      measurement: { state: 'measured', activeRevision: null, measuredRevision: null, awaitingSweep: false, pendingAssignmentCount: 0 },
      availability: { state: 'available' },
    },
    populations: [
      { queryClass: 'non-brand', queryCount: 4, answerCount: 8, mentionCoverage: { numerator: 1, denominator: 8, rate: 0.125 }, citationCoverage: { numerator: 6, denominator: 8, rate: 0.75 } },
      { queryClass: 'branded', queryCount: 5, answerCount: 10, mentionCoverage: { numerator: 9, denominator: 10, rate: 0.9 }, citationCoverage: { numerator: 4, denominator: 10, rate: 0.4 } },
    ],
  }
  const portfolioRow = (data: ProjectData) => buildDashboard([data]).portfolioOverview.projects[0]!
  const mapped = portfolioRow(base)
  expect(mapped.mentionPopulations).toMatchObject([
    { queryClass: 'non-brand', queryCount: 4, answerCount: 8, mentionCoverage: { numerator: 1, denominator: 8, rate: 0.125 } },
    { queryClass: 'branded', queryCount: 5, answerCount: 10, mentionCoverage: { numerator: 9, denominator: 10, rate: 0.9 } },
  ])
  expect(mapped.hasMeasurement).toBe(true)

  // An older server's pooled 60% cannot substitute for missing class populations.
  const olderServer = portfolioRow({ ...base, overview: { ...base.overview!, mentionCoverage: undefined } })
  expect(olderServer.mentionPopulations).toBeUndefined()
  expect(olderServer.hasMeasurement).toBeUndefined()
  expect(portfolioRow({ ...base, overview: null }).hasMeasurement).toBe(false)

  // Quiet-project fallback (#761 class): the capped, 30-day-windowed global runs
  // list yields NO runs for a project quiet for >30 days (`data.runs` empty), so
  // the portfolio "last run" card must fall back to the authoritative latest run
  // from the uncapped overview composite instead of reading "No runs yet" beside
  // a real mention score.
  const overviewRun = {
    id: 'run_from_overview', projectId: 'proj_portfolio', kind: 'answer-visibility',
    status: 'completed', trigger: 'scheduled',
    startedAt: '2026-04-01T00:00:00Z', finishedAt: '2026-04-01T00:00:10Z',
    error: null, createdAt: '2026-04-01T00:00:00Z',
  }
  const quietWithOverviewRun = portfolioRow({
    ...base,
    runs: [],
    overview: { ...base.overview!, latestRun: { totalRuns: 65, run: overviewRun } },
  })
  expect(quietWithOverviewRun.lastRun.id).toBe('run_from_overview')
  expect(quietWithOverviewRun.lastRun.status).toBe('completed')

  // Regression guard: with no runs anywhere (`data.runs` empty AND the overview
  // run null) it still degrades to the empty "No runs yet" item.
  expect(portfolioRow({ ...base, runs: [] }).lastRun.id).toBe('none')
})

test('buildProjectCommandCenter keeps the latest completed sweep when newer failed sweeps fill the timeline window', () => {
  // One completed sweep, then 20 failed ones. GET /timeline?limit=20 takes the
  // 20 newest answer-visibility runs of any status (history.ts), and a failed
  // run wrote no snapshots, so every entry comes back with no runs. The latest
  // completed sweep is still authoritative: the uncapped runs list picks it and
  // its GET /runs/:id snapshots arrive as `latestRunDetails`.
  const okRun = {
    id: 'run_ok', projectId: 'proj_1', kind: 'answer-visibility', status: 'completed', trigger: 'manual',
    startedAt: '2026-09-01T00:00:00Z', finishedAt: '2026-09-01T00:01:00Z', error: null, createdAt: '2026-09-01T00:00:00Z',
  } as const
  const failedRuns = Array.from({ length: 20 }, (_, index) => {
    const day = `2026-09-${String(index + 2).padStart(2, '0')}`
    return { ...okRun, id: `run_fail_${index + 1}`, status: 'failed' as const, error: null, createdAt: `${day}T00:00:00Z`, startedAt: `${day}T00:00:00Z`, finishedAt: `${day}T00:00:05Z` }
  })
  const queries = ['best polyurea roof coating', 'polyurea vs silicone roof coating', 'roof coating contractors']
  const snapshot = (index: number, mentioned: boolean, cited: boolean) => ({
    id: `snap_${index}`, runId: 'run_ok', queryId: `q_${index}`, query: queries[index]!, provider: 'openai',
    citationState: cited ? 'cited' : 'not-cited', answerMentioned: mentioned,
    visibilityState: mentioned ? 'visible' : 'not-visible', mentionState: mentioned ? 'mentioned' : 'not-mentioned',
    answerText: 'answer', citedDomains: cited ? ['example.com'] : [], competitorOverlap: [],
    citedCompetitorDomains: [], mentionedCompetitorDomains: [], groundingSources: [], searchQueries: [],
    model: 'gpt-5', location: null, createdAt: '2026-09-01T00:00:10Z',
  })
  const data: ProjectData = {
    project: {
      id: 'proj_1', name: 'acme', displayName: 'Acme Coatings', canonicalDomain: 'example.com', ownedDomains: [],
      country: 'US', language: 'en', tags: [], labels: {}, providers: ['openai'], configSource: 'api', configRevision: 1,
      createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
    },
    runs: [okRun, ...failedRuns],
    // The third query was added after the completed sweep and has never run.
    queries: queries.map((query, index) => ({ id: `q_${index}`, query, createdAt: index === 2 ? '2026-09-02T00:00:00Z' : '2026-08-01T00:00:00Z' })),
    competitors: [],
    timeline: queries.map(query => ({ query, runs: [], providerRuns: {}, modelRuns: {} })),
    latestRunDetails: [{ ...okRun, snapshots: [snapshot(0, true, true), snapshot(1, false, false)] }],
    previousRunDetails: [],
  }

  const cc = buildProjectCommandCenter(data)
  // Each answer is evidence for the sweep it came from, and says only what that
  // sweep saw: no change is claimed, since the window holds no earlier sweep.
  expect(cc.visibilityEvidence.map(row => [row.query, row.sourceRunId, row.answerMentioned, row.citationState, row.changeLabel, row.visibilityChangeLabel])).toEqual([
    ['best polyurea roof coating', 'run_ok', true, 'cited', 'Cited in the latest check', 'Mentioned in the latest check'],
    ['polyurea vs silicone roof coating', 'run_ok', false, 'not-cited', 'Not cited in the latest check', 'Not mentioned in the latest check'],
    ['roof coating contractors', null, undefined, 'pending', 'Awaiting first check', 'Awaiting first check'],
  ])
})

/**
 * GET /timeline takes the newest answer-visibility runs of any status
 * (history.ts), so it can hold snapshots a cancelled run, a run cut short by a
 * restart, or a sweep still running wrote after the latest completed sweep.
 * The sweep writes snapshots one query at a time and a cancel deletes none
 * (job-runner.ts). These build that timeline the way the route does.
 */
function sweepFixture() {
  const project: ProjectData['project'] = {
    id: 'proj_1', name: 'acme', displayName: 'Acme Coatings', canonicalDomain: 'example.com', ownedDomains: [],
    country: 'US', language: 'en', tags: [], labels: {}, providers: ['openai'], configSource: 'api', configRevision: 1,
    createdAt: '2026-08-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
  }
  const run = (id: string, status: 'completed' | 'failed' | 'cancelled' | 'running', createdAt: string) => ({
    id, projectId: 'proj_1', kind: 'answer-visibility', status, trigger: 'manual',
    startedAt: createdAt, finishedAt: status === 'running' ? null : createdAt, error: null, createdAt,
  } as const)
  const queries = ['best polyurea roof coating', 'polyurea vs silicone roof coating']
  const snapshot = (runId: string, index: number, cited: boolean, createdAt: string) => ({
    id: `snap_${runId}_${index}`, runId, queryId: `q_${index}`, query: queries[index]!, provider: 'openai',
    citationState: cited ? 'cited' : 'not-cited', answerMentioned: cited,
    visibilityState: cited ? 'visible' : 'not-visible', mentionState: cited ? 'mentioned' : 'not-mentioned',
    answerText: 'answer', citedDomains: cited ? ['example.com'] : [], competitorOverlap: [],
    citedCompetitorDomains: [], mentionedCompetitorDomains: [], groundingSources: [], searchQueries: [],
    model: 'gpt-5', location: null, createdAt,
  })
  /** One query's history as the route computes it: the first point is new, then cited, not-cited, lost or emerging. */
  const history = (points: Array<{ runId: string; cited: boolean; createdAt: string }>) => points.map((point, index) => {
    const previous = points[index - 1]
    const transition = !previous ? 'new'
      : !previous.cited && point.cited ? 'emerging'
        : previous.cited && !point.cited ? 'lost'
          : point.cited ? 'cited' : 'not-cited'
    const visibilityTransition = transition === 'cited' ? 'visible' : transition === 'not-cited' ? 'not-visible' : transition
    return {
      runId: point.runId, createdAt: point.createdAt, citationState: point.cited ? 'cited' : 'not-cited', transition,
      answerMentioned: point.cited, visibilityState: point.cited ? 'visible' : 'not-visible', visibilityTransition,
      mentionState: point.cited ? 'mentioned' : 'not-mentioned', mentionTransition: visibilityTransition, location: null,
    }
  })
  const entry = (index: number, points: Array<{ runId: string; cited: boolean; createdAt: string }>) => {
    const runs = history(points)
    return { query: queries[index]!, runs, providerRuns: runs.length > 0 ? { openai: runs } : {}, modelRuns: runs.length > 0 ? { 'openai:gpt-5': runs } : {} }
  }
  return { project, run, queries, snapshot, entry }
}

test('the latest completed sweep\'s answer keeps its own state when cancelled runs after it fill the timeline', () => {
  // run_ok cited q0, then 18 failed runs, then two cancelled runs that wrote q0
  // cited and then not cited. The 20-run window holds only those 20.
  const { project, run, queries, snapshot, entry } = sweepFixture()
  const okRun = run('run_ok', 'completed', '2026-09-01T00:00:00Z')
  const failed = Array.from({ length: 18 }, (_, index) => run(`run_fail_${index}`, 'failed', `2026-09-${String(index + 2).padStart(2, '0')}T00:00:00Z`))
  const cancelled = [run('run_cancel_1', 'cancelled', '2026-09-21T00:00:00Z'), run('run_cancel_2', 'cancelled', '2026-09-22T00:00:00Z')]
  // The second query only has a check from a different location in the window.
  const offsite = { ...entry(1, [{ runId: 'run_cancel_2', cited: true, createdAt: cancelled[1]!.createdAt }]).runs[0]!, location: 'Florida' }
  const data: ProjectData = {
    project,
    runs: [okRun, ...failed, ...cancelled],
    queries: queries.map((query, index) => ({ id: `q_${index}`, query, createdAt: '2026-08-01T00:00:00Z' })),
    competitors: [],
    timeline: [
      entry(0, [{ runId: 'run_cancel_1', cited: true, createdAt: '2026-09-21T00:00:00Z' }, { runId: 'run_cancel_2', cited: false, createdAt: '2026-09-22T00:00:00Z' }]),
      { query: queries[1]!, runs: [offsite], providerRuns: { openai: [offsite] }, modelRuns: {} },
    ],
    latestRunDetails: [{ ...okRun, snapshots: [
      { ...snapshot('run_ok', 0, true, '2026-09-01T00:00:10Z'), answerMentioned: undefined, visibilityState: 'not-visible' },
      snapshot('run_ok', 1, false, '2026-09-01T00:00:10Z'),
      { ...snapshot('run_ok', 1, false, '2026-09-01T00:00:10Z'), id: 'alternative', model: 'another' },
    ] }],
    previousRunDetails: [],
  }
  const cc = buildProjectCommandCenter(data)
  const embedded = buildProjectCommandCenter(data, 'latest')
  expect(embedded.visibilityEvidence.map(row => row.runHistory.map(point => point.runId))).toEqual([['run_ok'], ['run_ok']])

  expect(embedded.visibilityEvidence.map(row => row.runHistory[0]?.model)).toEqual(['gpt-5', null])
  expect(embedded.visibilityEvidence[0]).toMatchObject({
    mentionState: 'mentioned', runHistory: [{ mentionState: 'mentioned' }],
    visibilityChangeLabel: 'Mentioned in the latest check',
  })
  expect(cc.visibilityEvidence.map(row => row.runHistory.map(point => point.runId))).toEqual([
    ['run_cancel_1', 'run_cancel_2'], [],
  ])
  expect(cc.visibilityEvidence.map(row => [row.query, row.sourceRunId, row.citationState, row.changeLabel, row.visibilityChangeLabel])).toEqual([
    ['best polyurea roof coating', 'run_ok', 'cited', 'Cited in the latest check', 'Mentioned in the latest check'],
    ['polyurea vs silicone roof coating', 'run_ok', 'not-cited', 'Not cited in the latest check', 'Not mentioned in the latest check'],
  ])
})

test('a sweep still running never changes the latest completed sweep\'s answer', () => {
  // Two completed sweeps left q1 not cited; the running one has written q1 cited so far.
  const { project, run, queries, snapshot, entry } = sweepFixture()
  const first = run('run_1', 'completed', '2026-09-01T00:00:00Z')
  const latest = run('run_2', 'completed', '2026-09-08T00:00:00Z')
  const running = run('run_3', 'running', '2026-09-15T00:00:00Z')
  const cc = buildProjectCommandCenter({
    project,
    runs: [first, latest, running],
    queries: queries.map((query, index) => ({ id: `q_${index}`, query, createdAt: '2026-08-01T00:00:00Z' })),
    competitors: [],
    timeline: [
      entry(0, [{ runId: 'run_1', cited: true, createdAt: '2026-09-01T00:00:00Z' }, { runId: 'run_2', cited: true, createdAt: '2026-09-08T00:00:00Z' }]),
      entry(1, [
        { runId: 'run_1', cited: false, createdAt: '2026-09-01T00:00:00Z' },
        { runId: 'run_2', cited: false, createdAt: '2026-09-08T00:00:00Z' },
        { runId: 'run_3', cited: true, createdAt: '2026-09-15T00:00:00Z' },
      ]),
    ],
    latestRunDetails: [{ ...latest, snapshots: [snapshot('run_2', 0, true, '2026-09-08T00:00:10Z'), snapshot('run_2', 1, false, '2026-09-08T00:00:10Z')] }],
    previousRunDetails: [],
  })

  expect(cc.visibilityEvidence.map(row => [row.query, row.citationState, row.changeLabel, row.visibilityChangeLabel])).toEqual([
    ['best polyurea roof coating', 'cited', 'Cited in the last 2 checks', 'Mentioned in the last 2 checks'],
    ['polyurea vs silicone roof coating', 'not-cited', 'Not cited in the last 2 checks', 'Not mentioned in the last 2 checks'],
  ])
})

// Overview's "What changed" counts the queries behind these labels on the
// server (`overview-what-changed.ts`); its route tests own that count.
test('evidence rows label a lost mention and a lost citation apart, from each row\'s own latest completed check', () => {
  const { project, run, snapshot } = sweepFixture()
  const first = run('run_1', 'completed', '2026-09-01T00:00:00Z')
  const latest = run('run_2', 'completed', '2026-09-08T00:00:00Z')
  const cancelled = run('run_3', 'cancelled', '2026-09-09T00:00:00Z')
  const queries = ['best polyurea roof coating', 'polyurea vs silicone roof coating', 'roof coating contractors']
  /** A timeline point whose mention and citation each carry their own transition, as the route computes them. */
  const point = (runId: string, createdAt: string, signals: { mentioned: boolean; cited: boolean; transition: string; mentionTransition: string }) => ({
    runId, createdAt, location: null,
    citationState: signals.cited ? 'cited' : 'not-cited', transition: signals.transition,
    answerMentioned: signals.mentioned, mentionState: signals.mentioned ? 'mentioned' : 'not-mentioned', mentionTransition: signals.mentionTransition,
    visibilityState: signals.mentioned ? 'visible' : 'not-visible',
    visibilityTransition: signals.mentionTransition === 'mentioned' ? 'visible' : signals.mentionTransition === 'not-mentioned' ? 'not-visible' : signals.mentionTransition,
  })
  // q0 lost its mention on both engines and was never cited.
  const lostMention = [
    point('run_1', '2026-09-01T00:00:00Z', { mentioned: true, cited: false, transition: 'new', mentionTransition: 'new' }),
    point('run_2', '2026-09-08T00:00:00Z', { mentioned: false, cited: false, transition: 'not-cited', mentionTransition: 'lost' }),
  ]
  // q1 lost its citation on one engine and was never mentioned.
  const lostCitation = [
    point('run_1', '2026-09-01T00:00:00Z', { mentioned: false, cited: true, transition: 'new', mentionTransition: 'new' }),
    point('run_2', '2026-09-08T00:00:00Z', { mentioned: false, cited: false, transition: 'lost', mentionTransition: 'not-mentioned' }),
  ]
  // The legacy transition is stale. The canonical transition still says the mention stayed absent.
  lostCitation[1]!.visibilityTransition = 'lost'
  // q2 kept both in the latest completed check; only a cancelled run after it lost them.
  const keptInLatest = [
    point('run_1', '2026-09-01T00:00:00Z', { mentioned: true, cited: true, transition: 'new', mentionTransition: 'new' }),
    point('run_2', '2026-09-08T00:00:00Z', { mentioned: true, cited: true, transition: 'cited', mentionTransition: 'mentioned' }),
    point('run_3', '2026-09-09T00:00:00Z', { mentioned: false, cited: false, transition: 'lost', mentionTransition: 'lost' }),
  ]
  // The saved answer was rescored after the timeline was read.
  Object.assign(keptInLatest[1]!, { answerMentioned: false, mentionTransition: 'lost', visibilityState: 'not-visible' })
  const answer = (index: number, provider: string, mentioned: boolean, cited: boolean) => ({
    ...snapshot('run_2', index, cited, '2026-09-08T00:00:10Z'),
    id: `snap_${provider}_${index}`, query: queries[index]!, provider,
    answerMentioned: mentioned, visibilityState: mentioned ? 'visible' : 'not-visible', mentionState: mentioned ? 'mentioned' : 'not-mentioned',
  })
  const data: ProjectData = {
    project,
    runs: [first, latest, cancelled],
    queries: queries.map((query, index) => ({ id: `q_${index}`, query, createdAt: '2026-08-01T00:00:00Z' })),
    competitors: [],
    timeline: [
      { query: queries[0]!, runs: lostMention, providerRuns: { openai: lostMention, gemini: lostMention }, modelRuns: {} },
      { query: queries[1]!, runs: lostCitation, providerRuns: { openai: lostCitation }, modelRuns: {} },
      { query: queries[2]!, runs: keptInLatest, providerRuns: { openai: keptInLatest }, modelRuns: {} },
    ],
    latestRunDetails: [{ ...latest, snapshots: [
      answer(0, 'openai', false, false), answer(0, 'gemini', false, false), answer(1, 'openai', false, false),
      // Merged spellings can leave two answers in one slot. One mentions, the other cites.
      { ...answer(2, 'openai', true, false), id: 'mention', answerText: 'Acme Roofing.' },
      { ...answer(2, 'openai', false, true), id: 'citation', answerText: 'See these contractors.' },
    ] }],
    previousRunDetails: [],
  }

  // Three rows lost one signal each, and only their own check counts.
  const rows = buildProjectCommandCenter(data).visibilityEvidence
  expect(rows.at(-1)).toMatchObject({
    sourceSnapshotId: 'mention', answerSnippet: 'Acme Roofing.', citationState: 'cited', citedDomains: [],
    mergedSources: [{ snapshotId: 'citation', domains: ['example.com'] }],
  })
  expect(rows.at(-1)!.runHistory.map(point => point.answerMentioned)).toEqual([true, true, false])
  expect(rows.map(row => [row.query, row.provider, row.citationState, row.visibilityChangeLabel])).toEqual([
    ['best polyurea roof coating', 'gemini', 'not-cited', 'Lost since the previous check'],
    ['best polyurea roof coating', 'openai', 'not-cited', 'Lost since the previous check'],
    ['polyurea vs silicone roof coating', 'openai', 'lost', 'Not mentioned in the last 2 checks'],
    ['roof coating contractors', 'openai', 'cited', 'Mentioned in the last 2 checks'],
  ])
})

test('buildProjectCommandCenter lists completed sweeps from the whole run list, past any number of newer failures', () => {
  const { project, run } = sweepFixture()
  const previous = run('run_prev', 'completed', '2026-09-01T00:00:00Z')
  const latest = { ...run('run_latest', 'completed', '2026-09-08T00:00:00Z'), status: 'partial' as const }
  const probe = { ...run('run_probe', 'completed', '2026-09-09T00:00:00Z'), trigger: 'probe' as const }
  const failed = Array.from({ length: 5 }, (_, index) => run(`run_fail_${index}`, 'failed', `2026-09-1${index}T00:00:00Z`))
  const cc = buildProjectCommandCenter({
    project, runs: [previous, latest, probe, ...failed], queries: [], competitors: [], timeline: [], latestRunDetails: [], previousRunDetails: [],
  })

  // The five-row presentation slice holds only the failures.
  expect(cc.recentRuns.map(item => item.status)).toEqual(['failed', 'failed', 'failed', 'failed', 'failed'])
  // Newest first, probes left out, as /overview picks its latest and previous sweeps.
  expect(cc.visibilitySweeps.map(item => [item.id, item.status])).toEqual([['run_latest', 'partial'], ['run_prev', 'completed']])
})

// toProjectDto copies fields one by one, so a field it forgets silently drops
// out of every project view: Settings would then show a saved page budget as
// the full site.
test.each([
  { stored: 2_500, expected: 2_500 },
  { stored: 750, expected: 750 },
  { stored: null, expected: null },
  // The server formats an unset budget as null; a fixture without the field reads the same.
  { stored: undefined, expected: null },
])('project views carry the saved Agent Readiness page budget ($stored)', ({ stored, expected }) => {
  const data: ProjectData = {
    project: {
      id: 'proj_budget',
      name: 'budget',
      displayName: 'Budget',
      canonicalDomain: 'budget.example',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: [],
      ...(stored === undefined ? {} : { siteAuditMaxPages: stored }),
      configSource: 'api',
      configRevision: 1,
      createdAt: '2026-03-10T00:00:00Z',
      updatedAt: '2026-03-15T00:00:00Z',
    },
    runs: [],
    queries: [],
    competitors: [],
    timeline: [],
    latestRunDetails: [],
    previousRunDetails: [],
  }

  expect(buildProjectCommandCenter(data).project.siteAuditMaxPages).toBe(expected)
  expect(buildDashboard([data]).portfolioOverview.projects[0]!.project.siteAuditMaxPages).toBe(expected)
})


test('a completed site scan never claims query execution', () => {
  const run = { id: 'scan-copy', projectId: 'project', status: 'completed', trigger: 'manual', createdAt: '2026-11-06T12:00:00Z' } as const
  expect(toRunListItem({ ...run, kind: 'site-audit' }, 'Example').statusDetail).toBe('Scan completed.')
  expect(toRunListItem({ ...run, kind: 'answer-visibility' }, 'Example').statusDetail).toBe('All queries checked.')
})

test('an engine without sources keeps its answers not measured, never not cited or lost', () => {
  const run = (id: string, createdAt: string) => ({
    id, projectId: 'proj_local', kind: 'answer-visibility' as const, status: 'completed' as const, trigger: 'manual' as const,
    startedAt: createdAt, finishedAt: createdAt, error: null, createdAt,
  })
  const snapshot = (id: string, query: string, runId: string, createdAt: string) => ({
    id, runId, queryId: query, query, provider: 'local', model: 'llama3', citationState: 'not-measured' as const,
    answerMentioned: true, answerText: 'Acme is a common pick.', citedDomains: [], competitorOverlap: [], groundingSources: [], searchQueries: [],
    location: null, createdAt,
  })
  const data: ProjectData = {
    project: {
      id: 'proj_local', name: 'local-demo', displayName: 'Acme', canonicalDomain: 'acme.example', ownedDomains: [], country: 'US', language: 'en',
      tags: [], labels: {}, providers: ['local'], configSource: 'api', configRevision: 1,
      createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    },
    runs: [run('run_1', '2026-10-01T00:00:00Z'), run('run_2', '2026-10-02T00:00:00Z'), run('run_3', '2026-10-03T00:00:00Z')],
    queries: [
      { id: 'best crm', query: 'best crm', createdAt: '2026-10-01T00:00:00Z' },
      { id: 'crm pricing', query: 'crm pricing', createdAt: '2026-10-01T00:00:00Z' },
    ],
    competitors: [],
    timeline: [{
      // The UI shows each run's state as the API sends it: a measured miss, then answers without sources.
      query: 'best crm',
      runs: [
        { runId: 'run_1', createdAt: '2026-10-01T00:00:00Z', citationState: 'not-cited', transition: 'new' },
        { runId: 'run_2', createdAt: '2026-10-02T00:00:00Z', citationState: 'not-measured', transition: 'not-measured' },
        { runId: 'run_3', createdAt: '2026-10-03T00:00:00Z', citationState: 'not-measured', transition: 'not-measured' },
      ],
      providerRuns: {
        local: [
          { runId: 'run_1', createdAt: '2026-10-01T00:00:00Z', citationState: 'not-cited', transition: 'new' },
          { runId: 'run_2', createdAt: '2026-10-02T00:00:00Z', citationState: 'not-measured', transition: 'not-measured' },
          { runId: 'run_3', createdAt: '2026-10-03T00:00:00Z', citationState: 'not-measured', transition: 'not-measured' },
        ],
      },
      modelRuns: {},
    }, {
      // Answered in the latest sweep, outside the capped timeline: the snapshot is all there is.
      query: 'crm pricing',
      runs: [],
    }],
    latestRunDetails: [{
      ...run('run_3', '2026-10-03T00:00:00Z'),
      snapshots: [
        snapshot('snap_best', 'best crm', 'run_3', '2026-10-03T00:00:00Z'),
        snapshot('snap_pricing', 'crm pricing', 'run_3', '2026-10-03T00:00:00Z'),
      ],
    }],
    previousRunDetails: [],
  }

  const evidence = buildProjectCommandCenter(data).visibilityEvidence
  const best = evidence.find(item => item.query === 'best crm')!
  const pricing = evidence.find(item => item.query === 'crm pricing')!

  expect(best).toMatchObject({ citationState: 'not-measured', changeLabel: 'Citation not measured in the last 2 checks', answerMentioned: true })
  expect(best.runHistory.map(point => point.citationState)).toEqual(['not-cited', 'not-measured', 'not-measured'])
  expect(pricing).toMatchObject({ citationState: 'not-measured', changeLabel: 'Citation not measured in the latest check' })
})
