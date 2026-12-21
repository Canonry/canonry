import { beforeAll, describe, it, expect, vi } from 'vitest'
import { ApiClient } from '../src/client.js'
import { showAnalytics } from '../src/commands/analytics.js'
import { prepareCliReadFixture } from './cli-read-fixture.js'
import { invokeCli } from './cli-test-utils.js'
import { startServer } from './helpers/cli-server.js'
import { captureLog } from './helpers/command-output.js'
import type { BrandMetricsDto, SourceBreakdownDto } from '@canonry/canonry-contracts'
import { formatCalendarDay as day } from '@canonry/canonry-contracts'

/**
 * Deliberately literals, not imported constants: these pin the sentences a user
 * actually reads. The same literals are pinned in
 * `apps/web/test/visibility-trend-helpers.test.ts` — the CLI carries a mirrored
 * copy of the dashboard's copy builder, and identical literals in both suites
 * are what stops one surface softening the caveat the other gives.
 */
const CLOSING_LINE = 'rather than from a real change in how AI answers about you, so compare periods carefully.'

/** `summary` is a LEGACY field an older server used to send, kept here
 *  deliberately: it is the hostile wording this lane replaced, so a surface
 *  that ever renders the server's sentence again instead of building its own
 *  fails these tests loudly. Cast because these fixtures model what a server of
 *  any vintage may put on the wire, not the current full shape. */
const OPENAI_CHANGE = {
  modelIds: ['chat-latest'],
  changeCount: 1,
  unverifiedChangeCount: 0,
  firstChangeDate: '2026-06-24',
  lastChangeDate: '2026-06-24',
  summary: 'The model behind "chat-latest" changed on 2026-06-24, inside this reporting period. '
    + 'Part of any movement in this number comes from that change and not from how often AI names you.',
}

const PERPLEXITY_CHANGE = {
  modelIds: ['sonar-latest'],
  changeCount: 1,
  unverifiedChangeCount: 0,
  firstChangeDate: '2026-06-10',
  lastChangeDate: '2026-06-10',
  summary: 'The model behind "sonar-latest" changed on 2026-06-10, inside this reporting period. '
    + 'Part of any movement in this number comes from that change and not from how often AI names you.',
}

const OPENAI_UNCONFIRMED = {
  modelIds: ['chat-latest'],
  changeCount: 1,
  unverifiedChangeCount: 1,
  firstChangeDate: '2026-05-28',
  lastChangeDate: '2026-05-28',
}

/** Cast because the fixture omits the newer optional fields the CLI degrades over. */
function metricsWith(modelPointerChanges?: Record<string, unknown>): BrandMetricsDto {
  return {
    window: '30d',
    buckets: [],
    overall: { citationRate: 0, cited: 0, total: 0, mentionRate: 0, mentionedCount: 0 },
    byProvider: {},
    trend: 'stable',
    mentionTrend: 'stable',
    queryChanges: [],
    modelAttribution: {
      openai: {
        latestObservation: {
          observedAt: '2026-07-15T12:00:00.000Z',
          state: { status: 'known', model: 'chat-latest' },
        },
        events: [],
      },
    },
    ...(modelPointerChanges ? { modelPointerChanges } : {}),
  } as unknown as BrandMetricsDto
}

