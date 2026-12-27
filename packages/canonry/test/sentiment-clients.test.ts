import { mockApiClient } from './helpers/mock-api-client.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aggregateSentiment, sentimentEvidencePageSchema, sentimentSummarySchema, type SentimentOutcome } from '@canonry/canonry-contracts'
import { sentimentFixtureSummary } from '../../contracts/test/fixtures/sentiment.js'
import { SENTIMENT_CLI_COMMANDS } from '../src/cli-commands/sentiment.js'
import { CRITICIZED_PROPERTIES_TITLE } from '../src/commands/sentiment.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'
import { CliError, printCliError } from '../src/cli-error.js'

const client = {
  getSentiment: vi.fn(), getSentimentSettings: vi.fn(), configureSentiment: vi.fn(), getSentimentEvidence: vi.fn(),
  compareSentiment: vi.fn(), previewSentimentBackfill: vi.fn(), submitSentimentBackfill: vi.fn(), listSentimentJobs: vi.fn(), getSentimentJob: vi.fn(),
}
mockApiClient(() => client)
afterEach(() => vi.restoreAllMocks())

async function invoke(argv: string[], data: unknown, method: keyof typeof client, format: 'json' | 'jsonl' | 'text' = 'json') {
  client[method].mockResolvedValue(data)
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  log.mockClear()
  try {
    await dispatchRegisteredCommand(['sentiment', ...argv], format, SENTIMENT_CLI_COMMANDS)
    return log.mock.calls.map(call => call.join(' ')).join('\n')
  } finally {
    log.mockRestore()
  }
}

/** A branded property breakdown row aggregated from exact outcomes, as the server builds it. */
function propertyRow(key: string, label: string, outcomes: SentimentOutcome[]) {
  const items = outcomes.map((outcome, i) => ({ assessmentId: `${key}-assessment-${i}`, sourceSnapshotId: `${key}-snapshot-${i}`, outcome }))
  return { ...aggregateSentiment(items), reason: null, dimension: 'property' as const, key, label, queryClass: 'branded' as const }
}

