import { measurementDraftCompileCheckSchema } from '@canonry/canonry-contracts'
import type {
  DraftMutationResponse,
  MeasurementDraftAuthoring,
  MeasurementDiscoveryFolder,
  MeasurementDiscoveryResponse,
  MeasurementDraftContextOverride,
  MeasurementDraftDiffPreviewResponse,
  MeasurementDraftResponse,
  MeasurementDraftApplyGroupMembershipResponse,
  MeasurementDraftGroupMembershipRow,
  MeasurementDraftGroupMembershipRowStatus,
  MeasurementDraftPreviewGroupMembershipResponse,
  MeasurementDraftPreviewMarketRoutingResponse,
  MeasurementDraftRouteMarketsRequest,
  MeasurementPlanV2PublishResponse,
  MeasurementSetupResponse,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameMeasurementPlanDraft,
  getApiV1ProjectsByNameMeasurementSetup,
  postApiV1ProjectsByNameMeasurementDiscovery,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyGroupMembership,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyPairedAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsApplySitemapSelection,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsConfirmTargetNames,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsCreate,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsDiffPreview,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsDiscard,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsExcludeTarget,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsImportSitemap,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewGroupMembership,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewRouteMarkets,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsPublish,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveAssignment,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveCompetitor,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveGroup,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsReplaceAssignments,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsRouteMarkets,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertCompetitor,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertGroup,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertMarket,
  postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertTarget,
} from '@canonry/canonry-api-client'

import { ApiError, heyClient, invokeWeb } from '../../../api.js'

export interface SitemapImportInput {
  sitemapUrl: string
  rule: {
    primary: { host: string; pathTemplate: string }
    aliases?: Array<{ host: string; pathTemplate: string }>
    excludedSlugPatterns?: Array<{ kind: 'exact' | 'prefix' | 'suffix' | 'contains'; value: string }>
  }
  exclusions?: string[]
}

export interface SitemapSelectionInput {
  discoveryIdentity: string
  action: 'create' | 'rebind' | 'ignore'
  targetKey?: string
  label?: string
}

/**
 * The browser names an audience in customer terms. The API resolves groups at
 * the draft boundary, so the browser never expands a market into a long list
 * of Property identifiers just to make an assignment.
 */
export interface MeasurementAudienceAssignmentInput {
  targetKeys?: string[]
  groupKeys?: string[]
  queryIds: string[]
  contextOverride?: MeasurementDraftContextOverride
}

export interface MeasurementAudienceAssignmentPreview {
  /** The exact draft version that the subsequent apply must use. */
  draftEtag: string
  groups: Array<{
    groupKey: string
    label: string
    memberCount: number
  }>
  resolvedTargetKeys: string[]
  overlapCount: number
  assignments: {
    requested: number
    added: number
    alreadyPresent: number
  }
  execution: {
    addedNodes: number
    addedProviderCalls: number
    fullRunNodes: number
    fullRunProviderCalls: number
  }
}

/** Provider/model changes for frozen market edges. Locations are deliberately not mutable here. */
export type MeasurementMarketRoutingInput = MeasurementDraftRouteMarketsRequest
export type MeasurementMarketRoutingPreview = MeasurementDraftPreviewMarketRoutingResponse

export type GroupMembershipMatchStatus = MeasurementDraftGroupMembershipRowStatus
export type GroupMembershipPreviewRow = MeasurementDraftGroupMembershipRow
export type GroupMembershipPreview = MeasurementDraftPreviewGroupMembershipResponse

export interface GroupMembershipApplyInput {
  csv: string
  sourceChecksum: string
  previewChecksum: string
  acceptedRows: number[]
}

export type GroupMembershipApplyResponse = MeasurementDraftApplyGroupMembershipResponse