describe('analytics command', () => {
  startServer(async ({ client }) => {
    await client.putProject('test-proj', {
      displayName: 'Test', canonicalDomain: 'example.com', country: 'US', language: 'en',
    })
  })

  it('keeps the chosen window and query class on the requested feature only', async () => {
    const read = (queryClass: string) => invokeCli([
      'analytics', 'test-proj', '--feature', 'metrics', '--query-class', queryClass, '--window', '7d', '--format', 'json',
    ])
    const invalid = await read('brand')
    expect(invalid.exitCode).toBe(1)
    expect(invalid.stdout).toBe('')
    expect(JSON.parse(invalid.stderr).error).toMatchObject({
      code: 'CLI_USAGE_ERROR', message: '--query-class must be one of all, branded, non-brand',
    })

    const scoped = await read('non-brand')
    expect(scoped.exitCode, scoped.stderr).toBeUndefined()
    const report = JSON.parse(scoped.stdout)
    expect(Object.keys(report)).toEqual(['metrics'])
    expect(report.metrics).toMatchObject({
      window: '7d', queryClass: 'non-brand', byProvider: {}, buckets: [],
      windowChange: { citationRate: null, mentionRate: null, mentionShare: null },
    })

    const branded = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics', queryClass: 'branded' }))
    expect(branded).toContain('Citation Rate Trends (all, branded queries)')
  })

  it('the pooled report matches its standalone sections for a project with no sweeps', async () => {
    const show = (feature?: string) => captureLog(() => showAnalytics('test-proj', { feature }))
    const metrics = await show('metrics')
    const gaps = await show('gaps')
    const sources = await show('sources')
    expect(metrics).toContain('Citation Rate Trends (all, branded + non-brand queries)')
    expect(metrics).toContain('Overall: 0% (0/0)')
    expect(gaps).toContain('Brand Gap Analysis')
    expect(gaps).toContain('Cited: 0  |  Gap: 0  |  Uncited: 0')
    expect(sources).toContain('Source Origin Breakdown')
    expect(sources).toContain('No source data available')
    expect(await show()).toBe([metrics, gaps, sources].join('\n'))

    const json = await invokeCli(['analytics', 'test-proj', '--format', 'json'])
    expect(json.exitCode, json.stderr).toBeUndefined()
    expect(JSON.parse(json.stdout)).toMatchObject({
      metrics: { queryClass: 'all', window: 'all', overall: { cited: 0, total: 0 }, buckets: [] },
      gaps: { window: 'all', cited: [], gap: [], uncited: [] },
      sources: { window: 'all', overall: [], runCount: 0 },
    })
  })
})

