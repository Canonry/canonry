import type { NativeDispatchCase } from '../mcp-dispatch-fixture.js'

const project = 'acme'
const approved = { project, confirm: true }
const url = 'https://example.com/jobs/42?lang=en'
const sitemapUrl = 'https://example.com/jobs.xml'
const timestamp = '2026-12-04T00:00:00.000Z'
const run = { id: 'r10', projectId: 'acme-id', kind: 'inspect-sitemap', status: 'queued', trigger: 'manual', createdAt: timestamp }
const inspection = { id: 'inspection-2', url, inspectedAt: timestamp }
const connection = { id: 'conn', projectId: 'acme-id', scopes: [], createdAt: timestamp, updatedAt: timestamp, lastValidatedAt: timestamp }
const selectedAds = {
  connected: true, status: 'selection-required', selectedCustomer: null,
  connection: {
    ...connection, lastInventorySnapshotAt: null, lastMetricsSnapshotAt: null,
    selection: { customerId: '1234567890', loginCustomerId: '1234567891', selectedAt: timestamp },
  },
}
const selection = { accountId: '1', containerId: '2', workspaceId: '3', selectedAt: timestamp }
const selectedGtm = {
  connected: true, status: 'selection-required', selection, connection: { ...connection, selection, lastSnapshotAt: null },
}
const googleAds = { customerId: '123-456-7890', loginCustomerId: '1234567891' }
const gtm = { accountId: '1', containerId: 'accounts/1/containers/2', workspaceId: 'accounts/1/containers/2/workspaces/3' }
const declaration = {
  name: 'Application submitted', eventName: 'generate_lead',
  googleAds: { customerId: '1234567890', conversionActionId: '4321', campaignIds: ['15'], requireBiddableGoal: false, requirePrimaryAction: true },
  gtm: { accountId: '1', containerId: '2', tagId: '3', triggerIds: ['4'], variableIds: [] },
  runtime: { verificationRequired: true, requireTransactionId: false, requireValue: false, requireCurrency: false, productionHosts: ['example.com'] },
}
const contractId = 'lead_01'
const saved = { ...declaration, id: contractId, projectId: 'acme-id', createdAt: timestamp, updatedAt: timestamp }
const summary = { total: 1, succeeded: 1, failed: 0 }

// Each tool must send exactly one request. Keep approval fields local and the
// queued run identity intact, even when a background sync is still in progress.
function request(
  tool: string, input: NativeDispatchCase['input'], method: string, path: string,
  body: unknown, response: unknown, query: NativeDispatchCase['requests'][number]['query'] = [],
  expected = response,
): NativeDispatchCase {
  return {
    caseId: tool, channel: 'mcp', tool, input,
    requests: [{ method, path: '/native-mcp/api/v1/projects/acme/' + path, query, body, status: response === null ? 204 : 200, response }],
    expectedText: expected, expectedStructured: expected,
  }
}