describe('sentiment CLI transport contract', () => {
  it('preserves the canonical partial fixture without recomputing rates', async () => {
    const output = await invoke(['demo'], sentimentFixtureSummary, 'getSentiment')
    expect(JSON.parse(output)).toEqual(sentimentFixtureSummary)
  })
  it.each(['disabled', 'processing', 'failed', 'canceled', 'not-measured'] as const)('preserves unavailable %s without coercing nulls', async state => {
    const fixture = { ...sentimentFixtureSummary, state, score: { ...sentimentFixtureSummary.score, favorableRate: null, interval: null } }
    expect(JSON.parse(await invoke(['demo'], fixture, 'getSentiment'))).toEqual(fixture)
  })
  it('passes every identity-bearing Advanced filter to evidence', async () => {
    await invoke(['evidence', 'demo', '--run-id', 'run', '--revision', '4', '--mode', 'advanced', '--query-class', 'branded', '--query-id', 'frozen-query', '--scope', 'property', '--scope-key', 'p', '--market-key', 'market', '--provider', 'openai', '--model', 'gpt-test', '--location', 'NY', '--evaluation-definition-id', 'def', '--assessment-id', 'frozen-assessment', '--cursor', 'cursor', '--limit', '12'], { items: [], nextCursor: null }, 'getSentimentEvidence')
    expect(client.getSentimentEvidence).toHaveBeenLastCalledWith('demo', {
      runId: 'run', revision: 4, mode: 'advanced', queryClass: 'branded', queryId: 'frozen-query', scope: 'property', scopeKey: 'p', marketKey: 'market', provider: 'openai', model: 'gpt-test', location: 'NY', evaluationDefinitionId: 'def', assessmentId: 'frozen-assessment', cursor: 'cursor', limit: 12,
    })
  })
  it('preserves an exact grouped run selection across summary and paginated evidence reads', async () => {
    const runIds = ['run-bayside', 'run-harbor']
    const fixture = { ...sentimentFixtureSummary, selection: { ...sentimentFixtureSummary.selection, runId: null, runIds, queryClass: 'non-brand' } }
    const flags = ['demo', '--run-ids', runIds[0], '--run-ids', runIds[1], '--query-class', 'non-brand']
    expect(JSON.parse(await invoke(flags, fixture, 'getSentiment'))).toEqual(fixture)
    expect(client.getSentiment).toHaveBeenLastCalledWith('demo', { mode: 'auto', scope: 'project', queryClass: 'non-brand', runIds, queryLimit: 25 })
    const page = { state: fixture.state, selection: fixture.selection, items: [], nextCursor: 'next' }
    expect(JSON.parse(await invoke(['evidence', ...flags, '--evaluation-definition-id', 'frozen-definition', '--cursor', 'cursor', '--limit', '7'], page, 'getSentimentEvidence'))).toEqual(page)
    expect(client.getSentimentEvidence).toHaveBeenLastCalledWith('demo', { mode: 'auto', scope: 'project', queryClass: 'non-brand', runIds, evaluationDefinitionId: 'frozen-definition', cursor: 'cursor', limit: 7 })
  })
  it.each([
    ['comma-separated', ['--outcome', 'mixed,unfavorable']],
    ['repeated', ['--outcome', 'mixed', '--outcome', 'unfavorable']],
    ['spaced', ['--outcome', 'mixed, unfavorable']],
  ])('passes a %s --outcome filter to evidence as the contracts outcome array', async (_shape, flags) => {
    await invoke(['evidence', 'demo', '--query-class', 'branded', '--scope', 'property', '--scope-key', 'property-a', ...flags], { items: [], nextCursor: null }, 'getSentimentEvidence')
    expect(client.getSentimentEvidence).toHaveBeenLastCalledWith('demo', { mode: 'auto', queryClass: 'branded', scope: 'property', scopeKey: 'property-a', outcome: ['mixed', 'unfavorable'], limit: 50 })
  })
  it('sends no outcome filter when --outcome is omitted', async () => {
    await invoke(['evidence', 'demo', '--query-class', 'non-brand'], { items: [], nextCursor: null }, 'getSentimentEvidence')
    expect(client.getSentimentEvidence).toHaveBeenLastCalledWith('demo', { mode: 'auto', queryClass: 'non-brand', scope: 'project', limit: 50 })
    expect(client.getSentimentEvidence.mock.lastCall?.[1].outcome).toBeUndefined()
  })
  it('names the server-applied outcome filter on the evidence page and keeps it in JSON', async () => {
    const page = sentimentEvidencePageSchema.parse({ state: 'complete', selection: { ...sentimentFixtureSummary.selection, outcome: ['mixed', 'unfavorable'] }, items: [], nextCursor: null })
    const flags = ['evidence', 'demo', '--outcome', 'unfavorable,mixed']
    const text = (await invoke(flags, page, 'getSentimentEvidence', 'text')).split('\n')
    expect(text).toEqual(['branded sentiment evidence: complete · definition definition-fixture · outcomes mixed, unfavorable'])
    expect(JSON.parse(await invoke(flags, page, 'getSentimentEvidence'))).toEqual(page)
    // A person reads the quote without the answer's Markdown; JSON keeps the stored text.
    const span = { id: 's1', text: '**Slow replies:** callers wait a week.', start: 0, end: 38 }
    const quoted = { ...page, items: [{ subject: { displayName: 'Demo' }, outcome: 'mixed', context: { provider: 'gemini' }, runId: 'run', reason: null, sourceText: span.text, conclusion: [span], complaint: [span] }] }
    const printed = await invoke(flags, quoted, 'getSentimentEvidence', 'text')
    expect(printed).toContain('Conclusion [0:38]: Slow replies: callers wait a week.')
    expect(printed).toContain('Complaint [0:38]: Slow replies: callers wait a week.')
    expect(JSON.parse(await invoke(flags, quoted, 'getSentimentEvidence')).items[0].conclusion[0].text).toBe(span.text)
    // An unfiltered page prints no outcome clause.
    const unfiltered = { ...page, selection: sentimentFixtureSummary.selection }
    expect((await invoke(['evidence', 'demo'], unfiltered, 'getSentimentEvidence', 'text')).split('\n')).toEqual(['branded sentiment evidence: complete · definition definition-fixture'])
  })
  it('prints the server-ranked most criticized properties in its order with exact counts', async () => {
    const propertyA = propertyRow('property-a', 'Property A', ['mixed', 'unfavorable', 'unfavorable', 'unfavorable'])
    const propertyB = propertyRow('property-b', 'Property B', ['favorable', 'mixed', 'mixed'])
    const propertyC = propertyRow('property-c', 'Property C', ['favorable', 'favorable'])
    // Deliberately not the order the counts would give: the CLI prints the server's ranking and
    // never re-ranks; a key with no breakdown row is skipped, so 2 of the server's 7 are listed.
    const fixture = sentimentSummarySchema.parse({ ...sentimentFixtureSummary, breakdowns: [propertyA, propertyB, propertyC], criticizedProperties: { total: 7, keys: ['property-b', 'property-a', 'property-gone'] } })
    const lines = (await invoke(['demo'], fixture, 'getSentiment', 'text')).split('\n')
    const title = lines.indexOf(`${CRITICIZED_PROPERTIES_TITLE}: 2 of 7`)
    expect(title).toBeGreaterThan(lines.indexOf('property Property C · branded: 100% favorable · 2 of 2 judged'))
    expect(lines.slice(title, title + 3)).toEqual([
      'Most criticized properties: 2 of 7',
      '  Property B (property-b): 1 favorable · 2 mixed · 0 unfavorable · 3 judged',
      '  Property A (property-a): 0 favorable · 1 mixed · 3 unfavorable · 4 judged',
    ])
    expect(lines.join('\n')).not.toContain('property-gone')
    expect(lines.join('\n')).not.toContain('Property C (property-c)')
    // JSON is the API response, ranking included.
    expect(JSON.parse(await invoke(['demo'], fixture, 'getSentiment'))).toEqual(fixture)
  })
  it.each([
    ['absent (older server or non-brand read)', undefined],
    ['empty (one Property or none criticized)', { total: 0, keys: [] }],
    ['unmatched keys', { total: 1, keys: ['property-gone'] }],
  ])('prints no most criticized properties section when the ranking is %s', async (_case, criticizedProperties) => {
    const fixture = sentimentSummarySchema.parse({ ...sentimentFixtureSummary, breakdowns: [propertyRow('property-a', 'Property A', ['unfavorable'])], ...(criticizedProperties ? { criticizedProperties } : {}) })
    expect(await invoke(['demo'], fixture, 'getSentiment', 'text')).not.toContain(CRITICIZED_PROPERTIES_TITLE)
  })
  it('passes summary paging, detail and node flags, and prints the next query and attempt cursors', async () => {
    const row = { queryId: 'frozen-query', executionNodeKey: 'node-a', queryText: 'Which apartments are good?', queryClass: 'branded', sourceSnapshotIds: ['frozen-snapshot'], locations: [], assessments: [], state: 'complete', reason: null, provisional: false, coverage: sentimentFixtureSummary.coverage, score: sentimentFixtureSummary.score }
    const fixture = sentimentSummarySchema.parse({ ...sentimentFixtureSummary, queries: [row], queryPage: { total: 3, limit: 1, nextCursor: 'next-rows' } })
    const output = await invoke(['demo', '--include', 'assessments,locations', '--query-limit', '1', '--query-cursor', 'rows', '--execution-node-key', 'node-a'], fixture, 'getSentiment', 'text')
    expect(client.getSentiment).toHaveBeenLastCalledWith('demo', { mode: 'auto', scope: 'project', queryClass: 'branded', include: ['assessments', 'locations'], queryLimit: 1, queryCursor: 'rows', executionNodeKey: 'node-a' })
    expect(output).toContain('Query frozen-query · node node-a · Which apartments are good?')
    expect(output).toContain('Query rows: 1 of 3')
    expect(output).toContain('Next query cursor: next-rows')
    await expect(invoke(['demo', '--include', 'answers'], fixture, 'getSentiment')).rejects.toThrow()
    const receipt = { id: 'job', projectId: 'p', origin: 'automatic', state: 'complete', enablementEpoch: 1, evaluationDefinitionId: 'def', selection: { mode: 'auto', queryClass: 'branded', scope: 'project', runId: 'r' }, createdAt: 't', updatedAt: 't', counts: { ...sentimentFixtureSummary.coverage.counts }, selected: 1, cancellationReason: null, attemptCount: 3, nextAttemptCursor: 'older', attempts: [{ id: 'a3', workItemId: 'w', dispatchedAt: 't', completedAt: 't', returnedModel: 'jev-1.13.0', usage: { kind: 'reported', inputTokens: 10, outputTokens: 1 }, errorCode: null }] }
    const jobOutput = await invoke(['job', 'demo', 'job', '--attempt-limit', '1', '--attempt-cursor', 'newer'], receipt, 'getSentimentJob', 'text')
    expect(client.getSentimentJob).toHaveBeenLastCalledWith('demo', 'job', { attemptLimit: 1, attemptCursor: 'newer' })
    expect(jobOutput).toContain('Attempts: 1 shown of 3, newest first')
    expect(jobOutput).toContain('Next attempt cursor: older')
    const { attempts: _attempts, nextAttemptCursor: _next, ...listed } = receipt
    expect(await invoke(['jobs', 'demo'], { jobs: [listed] }, 'listSentimentJobs', 'text')).toContain('job: complete · automatic · 1 selected · 3 attempts · def')
  })
  it('previews an explicit run selection and submits only its token and idempotency key', async () => {
    await invoke(['backfill', 'demo', '--preview', '--query-class', 'non-brand', '--run-id', 'r1', '--run-id', 'r2'], { eligibleAssessments: 2 }, 'previewSentimentBackfill')
    expect(client.previewSentimentBackfill).toHaveBeenLastCalledWith('demo', expect.objectContaining({ runIds: ['r1', 'r2'], queryClass: 'non-brand' }))
    const receipt = { id: 'job', state: 'pending' }
    expect(JSON.parse(await invoke(['backfill', 'demo', '--preview-token', 'frozen', '--idempotency-key', 'key'], receipt, 'submitSentimentBackfill'))).toEqual(receipt)
    expect(client.submitSentimentBackfill).toHaveBeenLastCalledWith('demo', { previewToken: 'frozen', idempotencyKey: 'key' })
  })
  it.each([
    ['demo', '--run-id', 'r1', '--run-ids', 'r2'], ['evidence', 'demo', '--run-id', 'r1', '--run-ids', 'r2'],
    ['compare', 'demo', '--from-run-id', 'r1', '--to-run-id', 'r2', '--run-ids', 'r3'], ['backfill', 'demo', '--preview', '--run-ids', 'r1'],
    ['configure', 'demo'], ['configure', 'demo', '--enabled', 'maybe'],
    ['configure', 'demo', '--preset', 'default'], ['configure', 'demo', '--custom-themes', '[]'],
    ['backfill', 'demo', '--preview'], ['backfill', 'demo', '--preview-token', 'token'],
    ['backfill', 'demo', '--preview', '--query-class', 'branded', '--run-id', 'run', '--preview-token', 'token'],
    ['backfill', 'demo', '--preview', '--query-class', 'all', '--run-id', 'run'],
    ['backfill', 'demo', '--preview-token', 'token', '--idempotency-key', 'key', '--run-id', 'run'],
    ['compare', 'demo', '--from-run-id', 'r1'], ['evidence', 'demo', '--limit', '1oops'],
    ['evidence', 'demo', '--outcome', 'positive'], ['evidence', 'demo', '--outcome', 'mixed,positive'], ['evidence', 'demo', '--outcome', ''], ['evidence', 'demo', '--outcome', ','],
    ['demo', '--outcome', 'mixed'], ['compare', 'demo', '--from-run-id', 'a', '--to-run-id', 'b', '--outcome', 'mixed'],
  ])('rejects invalid explicit arguments: %j', async (...argv) => {
    await expect(dispatchRegisteredCommand(['sentiment', ...argv], 'json', SENTIMENT_CLI_COMMANDS)).rejects.toBeInstanceOf(CliError)
  })
  it('requires an explicit query class for a backfill preview and names both classes', async () => {
    client.previewSentimentBackfill.mockClear()
    for (const argv of [['backfill', 'demo', '--preview', '--run-id', 'r1'], ['backfill', 'demo', '--preview', '--from', '2026-09-01T00:00:00Z', '--to', '2026-09-02T00:00:00Z']]) {
      const failure = dispatchRegisteredCommand(['sentiment', ...argv], 'json', SENTIMENT_CLI_COMMANDS)
      await expect(failure).rejects.toBeInstanceOf(CliError)
      await expect(failure).rejects.toMatchObject({ message: expect.stringContaining('--query-class branded or --query-class non-brand') })
    }
    expect(client.previewSentimentBackfill).not.toHaveBeenCalled()
    for (const queryClass of ['branded', 'non-brand'] as const) {
      await invoke(['backfill', 'demo', '--preview', '--query-class', queryClass, '--run-id', 'r1'], { eligibleAssessments: 1 }, 'previewSentimentBackfill')
      expect(client.previewSentimentBackfill).toHaveBeenLastCalledWith('demo', { mode: 'auto', scope: 'project', queryClass, runIds: ['r1'] })
    }
  })
  it('prints the interval with the shared percent format', async () => {
    const output = await invoke(['demo'], sentimentFixtureSummary, 'getSentiment', 'text')
    expect(sentimentFixtureSummary.score.interval).toEqual({ low: 0.2307, high: 0.8824 })
    expect(output).toContain('Wilson 95% interval: 23.1% to 88.2%')
    expect(output).not.toContain('0.2307')
  })
  it('preserves server display values, denominator and uncertainty without theme output', async () => {
    const fixture = { ...sentimentFixtureSummary, coverage: { ...sentimentFixtureSummary.coverage, eligibleAssessments: 17, unadmittedAssessments: 7 }, score: { ...sentimentFixtureSummary.score, favorableDisplay: '61%' } }
    const output = await invoke(['demo'], fixture, 'getSentiment', 'text')
    expect(output).toContain('61%')
    expect(output).toContain('5 of 10')
    expect(output).toContain('Branded')
    expect(output).toContain('provisional')
    expect(output).not.toContain('Theme')
    expect(output).toContain('favorable / (favorable + mixed + unfavorable)')
    expect(output).toContain('17 eligible assessments · 7 not yet admitted')
    expect(output).toContain(fixture.score.limitation)
  })
  it('prints the server share of answers rated beside the assessments judged, as the dashboard Rated column does', async () => {
    expect(sentimentFixtureSummary.coverage).toMatchObject({ judged: 5, selected: 10, eligibleAnswers: 10, ratedAnswers: 5, ratedAnswerRate: 0.5 })
    const coverage = { ...sentimentFixtureSummary.coverage, selected: 1, eligibleAssessments: 2, unadmittedAssessments: 1, judged: 1, distinctSourceAnswers: 1, eligibleAnswers: 2, ratedAnswers: 1, ratedAnswerRate: 0.5 }
    const output = await invoke(['demo'], { ...sentimentFixtureSummary, coverage }, 'getSentiment', 'text')
    // One of two eligible answers rated: 50.0%, never the 1 of 1 judged over selected.
    expect(output).toContain('Rated: 50.0% · 1 of 2 answers rated')
    expect(output).toContain('1 of 1 assessments judged · 1 admitted source answers')
    // The JSON carries the same fields the dashboard reads.
    expect(JSON.parse(await invoke(['demo'], { ...sentimentFixtureSummary, coverage }, 'getSentiment')).coverage).toMatchObject({ eligibleAnswers: 2, ratedAnswers: 1, ratedAnswerRate: 0.5 })
    // Before admission the eligible answers still count: a measured 0%.
    const before = await invoke(['demo'], { ...sentimentFixtureSummary, coverage: { ...coverage, selected: 0, judged: 0, ratedAnswers: 0, ratedAnswerRate: 0 } }, 'getSentiment', 'text')
    expect(before).toContain('Rated: 0% · 0 of 2 answers rated')
    expect(await invoke(['demo'], { ...sentimentFixtureSummary, coverage: { ...coverage, eligibleAnswers: 1, ratedAnswers: 1, ratedAnswerRate: 1 } }, 'getSentiment', 'text')).toContain('Rated: 100% · 1 of 1 answer rated')
    expect(await invoke(['demo'], { ...sentimentFixtureSummary, coverage: { ...coverage, eligibleAnswers: 0, ratedAnswers: 0, ratedAnswerRate: null } }, 'getSentiment', 'text')).toContain('Rated: no answers yet')
    // Withheld while sentiment is off: no share and no rated count.
    const off = await invoke(['demo'], { ...sentimentFixtureSummary, state: 'disabled', coverage: { ...coverage, judged: 0, ratedAnswers: 0, ratedAnswerRate: null } }, 'getSentiment', 'text')
    expect(off).toContain('Rated: Unavailable · 2 eligible answers')
    // A server older than the answer fields prints no Rated line rather than a client-side division.
    const { eligibleAnswers: _eligible, ratedAnswers: _rated, ratedAnswerRate: _rate, ...older } = coverage
    expect(await invoke(['demo'], { ...sentimentFixtureSummary, coverage: older }, 'getSentiment', 'text')).not.toContain('Rated:')
  })
  it.each(['branded', 'non-brand'] as const)('preserves %s per-query JSON and prints the server-owned favorable display', async queryClass => {
    const query = { queryId: 'frozen-query', queryText: 'Which apartments are good?', queryClass, sourceSnapshotIds: ['frozen-snapshot'], locations: [], assessments: [], state: 'partial', reason: 'Classification is incomplete.', provisional: true, coverage: sentimentFixtureSummary.coverage, score: { ...sentimentFixtureSummary.score, favorableDisplay: '61%' } }
    const fixture = sentimentSummarySchema.parse({ ...sentimentFixtureSummary, selection: { ...sentimentFixtureSummary.selection, queryClass, queryId: query.queryId }, queries: [query] })
    expect(JSON.parse(await invoke(['demo', '--query-class', queryClass, '--query-id', query.queryId], fixture, 'getSentiment'))).toEqual(fixture)
    expect(client.getSentiment).toHaveBeenLastCalledWith('demo', { mode: 'auto', scope: 'project', queryClass, queryId: query.queryId, queryLimit: 25 })
    const output = await invoke(['demo', '--query-class', queryClass], fixture, 'getSentiment', 'text')
    expect(output).toContain(`frozen-query · Which apartments are good? · ${queryClass}: Favorable 61% · 3 favorable / 5 judged · partial · provisional`)
  })
  it('prints exact engine verdicts and preserves unmeasured sources without inventing a rate', async () => {
    const base = { assessmentId: 'assessment-openai', sourceSnapshotId: 'snapshot-openai', runId: 'run', subjectId: 'subject', subjectLabel: 'Frozen subject', executionNodeKey: null, provider: 'openai', requestedModel: 'requested', servedModel: 'served', location: 'Harbor', evaluationDefinitionId: 'definition', state: 'complete' as const, outcome: 'favorable' as const, reason: null }
    const assessments = [base, { ...base, assessmentId: null, sourceSnapshotId: 'snapshot-gemini', provider: 'gemini', state: 'not-measured' as const, outcome: null, reason: 'Not admitted.' }]
    const fixture = sentimentSummarySchema.parse({ ...sentimentFixtureSummary, queries: [{ queryId: 'query', queryText: 'Frozen query', queryClass: 'non-brand', sourceSnapshotIds: assessments.map(item => item.sourceSnapshotId), locations: [], assessments, state: 'partial', reason: null, provisional: true, coverage: sentimentFixtureSummary.coverage, score: sentimentFixtureSummary.score }] })
    expect(JSON.parse(await invoke(['demo'], fixture, 'getSentiment'))).toEqual(fixture)
    const output = await invoke(['demo'], fixture, 'getSentiment', 'text')
    expect(output).toContain('openai · requested requested · served served · Harbor · Frozen subject: favorable')
    expect(output).toContain('source snapshot-openai · assessment assessment-openai')
    expect(output).toContain('gemini · requested requested · served served · Harbor · Frozen subject: not-measured')
    expect(output).toContain('source snapshot-gemini · assessment not measured')
    expect(output).toContain('Not admitted.')
  })
  it.each([['demo', '--assessment-id', 'assessment'], ['compare', 'demo', '--from-run-id', 'a', '--to-run-id', 'b', '--assessment-id', 'assessment'], ['evidence', 'demo', '--assessment-id', '']])('rejects evidence-only or empty assessment selection %j', async (...argv) => {
    await expect(dispatchRegisteredCommand(['sentiment', ...argv], 'json', SENTIMENT_CLI_COMMANDS)).rejects.toBeInstanceOf(CliError)
  })
  it('only prints No evaluative answers for a completed zero-judgment selection', async () => {
    for (const state of ['complete', 'processing', 'canceled'] as const) {
      const data = { ...sentimentFixtureSummary, state, coverage: { ...sentimentFixtureSummary.coverage, judged: 0 } }
      expect((await invoke(['demo'], data, 'getSentiment', 'text')).includes('No evaluative answers')).toBe(state === 'complete')
    }
  })
  it.each([1, 2] as const)('retains API error code and exit classification %s, with JSON only on stderr', async exitCode => {
    const error = new CliError({ code: exitCode === 1 ? 'FORBIDDEN' : 'INTERNAL_ERROR', message: 'Safe failure', exitCode })
    client.getSentiment.mockRejectedValue(error)
    const out = vi.spyOn(console, 'log').mockImplementation(() => {})
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(dispatchRegisteredCommand(['sentiment', 'demo'], 'json', SENTIMENT_CLI_COMMANDS)).rejects.toBe(error)
    printCliError(error, 'json')
    expect(out).not.toHaveBeenCalled()
    expect(JSON.parse(String(err.mock.calls[0][0]))).toEqual({ error: { code: error.code, message: 'Safe failure' } })
    expect(error.exitCode).toBe(exitCode)
  })
})
