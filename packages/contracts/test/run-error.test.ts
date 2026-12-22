import { describe, expect, it } from 'vitest'
import {
  buildProviderRunError,
  buildRunErrorFromMessages,
  formatRunErrorOneLine,
  mayStillBeFilled,
  parseProviderErrorMessage,
  parseRunError,
  querySnapshotDtoSchema,
  runEngineFailures,
  serializeRunError,
  withSkippedProviders,
  type ProviderAccountStreak,
} from '../src/run.js'

describe('parseProviderErrorMessage', () => {
  it('strips the [provider-X] prefix and parses inner JSON', () => {
    const raw = '[provider-gemini] {"error":{"code":400,"message":"API key not valid","status":"INVALID_ARGUMENT"}}'
    const result = parseProviderErrorMessage(raw)
    expect(result.message).toBe('API key not valid')
    expect(result.raw).toEqual({ error: { code: 400, message: 'API key not valid', status: 'INVALID_ARGUMENT' } })
  })

  it('falls back to top-level message when error.message is absent', () => {
    const raw = '[provider-claude] {"message":"rate limited"}'
    const result = parseProviderErrorMessage(raw)
    expect(result.message).toBe('rate limited')
    expect(result.raw).toEqual({ message: 'rate limited' })
  })

  it('keeps the stripped text as message when body is not JSON', () => {
    expect(parseProviderErrorMessage('[provider-openai] timeout after 30s')).toEqual({ message: 'timeout after 30s' })
  })

  it('passes plain messages through untouched', () => {
    expect(parseProviderErrorMessage('boom')).toEqual({ message: 'boom' })
  })
})

describe('buildRunErrorFromMessages', () => {
  it('structures a Map of provider → raw message into the new envelope', () => {
    const msgs = new Map<string, string>([
      ['gemini', '[provider-gemini] {"error":{"message":"API key not valid"}}'],
      ['openai', '[provider-openai] timeout'],
    ])
    expect(buildRunErrorFromMessages(msgs)).toEqual({
      providers: {
        gemini: { message: 'API key not valid', raw: { error: { message: 'API key not valid' } } },
        openai: { message: 'timeout' },
      },
    })
  })
})

describe('buildProviderRunError', () => {
  it('stamps each provider with the code its full message classifies to, not the readable part', () => {
    const geminiRateLimit = `[provider-gemini] ${JSON.stringify({
      error: { code: 429, message: 'You exceeded your current quota, please check your plan and billing details.', status: 'RESOURCE_EXHAUSTED' },
    })}`
    const stored = buildProviderRunError(new Map([
      ['gemini', geminiRateLimit],
      ['__proto__', geminiRateLimit],
      ['openai', '[provider-openai] 429 You exceeded your current quota, please check your plan and billing details.'],
    ])).providers!
    // The stored message drops RESOURCE_EXHAUSTED, the one marker that makes
    // this a rate limit and not an exhausted account.
    expect(stored.gemini).toMatchObject({ message: 'You exceeded your current quota, please check your plan and billing details.', code: 'RATE_LIMITED' })
    expect(stored.openai).toMatchObject({ code: 'PROVIDER_BILLING' })
    expect(Object.hasOwn(stored, '__proto__')).toBe(true)
  })
})

describe('parseRunError back-compat', () => {
  it('returns null for null/empty', () => {
    expect(parseRunError(null)).toBeNull()
    expect(parseRunError('')).toBeNull()
    expect(parseRunError(undefined)).toBeNull()
  })

  it('passes through the new top-level-message shape', () => {
    const stored = JSON.stringify({ message: 'Cancelled by user' })
    expect(parseRunError(stored)).toEqual({ message: 'Cancelled by user' })
  })

  it('passes through the new providers shape', () => {
    const stored = '{"providers":{"gemini":{"message":"API key not valid","raw":{"error":{"code":400}}}}}'
    expect(parseRunError(stored)).toEqual({
      providers: { gemini: { message: 'API key not valid', raw: { error: { code: 400 } } } },
    })
  })

  it('upgrades the legacy double-stringified shape on read', () => {
    // Before this PR, runs.error was written as JSON.stringify(Object.fromEntries(providerErrors))
    // where providerErrors held strings like "[provider-gemini] {"error":{...}}".
    const legacy = JSON.stringify({
      ['__proto__']: 'request timed out',
      gemini: '[provider-gemini] {"error":{"code":400,"message":"API key not valid"}}',
    })
    expect(parseRunError(legacy)).toEqual({
      providers: {
        ['__proto__']: { message: 'request timed out' },
        gemini: { message: 'API key not valid', raw: { error: { code: 400, message: 'API key not valid' } } },
      },
    })
  })

  it('wraps a non-JSON pre-structured cancellation in {message}', () => {
    expect(parseRunError('Cancelled by user')).toEqual({ message: 'Cancelled by user' })
  })
})