export interface AdvancedMeasurementService {
  loadSetup(projectName: string): Promise<MeasurementSetupResponse>
  loadDraft(projectName: string): Promise<MeasurementDraftResponse>
  createDraft(projectName: string, expectedActiveRevision: number | null): Promise<DraftMutationResponse>
  /** The sitemap's folders of pages on the project's own domains, largest first. Reads only. */
  sitemapFolders(projectName: string, sitemapUrl: string): Promise<MeasurementDiscoveryFolder[]>
  importSitemap(projectName: string, etag: string, input: SitemapImportInput): Promise<DraftMutationResponse>
  applySitemapSelection(
    projectName: string,
    etag: string,
    selections: SitemapSelectionInput[],
    /** The complete set of included Properties. Leave out to decide only the selections. */
    selectedTargetKeys?: string[],
  ): Promise<DraftMutationResponse>
  previewAssignments(projectName: string, input: MeasurementAudienceAssignmentInput): Promise<MeasurementAudienceAssignmentPreview>
  applyAssignments(projectName: string, etag: string, input: MeasurementAudienceAssignmentInput): Promise<DraftMutationResponse>
  replaceAssignments(projectName: string, etag: string, input: MeasurementAudienceAssignmentInput): Promise<DraftMutationResponse>
  applyPairedAssignments(projectName: string, etag: string, pairs: { targetKey: string; queryId: string }[], contextOverride?: MeasurementDraftContextOverride): Promise<DraftMutationResponse>
  previewMarketRouting(projectName: string, input: MeasurementMarketRoutingInput): Promise<MeasurementMarketRoutingPreview>
  routeMarkets(projectName: string, etag: string, input: MeasurementMarketRoutingInput): Promise<DraftMutationResponse>
  removeAssignment(projectName: string, etag: string, targetKeys: string[], queryId: string): Promise<DraftMutationResponse>
  excludeTarget(projectName: string, etag: string, targetKey: string): Promise<DraftMutationResponse>
  upsertTarget(projectName: string, etag: string, target: MeasurementDraftAuthoring['targets'][number]): Promise<DraftMutationResponse>
  /** Counts each Property's own name as a mention, which an import does only for a name with the brand in it. */
  confirmTargetNames(projectName: string, etag: string, targetKeys: string[]): Promise<DraftMutationResponse>
  upsertMarket(projectName: string, etag: string, market: NonNullable<MeasurementDraftAuthoring['reportingScopes']>[number]): Promise<DraftMutationResponse>
  upsertGroup(projectName: string, etag: string, group: {
    stableKey: string
    label: string
    targetKeys: string[]
    competitors?: MeasurementDraftAuthoring['groups'][number]['competitors']
  }): Promise<DraftMutationResponse>
  removeGroup(projectName: string, etag: string, groupKey: string): Promise<DraftMutationResponse>
  upsertCompetitor(projectName: string, etag: string, input: {
    groupKey: string
    competitor: MeasurementDraftAuthoring['groups'][number]['competitors'][number]
  }): Promise<DraftMutationResponse>
  removeCompetitor(projectName: string, etag: string, groupKey: string, competitorKey: string): Promise<DraftMutationResponse>
  previewGroupMembership(projectName: string, input: { csv: string }): Promise<GroupMembershipPreview>
  applyGroupMembership(projectName: string, etag: string, input: GroupMembershipApplyInput): Promise<GroupMembershipApplyResponse>
  /** The server's check of the saved draft, with its compiled plan and what publishing would change. */
  diffPreview(projectName: string): Promise<MeasurementDraftDiffPreviewResponse>
  publish(projectName: string, etag: string, input: {
    expectedActiveRevision: number | null
    expectedCompiledChecksum: string
  }): Promise<MeasurementPlanV2PublishResponse>
  discard(projectName: string, etag: string): Promise<{ discarded: boolean }>
}

function idempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `web-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function mutationHeaders(etag: string) {
  return {
    'If-Match': etag,
    'Idempotency-Key': idempotencyKey(),
  }
}

export function isDraftConflict(error: unknown): boolean {
  return error instanceof ApiError && (error.statusCode === 404 || error.statusCode === 409 || error.statusCode === 412)
}

/** The API's own words are for developers, except where it marks a message as one for the operator. */
export function setupErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.details?.displayToOperator !== true) return fallback
  const message = error instanceof Error ? error.message.trim() : ''
  return message || fallback
}

/** Exposes only validation messages the API explicitly marks as operator-safe. */
export function assignmentPreviewErrorMessage(error: unknown): string | { needsEngine: true } {
  const fallback = 'Could not check what this adds.'
  if (!(error instanceof ApiError) || error.code !== 'VALIDATION_ERROR' || error.details?.displayToOperator !== true) return fallback
  // Empty project providers can also mean automatic selection. Only the
  // server's compiled draft can tell us whether an engine is missing.
  for (const checks of [error.details.candidateChecks, error.details.currentChecks]) {
    const parsed = measurementDraftCompileCheckSchema.array().safeParse(checks)
    if (parsed.success && parsed.data.some(check => check.severity === 'fail' && check.ruleId === 'execution-context-no-provider')) {
      return { needsEngine: true }
    }
  }
  return error.message.trim() || fallback
}

export const advancedMeasurementService: AdvancedMeasurementService = {
  loadSetup: projectName => invokeWeb(() => getApiV1ProjectsByNameMeasurementSetup({
    client: heyClient,
    path: { name: projectName },
  })),
  loadDraft: projectName => invokeWeb(() => getApiV1ProjectsByNameMeasurementPlanDraft({
    client: heyClient,
    path: { name: projectName },
  })),
  createDraft: (projectName, expectedActiveRevision) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsCreate({
    client: heyClient,
    path: { name: projectName },
    headers: { 'Idempotency-Key': idempotencyKey() },
    body: { expectedActiveRevision },
  })),
  sitemapFolders: async (projectName, sitemapUrl) => (await invokeWeb<MeasurementDiscoveryResponse>(() => postApiV1ProjectsByNameMeasurementDiscovery({
    client: heyClient,
    path: { name: projectName },
    body: { sitemapUrl },
  }))).folders,
  importSitemap: (projectName, etag, body) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsImportSitemap({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body,
  })),
  applySitemapSelection: (projectName, etag, selections, selectedTargetKeys) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsApplySitemapSelection({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { selections, ...(selectedTargetKeys ? { selectedTargetKeys } : {}) },
  })),
  previewAssignments: (projectName, input) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewAssignments({
    client: heyClient,
    path: { name: projectName },
    body: input,
  })),
  applyAssignments: (projectName, etag, input) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyAssignments({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: input,
  })),
  replaceAssignments: (projectName, etag, input) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsReplaceAssignments({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: input,
  })),
  applyPairedAssignments: (projectName, etag, pairs, contextOverride) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyPairedAssignments({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { pairs, ...(contextOverride ? { contextOverride } : {}) },
  })),
  previewMarketRouting: (projectName, input) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewRouteMarkets({
    client: heyClient,
    path: { name: projectName },
    body: input,
  })),
  routeMarkets: (projectName, etag, input) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsRouteMarkets({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: input,
  })),
  removeAssignment: (projectName, etag, targetKeys, queryId) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveAssignment({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { targetKeys, queryId },
  })),
  excludeTarget: (projectName, etag, targetKey) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsExcludeTarget({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { targetKey, cleanup: 'assignments-and-group-memberships' },
  })),
  upsertTarget: (projectName, etag, target) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertTarget({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { target },
  })),
  confirmTargetNames: (projectName, etag, targetKeys) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsConfirmTargetNames({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { targetKeys },
  })),
  upsertMarket: (projectName, etag, market) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertMarket({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { market },
  })),
  upsertGroup: (projectName, etag, group) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertGroup({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { group },
  })),
  removeGroup: (projectName, etag, groupKey) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveGroup({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { groupKey },
  })),
  upsertCompetitor: (projectName, etag, body) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsUpsertCompetitor({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body,
  })),
  removeCompetitor: (projectName, etag, groupKey, competitorKey) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsRemoveCompetitor({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: { groupKey, competitorKey },
  })),
  previewGroupMembership: (projectName, input) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsPreviewGroupMembership({
    client: heyClient,
    path: { name: projectName },
    body: input,
  })),
  applyGroupMembership: (projectName, etag, input) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsApplyGroupMembership({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body: input,
  })),
  diffPreview: projectName => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsDiffPreview({
    client: heyClient,
    path: { name: projectName },
  })),
  publish: (projectName, etag, body) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsPublish({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
    body,
  })),
  discard: (projectName, etag) => invokeWeb(() => postApiV1ProjectsByNameMeasurementPlanDraftActionsDiscard({
    client: heyClient,
    path: { name: projectName },
    headers: mutationHeaders(etag),
  })),
}
