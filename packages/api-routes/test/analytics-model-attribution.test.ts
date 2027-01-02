import { describe, expect, it } from 'vitest'

import { buildModelAttribution, buildServedModelAttribution } from '../src/analytics-model-attribution.js'
describe('buildModelAttribution', () => {
  it('groups same-time location runs and emits one deterministic observed transition', () => {
    const attribution = buildModelAttribution({
      observations: [
        {
          runId: 'run-2-us',
          runCreatedAt: '2026-03-20T12:00:00.000Z',
          provider: 'claude',
          model: 'claude-sonnet-5',
        },
        {
          runId: 'run-1',
          runCreatedAt: '2026-03-15T12:00:00.000Z',
          provider: 'claude',
          model: 'claude-opus-5',
        },
        {
          runId: 'run-2-eu',
          runCreatedAt: '2026-03-20T12:00:00.000Z',
          provider: 'claude',
          model: 'claude-sonnet-5',
        },
      ],
      bucketStartFor: () => '2026-03-01T00:00:00.000Z',
    })

    expect(attribution).toEqual({
      claude: {
        latestObservation: {
          observedAt: '2026-03-20T12:00:00.000Z',
          state: { status: 'known', model: 'claude-sonnet-5' },
        },
        events: [
          {
            observedAt: '2026-03-20T12:00:00.000Z',
            bucketStartDate: '2026-03-01T00:00:00.000Z',
            from: { status: 'known', model: 'claude-opus-5' },
            to: { status: 'known', model: 'claude-sonnet-5' },
          },
        ],
        eventTotal: 1,
      },
    })
  })

  it('retains first-observed times, records unknown explicitly, and does not infer absence', () => {
    const attribution = buildModelAttribution({
      // Deliberately shuffled: output is chronological and provider-sorted.
      observations: [
        { runId: 'claude-5', runCreatedAt: '2026-07-14T12:00:00.000Z', provider: 'claude', model: 'claude-sonnet-5' },
        { runId: 'gemini-4', runCreatedAt: '2026-07-10T12:00:00.000Z', provider: 'gemini', model: 'gemini-2.5-flash' },
        { runId: 'claude-3', runCreatedAt: '2026-03-21T12:00:00.000Z', provider: 'claude', model: null },
        { runId: 'claude-1', runCreatedAt: '2026-03-15T12:00:00.000Z', provider: 'claude', model: 'claude-opus-5' },
        { runId: 'claude-2', runCreatedAt: '2026-03-20T12:00:00.000Z', provider: 'claude', model: 'claude-sonnet-5' },
      ],
      bucketStartFor: observedAt => observedAt.slice(0, 7) + '-01T00:00:00.000Z',
    })

    expect(attribution).toEqual({
      claude: {
        latestObservation: {
          observedAt: '2026-07-14T12:00:00.000Z',
          state: { status: 'known', model: 'claude-sonnet-5' },
        },
        events: [
          {
            observedAt: '2026-03-20T12:00:00.000Z',
            bucketStartDate: '2026-03-01T00:00:00.000Z',
            from: { status: 'known', model: 'claude-opus-5' },
            to: { status: 'known', model: 'claude-sonnet-5' },
          },
          {
            observedAt: '2026-03-21T12:00:00.000Z',
            bucketStartDate: '2026-03-01T00:00:00.000Z',
            from: { status: 'known', model: 'claude-sonnet-5' },
            to: { status: 'unknown' },
          },
          {
            observedAt: '2026-07-14T12:00:00.000Z',
            bucketStartDate: '2026-07-01T00:00:00.000Z',
            from: { status: 'unknown' },
            to: { status: 'known', model: 'claude-sonnet-5' },
          },
        ],
        eventTotal: 3,
      },
      gemini: {
        latestObservation: {
          observedAt: '2026-07-10T12:00:00.000Z',
          state: { status: 'known', model: 'gemini-2.5-flash' },
        },
        events: [],
        eventTotal: 0,
      },
    })
  })
})

describe('buildServedModelAttribution', () => {
  const sweep = (runCreatedAt: string, model: string, provider = 'openai') => ({
    runId: `run-${runCreatedAt}-${model}`,
    runCreatedAt,
    provider,
    model,
  })

  it('collapses two dated snapshots inside one sweep instead of reporting mixed evidence', () => {
    const served = buildServedModelAttribution({
      observations: [
        sweep('2026-03-08T12:00:00.000Z', 'gpt-5.4-2026-03-06'),
        sweep('2026-03-08T12:00:00.000Z', 'gpt-5.4-2026-03-05'),
      ],
      bucketStartFor: observedAt => observedAt.slice(0, 10),
    })

    expect(served.openai!.latestObservation.state).toEqual({ status: 'known', model: 'gpt-5.4' })
    expect(served.openai!.latestServedModelIds).toEqual(['gpt-5.4-2026-03-05', 'gpt-5.4-2026-03-06'])
  })
})
