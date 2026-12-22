import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/client'
import { InMemoryTransport } from '@modelcontextprotocol/client'
import type { ProjectSetupDto } from '@canonry/canonry-contracts'
import { ApiClient } from '../src/client.js'
import { createCanonryMcpServerWithCatalog } from '../src/mcp/server.js'
import { invokeCliRead, prepareCliReadFixture } from './cli-read-fixture.js'
import { invokeCli } from './cli-test-utils.js'

const SETUP_PATH = '/prefix/api/v1/projects/canonry-ai/setup'
const PROJECT = { name: 'canonry-ai', displayName: 'Canonry', canonicalDomain: 'canonry.ai' }
const NO_QUERIES = { total: 0, nonBrand: 0, branded: 0, unclassified: 0 }

/** A scan checking pages while AI Visibility waits for an engine. */
const scanning: ProjectSetupDto = {
  project: PROJECT,
  complete: false,
  firstResultAt: null,
  nextAction: 'connect_engine',
  tracks: {
    agentReadiness: {
      state: 'running', runId: 'scan-1', startedAt: '2026-11-10T09:00:00.000Z', finishedAt: null,
      progress: { phase: 'checking', pagesFound: 75, pagesChecked: 10, pageLimit: 100, linksFound: 414, pagesFailed: 0 },
      result: null, error: null,
    },
    aiVisibility: {
      state: 'not_started', runId: null, runIds: [], startedAt: null, finishedAt: null, baselineRunId: null, mode: 'simple', blockedBy: 'no_engine',
      engines: [], queries: NO_QUERIES, progress: null, providerFailures: null, result: null, error: null, failedEngines: null,
    },
  },
}

/** Both tracks finished: a score, and a check whose classes keep their own denominators. */
const finished: ProjectSetupDto = {
  project: PROJECT,
  complete: true,
  firstResultAt: '2026-11-10T09:02:00.000Z',
  nextAction: 'open_project',
  tracks: {
    agentReadiness: {
      state: 'completed', runId: 'scan-1', startedAt: '2026-11-10T09:00:00.000Z', finishedAt: '2026-11-10T09:02:00.000Z',
      progress: null, result: { score: 72, pagesScored: 58 }, error: null,
    },
    aiVisibility: {
      state: 'completed', runId: 'check-1', runIds: ['check-1'], startedAt: '2026-11-10T09:05:00.000Z', finishedAt: '2026-11-10T09:09:00.000Z', baselineRunId: 'check-1',
      mode: 'simple', blockedBy: null, engines: ['gemini', 'openai'], queries: { total: 3, nonBrand: 2, branded: 1, unclassified: 0 },
      progress: null, providerFailures: null,
      result: {
        answers: 6,
        engines: 2,
        queryCounts: { totalQueries: 3, citedQueries: 2, mentionedQueries: 3, citationNotMeasuredQueries: 0 },
        queryCountsByClass: {
          nonBrand: { totalQueries: 2, citedQueries: 1, mentionedQueries: 2, citationNotMeasuredQueries: 0 },
          branded: { totalQueries: 1, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 },
          unclassifiedQueries: 0,
        },
      },
      error: null,
      failedEngines: null,
    },
  },
}

/** A check still running with a failing engine, its planned answers recorded when it started. */
const checking: ProjectSetupDto = {
  ...finished,
  complete: false,
  nextAction: 'wait',
  tracks: {
    agentReadiness: finished.tracks.agentReadiness,
    aiVisibility: {
      ...finished.tracks.aiVisibility, state: 'running', finishedAt: null, baselineRunId: null, result: null,
      progress: { answersSaved: 5, answersPlanned: 12 },
      providerFailures: { gemini: { message: 'Gemini rate limit reached.', failedQueries: 2, stopped: true } },
    },
  },
}

