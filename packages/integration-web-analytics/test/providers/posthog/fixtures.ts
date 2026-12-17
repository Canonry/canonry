/**
 * Documentation-derived, synthetic PostHog Cloud responses. No live project was called.
 * https://posthog.com/docs/api/endpoints
 * https://github.com/PostHog/posthog/blob/master/products/endpoints/backend/presentation/serializers.py
 * https://github.com/PostHog/posthog/blob/master/posthog/schema.py (HogQLQuery)
 */
import { createHash } from 'node:crypto'
import { AI_SOURCE_FRAGMENTS } from '../../../src/index.js'
import { sessionQuery } from '../../../src/providers/posthog/report.js'

export const DATES = ['2026-11-28', '2026-11-29', '2026-11-30'] as const
export const RANGE = { startDate: DATES[0], endDate: DATES[2] }
export const READ_KEY = 'phx_canonry_read'
export const PROJECT_SECRET = 'phs_execution_only'
export const ROTATED_KEY = 'phx_canonry_rotated_read'
export const WRITE_KEY = 'phx_canonry_setup'
export const CONNECTION = { credentials: { apiKey: READ_KEY }, settings: { projectId: '54321', region: 'eu' } }
export const SETUP_CONNECTION = { ...CONNECTION, credentials: { ...CONNECTION.credentials, createEndpointKey: WRITE_KEY } }

const BASE = 'https://eu.posthog.com/api/projects/54321/endpoints/'
const DATE_TIME = '2026-11-27T10:10:00Z'
const VERSION_ID = '440c08d1-926e-4fa4-ad58-da5f83383b0a'
const COLUMNS = ['day', 'signal', 'source', 'host', 'pathname', 'sessions']

type SavedEndpoint = {
  name: string
  description: string
  query: { kind: string; query: string }
  is_materialized: boolean
  data_freshness_seconds: number
}

function metadata(saved: SavedEndpoint, versioned: boolean, queryOverride?: Record<string, unknown>) {
  return {
    ...saved,
    query: {
      connectionId: null,
      executionTarget: null,
      explain: null,
      filters: null,
      limit: null,
      modifiers: null,
      name: null,
      offset: null,
      response: null,
      sendRawQuery: null,
      tags: null,
      values: null,
      variables: null,
      version: null,
      ...saved.query,
      ...queryOverride,
    },
    id: '702b0914-c849-4d75-83ac-05124973267d',
    is_active: true,
    plan_refresh_floor_seconds: null,
    plan_clamp: null,
    endpoint_path: new URL(`${BASE}${saved.name}/run`).pathname,
    url: versioned ? null : `${BASE}${saved.name}/run`,
    ui_url: versioned ? null : `https://eu.posthog.com/project/54321/endpoints/${saved.name}`,
    created_at: DATE_TIME,
    updated_at: DATE_TIME,
    created_by: { id: 16, uuid: '67e2bef1-d8ff-4a22-a146-b4a879e12a2d', first_name: 'Morgan', last_name: '', email: 'morgan@example.org', distinct_id: 'operator-16', type: 'human', is_email_verified: true, hedgehog_config: {}, role_at_organization: 'engineering' },
    current_version: 1,
    current_version_id: VERSION_ID,
    versions_count: 1,
    derived_from_insight: null,
    last_executed_at: null,
    materialization: { name: saved.name, enabled: false, ready: false, status: null, can_materialize: true },
    bucket_overrides: null,
    columns: COLUMNS.map(name => ({ name, type: name === 'sessions' ? 'integer' : 'string' })),
    tags: ['canonry'],
    optional_breakdown_properties: [],
    ...(versioned ? { version: 1, version_id: VERSION_ID, endpoint_is_active: true, version_created_at: DATE_TIME, version_updated_at: null, version_created_by: null } : {}),
  }
}

export const REPORT = {
  endpoint_version_created_at: DATE_TIME,
  execution_id: 'e1197b39-bc62-4f43-a50b-e5f95b377849',
  results: [
    ['2026-11-25', 'referrer', 'chatgpt.com', 'www.example.com', '/pricing', 2],
    [DATES[0], 'other', '', '', '', 58],
    [DATES[0], 'referrer', 'chatgpt.com', 'docs.example.com', '/pricing', 4],
    [DATES[0], 'referrer', 'chatgpt.com', 'www.example.com', '/pricing', 9],
    [DATES[0], 'referrer', 'notchatgpt.com', 'www.example.com', '/pricing', 7],
    [DATES[0], 'utm', 'perplexity_ai', '', '', 3],
    [DATES[1], 'other', '', '', '', 52],
    [DATES[2], 'other', '', '', '', 62],
    [DATES[2], 'referrer', 'www.perplexity.ai', 'www.example.com', '/guides', 8],
    ['2026-12-01', 'other', '', '', '', 31],
  ],
  columns: COLUMNS,
  hasMore: false,
  endpoint_version: 1,
}