export const marketingDispatch: readonly NativeDispatchCase[] = [
  request('canonry_bing_sign_in', { project }, 'POST', 'bing/oauth/connect', null,
    { authUrl: 'https://www.bing.com/webmasters/oauth/authorize?state=signed', redirectUri: 'http://canonry.localhost:4100/api/v1/bing/callback' }),
  request('canonry_bing_url_children', { project, url, page: 0 }, 'GET', 'bing/url-children', null,
    { url, page: 0, rows: [] }, [['page', '0'], ['url', url]]),
  request('canonry_bing_links', { project, url, page: 3 }, 'GET', 'bing/links', null,
    { url, page: 3, totalPages: 4, rows: [{ url: 'https://referrer.org/', count: null, anchorText: 'a job' }] }, [['page', '3'], ['url', url]]),
  request('canonry_bing_link_history', { project, status: 'lost', limit: 5 }, 'GET', 'bing/link-history', null,
    { firstSyncedAt: timestamp, syncedAt: timestamp, linkedPages: 1, waitingPages: 0, live: 0, lost: 1, months: [{ month: '2026-11', gained: 0, lost: 1 }], total: 1, limit: 5, offset: 0,
      links: [{ url, sourceUrl: 'https://referrer.org/', anchorText: null, firstSeenAt: null, lastSeenAt: timestamp, lostAt: timestamp }] }, [['limit', '5'], ['status', 'lost']]),
  request('canonry_bing_fetched_urls', { project, url }, 'GET', 'bing/fetched-urls', null,
    { rows: [], details: { url, date: timestamp, status: 'OK', headers: null, document: '<title>Apply</title>' } }, [['url', url]]),
  request('canonry_bing_inspect_url', { project, url }, 'POST', 'bing/inspect-url', { url }, { ...inspection, inIndex: false }),
  request('canonry_bing_inspect_sitemap', { project }, 'POST', 'bing/inspect-sitemap', {}, { ...run, kind: 'bing-inspect-sitemap' }),
  request('canonry_bing_request_indexing', { ...approved, allUnindexed: true }, 'POST', 'bing/request-indexing', { allUnindexed: true },
    { summary, results: [{ url, sent: true, status: 'success', submittedAt: timestamp }], quota: { dailyQuota: 20, monthlyQuota: 100 } }),
  request('canonry_bing_disconnect', approved, 'DELETE', 'bing/disconnect', null, null, [], { project, disconnected: true }),
  request('canonry_google_disconnect', { ...approved, type: 'gsc' }, 'DELETE', 'google/connections/gsc', null, null, [], { project, type: 'gsc', disconnected: true }),
  request('canonry_google_sign_ins', { project, type: 'ga4' }, 'GET', 'google/connections/ga4/sign-ins', null,
    { signIns: [{ project: 'other', websites: ['other.example'] }] }),
  request('canonry_google_reuse_sign_in', { project, type: 'ga4', fromProject: 'other' }, 'POST', 'google/connections/ga4/reuse', { fromProject: 'other' },
    { id: 'conn', connectionType: 'ga4', domain: 'example.com', scopes: [], createdAt: timestamp, updatedAt: timestamp }),
  request('canonry_gsc_set_sitemap', { ...approved, sitemapUrl }, 'PUT', 'google/connections/gsc/sitemap', { sitemapUrl },
    { id: 'conn', connectionType: 'gsc', domain: 'example.com', sitemapUrl, scopes: [], createdAt: timestamp, updatedAt: timestamp }),
  request('canonry_gsc_inspect', { project, url }, 'POST', 'google/gsc/inspect', { url }, { ...inspection, verdict: 'PASS' }),
  request('canonry_gsc_discover_sitemaps', approved, 'POST', 'google/gsc/discover-sitemaps', null,
    { sitemaps: [{ path: sitemapUrl }], primarySitemapUrl: sitemapUrl, run }),
  request('canonry_gsc_inspect_sitemap', { project, sitemapUrl }, 'POST', 'google/gsc/inspect-sitemap', { sitemapUrl }, run),
  request('canonry_gsc_request_indexing', { ...approved, urls: [url] }, 'POST', 'google/indexing/request', { urls: [url] },
    { summary, results: [{ url, type: 'URL_UPDATED', sent: true, status: 'success', notifiedAt: timestamp }] }),
  // The route's 204 does not say whether a shared sign-in stayed, so this one reads the status after it.
  ...[
    { status: { connected: false, propertyId: null, authMethod: null }, result: { project, disconnected: true, remaining: null } },
    {
      status: { connected: true, propertyId: '123', authMethod: 'oauth' },
      result: { project, disconnected: false, remaining: { authMethod: 'oauth', propertyId: '123' } },
    },
  ].map(({ status, result }): NativeDispatchCase => {
    const removed = request('canonry_ga_disconnect', approved, 'DELETE', 'ga/disconnect', null, null, [], result)
    const read = request('canonry_ga_disconnect', approved, 'GET', 'ga/status', null, { ...status, clientEmail: null, lastSyncedAt: null })
    return { ...removed, caseId: `canonry_ga_disconnect, ${status.connected ? 'sign-in left' : 'nothing left'}`, requests: [...removed.requests, ...read.requests] }
  }),
  request('canonry_ads_disconnect', approved, 'DELETE', 'ads/connection', null, { disconnected: false }),
  request('canonry_google_ads_select', { ...approved, selection: googleAds }, 'PUT', 'google-ads/selection', googleAds, selectedAds),
  request('canonry_gtm_select', { ...approved, selection: gtm }, 'PUT', 'gtm/selection', gtm, selectedGtm),
  request('canonry_google_ads_disconnect', approved, 'DELETE', 'google-ads/connection', null, { provider: 'google-ads', disconnected: true }),
  request('canonry_gtm_disconnect', approved, 'DELETE', 'gtm/connection', null, { provider: 'gtm', disconnected: false }),
  request('canonry_conversion_tracking_contract_create', { ...approved, request: declaration }, 'POST', 'conversion-tracking/contracts', declaration, saved),
  request('canonry_conversion_tracking_contract_update', { ...approved, contractId, request: declaration }, 'PUT', 'conversion-tracking/contracts/lead_01', declaration, saved),
  request('canonry_conversion_tracking_contract_delete', { ...approved, contractId }, 'DELETE', 'conversion-tracking/contracts/lead_01', null, null, [], { project, contractId, deleted: true }),
]
