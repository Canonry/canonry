import { z } from 'zod'
import {
  ADS_WRITE_SCOPE,
  GOOGLE_MARKETING_WRITE_SCOPE,
  adsDisconnectResponseSchema,
  bingFetchedUrlsResponseDtoSchema,
  bingIndexingRequestResponseDtoSchema,
  bingLinksResponseDtoSchema,
  bingLinkHistoryDtoSchema,
  bingLinkStatusSchema,
  bingUrlChildrenResponseDtoSchema,
  bingUrlInspectionDtoSchema,
  conversionTrackingContractSchema,
  conversionTrackingContractWriteRequestSchema,
  gaDisconnectResult,
  googleAdsCustomerSelectionRequestSchema,
  googleConnectionDtoSchema,
  googleConnectionTypeSchema,
  googleMarketingDisconnectResponseSchema,
  gscDiscoverSitemapsResponseDtoSchema,
  gscUrlInspectionDtoSchema,
  gtmResourceSelectionRequestSchema,
  indexingRequestResponseDtoSchema,
  searchSiteUrlSchema,
} from '@canonry/canonry-contracts'
import { compactStringParams, projectInputSchema } from './schema.js'
import { defineTool, readAnnotations, writeAnnotations } from './tool-definition.js'

const page = z.number().int().min(0).max(65535).optional().describe('Zero-based Bing page. Omit for the first page.')
const url = searchSiteUrlSchema.refine(value => {
  const parsed = URL.parse(value)
  return parsed !== null && !parsed.username && !parsed.password
}, 'Do not include credentials in a URL.')
const approved = projectInputSchema.extend({
  confirm: z.literal(true).describe('Set only after the operator approves this specific change.'),
}).strict()
const inspectUrl = projectInputSchema.extend({ url }).strict()
const inspectSitemap = projectInputSchema.extend({ sitemapUrl: url.optional() }).strict()
const indexing = approved.extend({
  urls: z.array(url).min(1).optional().describe('Exact URLs to submit. Omit when selecting allUnindexed.'),
  allUnindexed: z.boolean().optional().describe('Select all eligible URLs from the latest stored inspections. Omit urls in this mode.'),
}).refine(input => (input.urls !== undefined) !== (input.allUnindexed === true), 'Choose either urls or allUnindexed.')
  .refine(input => !input.urls || new Set(input.urls).size === input.urls.length, 'Specify each URL once.')
const disconnect = writeAnnotations({ idempotentHint: true, destructiveHint: true, openWorldHint: false })
const queue = writeAnnotations({ idempotentHint: false })
const selection = writeAnnotations({ idempotentHint: false, destructiveHint: true })
const contract = approved.extend({ contractId: conversionTrackingContractSchema.shape.id.regex(/^[\w-]+$/) })
const contractMutation = { tier: 'conversion-tracking', access: 'write', requiredScope: GOOGLE_MARKETING_WRITE_SCOPE } as const