/** A failed check: two routed OpenRouter models (no credit, no such model), and engines whose failures name no step or no cause. */
const failedCheck: ProjectSetupDto = {
  ...finished,
  complete: false,
  nextAction: 'repair_ai_visibility',
  tracks: {
    agentReadiness: finished.tracks.agentReadiness,
    aiVisibility: {
      ...finished.tracks.aiVisibility, state: 'failed', finishedAt: '2026-11-10T09:06:00.000Z', baselineRunId: null, result: null,
      error: 'gemini: Unexpected token < in JSON • openrouter:vendor/model-a: OpenRouter request failed (HTTP 402): Insufficient credits • openrouter:vendor/model-b: OpenRouter request failed (HTTP 404): No endpoints found for vendor/model-b. • claude: Upstream error',
      failedEngines: [
        { provider: 'gemini', code: 'PARSE_ERROR', message: 'Unexpected token < in JSON', skipped: false },
        { provider: 'openrouter:vendor/model-a', code: 'PROVIDER_BILLING', message: 'OpenRouter request failed (HTTP 402): Insufficient credits', skipped: false },
        { provider: 'openrouter:vendor/model-b', code: 'MODEL_UNAVAILABLE', message: 'OpenRouter request failed (HTTP 404): No endpoints found for vendor/model-b.', skipped: false },
        { provider: 'claude', code: 'UNKNOWN', message: 'Upstream error', skipped: false },
      ],
    },
  },
}

