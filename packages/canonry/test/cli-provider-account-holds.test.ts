import { mockApiClient } from './helpers/mock-api-client.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { querySnapshotDtoSchema, skippedProviderRunError, type ProviderAccountStreak, type RunAdmissionDto, type RunDetailDto } from '@canonry/canonry-contracts'

// What the CLI prints about providers held back because they keep failing on
// their accounts: the next sweep's admission in `canonry status`, and a run's
// skipped providers in `canonry run` and `canonry run show`. A refused
// scheduled sweep leaves no run, so these lines are the only CLI trace of it.

const mockGetProject = vi.fn()
const mockGetLatestRun = vi.fn()
const mockTriggerRun = vi.fn()

mockApiClient(() => ({
  getProject: mockGetProject,
  getStatus: vi.fn().mockResolvedValue({ projects: [] }),
  getLatestRun: mockGetLatestRun,
  triggerRun: mockTriggerRun,
}))

const { showStatus } = await import('../src/commands/status.js')
const { printRunDetail, triggerRun } = await import('../src/commands/run.js')

const OPENAI: ProviderAccountStreak = {
  code: 'PROVIDER_BILLING',
  consecutiveRuns: 10,
  since: '2026-10-01T00:00:00.000Z',
  latestRunId: 'run-9',
  retryAfter: '2026-10-08T09:00:00.000Z',
}
const CLAUDE: ProviderAccountStreak = { ...OPENAI, code: 'PROVIDER_AUTH' }
const OPENAI_LINE = 'openai (PROVIDER_BILLING): failed on its account in each of its last 10 runs; called again after 2026-10-08T09:00:00.000Z'
const FIX_LINE = "Fix the key, access or billing in the provider's console. Saving a new key, model or endpoint (`canonry settings provider <name> --api-key <key>`, or `--model <model>` or `--base-url <url>` in place of the key) retries at once; `canonry run 'acme co' --force` calls every provider now."

const RUN: RunDetailDto = {
  id: 'run-10',
  projectId: 'p-1',
  kind: 'answer-visibility',
  status: 'partial',
  trigger: 'scheduled',
  createdAt: '2026-10-07T09:00:00.000Z',
}

async function captured(fn: () => Promise<void> | void): Promise<string[]> {
  const lines: string[] = []
  const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.join(' ')) })
  try {
    await fn()
  } finally {
    spy.mockRestore()
  }
  return lines.join('\n').split('\n')
}

