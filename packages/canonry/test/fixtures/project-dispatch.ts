import type { NativeDispatchCase } from '../mcp-dispatch-fixture.js'

// Each call must send one request, without forwarding MCP confirmations or credentials in the body.
function call(
  tool: string, input: NativeDispatchCase['input'], method: string, path: string, body: unknown,
  status: number, response: unknown, query: NativeDispatchCase['requests'][number]['query'] = [],
): NativeDispatchCase {
  const expected = status === 204 ? { ok: true } : response
  return {
    caseId: tool, tool, channel: 'mcp', input,
    requests: [{ method, path: '/native-mcp/api/v1/' + path, body, status, response, query }],
    expectedText: expected, expectedStructured: Array.isArray(expected) ? { items: expected } : expected,
  }
}

const project = 'acme'
const createdAt = '2026-09-18T12:00:00.000Z'
const request = { name: 'Acme Labs', displayName: 'Acme Labs', canonicalDomain: 'acme.example', country: 'US', language: 'en' }
const location = { label: 'New York', city: 'New York', region: 'NY', country: 'US', timezone: 'America/New_York' }
const replacement = { competitors: ['rival.example'], acknowledgeBulkAdd: true }
const launch = { providers: ['gemini'], dispatchMode: 'sync', force: true }
const release = 'cc-main-2026-may-jun-jul'
const pin = { expectedActiveRevision: 2, groupKey: 'downtown', domain: 'rival.example', aliases: ['Rival Company'] }
const analysis = { provider: 'openai', model: 'gpt-5', forceRefresh: true }

export const projectDispatch: readonly NativeDispatchCase[] = [
  call('canonry_project_create', { request }, 'POST', 'projects', request, 201, { ...request, name: 'acme-labs', id: 'p2' }),
  call('canonry_project_delete', { project, confirmProject: project }, 'DELETE', 'projects/acme', null, 204, null),
  call('canonry_project_location_add', { project, location }, 'POST', 'projects/acme/locations', location, 201, location),
  call('canonry_project_location_remove', { project, label: 'New York' }, 'DELETE', 'projects/acme/locations/New%20York', null, 204, null),
  call('canonry_project_location_default', { project, label: 'New York' }, 'PUT', 'projects/acme/locations/default', { label: 'New York' }, 200,
    { defaultLocation: 'New York' }),
  call('canonry_query_remove_by_id', { project, id: 'query-1' }, 'DELETE', 'projects/acme/queries/query-1', null, 204, null),
  call('canonry_competitor_remove_by_id', { project, id: 'rival-2' }, 'DELETE', 'projects/acme/competitors/rival-2', null, 204, null),
  call('canonry_competitors_replace', { project, request: replacement, confirm: true }, 'PUT', 'projects/acme/competitors', replacement, 200,
    [{ id: 'rival-2', domain: 'rival.example', aliases: ['Rival Company'], createdAt }]),
  call('canonry_measurement_draft_action', { project, operation: { action: 'pin-competitor', idempotencyKey: 'pin-rival', request: pin } },
    'POST', 'projects/acme/measurement-plan/draft/actions/pin-competitor', pin, 200,
    { draftCreated: true, groupKey: 'downtown', published: { revision: 2, competitorsChanged: false } }),
  call('canonry_run_admission', { project, selection: 'manual' }, 'GET', 'projects/acme/run-admission', null, 200,
    { refused: false, providers: {}, retryAfter: null }, [['selection', 'manual']]),
  call('canonry_runs_trigger_all', { request: launch, confirm: true }, 'POST', 'runs', launch, 207, [
    { projectName: project, projectId: 'p1', id: 'r1', kind: 'answer-visibility', status: 'queued', createdAt },
    { projectName: 'other', projectId: 'p2', status: 'conflict', error: 'run_in_progress' },
  ]),
  call('canonry_notification_test', { project, id: 'hook-1', confirm: true }, 'POST', 'projects/acme/notifications/hook-1/test', null, 200,
    { status: 429, ok: false }),
  call('canonry_agent_readiness_runs', { project, limit: 1 }, 'GET', 'projects/acme/agent-readiness/runs', null, 200,
    { project, preferredRunId: 'older', scans: [{ runId: 'today', status: 'queued', createdAt, startedAt: null, finishedAt: null, hasCrawlData: false }] },
    [['limit', '1']]),
  call('canonry_content_analyze', { project, targetRef: 'pricing', confirm: true, ...analysis }, 'POST',
    'projects/acme/content/recommendations/pricing/analyze', analysis, 200,
    { targetRef: 'pricing', promptVersion: 'v2', provider: 'openai', model: 'gpt-5', costMillicents: 15, generatedAt: createdAt, responseText: 'Compare setup fees.' }),
  call('canonry_backlinks_install', { confirm: true }, 'POST', 'backlinks/install', null, 200,
    { installed: true, version: '1.3.1', path: '/srv/plugins/duckdb', alreadyPresent: false }),
  call('canonry_backlinks_sync', { confirm: true, release }, 'POST', 'backlinks/syncs', { release }, 201,
    { id: 'sync-1', release, status: 'queued', createdAt, updatedAt: createdAt }),
  call('canonry_backlinks_prune', { confirm: true, release }, 'DELETE', 'backlinks/cache/' + release, null, 200, { ok: true }),
  call('canonry_backlinks_extract', { project, confirm: true, release }, 'POST', 'projects/acme/backlinks/extract', { release }, 201,
    { id: 'extract-1', projectId: 'p1', kind: 'backlink-extract', status: 'queued', createdAt }),
]