// Every handler makes one authorized API request. An inspection run is a receipt:
// polling it here would consume the caller's tool deadline and obscure its run ID.
export const marketingTools = [
  defineTool({
    name: 'canonry_bing_url_children', title: 'Inspect Bing child URLs',
    description: 'Read a live page of Bing index details under a directory URL, including crawl dates and HTTP status.',
    tier: 'bing', access: 'read', annotations: readAnnotations(true),
    inputSchema: inspectUrl.extend({ page }), outputSchema: bingUrlChildrenResponseDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/bing/url-children'],
    handler: (client, input) => client.bingUrlChildren(input.project, { url: input.url, page: input.page?.toString() }),
  }),
  defineTool({
    name: 'canonry_bing_links', title: 'Read Bing inbound links',
    description: 'Read live site-wide inbound link counts or provide a page URL to list linking pages and anchor text.',
    tier: 'bing', access: 'read', annotations: readAnnotations(true),
    inputSchema: projectInputSchema.extend({ url: url.optional(), page }).strict(), outputSchema: bingLinksResponseDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/bing/links'],
    handler: (client, input) => client.bingLinks(input.project, { url: input.url, page: input.page?.toString() }),
  }),
  defineTool({
    name: 'canonry_bing_link_history', title: 'Get new and lost Bing links',
    description: 'Get stored links from other sites with when each appeared and when it was lost, and gains and losses per month (no call to Bing). Bing itself shows only today\'s list, and only a sample: check the linking page before acting on a lost link. A null firstSeenAt was already there on the first read. A null syncedAt means the list was never read, not that there are no links.',
    tier: 'bing', access: 'read', annotations: readAnnotations(),
    inputSchema: projectInputSchema.extend({
      status: bingLinkStatusSchema.optional(), since: z.string().optional().describe('Only links that appeared or were lost on or after this day, YYYY-MM-DD.'),
      url: url.optional(), limit: z.number().int().min(1).optional(), offset: z.number().int().min(0).optional(),
    }).strict(), outputSchema: bingLinkHistoryDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/bing/link-history'],
    handler: (client, input) => client.bingLinkHistory(input.project, compactStringParams(input, ['status', 'since', 'url', 'limit', 'offset'])),
  }),
  defineTool({
    name: 'canonry_bing_fetched_urls', title: 'Read Fetch as Bingbot history',
    description: 'Read live fetch history from Bing. Provide a URL only for the full saved fetch, which can include untrusted headers and HTML.',
    tier: 'bing', access: 'read', annotations: readAnnotations(true),
    inputSchema: projectInputSchema.extend({ url: url.optional() }).strict(), outputSchema: bingFetchedUrlsResponseDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/bing/fetched-urls'],
    handler: (client, input) => client.bingFetchedUrls(input.project, { url: input.url }),
  }),
  defineTool({
    name: 'canonry_bing_inspect_url', title: 'Inspect one URL with Bing',
    description: 'Use Bing quota to inspect one URL now and save the result. For saved results use canonry_bing_inspections.',
    tier: 'bing', access: 'write', annotations: queue,
    inputSchema: inspectUrl, outputSchema: bingUrlInspectionDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/bing/inspect-url'],
    handler: (client, input) => client.bingInspectUrl(input.project, input.url),
  }),
  defineTool({
    name: 'canonry_bing_inspect_sitemap', title: 'Queue Bing sitemap inspection',
    description: 'Queue a Bing inspection for the saved or supplied sitemap. Check progress with canonry_run_get using the returned ID.',
    tier: 'bing', access: 'write', annotations: queue,
    inputSchema: inspectSitemap,
    openApiOperations: ['POST /api/v1/projects/{name}/bing/inspect-sitemap'],
    handler: (client, input) => client.bingInspectSitemap(input.project, { sitemapUrl: input.sitemapUrl }),
  }),
  defineTool({
    name: 'canonry_bing_request_indexing', title: 'Submit URLs to Bing',
    description: 'With operator approval, spend Bing submission quota on the specified URLs or all unindexed and unknown URLs. Check each result before retrying.',
    tier: 'bing', access: 'write', annotations: queue,
    inputSchema: indexing, outputSchema: bingIndexingRequestResponseDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/bing/request-indexing'],
    handler: (client, input) => client.bingRequestIndexing(input.project, { urls: input.urls, allUnindexed: input.allUnindexed }),
  }),
  defineTool({
    name: 'canonry_bing_disconnect', title: 'Disconnect Bing Webmaster Tools',
    description: 'Remove the saved Bing connection after approval. This can affect other projects sharing the domain.',
    tier: 'bing', access: 'write', annotations: disconnect, inputSchema: approved,
    openApiOperations: ['DELETE /api/v1/projects/{name}/bing/disconnect'],
    handler: async (client, { project }) => {
      await client.bingDisconnect(project)
      return { project, disconnected: true }
    },
  }),
  defineTool({
    name: 'canonry_google_disconnect', title: 'Remove a Google OAuth connection',
    description: 'After approval, disconnect the specified integration for the project domain. Shared removal requires an instance administrator. GBP removal clears saved locations, reviews and metrics for every project sharing the connection. Review affectedProjects with the user before retrying with the returned confirmShared value. GSC and GA4 removal archive the property’s stored data until it is selected again.',
    tier: 'gsc', access: 'write', annotations: disconnect, inputSchema: approved.extend({ type: googleConnectionTypeSchema, confirmShared: z.string().min(1).optional() }),
    openApiOperations: ['DELETE /api/v1/projects/{name}/google/connections/{type}'],
    handler: async (client, { project, type, confirmShared }) => {
      await client.googleDisconnect(project, type, confirmShared)
      return { project, type, disconnected: true }
    },
  }),
  defineTool({
    name: 'canonry_gsc_set_sitemap', title: 'Set the Search Console sitemap',
    description: 'Save the approved sitemap URL on the domain’s Search Console connection. No inspection or submission is started.',
    tier: 'gsc', access: 'write', annotations: writeAnnotations({ idempotentHint: true, openWorldHint: false }),
    inputSchema: approved.extend({ sitemapUrl: url }), outputSchema: googleConnectionDtoSchema,
    openApiOperations: ['PUT /api/v1/projects/{name}/google/connections/{type}/sitemap'],
    handler: (client, input) => client.googleSetSitemap(input.project, 'gsc', input.sitemapUrl),
  }),
  defineTool({
    name: 'canonry_gsc_inspect', title: 'Inspect one URL with Search Console',
    description: 'Use Google quota to inspect one URL now and save the result. For saved results use canonry_gsc_inspections.',
    tier: 'gsc', access: 'write', annotations: queue,
    inputSchema: inspectUrl, outputSchema: gscUrlInspectionDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/google/gsc/inspect'],
    handler: (client, input) => client.gscInspect(input.project, input.url),
  }),
  defineTool({
    name: 'canonry_gsc_discover_sitemaps', title: 'Discover and inspect Search Console sitemaps',
    description: 'With approval, find live sitemaps, save the primary sitemap and queue its inspection. Use canonry_gsc_sitemaps to list without changing the connection.',
    tier: 'gsc', access: 'write', annotations: selection,
    inputSchema: approved, outputSchema: gscDiscoverSitemapsResponseDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/google/gsc/discover-sitemaps'],
    handler: (client, input) => client.gscDiscoverSitemaps(input.project),
  }),
  defineTool({
    name: 'canonry_gsc_inspect_sitemap', title: 'Queue Search Console sitemap inspection',
    description: 'Queue Google URL inspections for the saved or supplied sitemap. Check progress with canonry_run_get using the returned ID.',
    tier: 'gsc', access: 'write', annotations: queue,
    inputSchema: inspectSitemap,
    openApiOperations: ['POST /api/v1/projects/{name}/google/gsc/inspect-sitemap'],
    handler: (client, input) => client.gscInspectSitemap(input.project, { sitemapUrl: input.sitemapUrl }),
  }),
  defineTool({
    name: 'canonry_gsc_request_indexing', title: 'Request Google indexing',
    description: 'After approval, notify the Google Indexing API for eligible job or livestream pages. Check the per-URL results. A notification does not guarantee indexing.',
    tier: 'gsc', access: 'write', annotations: queue,
    inputSchema: indexing, outputSchema: indexingRequestResponseDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/google/indexing/request'],
    handler: (client, input) => client.googleRequestIndexing(input.project, { urls: input.urls ?? [], allUnindexed: input.allUnindexed }),
  }),
  defineTool({
    name: 'canonry_ga_disconnect', title: 'Disconnect Google Analytics',
    description: 'After approval, remove the project’s saved Google Analytics connection. Stored data of a property it no longer reads is archived, and returns when that property is connected again. If disconnected is false, remaining names the shared Google sign-in that the project still reads through.',
    tier: 'ga', access: 'write', annotations: disconnect,
    inputSchema: approved.extend({
      expectedRevision: z.string().min(1).optional().describe('Require the shared connection revision returned by canonry_ga_status.'),
    }),
    openApiOperations: ['DELETE /api/v1/projects/{name}/ga/disconnect', 'GET /api/v1/projects/{name}/ga/status'],
    handler: async (client, { project, expectedRevision }) => {
      await client.gaDisconnect(project, expectedRevision)
      return gaDisconnectResult(project, await client.gaStatus(project))
    },
  }),
  defineTool({
    name: 'canonry_ads_disconnect', title: 'Disconnect OpenAI Ads',
    description: 'With approval and ads.write, remove this project’s saved OpenAI Ads credential. Campaigns can continue spending after disconnection.',
    tier: 'ads', access: 'write', requiredScope: ADS_WRITE_SCOPE, annotations: disconnect,
    inputSchema: approved, outputSchema: adsDisconnectResponseSchema,
    openApiOperations: ['DELETE /api/v1/projects/{name}/ads/connection'],
    handler: (client, input) => client.adsDisconnect(input.project),
  }),
  defineTool({
    name: 'canonry_google_ads_select', title: 'Select a Google Ads customer',
    description: 'Save the approved customer for this project. Each call resets snapshot pointers and can queue a new sync when live reads are authorized.',
    tier: 'google-ads', access: 'write', requiredScope: GOOGLE_MARKETING_WRITE_SCOPE, annotations: selection,
    inputSchema: approved.extend({ selection: googleAdsCustomerSelectionRequestSchema }),
    openApiOperations: ['PUT /api/v1/projects/{name}/google-ads/selection'],
    handler: (client, input) => client.setGoogleAdsSelection(input.project, input.selection),
  }),
  defineTool({
    name: 'canonry_gtm_select', title: 'Select a Tag Manager container',
    description: 'Save the approved GTM account, container and optional draft workspace. Each selection resets snapshot pointers and can queue a new sync with live read authority.',
    tier: 'gtm', access: 'write', requiredScope: GOOGLE_MARKETING_WRITE_SCOPE, annotations: selection,
    inputSchema: approved.extend({ selection: gtmResourceSelectionRequestSchema }),
    openApiOperations: ['PUT /api/v1/projects/{name}/gtm/selection'],
    handler: (client, input) => client.setGtmSelection(input.project, input.selection),
  }),
  defineTool({
    name: 'canonry_google_ads_disconnect', title: 'Disconnect Google Ads',
    description: 'After approval, remove this project’s Google Ads credential and selection. Saved evidence remains. Campaigns can continue spending.',
    tier: 'google-ads', access: 'write', requiredScope: GOOGLE_MARKETING_WRITE_SCOPE, annotations: disconnect,
    inputSchema: approved, outputSchema: googleMarketingDisconnectResponseSchema,
    openApiOperations: ['DELETE /api/v1/projects/{name}/google-ads/connection'],
    handler: (client, input) => client.disconnectGoogleAds(input.project),
  }),
  defineTool({
    name: 'canonry_gtm_disconnect', title: 'Disconnect Google Tag Manager',
    description: 'After approval, remove the project’s GTM credential and selection. Saved evidence remains. Live tags stay published.',
    tier: 'gtm', access: 'write', requiredScope: GOOGLE_MARKETING_WRITE_SCOPE, annotations: disconnect,
    inputSchema: approved, outputSchema: googleMarketingDisconnectResponseSchema,
    openApiOperations: ['DELETE /api/v1/projects/{name}/gtm/connection'],
    handler: (client, input) => client.disconnectGtm(input.project),
  }),
  defineTool({
    ...contractMutation, name: 'canonry_conversion_tracking_contract_create', title: 'Create a conversion tracking contract',
    description: 'Save an operator-approved definition for one event. No tag, goal, bid or campaign is changed.',
    annotations: writeAnnotations({ idempotentHint: false, openWorldHint: false }),
    inputSchema: approved.extend({ request: conversionTrackingContractWriteRequestSchema }), outputSchema: conversionTrackingContractSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/conversion-tracking/contracts'],
    handler: (client, input) => client.createConversionTrackingContract(input.project, input.request),
  }),
  defineTool({
    ...contractMutation, name: 'canonry_conversion_tracking_contract_update', title: 'Replace a conversion tracking contract',
    description: 'Replace the approved conversion definition in full, including its runtime checks. No provider configuration is changed.',
    annotations: writeAnnotations({ idempotentHint: true, destructiveHint: true, openWorldHint: false }),
    inputSchema: contract.extend({ request: conversionTrackingContractWriteRequestSchema }), outputSchema: conversionTrackingContractSchema,
    openApiOperations: ['PUT /api/v1/projects/{name}/conversion-tracking/contracts/{contractId}'],
    handler: (client, input) => client.updateConversionTrackingContract(input.project, input.contractId, input.request),
  }),
  defineTool({
    ...contractMutation, name: 'canonry_conversion_tracking_contract_delete', title: 'Delete a conversion tracking contract',
    description: 'Delete the approved conversion definition from Canonry. No provider tag or campaign is changed.',
    annotations: disconnect, inputSchema: contract,
    openApiOperations: ['DELETE /api/v1/projects/{name}/conversion-tracking/contracts/{contractId}'],
    handler: async (client, { project, contractId }) => {
      await client.deleteConversionTrackingContract(project, contractId)
      return { project, contractId, deleted: true }
    },
  }),
] as const