type FakeOptions = {
  existing?: boolean
  host?: string
  omitPages?: boolean
  createOutcome?: 'network' | 'conflict' | 'throttled' | 'invalid' | 'unavailable'
  metadataOverride?: Record<string, unknown>
  queryOverride?: Record<string, unknown>
  reportOverride?: Record<string, unknown>
}

export function fakePosthog(options: FakeOptions = {}) {
  const query = sessionQuery(AI_SOURCE_FRAGMENTS, options.host, options.omitPages)
  const name = `canonry_ai_sessions_v1_${createHash('sha256').update(query).digest('hex').slice(0, 12)}`
  const requests: Array<{ url: string; method: string; authorization: string | null; redirect: RequestRedirect | undefined }> = []
  let saved: SavedEndpoint | undefined = options.existing ? {
    name,
    description: 'AI-referred sessions and site totals.',
    query: { kind: 'HogQLQuery', query },
    is_materialized: false, data_freshness_seconds: 900,
  } : undefined
  const duplicate = () => Response.json({
    type: 'validation_error', code: 'invalid', detail: 'An endpoint with this name already exists for this team.', attr: 'name',
  }, { status: 400 })
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const authorization = headers.get('Authorization')
    requests.push({ url, method, authorization, redirect: init?.redirect })
    const requiredKeys = method === 'POST' ? [WRITE_KEY] : [READ_KEY, ROTATED_KEY]
    const executionOnlyKey = method === 'GET' && new URL(url).pathname.endsWith('/run/') && authorization === `Bearer ${PROJECT_SECRET}`
    if (!executionOnlyKey && !requiredKeys.some(key => authorization === `Bearer ${key}`)) {
      return Response.json({ type: 'authentication_error', code: 'permission_denied', detail: `Scope denied for ${authorization}`, attr: null }, { status: 403 })
    }
    if (method === 'POST' && url === BASE) {
      if (headers.get('Content-Type') !== 'application/json' || typeof init?.body !== 'string') {
        return Response.json({ type: 'validation_error', code: 'invalid', detail: 'Expected JSON', attr: null }, { status: 400 })
      }
      if (saved) return duplicate()
      const submitted = JSON.parse(init.body) as SavedEndpoint
      if (submitted.name !== name || submitted.is_materialized !== false || submitted.query?.kind !== 'HogQLQuery' || !submitted.query.query) {
        return Response.json({ type: 'validation_error', code: 'invalid', detail: 'Invalid Endpoint definition', attr: 'query' }, { status: 400 })
      }
      if (options.createOutcome === 'throttled') {
        return Response.json({ type: 'throttled', code: 'throttled', detail: 'Request was throttled.', attr: null }, {
          status: 429, headers: { 'Retry-After': '30' },
        })
      }
      if (options.createOutcome === 'invalid') {
        return Response.json({ type: 'validation_error', code: 'invalid', detail: 'Invalid query options.', attr: 'query' }, { status: 400 })
      }
      if (options.createOutcome !== 'unavailable') saved = submitted
      if (options.createOutcome === 'network') throw new TypeError('fetch failed')
      if (options.createOutcome === 'conflict') return duplicate()
      return Response.json(metadata(submitted, false), { status: 201 })
    }
    if (method === 'GET' && url === `${BASE}${name}/?version=1`) {
      return saved
        ? Response.json({ ...metadata(saved, true, options.queryOverride), ...options.metadataOverride })
        : Response.json({ type: 'invalid_request', code: 'not_found', detail: 'Not found.', attr: null }, { status: 404 })
    }
    if (method === 'GET' && saved && url === `${BASE}${name}/run/?version=1&limit=10000`) {
      return Response.json({ name, ...REPORT, ...options.reportOverride })
    }
    throw new Error(`Unexpected PostHog request: ${method} ${url}`)
  }
  return { fetchImpl, requests, savedEndpoint: () => saved }
}