describe('project setup transports', () => {
  let cleanup = () => {}
  beforeEach(() => { cleanup = prepareCliReadFixture() })
  afterEach(() => { vi.restoreAllMocks(); cleanup() })

  it('returns the API object unchanged through stored-only CLI JSON and the MCP tool', async () => {
    const cli = await invokeCliRead(['project', 'setup', 'canonry-ai', '--format', 'json', '--stored-only'], checking, { pathname: SETUP_PATH })
    expect(cli.stderr).toBe('')
    expect(cli.exitCode).toBeUndefined()
    expect(JSON.parse(cli.stdout)).toEqual(checking)

    const requests: Request[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      requests.push(input instanceof Request ? input : new Request(input, init))
      return Response.json(checking)
    }))
    const api = new ApiClient('https://canonry.test/prefix', 'cnry_setup-read', { skipProbe: true })
    const { server } = createCanonryMcpServerWithCatalog({ clientFactory: () => api, scope: 'stored-only', credentialScopes: ['read'], eager: true })
    const mcp = new Client({ name: 'project-setup-test', version: '1' }, { capabilities: {} })
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    try {
      await server.connect(serverTransport)
      await mcp.connect(clientTransport)
      const response = await mcp.callTool({ name: 'canonry_project_setup', arguments: { project: 'canonry-ai' } })
      expect(response.isError, JSON.stringify(response.content)).not.toBe(true)
      expect(response.structuredContent).toEqual(checking)
    } finally {
      await mcp.close()
      await server.close()
    }
    expect(requests).toHaveLength(1)
    expect(requests[0]!.method).toBe('GET')
    expect(new URL(requests[0]!.url).pathname).toBe(SETUP_PATH)
    expect(requests[0]!.headers.get('authorization')).toBe('Bearer cnry_setup-read')
  })

  it('prints the partial scan warning when no page was scored', async () => {
    const warning = 'The site returned HTTP 429. Retry after the rate limit clears.'
    const setup: ProjectSetupDto = { ...finished, tracks: { ...finished.tracks, agentReadiness: {
      ...finished.tracks.agentReadiness, state: 'partial', termination: 'max-depth', result: { score: null, pagesScored: 0 }, error: warning,
    } } }
    const cli = await invokeCliRead(['project', 'setup', 'canonry-ai'], setup, { pathname: SETUP_PATH })
    expect(cli.stdout).toContain('No page was scored.')
    expect(cli.stdout).toContain(warning)
    expect(cli.stdout).toContain('stopped at the depth limit')
  })

  it('prints a running scan and a blocked check as two rows and the command for the next step', async () => {
    const cli = await invokeCliRead(['project', 'setup', 'canonry-ai'], scanning, { pathname: SETUP_PATH })
    expect(cli.exitCode).toBeUndefined()
    expect(cli.stdout).toBe([
      'Canonry (canonry.ai)',
      '  Agent Readiness   Running       Checking pages · 10 of up to 100',
      '  AI Visibility     Not started   Needs an AI engine.',
      'Next: connect an AI engine: cnry settings provider <name> --api-key <key>',
    ].join('\n'))
  })

  it('prints a running check against its planned answers, with each failing engine', async () => {
    const cli = await invokeCliRead(['project', 'setup', 'canonry-ai'], checking, { pathname: SETUP_PATH })
    expect(cli.stdout).toBe([
      'Canonry (canonry.ai)',
      '  Agent Readiness   Complete   Score 72/100 · 58 pages scored',
      '  AI Visibility     Running    Asking gemini, openai · 5 of 12 answers saved',
      '                               gemini: 2 queries failed, so this check stopped asking it. Gemini rate limit reached.',
      'Next: wait for the work in progress, then check again: cnry project setup canonry-ai',
    ].join('\n'))
  })

  it('prints a failed check engine by engine, with the step that fixes each failure it can name', async () => {
    const cli = await invokeCliRead(['project', 'setup', 'canonry-ai'], failedCheck, { pathname: SETUP_PATH })
    expect(cli.stdout).toBe([
      'Canonry (canonry.ai)',
      '  Agent Readiness   Complete   Score 72/100 · 58 pages scored',
      '  AI Visibility     Failed     The check did not finish.',
      '                               gemini: Unexpected token < in JSON',
      '                               openrouter:vendor/model-a: OpenRouter request failed (HTTP 402): Insufficient credits',
      // The credit belongs to the OpenRouter connection, not the model routed through it.
      '                               Your OpenRouter account is out of credit. Add credit at OpenRouter, then run the check again.',
      '                               openrouter:vendor/model-b: OpenRouter request failed (HTTP 404): No endpoints found for vendor/model-b.',
      '                               OpenRouter cannot run the chosen model. Choose another model, then run the check again.',
      '                               claude: Upstream error',
      '                               Answers from Claude are missing. Read the engine message for the cause, or try another engine.',
      '                               Run the check again: cnry run canonry-ai',
      'Next: see why the check failed and fix it: cnry run show check-1',
    ].join('\n'))

    // What the other engines answered comes first, and never hides the one that failed.
    const { aiVisibility } = failedCheck.tracks
    const partly: ProjectSetupDto = { ...failedCheck, complete: true, nextAction: 'open_project', tracks: { ...failedCheck.tracks, aiVisibility: {
      ...aiVisibility, state: 'partial', error: null, baselineRunId: 'check-1', result: finished.tracks.aiVisibility.result,
      failedEngines: aiVisibility.failedEngines!.filter(engine => engine.code === 'MODEL_UNAVAILABLE'),
    } } }
    const partlyCli = await invokeCliRead(['project', 'setup', 'canonry-ai'], partly, { pathname: SETUP_PATH })
    expect(partlyCli.stdout.split('\n').slice(2).map(line => line.trim())).toEqual([
      'AI Visibility     Partial results   Baseline · 6 answers from 2 engines',
      'Non-brand queries: mentioned in 2 of 2, cited in 1 of 2',
      'Branded queries: mentioned in 1 of 1, cited in 1 of 1',
      'openrouter:vendor/model-b: OpenRouter request failed (HTTP 404): No endpoints found for vendor/model-b.',
      'OpenRouter cannot run the chosen model. Choose another model, then run the check again.',
      'Run the check again: cnry run canonry-ai',
      'Next: read the results: cnry overview canonry-ai',
    ])

    // A partial check: what is missing, why, and the command that adds it, unless only a new check can.
    const limit = "Daily quota exceeded for gemini: 480 queries used today, limit is 500. This run needs 30 more. Allow more requests per day in the engine's settings, or run again after midnight UTC."
    const until = '2026-11-11T09:06:00.000Z'
    const skipped = { provider: 'openai', code: 'PROVIDER_BILLING' as const, message: `Not called: openai is out of credit. It is called again after ${until}.`, skipped: true, answers: 0, heldUntil: null }
    const noCredit = { provider: 'openai', code: 'PROVIDER_BILLING' as const, message: 'You exceeded your current quota.', skipped: false, answers: 0, heldUntil: until }
    const late = { provider: 'gemini', code: 'TIMEOUT' as const, message: 'Request timed out.', skipped: false, answers: 5 }
    const missing = { provider: 'openrouter:vendor/model-b', code: 'MODEL_UNAVAILABLE' as const, message: 'No endpoints found.', skipped: false, answers: 0 }
    const lateLine = (then: string) => `Gemini did not answer in time. ${then}If it keeps failing, check the engine's endpoint.`
    const fill = 'Fill in the missing answers: cnry run fill check-1'
    const again = 'Run the check again: cnry run canonry-ai'
    const force = 'Run the check without waiting: cnry run canonry-ai --force'
    const leftOut = `Checks leave it out until ${until}, or until a new key, model or endpoint is saved in its settings.`
    for (const [track, expected] of [
      [{ failedEngines: [skipped, late], fillable: true }, [`openai: ${skipped.message}`, 'gemini: Request timed out.', lateLine('Fill in the missing answers. '), fill, 'Or run the whole check again: cnry run canonry-ai']],
      // A fill asks an engine on hold too, where the next check would leave it out.
      [{ failedEngines: [noCredit], fillable: true, blockedBy: 'engines_failing' }, ['openai: You exceeded your current quota.', 'Your OpenAI account is out of credit. Add credit at OpenAI, then fill in the missing answers.', fill]],
      [{ failedEngines: [late, missing], fillable: true }, ['gemini: Request timed out.', lateLine('Run the check again. '), 'openrouter:vendor/model-b: No endpoints found.', 'OpenRouter cannot run the chosen model. Choose another model, then run the check again.', again]],
      [{ failedEngines: [late], error: limit }, ['gemini: Request timed out.', lateLine('Run the check again. '), limit, again]],
      // One location of three was stopped, so the next check asks all three.
      [{ failedEngines: null, error: '1 of 3 locations was cancelled.', runIds: ['check-1', 'check-2', 'check-3'] }, ['1 of 3 locations was cancelled.', `${again} --all-locations`]],
      // The next check would leave an engine on hold out, until its time comes.
      [{ failedEngines: [noCredit] }, ['openai: You exceeded your current quota.', 'Your OpenAI account is out of credit. Add credit at OpenAI.', leftOut, force]],
      [{ failedEngines: [{ ...skipped, heldUntil: until }], runIds: ['check-1', 'check-2'] }, [`openai: ${skipped.message}`, force.replace(' --force', ' --all-locations --force')]],
      [{ failedEngines: [{ ...skipped, heldUntil: until }, late] }, [`openai: ${skipped.message}`, 'gemini: Request timed out.', lateLine('Run the check again. '), again]],
      [{ failedEngines: [skipped] }, [`openai: ${skipped.message}`, again]],
      // What each engine needs is only known once the answers being added are in.
      [{ failedEngines: [noCredit], filling: true }, ['openai: You exceeded your current quota.', 'The missing answers are being added now. See how far it is: cnry run completeness check-1']],
      // What stops any check comes before the hold, which a forced check gets past.
      [{ failedEngines: [noCredit], blockedBy: 'no_queries' }, ['openai: You exceeded your current quota.', 'Your OpenAI account is out of credit. Add credit at OpenAI.', leftOut, 'Add queries to check.']],
      [{ failedEngines: [late], blockedBy: 'plan_unpublished' }, ['gemini: Request timed out.', lateLine('Run the check again. '), 'Publish the Advanced Measurement plan before running a check.']],
      // An older server does not say why answers are missing, so nothing says a hold is what keeps them away.
      [{ failedEngines: undefined }, []],
      // A completed check misses nothing, whatever stops the next one.
      [{ state: 'completed', failedEngines: null, blockedBy: 'plan_unpublished' }, []],
      [{ state: 'completed', failedEngines: null, blockedBy: 'engines_failing' }, []],
    ] as const) {
      const read = { ...partly, tracks: { ...partly.tracks, aiVisibility: { ...partly.tracks.aiVisibility, ...track, failedEngines: track.failedEngines && [...track.failedEngines] } } }
      const { stdout } = await invokeCliRead(['project', 'setup', 'canonry-ai'], read, { pathname: SETUP_PATH })
      expect(stdout.split('\n').slice(5, -1).map(line => line.trim())).toEqual(expected)
    }

    // A failed check no engine is named for tells its own reason, and a cancelled one leaves only the account that blocks the next.
    // With every engine on hold, only a forced check asks them.
    for (const [track, expected] of [
      [{ error: 'Server restarted while run was in progress' }, ['AI Visibility     Failed     The check did not finish. Server restarted while run was in progress', again, 'Next: see why the check failed and fix it: cnry run show check-1']],
      [{ error: 'openai: You exceeded your current quota.', failedEngines: [noCredit], blockedBy: 'engines_failing' }, ['AI Visibility     Failed     The check did not finish.', 'openai: You exceeded your current quota.', 'Your OpenAI account is out of credit. Add credit at OpenAI.', leftOut, 'Every AI engine it would ask keeps failing on its account.', force, 'Next: see why the check failed and fix it: cnry run show check-1']],
      [{ state: 'cancelled', error: null, blockedBy: 'engines_failing' }, ['AI Visibility     Cancelled   The check was cancelled.', 'Every AI engine it would ask keeps failing on its account.', "Next: fix the failing engine's key, access or billing, then save it: cnry settings provider <name> --api-key <key>"]],
    ] as const) {
      const read = { ...failedCheck, tracks: { ...failedCheck.tracks, aiVisibility: { ...aiVisibility, ...track, failedEngines: 'failedEngines' in track ? [...track.failedEngines] : null } } }
      const { stdout } = await invokeCliRead(['project', 'setup', 'canonry-ai'], read, { pathname: SETUP_PATH })
      expect(stdout.split('\n').slice(2).map(line => line.trim())).toEqual(expected)
    }
  })

  it('prints non-brand and branded results on their own lines, never pooled when they split', async () => {
    const cli = await invokeCliRead(['project', 'setup', 'canonry-ai'], finished, { pathname: SETUP_PATH })
    expect(cli.stdout).toBe([
      'Canonry (canonry.ai) · setup complete',
      '  Agent Readiness   Complete   Score 72/100 · 58 pages scored',
      '  AI Visibility     Complete   Baseline · 6 answers from 2 engines',
      '                               Non-brand queries: mentioned in 2 of 2, cited in 1 of 2',
      '                               Branded queries: mentioned in 1 of 1, cited in 1 of 1',
      'Next: read the results: cnry overview canonry-ai',
    ].join('\n'))

    // A later check is the latest, not the baseline.
    const later: ProjectSetupDto = { ...finished, tracks: { ...finished.tracks, aiVisibility: { ...finished.tracks.aiVisibility, baselineRunId: 'check-0' } } }
    const laterCli = await invokeCliRead(['project', 'setup', 'canonry-ai'], later, { pathname: SETUP_PATH })
    expect(laterCli.stdout.split('\n')[2]).toBe('  AI Visibility     Complete   Latest check · 6 answers from 2 engines')
  })

  it('says when a track repeats, or prints the command that repeats a finished one weekly', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-21T20:40:30.000Z') })
    onTestFinished(() => { vi.useRealTimers() })
    const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions
    let timeZone = 'America/New_York'
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockImplementation(function (this: Intl.DateTimeFormat) { return { ...resolvedOptions.call(this), timeZone } })
    const { agentReadiness, aiVisibility } = finished.tracks
    const lines = async (scan: Partial<typeof agentReadiness>, check: Partial<typeof aiVisibility>) => {
      const setup: ProjectSetupDto = { ...finished, tracks: { agentReadiness: { ...agentReadiness, ...scan }, aiVisibility: { ...aiVisibility, ...check } } }
      const cli = await invokeCliRead(['project', 'setup', 'canonry-ai'], setup, { pathname: SETUP_PATH })
      return cli.stdout.split('\n').map(line => line.trim()).filter(line => /repeat/i.test(line))
    }
    const weekly = '--create-only --every-days 7 --start-date 2026-12-28 --at 15:40 --timezone America/New_York'
    const scan = `cnry schedule set canonry-ai --kind site-audit ${weekly} --check-dead-links`
    const check = `cnry schedule set canonry-ai ${weekly}`
    expect(await lines({ schedule: null, schedulePageLimit: null }, { schedule: null })).toEqual([
      `Repeat weekly, scanning the full site (up to 50,000 pages): ${scan}`,
      `Repeat weekly, asking gemini, openai your 3 queries, using your provider account: ${check}`,
    ])
    expect((await lines({ schedule: null, schedulePageLimit: 2500 }, {}))).toEqual([`Repeat weekly, scanning up to 2,500 pages: ${scan}`])

    // The printed commands run as they are, and save what the dashboard's button saves.
    vi.stubEnv('CANONRY_STORED_ONLY', '')
    const saved: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const request = input instanceof Request ? input : new Request(input, init)
      const body = await request.json() as Record<string, unknown>
      saved.push(body)
      return Response.json({ id: 's', projectId: 'p', kind: 'answer-visibility', cronExpr: '', enabled: true, providers: [], createdAt: '', updatedAt: '', ...body })
    }))
    for (const command of [scan, check]) {
      const ran = await invokeCli(command.split(' ').slice(1))
      expect(ran.exitCode, `${command}: ${ran.stderr}`).toBeUndefined()
    }
    const recurrence = { everyDays: 7, startDate: '2026-12-28', time: '15:40' }
    expect(saved).toEqual([
      { kind: 'site-audit', recurrence, timezone: 'America/New_York', siteAudit: { checkDeadLinks: true, includeGeo: false, includeAgentSkills: true }, expectedUpdatedAt: null },
      { recurrence, timezone: 'America/New_York', expectedUpdatedAt: null },
    ])

    const on = { enabled: true, preset: null, cronExpr: '', recurrence, timezone: 'America/New_York', nextRunAt: '2026-12-28T20:40:00.000Z' }
    const paused = { ...on, enabled: false, nextRunAt: null }
    const onAndPaused = [
      'Repeat paused. Turn it on: cnry schedule enable canonry-ai --kind site-audit',
      'Repeats. Next check: 2026-12-28 15:40 (-05:00) / 20:40Z',
    ]
    expect(await lines({ schedule: paused }, { schedule: on })).toEqual(onAndPaused)
    // What repeats is there whatever the latest run came to. Only a finished one is worth offering to repeat.
    for (const state of ['failed', 'cancelled', 'not_started'] as const) {
      expect(await lines({ state, result: null, schedule: paused }, { state, result: null, schedule: on }), state).toEqual(onAndPaused)
      expect(await lines({ state, result: null, schedule: null, schedulePageLimit: null }, { state, result: null, schedule: null }), state).toEqual([])
    }
    // A run under way says so itself.
    for (const state of ['queued', 'running'] as const) {
      expect(await lines({ state, result: null, schedule: paused }, { state, result: null, schedule: on }), state).toEqual([])
    }
    // Nothing to compare with, or a check that would fail every week: no offer. A Local model server spends no account.
    expect(await lines({ schedule: null, schedulePageLimit: null, result: { score: null, pagesScored: 0 } }, { schedule: null, blockedBy: 'no_engine' })).toEqual([])
    expect(await lines({}, { schedule: null, mode: 'advanced', engines: ['local'] })).toEqual([
      `Repeat weekly, running your measurement plan on local (6 answers last time): ${check}`,
    ])
    // A computer that cannot tell its zone names one no calendar has, which the save would refuse.
    timeZone = 'Etc/Unknown'
    expect((await lines({}, { schedule: null }))[0]).toContain(' --start-date 2026-12-28 --at 20:40 --timezone UTC')
  })

  it('exits 1 for an unknown project and 2 when the server fails', async () => {
    const missing = await invokeCliRead(['project', 'setup', 'canonry-ai', '--format', 'json'],
      { error: { code: 'NOT_FOUND', message: 'Project "canonry-ai" not found' } }, { pathname: SETUP_PATH, status: 404 })
    expect(missing.exitCode).toBe(1)
    expect(missing.stdout).toBe('')
    expect(missing.stderr).toContain('NOT_FOUND')

    const broken = await invokeCliRead(['project', 'setup', 'canonry-ai', '--format', 'json'],
      { error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } }, { pathname: SETUP_PATH, status: 500 })
    expect(broken.exitCode).toBe(2)
    expect(broken.stdout).toBe('')
  })
})