function statusWith(admission: RunAdmissionDto | undefined, manualAdmission?: RunAdmissionDto) {
  mockGetProject.mockResolvedValue({ id: 'p-1', name: 'acme co', displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en' })
  mockGetLatestRun.mockResolvedValue({ totalRuns: 10, run: RUN, ...(admission ? { admission } : {}), ...(manualAdmission ? { manualAdmission } : {}) })
}

afterEach(() => { vi.clearAllMocks() })

describe('canonry status', () => {
  it('says when the next sweep is refused, with every held provider and the way out', async () => {
    statusWith({ refused: true, retryAfter: OPENAI.retryAfter, providers: { claude: CLAUDE, openai: OPENAI } })
    const lines = await captured(() => showStatus('acme co'))
    const tail = lines.slice(lines.findIndex(line => line.includes('Next sweep')))
    expect(tail).toEqual([
      '  Next sweep: refused (PROVIDERS_FAILING). Every provider it would call keeps failing on its account; scheduled sweeps skip their slots until 2026-10-08T09:00:00.000Z.',
      '    claude (PROVIDER_AUTH): failed on its account in each of its last 10 runs; called again after 2026-10-08T09:00:00.000Z',
      `    ${OPENAI_LINE}`,
      `  ${FIX_LINE}`,
    ])
  })

  it('names the provider a sweep would skip', async () => {
    statusWith({ refused: false, retryAfter: null, providers: { openai: OPENAI } })
    const lines = await captured(() => showStatus('acme co'))
    expect(lines).toContain('  Next sweep: skips a provider that keeps failing on its account; the rest run.')
    expect(lines).toContain(`    ${OPENAI_LINE}`)
  })

  it('prints nothing about admission while every provider is called, or from a server without it', async () => {
    for (const admission of [{ refused: false, retryAfter: null, providers: {} }, undefined]) {
      statusWith(admission)
      const lines = await captured(() => showStatus('acme co'))
      expect(lines.some(line => line.includes('Next sweep') || line.includes('--force'))).toBe(false)
    }
  })

  it('puts the API admission in its JSON as sent, and leaves it out for a server without it', async () => {
    const admission: RunAdmissionDto = { refused: true, retryAfter: OPENAI.retryAfter, providers: { openai: OPENAI } }
    statusWith(admission)
    expect(JSON.parse((await captured(() => showStatus('acme co', 'json'))).join('\n')).admission).toEqual(admission)

    statusWith(undefined)
    expect(JSON.parse((await captured(() => showStatus('acme co', 'json'))).join('\n'))).not.toHaveProperty('admission')
  })

  it('preserves manual admission in JSON and distinguishes it from a healthy narrower schedule', async () => {
    const admission: RunAdmissionDto = { refused: false, retryAfter: null, providers: {} }
    const manualAdmission: RunAdmissionDto = { refused: false, retryAfter: null, providers: { openai: OPENAI } }
    statusWith(admission, manualAdmission)
    expect(JSON.parse((await captured(() => showStatus('acme co', 'json'))).join('\n'))).toMatchObject({ admission, manualAdmission })
    const lines = await captured(() => showStatus('acme co'))
    expect(lines.slice(lines.indexOf('  Scheduled sweep: no providers held back.'))).toEqual([
      '  Scheduled sweep: no providers held back.',
      '  Manual sweep: skips a provider that keeps failing on its account; the rest run.',
      `    ${OPENAI_LINE}`,
      `  ${FIX_LINE}`,
    ])
  })

  it('does not tell a manual sweep it is refused when only the narrower schedule is refused', async () => {
    statusWith(
      { refused: true, retryAfter: OPENAI.retryAfter, providers: { openai: OPENAI } },
      { refused: false, retryAfter: null, providers: { openai: OPENAI } },
    )
    const lines = await captured(() => showStatus('acme co'))
    expect(lines).toContain('  Scheduled sweep: refused (PROVIDERS_FAILING). Every provider it would call keeps failing on its account; scheduled sweeps skip their slots until 2026-10-08T09:00:00.000Z.')
    expect(lines).toContain('  Manual sweep: skips a provider that keeps failing on its account; the rest run.')
    expect(lines.filter(line => line.includes(FIX_LINE))).toHaveLength(1)
  })

  it('keeps the existing single decision when scheduled and manual admission match', async () => {
    const admission: RunAdmissionDto = { refused: true, retryAfter: OPENAI.retryAfter, providers: { claude: CLAUDE, openai: OPENAI } }
    statusWith(admission, { ...admission, providers: { openai: { ...OPENAI }, claude: { ...CLAUDE } } })
    const lines = await captured(() => showStatus('acme co'))
    expect(lines.some(line => line.includes('Next sweep: refused (PROVIDERS_FAILING)'))).toBe(true)
    expect(lines.some(line => line.includes('Scheduled sweep:') || line.includes('Manual sweep:'))).toBe(false)
  })
})

describe('a run that skipped a provider', () => {
  it('canonry run show says what to do under each engine that failed, and prints one Skipped line instead of the skip entry', async () => {
    const lines = await captured(() => printRunDetail({
      ...RUN,
      skippedProviders: { openai: OPENAI },
      error: { providers: { openai: skippedProviderRunError('openai', OPENAI), gemini: { message: 'Request timed out.', code: 'TIMEOUT' },
        'openrouter:vendor/model-a': { message: 'OpenRouter request failed (HTTP 404): No endpoints found for vendor/model-a.', code: 'MODEL_UNAVAILABLE' },
        // Stored before engines' failures had a kind.
        claude: { message: 'Upstream error' },
        // Its key answered another query, so it is not the key.
        perplexity: { message: '403 Your input was flagged.', code: 'PROVIDER_AUTH' } } },
      snapshots: [querySnapshotDtoSchema.parse({ id: 'answer', runId: RUN.id, queryId: 'query', query: 'best widgets', provider: 'perplexity', citationState: 'cited', createdAt: '2026-10-07T09:00:00.000Z' })],
    }))
    expect(lines).toContain(`  Skipped:  ${OPENAI_LINE}`)
    // The answers follow after a blank line.
    expect(lines.slice(lines.indexOf('  Error (gemini): Request timed out.'), lines.indexOf(''))).toEqual([
      '  Error (gemini): Request timed out.',
      "    Gemini did not answer in time. Run the check again. If it keeps failing, check the engine's endpoint.",
      '  Error (openrouter:vendor/model-a): OpenRouter request failed (HTTP 404): No endpoints found for vendor/model-a.',
      '    OpenRouter cannot run the chosen model. Choose another model, then run the check again.',
      '  Error (claude): Upstream error',
      '  Error (perplexity): 403 Your input was flagged.',
      '    Perplexity refused some requests but answered others. Read the engine message for the cause.',
    ])
    expect(lines.some(line => line.includes('(openai)') || line.includes('Your OpenAI account'))).toBe(false)
  })

  it('canonry run show asks for no new check when the missing answers may still be added to a measurement plan run', async () => {
    const error = { providers: { gemini: { message: '429 Too many requests', code: 'RATE_LIMITED' as const } } }
    const partial = async (measurementPlanVersionId: string | null) => (await captured(() => printRunDetail({ ...RUN, status: 'partial', measurementPlanVersionId, error })))
      .filter(line => /Error|limited|Missing/.test(line))
    expect(await partial('plan-1')).toEqual([
      '  Error (gemini): 429 Too many requests',
      '    Gemini limited the requests. Wait a few minutes.',
      `  Missing answers: \`canonry run completeness ${RUN.id}\` says whether they can still be filled in.`,
    ])
    expect(await partial(null)).toEqual(['  Error (gemini): 429 Too many requests', '    Gemini limited the requests. Wait a few minutes, then run the check again.'])
  })

  it('canonry run show lists the engines a running run has failing so far', async () => {
    const lines = await captured(() => printRunDetail({
      ...RUN,
      status: 'running',
      providerFailures: {
        'openrouter:google/gemini-3.8-flash': { message: 'OpenRouter request failed (HTTP 402): Insufficient credits.', failedQueries: 2, stopped: true },
        gemini: { message: 'Request timed out.', failedQueries: 1, stopped: false },
      },
    }))
    expect(lines).toContain('  Failing:  openrouter:google/gemini-3.8-flash: 2 queries failed, no longer called this run. OpenRouter request failed (HTTP 402): Insufficient credits.')
    expect(lines).toContain('  Failing:  gemini: 1 query failed. Request timed out.')
  })

  it('canonry run says which providers the queued run will not call', async () => {
    mockTriggerRun.mockResolvedValue({ ...RUN, status: 'queued', skippedProviders: { openai: OPENAI } })
    const lines = await captured(() => triggerRun('acme co'))
    expect(lines.slice(lines.indexOf('Not calling a provider that keeps failing on its account:'))).toEqual([
      'Not calling a provider that keeps failing on its account:',
      `  ${OPENAI_LINE}`,
      FIX_LINE,
    ])
  })
})