describe('serializeRunError', () => {
  it('serializes the durable provider-error envelope', () => {
    const err = { providers: { gemini: { message: 'boom', raw: { error: { code: 500 } } } } }
    expect(JSON.parse(serializeRunError(err))).toEqual({
      providers: { gemini: { message: 'boom', raw: { error: { code: 500 } } } },
    })
  })
})

describe('formatRunErrorOneLine', () => {
  it('formats a single provider as "name: message"', () => {
    expect(formatRunErrorOneLine({
      providers: { gemini: { message: 'API key not valid', raw: { weird: { circular: 1 } } } },
    }))
      .toBe('gemini: API key not valid')
  })

  it('joins multiple providers with bullet separators', () => {
    expect(formatRunErrorOneLine({
      providers: {
        gemini: { message: 'API key not valid' },
        openai: { message: 'timeout' },
      },
    })).toBe('gemini: API key not valid • openai: timeout')
  })

  it('uses message for top-level errors (cancellation, internal failures)', () => {
    expect(formatRunErrorOneLine({ message: 'Cancelled by user' })).toBe('Cancelled by user')
  })

  it('falls back to a default when neither providers nor message is present', () => {
    expect(formatRunErrorOneLine({})).toBe('Run failed.')
  })
})

describe('runEngineFailures', () => {
  it('says what each engine that failed answered in the same run, and nothing about it when the answers were not read', () => {
    const error = buildProviderRunError([['gemini', 'Request timed out.'], ['openrouter:vendor/model-a', '404 No endpoints found for vendor/model-a.']])
    const snapshots = ['gemini', 'openai', 'gemini'].map((provider, index) => querySnapshotDtoSchema.parse({
      id: `answer-${index}`, runId: 'run', queryId: 'query', provider, citationState: 'cited', createdAt: '2026-12-21T09:00:00.000Z',
    }))
    expect(runEngineFailures({ error, snapshots }).map(engine => [engine.provider, engine.code, engine.answers]))
      .toEqual([['gemini', 'TIMEOUT', 2], ['openrouter:vendor/model-a', 'MODEL_UNAVAILABLE', 0]])
    expect(runEngineFailures({ error }).map(engine => engine.answers)).toEqual([undefined, undefined])
    expect(runEngineFailures({ error: { message: 'Cancelled by user' }, snapshots: [] })).toEqual([])
  })

  it('knows only a partial run of a measurement plan as one its missing answers may be added to', () => {
    expect(mayStillBeFilled({ status: 'partial', measurementPlanVersionId: 'v1' })).toBe(true)
    expect(mayStillBeFilled({ status: 'failed', measurementPlanVersionId: 'v1' })).toBe(false)
    expect(mayStillBeFilled({ status: 'partial', measurementPlanVersionId: null })).toBe(false)
  })
})

describe('withSkippedProviders', () => {
  const streak: ProviderAccountStreak = {
    code: 'PROVIDER_AUTH',
    consecutiveRuns: 10,
    since: '2026-10-01T00:00:00.000Z',
    latestRunId: 'run-9',
    retryAfter: '2026-10-08T09:00:00.000Z',
  }

  it('adds a skipped entry with the account code, replacing any other entry for that provider', () => {
    // A restart or a gap count can name a provider the run never called.
    const error = buildRunErrorFromMessages([['openai', 'Server restarted while run was in progress'], ['__proto__', 'timeout']])
    expect(withSkippedProviders(error, { openai: streak })).toEqual({
      providers: {
        ['__proto__']: { message: 'timeout' },
        openai: {
          message: 'Not called: openai failed on its account (PROVIDER_AUTH) in each of its last 10 runs. '
            + 'It is called again after 2026-10-08T09:00:00.000Z, or as soon as a new key, model or endpoint is saved for it '
            + '(`canonry settings provider openai --api-key <key>`, or `--model <model>` or `--base-url <url>` in place of the key). '
          + 'Pass force to call it now (`canonry run <project> --force`).',
          code: 'PROVIDER_AUTH',
          skipped: true,
        },
      },
    })
  })

  it('leaves an error untouched when nothing was skipped, and gives a skip-only run its own entries', () => {
    const error = { providers: { gemini: { message: 'timeout' } } }
    expect(withSkippedProviders(error, {})).toBe(error)
    expect(Object.keys(withSkippedProviders({}, { openai: streak, claude: { ...streak, code: 'PROVIDER_BILLING' } }).providers ?? {}).sort())
      .toEqual(['claude', 'openai'])
  })
})