// The response-shape cases below supply the client responses themselves.
describe('analytics output', () => {
  beforeAll(prepareCliReadFixture)

  it('keeps model history, time bounds, truncation and substitutions local to each provider', async () => {
    const custom = {
      latestObservation: {
        observedAt: '2026-07-15T12:00:00.000Z',
        state: { status: 'known' as const, model: 'custom-v1' },
      },
      events: [],
      eventTotal: 0,
    }
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics').mockResolvedValue({
      ...metricsWith(),
      modelAttribution: {
        constructor: custom,
        claude: {
          latestObservation: {
            observedAt: '2026-07-14T12:00:00.000Z',
            state: { status: 'known', model: 'claude-sonnet-5' },
          },
          events: [{
            observedAt: '2026-07-10T12:00:00.000Z',
            bucketStartDate: '2026-07-10T00:00:00.000Z',
            from: { status: 'known', model: 'claude-opus-5' },
            to: { status: 'known', model: 'claude-sonnet-5' },
          }],
        },
        perplexity: {
          latestObservation: {
            observedAt: '2026-07-15T12:00:00.000Z',
            state: { status: 'known', model: 'sonar-pro' },
          },
          events: [
            {
              observedAt: '2026-07-02T12:00:00.000Z',
              bucketStartDate: '2026-07-02T00:00:00.000Z',
              from: { status: 'known', model: 'sonar' },
              to: { status: 'known', model: 'sonar-pro' },
              fromPreWindowAnchor: true,
            },
            {
              observedAt: '2026-07-15T12:00:00.000Z',
              bucketStartDate: '2026-07-15T00:00:00.000Z',
              from: { status: 'known', model: 'sonar' },
              to: { status: 'known', model: 'sonar-pro' },
            },
          ],
          eventTotal: 84,
        },
        openai: {
          latestObservation: {
            observedAt: '2026-07-15T12:00:00.000Z',
            state: { status: 'known', model: 'gpt-5.6' },
          },
          events: [
            {
              observedAt: '2026-07-02T12:00:00.000Z',
              bucketStartDate: '2026-07-02T00:00:00.000Z',
              from: { status: 'known', model: 'gpt-5.4' },
              to: { status: 'known', model: 'gpt-5.6' },
              fromPreWindowAnchor: true,
              anchorObservedAt: '2026-06-20T12:00:00.000Z',
            },
          ],
          eventTotal: 1,
          anchorUnavailable: true,
        },
      },
      servedModelAttribution: {
        constructor: { ...custom, latestServedModelIds: ['custom-v1'] },
        openai: {
          latestObservation: {
            observedAt: '2026-07-15T12:00:00.000Z',
            state: { status: 'known', model: 'gpt-5.6-sol' },
          },
          events: [],
          eventTotal: 0,
          latestServedModelIds: ['gpt-5.6-sol'],
        },
      },
      modelServiceMismatch: {
        openai: {
          observedAt: '2026-07-15T12:00:00.000Z',
          configured: { status: 'known', model: 'gpt-5.6' },
          served: { status: 'known', model: 'gpt-5.6-sol' },
        },
      },
    })
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      expect(stdout).toContain('Model Evidence:')
      const lines = stdout.split('\n').map(line => line.trim())
      const history = (provider: string) => {
        const start = lines.findIndex(line => line.startsWith(`${provider}: latest`))
        expect(start, provider).toBeGreaterThanOrEqual(0)
        const rest = lines.slice(start)
        const end = rest.findIndex((line, i) => i > 0 && (!line || line.includes(': latest ')))
        return end < 0 ? rest : rest.slice(0, end)
      }
      expect(history('claude')).toEqual([
        'claude: latest known claude-sonnet-5 at 2026-07-14T12:00:00.000Z',
        '2026-07-10T12:00:00.000Z  known claude-opus-5 → known claude-sonnet-5',
      ])
      expect(history('perplexity')).toEqual([
        'perplexity: latest known sonar-pro at 2026-07-15T12:00:00.000Z',
        '2026-07-02T12:00:00.000Z (on or before)  known sonar → known sonar-pro',
        '2026-07-15T12:00:00.000Z  known sonar → known sonar-pro',
        'Showing the latest 2 of 84 model changes.',
      ])
      expect(history('openai')).toEqual([
        'openai: latest known gpt-5.6 at 2026-07-15T12:00:00.000Z',
        '2026-07-02T12:00:00.000Z (on or before)  known gpt-5.4 → known gpt-5.6  [last seen known gpt-5.4 on 2026-06-20T12:00:00.000Z]',
        'We did not look far enough back to be sure this is every change.',
      ])
      // The served lane, in plain language.
      expect(stdout).toContain('What the Engines Answered With:')
      expect(lines).toContain('constructor: custom-v1 at 2026-07-15T12:00:00.000Z')
      expect(stdout).toContain('openai: gpt-5.6-sol at 2026-07-15T12:00:00.000Z (not the known gpt-5.6 you selected)')
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('names the engine the reader knows and prints the caveat above the numbers', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics')
      .mockResolvedValue(metricsWith({ openai: OPENAI_CHANGE }))
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      const note = stdout.split('\n').find(line => line.includes('The model behind'))!
      expect(note.trim()).toBe(
        `The model behind ChatGPT was updated on ${day('2026-06-24')}, inside this period. `
        + `Some of the movement in these numbers may come from this update ${CLOSING_LINE}`,
      )
      // "chat-latest" is an internal model id. An agency owner reads engines.
      expect(note).not.toContain('chat-latest')
      // Above the FIRST number, not merely above the model sections at the
      // bottom: an operator who has already read the rates has already formed
      // the reading this note exists to correct.
      expect(stdout).toContain('Model Updates Behind These Numbers:')
      expect(stdout.indexOf('Model Updates Behind These Numbers:')).toBeLessThan(stdout.indexOf('Overall:'))
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('states one fact per engine and closes with a single consequence', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics')
      .mockResolvedValue(metricsWith({ openai: OPENAI_CHANGE, perplexity: PERPLEXITY_CHANGE }))
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      const note = stdout.split('\n').find(line => line.includes('The model behind'))!
      expect(note.trim()).toBe(
        `The model behind ChatGPT was updated on ${day('2026-06-24')}, inside this period. `
        + `The model behind Perplexity was updated on ${day('2026-06-10')}, inside this period. `
        + `Some of the movement in these numbers may come from these updates ${CLOSING_LINE}`,
      )
      // Two engines are two facts and ONE warning; repeating the consequence
      // per engine read as two separate alarms about the same numbers.
      const sentences = note.trim().split('. ').map(s => s.trim())
      expect(new Set(sentences).size).toBe(sentences.length)
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('never states an unconfirmed update as fact, and never hides it either', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics')
      .mockResolvedValue(metricsWith({ openai: OPENAI_UNCONFIRMED }))
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      const note = stdout.split('\n').find(line => line.includes('The model behind'))!
      expect(note.trim()).toBe(
        `The model behind ChatGPT may have been updated on ${day('2026-05-28')}, inside this period, though that is not confirmed. `
        + `If so, some of the movement in these numbers may come from this update ${CLOSING_LINE}`,
      )
      expect(note).not.toContain('was updated')
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('says so quietly, and low in the output, when an engine can be updated but nothing is on record', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics')
      .mockResolvedValue(metricsWith({ openai: { ...OPENAI_CHANGE, changeCount: 0, unverifiedChangeCount: 0 } }))
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      // Silence here is indistinguishable from a record nobody has updated in
      // six months, so the common case still says something — just not above
      // the numbers, where it would be noise on every single run.
      expect(stdout).toContain('No model updates are on record for ChatGPT in this period.')
      expect(stdout.indexOf('No model updates are on record')).toBeGreaterThan(stdout.indexOf('Overall:'))
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('prints how recently the update record was checked, since a terminal has no tooltip', async () => {
    // The dashboard hides this sentence in a tooltip. The CLI has nowhere to
    // hide it, and dropping it is what makes "nothing on record" read as proof
    // that nothing happened rather than as the age of our knowledge.
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics')
      .mockResolvedValue(metricsWith({
        openai: {
          modelIds: ['chat-latest'],
          changeCount: 0,
          unverifiedChangeCount: 0,
          knownGoodAsOf: '2026-07-20',
          checkedThroughPeriodEnd: true,
        },
      }))
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      expect(stdout).toContain(`We last checked for model updates on ${day('2026-07-20')}.`)
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('says out loud when the period runs past the last check', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics')
      .mockResolvedValue(metricsWith({
        openai: { ...OPENAI_CHANGE, knownGoodAsOf: '2026-07-20', checkedThroughPeriodEnd: false },
      }))
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      // Finding one update must never imply we found all of them.
      expect(stdout).toContain(
        `We last checked for model updates on ${day('2026-07-20')}, and this period runs past that date,`
        + ' so there may be later updates we do not know about.',
      )
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('prints nothing when the server omits the field or reports no exposure', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics').mockResolvedValue(metricsWith())
    try {
      const older = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      expect(older).toContain('Model Evidence:')
      expect(older).toContain('Overall: 0% (0/0)')
      expect(older).not.toContain('Change Across the Window')
      expect(older).not.toContain('Model Updates Behind These Numbers:')
      expect(older).not.toContain('The model behind')

      metricsSpy.mockResolvedValue(metricsWith({}))
      const unchanged = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      expect(unchanged).not.toContain('Model Updates Behind These Numbers:')
      expect(unchanged).not.toContain('The model behind')
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('prints each series\' change across the window exactly as the server reported it', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics').mockResolvedValue({
      ...metricsWith(),
      mentionShareScope: 'non-brand',
      windowChange: {
        mentionRate: { first: 0.5, latest: 0.5, delta: 0 },
        // Deliberately not 0.75 - 0.25: the CLI must print the server's delta.
        citationRate: { first: 0.25, latest: 0.75, delta: 0.1234 },
        mentionShare: null,
      },
    })
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      expect(stdout).toContain('Change Across the Window (first → latest bucket):')
      expect(stdout).toContain('    Mentioned: 50.0% → 50.0% (0 pts)')
      expect(stdout).toContain('    Cited: 25.0% → 75.0% (+12.3 pts)')
      expect(stdout).not.toContain('+50.0 pts')
      // The class travels with the share, even when there is nothing to compare.
      expect(stdout).toContain('    Mention share · non-brand queries: fewer than two buckets to compare')
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('names a pooled mention-share change as classification unavailable', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics').mockResolvedValue({
      ...metricsWith(),
      mentionShareScope: 'pooled',
      windowChange: {
        mentionRate: null,
        citationRate: null,
        mentionShare: { first: 0.6, latest: 0.0004, delta: -0.5996 },
      },
    })
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      expect(stdout).toContain('    Mention share · pooled queries · classification unavailable: 60.0% → <0.1% (-60.0 pts)')
      expect(stdout).toContain('    Mentioned: fewer than two buckets to compare')
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('dates the timeline from the real sweeps and says the dates are UTC', async () => {
    // A bucket whose synthetic boundary (2026-07-10) is 10 days away from the
    // sweeps it actually contains — the production shape. Printing the boundary
    // would date the reading to a day nothing ran on.
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics').mockResolvedValue({
      ...metricsWith(),
      window: 'all',
      buckets: [
        {
          startDate: '2026-05-15T00:00:00.000Z', endDate: '2026-05-29T00:00:00.000Z',
          dataStartDate: '2026-05-15T19:38:00.000Z', dataEndDate: '2026-05-15T19:38:00.000Z', sweepCount: 1,
          citationRate: 0.25, cited: 1, total: 4, citationNotMeasured: 0, queryCount: 4, mentionRate: 0.5, mentionedCount: 2,
          mentionShare: { scope: 'non-brand', rate: null, projectMentionSnapshots: 0, competitorMentionSnapshots: 0 },
          byProvider: { ['__proto__']: { citationRate: 0.25, cited: 1, total: 4, citationNotMeasured: 0, mentionRate: 0.5, mentionedCount: 2 } },
          modelEvidenceByProvider: {}, basketRevision: null,
        },
        {
          startDate: '2026-07-10T00:00:00.000Z', endDate: '2026-07-24T00:00:00.000Z',
          dataStartDate: '2026-07-14T09:00:00.000Z', dataEndDate: '2026-07-20T01:52:51.000Z', sweepCount: 2,
          citationRate: 0.75, cited: 3, total: 4, citationNotMeasured: 0, queryCount: 4, mentionRate: 0.5, mentionedCount: 2,
          mentionShare: { scope: 'non-brand', rate: null, projectMentionSnapshots: 0, competitorMentionSnapshots: 0 },
          byProvider: { gemini: { citationRate: 0.75, cited: 3, total: 4, citationNotMeasured: 0, mentionRate: 0.5, mentionedCount: 2 } },
          modelEvidenceByProvider: {}, basketRevision: null,
        },
      ],
      overall: { citationRate: 0.5, cited: 4, total: 8, citationNotMeasured: 0, mentionRate: 0.5, mentionedCount: 4 },
      byProvider: {},
      trend: 'improving',
      mentionTrend: 'stable',
      queryChanges: [],
      modelAttribution: {},
    })
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))

      // The CLI has no viewer timezone, so it stays UTC — and says so rather
      // than letting the reader assume local time.
      expect(stdout).toContain('Timeline (dates in UTC):')
      expect(stdout).toContain('By Provider Timeline (dates in UTC):')
      // Each engine has one real reading. The later bucket has no __proto__ entry.
      expect(stdout).toMatch(/__proto__:\n +2026-05-15 +25\.0% +█+\n +gemini:/)

      // Real sweep dates, and pooling is stated instead of hidden.
      expect(stdout).toContain('2026-05-15')
      expect(stdout).toContain('2026-07-14 \u2192 2026-07-20 (2 sweeps)')

      // Never the synthetic boundary.
      expect(stdout).not.toContain('2026-07-10')
    } finally {
      metricsSpy.mockRestore()
    }
  })

  it('says so plainly when an older server omits the real sweep dates', async () => {
    const legacyBucket = {
      startDate: '2026-07-10T00:00:00.000Z', endDate: '2026-07-24T00:00:00.000Z',
      citationRate: 0.5, cited: 2, total: 4, citationNotMeasured: 0, queryCount: 4, mentionRate: 0.5, mentionedCount: 2,
      mentionShare: { scope: 'non-brand', rate: null, projectMentionSnapshots: 0, competitorMentionSnapshots: 0 },
      byProvider: {},
      modelEvidenceByProvider: {},
    }
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics').mockResolvedValue({
      ...metricsWith(),
      window: 'all',
      buckets: [legacyBucket as unknown as BrandMetricsDto['buckets'][number]],
      overall: { citationRate: 0.5, cited: 2, total: 4, citationNotMeasured: 0, mentionRate: 0.5, mentionedCount: 2 },
      byProvider: {},
      trend: 'stable',
      mentionTrend: 'stable',
      queryChanges: [],
      modelAttribution: {},
    })
    try {
      const stdout = await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))
      expect(stdout).toContain('date unavailable')
      // Falling back to the boundary would be worse than saying nothing.
      expect(stdout).not.toContain('2026-07-10')
    } finally {
      metricsSpy.mockRestore()
    }
  })

  /**
   * The rates are 0..1 fractions on the wire. They print through formatPercent,
   * so only an exact 0 or 1 reads `0%` / `100%`, and a real rate at either edge
   * never rounds into one.
   */
  it('prints every citation rate and source share through the shared percent rule', async () => {
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics').mockResolvedValue({
      ...metricsWith(),
      buckets: [{
        startDate: '2026-07-10T00:00:00.000Z', endDate: '2026-07-24T00:00:00.000Z',
        dataStartDate: '2026-07-14T09:00:00.000Z', dataEndDate: '2026-07-14T09:00:00.000Z', sweepCount: 1,
        citationRate: 0.0755, cited: 151, total: 2000, citationNotMeasured: 0, queryCount: 20, mentionRate: 0.5, mentionedCount: 1000,
        mentionShare: { scope: 'non-brand', rate: null, projectMentionSnapshots: 0, competitorMentionSnapshots: 0 },
        byProvider: { gemini: { citationRate: 1, cited: 4, total: 4, citationNotMeasured: 0, mentionRate: 1, mentionedCount: 4 } },
        modelEvidenceByProvider: {},
        basketRevision: null,
      }],
      overall: { citationRate: 0.0004, cited: 1, total: 2500, citationNotMeasured: 0, mentionRate: 0, mentionedCount: 0 },
      byProvider: {
        gemini: { citationRate: 0.9996, cited: 2499, total: 2500, citationNotMeasured: 0, mentionRate: 0, mentionedCount: 0 },
        openai: { citationRate: 0, cited: 0, total: 4, citationNotMeasured: 0, mentionRate: 0, mentionedCount: 0 },
      },
      modelAttribution: {},
    })
    const sourcesSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsSources').mockResolvedValue({
      overall: [
        { category: 'news', label: 'News & media', count: 8, percentage: 0.4706, topDomains: [{ domain: 'forbes.com', count: 8 }] },
        { category: 'directory', label: 'Directories', count: 1, percentage: 0.0588, topDomains: [{ domain: 'yelp.com', count: 1 }] },
      ],
    } as unknown as SourceBreakdownDto)
    try {
      const metrics = (await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))).split('\n')
      expect(metrics).toContain('  Overall: <0.1% (1/2500)')
      expect(metrics).toContain('    gemini     >99.9% (2499/2500)')
      expect(metrics).toContain('    openai         0% (0/4)')
      expect(metrics).toContain(`    ${'2026-07-14'.padEnd(35)}    7.6%  ${'█'.repeat(2)}`)
      expect(metrics).toContain(`      ${'2026-07-14'.padEnd(35)}    100%  ${'█'.repeat(20)}`)

      const sources = (await captureLog(() => showAnalytics('test-proj', { feature: 'sources' }))).split('\n')
      expect(sources).toContain('  News & media          47.1%  (8)  forbes.com')
      expect(sources).toContain('  Directories            5.9%  (1)  yelp.com')
    } finally {
      metricsSpy.mockRestore()
      sourcesSpy.mockRestore()
    }
  })

  it('prints an engine without sources as not measured, and cited rates over the answers with sources', async () => {
    const local = { citationRate: null, cited: 0, total: 4, citationNotMeasured: 4, citedTotal: 0, mentionRate: 0.5, mentionedCount: 2 }
    const metricsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsMetrics').mockResolvedValue({
      ...metricsWith(),
      buckets: [{
        startDate: '2026-07-10T00:00:00.000Z', endDate: '2026-07-11T00:00:00.000Z',
        dataStartDate: '2026-07-10T09:00:00.000Z', dataEndDate: '2026-07-10T09:00:00.000Z', sweepCount: 1,
        citationRate: null, cited: 0, total: 4, citationNotMeasured: 4, citedTotal: 0, queryCount: 4, mentionRate: 0.5, mentionedCount: 2,
        mentionShare: { scope: 'non-brand', rate: null, projectMentionSnapshots: 2, competitorMentionSnapshots: 0 },
        byProvider: { local },
        modelEvidenceByProvider: {},
        basketRevision: null,
      }],
      overall: { citationRate: 0.25, cited: 1, total: 8, citationNotMeasured: 4, citedTotal: 4, mentionRate: 0.5, mentionedCount: 4 },
      byProvider: {
        gemini: { citationRate: 0.25, cited: 1, total: 4, citationNotMeasured: 0, citedTotal: 4, mentionRate: 0.5, mentionedCount: 2 },
        local,
      },
      windowChange: { citationRate: null, mentionRate: null, mentionShare: null },
      modelAttribution: {},
    })
    const gapsSpy = vi.spyOn(ApiClient.prototype, 'getAnalyticsGaps').mockResolvedValue({
      cited: [],
      // Cited in 1 of the 2 sweeps whose sources were checked; the third had none.
      gap: [{ query: 'crm for agencies', queryId: 'q1', category: 'gap', providers: [], competitorsCiting: ['rival.example'], competitorsMentioned: [], consistency: { citedRuns: 1, totalRuns: 3, mentionedRuns: 2, citationNotMeasuredRuns: 1, citedTotalRuns: 2 } }],
      uncited: [],
      citationNotMeasured: [{ query: 'crm pricing', queryId: 'q2', category: 'not-measured', providers: [], competitorsCiting: [], competitorsMentioned: [], consistency: { citedRuns: 0, totalRuns: 2, mentionedRuns: 0, citationNotMeasuredRuns: 2, citedTotalRuns: 0 } }],
      mentionedQueries: [],
      mentionGap: [],
      notMentioned: [],
      runId: 'run-1',
      window: '30d',
    })
    try {
      const metrics = (await captureLog(() => showAnalytics('test-proj', { feature: 'metrics' }))).split('\n')
      // 1 of the 4 answers with sources; Local's 4 are outside the base.
      expect(metrics).toContain('  Overall: 25.0% (1/4, 4 not measured)')
      expect(metrics).toContain('    gemini      25.0% (1/4)')
      expect(metrics).toContain('    local      not measured (4 answers without sources)')
      expect(metrics).toContain(`    ${'2026-07-10'.padEnd(35)}     n/m  not measured`)
      expect(metrics).toContain('    Cited: not measured (no answer in this window carries sources)')
      expect(metrics.join('\n')).not.toMatch(/local\s+0%/)

      const gaps = (await captureLog(() => showAnalytics('test-proj', { feature: 'gaps' }))).split('\n')
      expect(gaps).toContain('  Cited: 0  |  Gap: 1  |  Uncited: 0  |  Not measured: 1')
      // The base is the server's citedTotalRuns, never every sweep.
      expect(gaps).toContain('    • crm for agencies [cited 1/2 runs]')
      expect(gaps).toContain('    · crm pricing')
    } finally {
      metricsSpy.mockRestore()
      gapsSpy.mockRestore()
    }
  })
})
