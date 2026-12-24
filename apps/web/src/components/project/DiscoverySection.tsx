import { CitedUrlCaptureStatuses, formatModelName, hostOf, normalizeQueryText, openRouterRouteModel, parseVisibilityReportScopeErrorDetails, QUERY_TOPIC_NAME_MAX_LENGTH, RunKinds, RunStatuses, RunTriggers, UNASSIGNED_TOPIC_NAME, VISIBILITY_DISPLAY_COPY } from '@canonry/canonry-contracts'
import * as Dialog from '@radix-ui/react-dialog'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent, ReactNode, RefObject } from 'react'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Bot, ChevronRight, CircleCheck, CircleMinus, FolderInput, FolderPlus, Pencil, Play, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import type {
  DiscoveryBucket,
  DiscoverySessionDto,
  QueryTrackingCommitRequest,
  QueryTrackingContextInput,
  QueryTrackingMutation,
  QueryTrackingPreviewResponse,
  QueryTrackingTrackedRow,
  QueryTrackingWorkspaceResponse,
  MeasurementQueryTemplate,
  VisibilityReportEvidenceRow,
  VisibilityReportResponse,
  VisibilityReportScopeOption,
  ResearchRunScope,
} from '@canonry/canonry-contracts'

import {
  apiErrorDetails,
  getViewerResearchConfig,
  triggerDiscoveryRun,
  heyClient,
  isEmbed,
  isPublicDemo,
} from '../../api.js'
import type { ViewerResearchConfig } from '../../api.js'
import type { QueryTopicListDto } from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameDiscoverSessionsByIdOptions,
  getApiV1ProjectsByNameDiscoverSessionsOptions,
  getApiV1ProjectsByNameMeasurementQueryTemplatesOptions,
  getApiV1ProjectsByNameQueryTrackingOptions,
  getApiV1ProjectsByNameQueryTrackingQueryKey,
  getApiV1ProjectsByNameRunsOptions,
  getApiV1ProjectsByNameTopicsOptions,
  getApiV1ProjectsByNameTopicsQueryKey,
  getApiV1ProjectsByNameVisibilityReportOptions,
  getApiV1RunsQueryKey,
  deleteApiV1ProjectsByNameTopicsByTopicMutation,
  patchApiV1ProjectsByNameTopicsByTopicMutation,
  postApiV1ProjectsByNameQueryTrackingCommitMutation,
  postApiV1ProjectsByNameQueryTrackingPreviewMutation,
  postApiV1ProjectsByNameTopicsMutation,
  putApiV1ProjectsByNameTopicAssignmentsMutation,
} from '@canonry/canonry-api-client/react-query'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatSweepDay, formatSweepInstant, formatTimestamp } from '../../lib/format-helpers.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { RUNS_STALE_MS } from '../../queries/query-client.js'
import { useRunDetail } from '../../queries/use-run-detail.js'
import { invalidateProjectQueryDomain, invalidateQueryTrackingPublication } from '../../queries/query-invalidation.js'
import { Button } from '../ui/button.js'
import { WriteButton } from '../shared/AccessControls.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
import { AnswerMarkdown, ANSWER_SOURCES_LABEL } from '../shared/AnswerMarkdown.js'
import { SourceLink } from '../shared/SourceLink.js'
import { Card } from '../ui/card.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { Field, Fields } from '../shared/SettingRows.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { ResearchQueriesSection, type ResearchTemplateOption } from './ResearchQueriesSection.js'
import { DataTablePagination, DataTableSearch, useClientTable } from '../shared/DataTableControls.js'
import { canUseResearchWorkspace, effectiveQueryWorkspace, unavailableTrackingScope, type QueryWorkspace } from '../../lib/project-scope.js'
import { useAccount } from '../../contexts/account-context.js'
import { usePublishAeroView } from '../../contexts/aero-view-context.js'
import { trackedQueriesAeroView } from '../../lib/aero-view.js'

const ACTIVE_DISCOVERY_STATUSES = new Set<DiscoverySessionDto['status']>(['queued', 'seeding', 'probing'])

export type { QueryWorkspace }
export type ResearchWorkspaceMode = 'find' | 'test'
type SavedTrackingSource =
  | { source: 'research'; researchRunQueryId: string }
  | { source: 'discovery'; discoveryProbeId: string }
type PendingTrackingSource = SavedTrackingSource & { trackingSelection?: NonNullable<QueriesSectionProps['selection']> }

/**
 * The project page owns the URL. This section owns only the interaction state
 * that is too transient to bookmark (composer text, a pending review, and a
 * table filter). Keeping this boundary explicit prevents a query edit from
 * accidentally reusing the global run drawer's `runId` parameter.
 */
export interface QueriesSectionProps {
  projectName: string
  queryWorkspace?: QueryWorkspace
  onQueryWorkspaceChange?: (workspace: QueryWorkspace) => void
  researchMode?: ResearchWorkspaceMode
  onResearchModeChange?: (mode: ResearchWorkspaceMode) => void
  selection?: {
    measurementScope: 'project' | 'group' | 'market' | 'property'
    measurementScopeKey?: string
    queryClass: 'all' | 'branded' | 'non-brand' | 'unknown'
    measurementRunId?: string
  }
  onSelectionChange?: (patch: Record<string, unknown>) => void
  trackingQueryId?: string
  onTrackingQueryIdChange?: (queryId: string | undefined) => void
  /** Read-only state that pauses Confirm; the server does not refuse these commits yet. */
  publishGuard?: TrackingPublishGuard
}

export type TrackingPublishGuard = {
  /** A queued run is pinned to the current tracking, so a publish now would not be measured by it. */
  sweepActive: boolean
}

export function QueriesSection({
  projectName,
  queryWorkspace: controlledWorkspace,
  onQueryWorkspaceChange,
  researchMode: controlledResearchMode,
  onResearchModeChange,
  selection = { measurementScope: 'project', queryClass: 'all' },
  onSelectionChange,
  trackingQueryId,
  onTrackingQueryIdChange,
  publishGuard,
}: QueriesSectionProps) {
  const { account } = useAccount()
  const [uncontrolledWorkspace, setUncontrolledWorkspace] = useState<QueryWorkspace>('tracked')
  const [uncontrolledResearchMode, setUncontrolledResearchMode] = useState<ResearchWorkspaceMode>('find')
  const [pendingTrackingSource, setPendingTrackingSource] = useState<PendingTrackingSource | null>(null)
  const viewerResearchConfig = account?.role === 'viewer' ? getViewerResearchConfig() : null
  const showResearchWorkspace = canUseResearchWorkspace(account?.role, viewerResearchConfig)
  const requestedWorkspace = controlledWorkspace ?? uncontrolledWorkspace
  const queryWorkspace = effectiveQueryWorkspace(requestedWorkspace, showResearchWorkspace)
  const researchMode = controlledResearchMode ?? uncontrolledResearchMode
  const tabsId = useId()

  const selectWorkspace = (workspace: QueryWorkspace) => {
    if (controlledWorkspace === undefined) setUncontrolledWorkspace(workspace)
    onQueryWorkspaceChange?.(workspace)
  }
  const selectResearchMode = (mode: ResearchWorkspaceMode) => {
    if (controlledResearchMode === undefined) setUncontrolledResearchMode(mode)
    onResearchModeChange?.(mode)
  }
  const reviewSavedSource = (source: SavedTrackingSource, scope?: ResearchRunScope | null) => {
    // Only a research run's own market or property preselects a destination.
    // A Find result starts at project scope and leaves the Tracked filter alone.
    const trackingSelection = {
      ...selection,
      measurementScope: scope?.kind ?? 'project' as const,
      measurementScopeKey: scope?.key,
    }
    setPendingTrackingSource({ ...source, trackingSelection })
    if (scope !== undefined) onSelectionChange?.({ measurementScope: trackingSelection.measurementScope, measurementScopeKey: trackingSelection.measurementScopeKey })
    selectWorkspace('tracked')
  }

  return (
    <section className="mt-4" aria-labelledby="queries-heading">
      <h2 id="queries-heading" className="sr-only">Queries</h2>
      <WorkspaceTabs
        id={tabsId}
        label="Query workspace"
        value={queryWorkspace}
        onChange={selectWorkspace}
        className="flex flex-wrap items-center gap-1"
        tabClassName="inline-flex h-9 items-center rounded-lg px-3.5 text-copy-15-strong transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
        activeTabClassName="bg-(--picked) text-primary"
        inactiveTabClassName="text-secondary hover:text-primary"
        options={showResearchWorkspace ? [['tracked', 'Tracked'], ['research', 'Research']] : [['tracked', 'Tracked']]}
      />
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${queryWorkspace}`} tabIndex={0} className={queryWorkspace === 'tracked' ? 'mt-4' : 'mt-6'}>
        {queryWorkspace === 'tracked' ? (
          <TrackedQueriesSection
            projectName={projectName}
            selection={selection}
            onSelectionChange={onSelectionChange}
            trackingQueryId={trackingQueryId}
            onTrackingQueryIdChange={onTrackingQueryIdChange}
            pendingTrackingSource={pendingTrackingSource}
            onPendingTrackingSourceHandled={() => setPendingTrackingSource(null)}
            publishGuard={publishGuard}
          />
        ) : (
          <QueryResearchWorkspace
            projectName={projectName}
            selection={selection}
            mode={researchMode}
            onModeChange={selectResearchMode}
            onReviewSavedSource={reviewSavedSource}
            onSelectionChange={onSelectionChange}
            viewerResearchConfig={viewerResearchConfig}
          />
        )}
      </div>
    </section>
  )
}

function QueryResearchWorkspace({
  projectName,
  selection,
  mode,
  onModeChange,
  onReviewSavedSource,
  viewerResearchConfig,
}: {
  projectName: string
  selection: NonNullable<QueriesSectionProps['selection']>
  mode: ResearchWorkspaceMode
  onModeChange: (mode: ResearchWorkspaceMode) => void
  onSelectionChange?: QueriesSectionProps['onSelectionChange']
  onReviewSavedSource: (source: SavedTrackingSource, scope?: ResearchRunScope | null) => void
  viewerResearchConfig: ViewerResearchConfig | null
}) {
  const { canWrite } = useAccount()
  const tabsId = useId()
  const researchWorkspaceEnabled = !canWrite || mode === 'test'
  const workspaceQuery = useQuery({
    ...getApiV1ProjectsByNameQueryTrackingOptions({ client: heyClient, path: { name: projectName } }),
    enabled: researchWorkspaceEnabled,
    staleTime: 60_000,
  })
  const researchTemplatesQuery = useQuery({
    ...getApiV1ProjectsByNameMeasurementQueryTemplatesOptions({ client: heyClient, path: { name: projectName } }),
    enabled: researchWorkspaceEnabled,
    staleTime: 60_000,
  })
  const researchScopeOptions = useMemo<VisibilityReportScopeOption[]>(() => {
    const workspace = workspaceQuery.data
    if (!workspace) return [{ id: 'project', label: 'Whole site', kind: 'project', targetCount: 0 }]
    const groupIdsByTarget = new Map(workspace.targets.map(target => [target.stableKey, [] as string[]]))
    for (const group of workspace.groups) for (const targetKey of group.targetKeys) groupIdsByTarget.get(targetKey)?.push(group.stableKey)
    const groupIdsByMarket = new Map(workspace.markets.map(market => [market.stableKey, new Set<string>()]))
    for (const market of workspace.markets) {
      for (const edge of market.usageEdges) for (const groupId of groupIdsByTarget.get(edge.targetKey) ?? []) groupIdsByMarket.get(market.stableKey)?.add(groupId)
    }
    return [
      { id: 'project', label: 'Whole site', kind: 'project', targetCount: workspace.targets.length },
      ...workspace.groups.map(group => ({ id: group.stableKey, label: group.label, kind: 'group' as const, targetCount: group.targetKeys.length, ...(group.parentGroupKey ? { parentGroupIds: [group.parentGroupKey] } : {}) })),
      ...workspace.markets.map(market => {
        const parentGroupIds = [...(groupIdsByMarket.get(market.stableKey) ?? [])]
        return { id: market.stableKey, label: market.label, kind: 'market' as const, targetCount: 0, ...(parentGroupIds.length ? { parentGroupIds } : {}) }
      }),
      ...workspace.targets.map(target => ({ id: target.stableKey, label: target.label, kind: 'property' as const, targetCount: 1, ...(groupIdsByTarget.get(target.stableKey)?.length ? { parentGroupIds: groupIdsByTarget.get(target.stableKey) } : {}) })),
    ]
  }, [workspaceQuery.data])
  const researchTemplates = useMemo<ResearchTemplateOption[]>(() => (researchTemplatesQuery.data?.templates ?? []).map(template => ({
    id: template.id,
    version: template.updatedAt,
    label: template.name,
    pattern: template.pattern,
    variables: template.variables,
  })), [researchTemplatesQuery.data])
  const researchProps = {
    projectName,
    scopeOptions: researchScopeOptions,
    planRevision: workspaceQuery.data?.active?.revision ?? null,
    selectedScope: (() => {
      const option = researchScopeOptions.find(item => item.kind === selection.measurementScope && item.id === selection.measurementScopeKey)
      const revision = workspaceQuery.data?.active?.revision
      return option && revision && (option.kind === 'market' || option.kind === 'property')
        ? { kind: option.kind, key: option.id, label: option.label, planRevision: revision, expectedPlanRevision: revision }
        : (selection.measurementScope === 'market' || selection.measurementScope === 'property') && selection.measurementScopeKey
          ? { kind: selection.measurementScope, key: selection.measurementScopeKey, label: selection.measurementScopeKey, planRevision: revision ?? 0, expectedPlanRevision: revision ?? 0 }
        : null
    })(),
    scopePending: workspaceQuery.isPending || workspaceQuery.isFetching,
    scopeError: workspaceQuery.isError,
    onRetryScope: () => { void workspaceQuery.refetch() },
    templates: researchTemplates,
  }
  if (!canWrite) {
    return (
      <ResearchQueriesSection
        {...researchProps}
        viewerResearchConfig={viewerResearchConfig}
      />
    )
  }
  return (
    <div>
      <WorkspaceTabs
        id={tabsId}
        label="Research workspace"
        value={mode}
        onChange={onModeChange}
        className="segmented"
        tabClassName="segmented-option pointer-coarse:min-h-11"
        activeTabClassName="segmented-option-active"
        options={[
          ['find', 'Find queries'],
          ['test', 'Test queries'],
        ]}
      />
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${mode}`} tabIndex={0} className="mt-8">
        {mode === 'find' ? (
          <FindQueriesSection
            projectName={projectName}
            onReviewDiscoveryProbe={(discoveryProbeId) => onReviewSavedSource({ source: 'discovery', discoveryProbeId })}
          />
        ) : (
          <ResearchQueriesSection
            {...researchProps}
            onReviewForTracking={({ researchRunQueryId, scope }) => onReviewSavedSource({ source: 'research', researchRunQueryId }, scope ?? null)}
          />
        )}
      </div>
    </div>
  )
}

/**
 * The generated SDK transport is attached in `TrackedQueriesSection`. Keeping
 * the presentation below transport-free makes the review boundary explicit:
 * the browser builds a requested mutation, but the server resolves duplicates,
 * class, exact diff, and next-sweep workload.
 */
function TrackedQueriesWorkspace({
  projectName,
  workspace,
  selection,
  onSelectionChange,
  trackingQueryId,
  onTrackingQueryIdChange,
  pendingTrackingSource,
  onPendingTrackingSourceHandled,
  templates,
  preview,
  isPreviewing,
  isCommitting,
  onPreview,
  onCommit,
  publishGuard,
}: {
  projectName: string
  workspace: QueryTrackingWorkspaceResponse
  selection: NonNullable<QueriesSectionProps['selection']>
  onSelectionChange?: QueriesSectionProps['onSelectionChange']
  trackingQueryId?: string
  onTrackingQueryIdChange?: QueriesSectionProps['onTrackingQueryIdChange']
  pendingTrackingSource: PendingTrackingSource | null
  onPendingTrackingSourceHandled: () => void
  templates: readonly MeasurementQueryTemplate[]
  preview: QueryTrackingPreviewResponse | null
  isPreviewing: boolean
  isCommitting: boolean
  onPreview: (mutation: QueryTrackingMutation) => void
  onCommit: (request: QueryTrackingCommitRequest) => Promise<boolean>
  publishGuard?: TrackingPublishGuard
}) {
  const [action, setAction] = useState<TrackingAction | null>(null)
  const [history, setHistory] = useState<{ queryId: string; trigger: HTMLButtonElement } | null>(null)
  const [draft, setDraft] = useState<TrackingDraft>(() => defaultTrackingDraft(selection))
  const [reviewedMutation, setReviewedMutation] = useState<QueryTrackingMutation | null>(null)
  const editorHeadingRef = useRef<HTMLHeadingElement>(null)
  const editingFrom = useRef<HTMLButtonElement | null>(null)
  const [collapsedTopics, setCollapsedTopics] = useState<Set<string | null>>(new Set())
  function setTopicCollapsed(id: string | null, collapse: boolean) {
    setCollapsedTopics(previous => {
      const next = new Set(previous)
      if (collapse) next.add(id)
      else next.delete(id)
      return next
    })
  }
  const addQueryRef = useRef<HTMLDivElement>(null)
  const returnFocusRef = useRef(false)
  const handledRouteAction = useRef<string | null>(null)
  const unavailableScope = unavailableTrackingScope(workspace, selection)
  const rowsInScope = useMemo(() => filterTrackedRows(workspace.tracked, selection, workspace.mode), [selection, workspace.mode, workspace.tracked])
  const historyRow = history && rowsInScope.find(row => row.queryId === history.queryId)
  const { canWrite } = useAccount()
  const editable = canWrite && !isEmbed() && !isPublicDemo()
  // Topics group a Simple project's queries. Advanced portfolios and embeds show none.
  const topicsEnabled = workspace.mode === 'simple' && !isEmbed()
  const topicsQuery = useQuery({
    ...getApiV1ProjectsByNameTopicsOptions({ client: heyClient, path: { name: projectName } }),
    enabled: topicsEnabled,
  })
  const topicList = topicsEnabled ? topicsQuery.data : undefined
  const topics = topicList?.topics ?? NO_TOPICS
  const topicIdByQuery = useMemo(() => topicIdsByQuery(topics), [topics])
  const topicOf = (row: QueryTrackingTrackedRow) => topicIdByQuery.get(normalizeQueryText(row.queryText)) ?? null
  const topicNames = new Map(topics.map(topic => [topic.id, topic.name]))
  const topicWrites = useTopicWrites(projectName)
  const [creatingTopic, setCreatingTopic] = useState(false)
  const newTopicRef = useRef<HTMLButtonElement>(null)
  const topicSelects = useRef(new Map<string, HTMLSelectElement>())
  const refocusTopicSelect = useRef<string | null>(null)
  const trackedTable = useRef<HTMLTableElement>(null)
  const labels = useMemo(() => assignmentLabels(workspace), [workspace])
  const table = useClientTable({
    rows: rowsInScope,
    pageSize: 12,
    getSearchText: (row) => {
      const topicId = topicOf(row)
      const scope = workspace.mode === 'advanced' ? assignmentRelationships(row, labels, selection).join(' ') : ''
      return `${row.queryText} ${scope} ${row.provenance?.source ?? ''} ${assignmentClasses(row, selection)} ${topicId ? topicNames.get(topicId) ?? '' : ''}`
    },
  })
  const topicGroups = topics.length > 0 ? groupRowsByTopic(table.filteredRows, topics, topicOf, table.hasQuery) : null
  // Suppress a column only when its meaning is identical for every match.
  const matches = table.filteredRows
  const sharedState = (topicGroups || matches.length > 1) && !(workspace.mode === 'advanced' && matches.some(row => !row.assignments.length))
    ? sharedMeasurementState(matches) : null
  const showMeasurement = sharedState === null
  const sharedSource = matches.length > 1 && matches[0].provenance && matches.every(row => row.provenance?.source === matches[0].provenance?.source)
    ? provenanceLabel(matches[0]) : null
  const showSource = !sharedSource && matches.some(row => row.provenance !== null)
  const firstClass = workspace.mode === 'advanced' && matches.length > 1 ? assignmentClasses(matches[0], selection) : null
  const sharedClass = firstClass && matches.every(row => assignmentClasses(row, selection) === firstClass) ? firstClass : null
  const showClass = workspace.mode === 'advanced' && !sharedClass
  const advanced = workspace.mode === 'advanced'
  // A property or class filter can leave no assigned markets. Keep the
  // columns stable while searching or paging through the selected scope.
  const showMarket = advanced && rowsInScope.some(row => row.assignments.some(assignment =>
    assignment.marketKeys.length > 0 && assignmentMatchesSelection(assignment, selection)))
  const columnCount = 1 + Number(editable) + Number(advanced) + Number(showMarket) + Number(showClass) + Number(showSource) + Number(showMeasurement)

  // Moving a query regroups its row, which remounts its Move menu: keep focus on it.
  useEffect(() => {
    const queryId = refocusTopicSelect.current
    if (!queryId) return
    refocusTopicSelect.current = null
    topicSelects.current.get(queryId)?.focus()
  }, [topicList])

  async function assignTopic(row: QueryTrackingTrackedRow, topicId: string | null) {
    refocusTopicSelect.current = row.queryId
    setTopicCollapsed(topicId, false)
    try {
      await topicWrites.assign.mutateAsync({ client: heyClient, path: { name: projectName }, body: { topic: topicId, queries: [row.queryText] } })
      addToast({
        title: `Moved to ${topicId ? topicNames.get(topicId) ?? 'topic' : UNASSIGNED_TOPIC_NAME}`,
        tone: 'positive',
        dedupeKey: `query-topics:assign:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (error) {
      addToast({ title: 'Could not change the topic', detail: extractErrorMessage(error), tone: 'negative' })
    }
  }

  async function renameTopic(topic: QueryTopic, name: string): Promise<string | null> {
    try {
      await topicWrites.rename.mutateAsync({ client: heyClient, path: { name: projectName, topic: topic.id }, body: { name } })
      addToast({ title: 'Topic renamed', tone: 'positive', dedupeKey: `query-topics:rename:${topic.id}`, dedupeMode: 'replace' })
      return null
    } catch (error) {
      return extractErrorMessage(error)
    }
  }

  async function deleteTopic(topic: QueryTopic): Promise<boolean> {
    try {
      const result = await topicWrites.remove.mutateAsync({ client: heyClient, path: { name: projectName, topic: topic.id } })
      const moved = result.unassigned.length
      addToast({
        title: 'Topic deleted',
        detail: moved > 0 ? `${moved} ${moved === 1 ? 'query' : 'queries'} moved to ${UNASSIGNED_TOPIC_NAME}.` : undefined,
        tone: 'positive',
      })
      newTopicRef.current?.focus()
      return true
    } catch (error) {
      addToast({ title: 'Could not delete the topic', detail: extractErrorMessage(error), tone: 'negative' })
      return false
    }
  }

  async function createTopic(name: string): Promise<string | null> {
    try {
      await topicWrites.create.mutateAsync({ client: heyClient, path: { name: projectName }, body: { name } })
      addToast({ title: 'Topic created', detail: 'Use Move on a query to add it to this topic.', tone: 'positive' })
      setCreatingTopic(false)
      newTopicRef.current?.focus()
      return null
    } catch (error) {
      return extractErrorMessage(error)
    }
  }

  useEffect(() => {
    if (unavailableScope) return
    if (!trackingQueryId) {
      handledRouteAction.current = null
      return
    }
    const routeAction = `${trackingQueryId}:${scopeValue(selection)}`
    if (handledRouteAction.current === routeAction) return
    const row = workspace.tracked.find(candidate => candidate.queryId === trackingQueryId)
    if (!row) return
    handledRouteAction.current = routeAction
    setAction({ kind: 'edit', row, audience: workspace.mode === 'advanced' ? audienceForSelection(selection) : undefined, scopeLabel: selectionScopeLabel(selection, workspace) })
    setDraft(draftForRow(row, selection))
    setReviewedMutation(null)
  }, [selection, trackingQueryId, unavailableScope, workspace])

  useEffect(() => {
    if (unavailableScope) return
    if (!pendingTrackingSource) return
    const next = defaultTrackingDraft(pendingTrackingSource.trackingSelection ?? selection)
    editingFrom.current = null
    setAction({ kind: 'add' })
    setDraft(pendingTrackingSource.source === 'research'
      ? { ...next, source: 'research', researchRunQueryId: pendingTrackingSource.researchRunQueryId }
      : { ...next, source: 'discovery', discoveryProbeId: pendingTrackingSource.discoveryProbeId })
    setReviewedMutation(null)
    onPendingTrackingSourceHandled()
  }, [onPendingTrackingSourceHandled, pendingTrackingSource, selection, unavailableScope])

  useEffect(() => {
    if (!unavailableScope) return
    setAction(null)
    setReviewedMutation(null)
    if (trackingQueryId !== undefined) onTrackingQueryIdChange?.(undefined)
  }, [onTrackingQueryIdChange, trackingQueryId, unavailableScope])

  useEffect(() => {
    if (!action) return
    const heading = editorHeadingRef.current
    if (!heading) return
    heading.scrollIntoView?.({ block: 'start' })
    heading.focus({ preventScroll: true })
  }, [action])

  useEffect(() => {
    if (!returnFocusRef.current || action !== null || isCommitting) return
    const target = editingFrom.current
    if (target?.isConnected && !target.disabled) target.focus()
    else addQueryRef.current?.querySelector('button')?.focus()
    editingFrom.current = null
    returnFocusRef.current = false
  }, [action, isCommitting])

  function openAdd(source: TrackingDraft['source'] = 'manual') {
    editingFrom.current = null
    setAction({ kind: 'add' })
    setDraft({ ...defaultTrackingDraft(selection), source })
    setReviewedMutation(null)
    onTrackingQueryIdChange?.(undefined)
  }

  function openEdit(row: QueryTrackingTrackedRow, trigger: HTMLButtonElement) {
    editingFrom.current = trigger
    handledRouteAction.current = `${row.queryId}:${scopeValue(selection)}`
    setAction({ kind: 'edit', row, audience: workspace.mode === 'advanced' ? audienceForSelection(selection) : undefined, scopeLabel: selectionScopeLabel(selection, workspace) })
    setDraft(draftForRow(row, selection))
    setReviewedMutation(null)
    onTrackingQueryIdChange?.(row.queryId)
  }

  function openRemoval(row: QueryTrackingTrackedRow, trigger: HTMLButtonElement) {
    editingFrom.current = trigger
    handledRouteAction.current = `${row.queryId}:${scopeValue(selection)}`
    setAction({ kind: 'remove', row, audience: workspace.mode === 'advanced' ? audienceForSelection(selection) : undefined, scopeLabel: selectionScopeLabel(selection, workspace) })
    setReviewedMutation(null)
    onTrackingQueryIdChange?.(row.queryId)
  }

  function closeAction() {
    returnFocusRef.current = true
    setAction(null)
    setDraft(defaultTrackingDraft(selection))
    setReviewedMutation(null)
    onTrackingQueryIdChange?.(undefined)
  }

  const mutation = action ? mutationForAction(action, draft, workspace) : null
  const needsExplicitContext = action !== null
    && action.kind === 'add'
    && workspace.mode === 'advanced'
    && !hasMarketOnlyAudience(draft)
  const canReview = mutation !== null && (!needsExplicitContext || draft.contexts.length > 0) && !isPreviewing && !isCommitting

  const assignmentScope = JSON.stringify([workspace.workspaceVersion, scopeValue(selection), selection.queryClass])

  function renderRow(row: QueryTrackingTrackedRow) {
    const topicId = topicOf(row)
    const grouped = topicGroups !== null
    const queryCell = (
      <td className="tracking-query-cell text-copy-14-strong text-primary">
        {isEmbed() ? row.queryText : <button
          type="button" aria-haspopup="dialog" aria-label={`View history for ${row.queryText}`} title="View query history and sources"
          className="flex min-h-8 w-full items-center justify-between gap-1 rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-mono-400 pointer-coarse:min-h-11"
          onClick={event => setHistory({ queryId: row.queryId, trigger: event.currentTarget })}
        >
          <span className="min-w-0 wrap-anywhere">{row.queryText}</span>
          <ChevronRight aria-hidden="true" size={15} className="shrink-0 text-secondary" />
        </button>}
      </td>
    )
    const metadata = (
      <>
        {showClass ? <td className="whitespace-nowrap text-copy-13 text-secondary" data-label="Class">{assignmentClasses(row, selection)}</td> : null}
        {showSource ? <td className="whitespace-nowrap text-copy-13 text-secondary" data-label="Source">{provenanceLabel(row)}</td> : null}
        {showMeasurement ? <td className="whitespace-nowrap"><MeasurementStateBadge row={row} outsidePlan={workspace.mode === 'advanced' && row.assignments.length === 0} dateOnly={grouped} /></td> : null}
        {editable && <td className="measurement-table-actions whitespace-nowrap text-right">
          <div className="tracking-row-actions flex min-w-max items-center justify-end gap-0.5 max-sm:min-w-0">
            <WriteButton type="button" variant="ghost" size="sm" className="px-2" disabled={isCommitting} aria-label={`Edit ${row.queryText}`} title="Edit" onClick={event => openEdit(row, event.currentTarget)}>
              <Pencil aria-hidden="true" size={14} /> Edit
            </WriteButton>
            {grouped ? (
              <span className="tracking-move tracking-secondary-action" title="Move to topic">
                <FolderInput aria-hidden="true" size={16} />
                <select
                  ref={element => {
                    if (element) topicSelects.current.set(row.queryId, element)
                    else topicSelects.current.delete(row.queryId)
                  }}
                  aria-label={`Move ${row.queryText} to a topic`}
                  className="tracking-move-select"
                  value={topicId ?? ''}
                  onChange={event => { void assignTopic(row, event.target.value || null) }}
                >
                  {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.name}</option>)}
                  <option value="">{UNASSIGNED_TOPIC_NAME}</option>
                </select>
              </span>
            ) : null}
            <WriteButton type="button" variant="ghost" size="icon" className="tracking-secondary-action size-8" disabled={isCommitting} aria-label={`Remove ${row.queryText}`} title="Remove" onClick={event => openRemoval(row, event.currentTarget)}>
              <Trash2 aria-hidden="true" size={14} />
            </WriteButton>
          </div>
        </td>}
      </>
    )
    if (!advanced) return <tr key={row.queryId}>{queryCell}{metadata}</tr>
    return (
      <AssignedQueryRow
        key={row.queryId} assignmentScope={assignmentScope}
        row={row} labels={labels} selection={selection} columnCount={columnCount} showMarket={showMarket}
        queryCell={queryCell} metadata={metadata}
      />
    )
  }

  if (unavailableScope) {
    return <div className="query-tracking-workspace space-y-4"><section aria-label="Tracked queries" className="py-4 text-label-14 text-secondary">
      <p>This saved {selection.measurementScope} filter is unavailable in the current measurement.</p>
      <Button type="button" variant="outline" className="mt-3" onClick={() => onSelectionChange?.({ measurementScope: 'project', measurementScopeKey: undefined })}>Show whole site</Button>
    </section></div>
  }

  return (
    <div className="query-tracking-workspace space-y-4">
      {action && editable && (
        <fieldset disabled={isCommitting} aria-busy={isCommitting} className="m-0 min-w-0 border-0 p-0">
        <TrackingComposer
          workspace={workspace}
          templates={templates}
          action={action}
          draft={draft}
          onDraftChange={(next) => { setDraft(next); setReviewedMutation(null) }}
          onClose={closeAction}
          canReview={canReview}
          isPreviewing={isPreviewing}
          editorHeadingRef={editorHeadingRef}
          onReview={() => {
            if (!mutation) return
            setReviewedMutation(mutation)
            onPreview(mutation)
          }}
        />
        </fieldset>
      )}

      {editable && preview && reviewedMutation && action && (
        <TrackingPreview
          preview={preview}
          workspace={workspace}
          isCommitting={isCommitting}
          sweepActive={publishGuard?.sweepActive ?? false}
          onConfirm={asyncHandler(async () => {
            const saved = await onCommit({
              ...reviewedMutation,
              expectedWorkspaceVersion: preview.workspaceVersion,
              previewToken: preview.previewToken,
              reviewedAt: preview.reviewedAt,
            })
            if (saved) closeAction()
          })}
        />
      )}

      <section aria-label="Tracked queries">
        <div className="flex flex-wrap items-center gap-2">
          <DataTableSearch
            value={table.query}
            onChange={table.setQuery}
            label="Filter tracked queries"
            placeholder={topicGroups ? 'Find a query or topic' : workspace.mode === 'advanced' ? 'Find a query, property or market' : 'Find a query'}
            className="min-w-0 basis-full sm:max-w-sm sm:flex-1 sm:basis-56"
          />
          {workspace.mode === 'advanced' ? <TrackingQueryTypeFilter selection={selection} onSelectionChange={onSelectionChange} /> : null}
          {editable && (
            <div className="ml-auto" ref={addQueryRef}><WriteButton type="button" size="sm" className="min-h-9" disabled={isCommitting} onClick={() => openAdd()}>
              <Plus aria-hidden="true" size={14} />
              Add query
            </WriteButton></div>
          )}
          {topicsEnabled && canWrite && topicList ? (
            <Button ref={newTopicRef} type="button" size="sm" className="min-h-9" variant="outline" aria-expanded={creatingTopic} onClick={() => setCreatingTopic(true)}>
              <FolderPlus aria-hidden="true" size={14} />
              New topic
            </Button>
          ) : null}
        </div>
        {creatingTopic && topicsEnabled && canWrite ? (
          <TopicCreateForm
            onCreate={createTopic}
            onCancel={() => {
              setCreatingTopic(false)
              newTopicRef.current?.focus()
            }}
          />
        ) : null}
        {topicsEnabled && topicsQuery.isError ? (
          <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-copy-13 text-secondary">
            <span>Could not load topics: {extractErrorMessage(topicsQuery.error)}</span>
            <Button type="button" size="sm" variant="outline" onClick={() => { void topicsQuery.refetch() }}>Retry</Button>
          </div>
        ) : null}
        <div className="tracking-count-line">
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span>{table.totalRows.toLocaleString('en-US')} {table.totalRows === 1 ? 'query' : 'queries'}</span>
            {sharedState ? <><span className="sr-only">, all</span> <MeasurementStateBadge row={sharedState} /></> : null}
          </p>
          {sharedClass && <span>· {sharedClass}</span>}
          {sharedSource && <span>· {sharedSource} source</span>}
        </div>
        {selection.measurementScope === 'group' ? <p className="mt-1 text-copy-13 text-secondary">Queries belong to properties, so a shared query can also cover other groups.</p> : null}

        {workspace.mode === 'advanced' && !workspace.active ? <p className="mt-3 text-copy-14 text-caution">Publish your measurement setup before running a sweep.</p> : null}

        {(topicGroups ? topicGroups.length === 0 : table.rows.length === 0) ? (
          <p className="mt-5 text-copy-14 text-secondary">
            {table.hasQuery ? 'No tracked queries match that search.' : 'No tracked queries in this scope yet.'}
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table ref={trackedTable} tabIndex={-1} className={`scroll-mt-24 evidence-table measurement-responsive-table tracking-table table-auto${workspace.mode === 'advanced' ? ' tracking-table-advanced' : ''}${topicGroups ? ' tracking-table-grouped' : ''}`}>
              <thead className={topicGroups && !showSource && !showMeasurement ? 'sr-only' : undefined}>
                <tr>
                  <th>Query</th>
                  {advanced && <th scope="col" className="tracking-property-column">Property</th>}
                  {showMarket && <th scope="col" className="tracking-market-column">Market</th>}
                  {showClass && <th className="tracking-fit-cell">Class</th>}
                  {showSource && <th className="tracking-fit-cell">Source</th>}
                  {showMeasurement && <th className="tracking-fit-cell">Measurement</th>}
                  {editable && <th className="measurement-table-actions"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              {topicGroups ? topicGroups.map(group => {
                const id = group.topic?.id ?? null
                const collapsed = !table.hasQuery && collapsedTopics.has(id)
                return <tbody key={group.topic?.id ?? 'unassigned'}>
                  <TopicGroupHeading
                    topic={group.topic}
                    collapsed={collapsed}
                    onToggle={table.hasQuery || !group.rows.length ? undefined : () => setTopicCollapsed(id, !collapsed)}
                    queryCount={group.topic ? group.topic.queries.length : topicList?.unassigned.length ?? group.rows.length}
                    colSpan={columnCount}
                    canWrite={canWrite}
                    onRename={renameTopic}
                    onDelete={deleteTopic}
                  />
                  {collapsed ? null : group.rows.length === 0 ? (
                    <tr>
                      <td colSpan={columnCount} className="text-copy-13 text-secondary">
                        <span className="tracking-topic-sticky block">
                          {canWrite ? 'No queries yet. Use Move on a query to add it here.' : 'No queries in this topic yet.'}
                        </span>
                      </td>
                    </tr>
                  ) : group.rows.map(row => renderRow(row))}
                </tbody>
              }) : (
                <tbody>{table.rows.map(row => renderRow(row))}</tbody>
              )}
            </table>
          </div>
        )}
        {topicGroups ? null : (
          <DataTablePagination
            page={table.page}
            pageSize={table.pageSize}
            visibleRows={table.rows.length}
            totalRows={table.totalRows}
            itemLabel="queries"
            onPageChange={page => {
              table.setPage(page)
              trackedTable.current?.focus({ preventScroll: true })
              if (typeof trackedTable.current?.scrollIntoView === 'function') trackedTable.current.scrollIntoView({ block: 'start' })
            }}
          />
        )}
      </section>
      {history && historyRow && !isEmbed() ? <TrackedQueryHistory
        key={JSON.stringify([projectName, workspace.workspaceVersion, scopeValue(selection), selection.queryClass, historyRow.queryId])}
        projectName={projectName} row={historyRow} mode={workspace.mode} selection={selection}
        scopeLabel={[topicNames.get(topicOf(historyRow) ?? ''), selectionScopeLabel(selection, workspace)].filter(Boolean).join(' · ')}
        onClose={() => setHistory(null)}
        onClosed={() => history.trigger.focus({ preventScroll: true })}
      /> : null}
    </div>
  )
}

const HISTORY_BATCH = 4
const TRACKED_CLASS = { branded: 'Branded', 'non-brand': 'Non-brand', unknown: 'Unclassified' }
const QUERY_PICKER = 'h-9 max-w-full rounded-md border border-default bg-surface px-2 text-label-14 text-primary hover:border-strong focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11'

interface SavedObservation {
  key: string
  answer: VisibilityReportEvidenceRow
  projectId: string
  context: string
  contextKey: string
  revision: number | null
  modelChoice: string
  comparisonScope: string | null
  partial: boolean
}

/** The location is only a label. Advanced comparisons also require the
 * same execution key within the exact frozen plan revision. */
export function savedComparisonScope(
  query: { queryId: string | null; marketKeys?: string[] } | undefined,
  answer: Pick<VisibilityReportEvidenceRow, 'queryKey' | 'query' | 'model' | 'provider' | 'location' | 'targetKeys'>,
  queryClass: VisibilityReportResponse['populations'][number]['queryClass'],
  revision: number | null,
  advanced: boolean,
) {
  return query?.queryId && answer.model && (!advanced || (revision && answer.targetKeys.length))
    ? JSON.stringify([query.queryId, answer.queryKey, revision, answer.query, queryClass, answer.provider, answer.location, [...answer.targetKeys].sort(), [...(query.marketKeys ?? [])].sort()])
    : null
}

/** A single snapshot can have independent verdicts in two different frozen classes. */
export function savedObservations(report: VisibilityReportResponse, projectId: string): SavedObservation[] {
  const advanced = report.selection.mode === 'advanced'
  const label = (kind: 'property' | 'market', key: string) => report.scopeOptions.find(option => option.kind === kind && option.id === key)?.label ?? key
  return report.populations.flatMap(population => population.evidence.items.map(answer => {
    const query = population.queries.items.find(item => item.queryKey === answer.queryKey && Array.isArray(item.sourceSnapshotIds) && item.sourceSnapshotIds.includes(answer.answerId))
    const revision = report.selection.measurement.measuredRevision
    const properties = answer.targetKeys.map(key => label('property', key))
    const markets = query?.marketKeys ?? []
    const context = [
      TRACKED_CLASS[population.queryClass],
      advanced && properties.length ? `${properties.length > 1 ? 'Any of ' : ''}${properties.join(', ')}` : null,
      advanced ? !query ? 'Market unavailable' : markets.length ? `Market · ${markets.map(key => label('market', key)).join(', ')}` : 'No market' : null,
      answer.location ? `Requested location · ${answer.location}` : 'No location requested',
    ].filter(Boolean).join(' · ')
    const comparisonScope = savedComparisonScope(query, answer, population.queryClass, revision, advanced)
    return {
      key: JSON.stringify([answer.runId, answer.answerId, population.queryClass, answer.queryKey]),
      answer, projectId, context, comparisonScope, revision,
      contextKey: JSON.stringify([population.queryClass, [...answer.targetKeys].sort(), [...markets].sort(), answer.location, context]),
      modelChoice: JSON.stringify([answer.provider, answer.model]),
      partial: report.selection.measurement.state === 'partial',
    }
  }))
}

function HistorySignalCell({ signal, answer }: { signal: 'mentioned' | 'cited'; answer: VisibilityReportEvidenceRow }) {
  const value = answer[signal]
  const unavailable = signal === 'mentioned'
    ? answer.mentionUnavailableReason === 'identity-ambiguous' ? VISIBILITY_DISPLAY_COPY.ambiguous : 'Not checked'
    : answer.citationUnavailableReason === 'citation-not-measured' ? CITATION_NOT_MEASURED.label : 'Not checked'
  return <td className="px-1 text-center text-copy-13 text-secondary max-md:px-0 max-md:text-left">
    <span className="mr-1 md:hidden">{signal === 'mentioned' ? 'Mentioned' : 'Cited'}</span>
    {value === null ? unavailable : value
      ? <span className="inline-flex items-center gap-1 align-middle text-positive"><CircleCheck aria-hidden="true" size={14} />Yes</span>
      : <span className="inline-flex items-center gap-1 align-middle"><CircleMinus aria-hidden="true" size={14} />No</span>}
  </td>
}

function HistorySignals({ answer }: { answer: VisibilityReportEvidenceRow }) {
  return <div className="flex flex-wrap gap-1.5">
    <ToneBadge tone={answer.mentioned ? 'positive' : 'neutral'}>{answer.mentioned === null
      ? answer.mentionUnavailableReason === 'identity-ambiguous' ? VISIBILITY_DISPLAY_COPY.ambiguous : 'Mention not checked'
      : answer.mentioned ? 'Mentioned' : 'Not mentioned'}</ToneBadge>
    <ToneBadge tone={answer.cited ? 'positive' : 'neutral'}>{answer.cited === null
      ? answer.citationUnavailableReason === 'citation-not-measured' ? CITATION_NOT_MEASURED.signal : 'Citation not checked'
      : answer.cited ? 'Cited' : 'Not cited'}</ToneBadge>
  </div>
}

export function HistoryAnswer({ observation }: { observation: SavedObservation }) {
  const { answer, projectId } = observation
  // Only the opened observation needs a full run. That run supplies the exact
  // text and requested model, never the project-wide verdicts for a Property.
  const run = useRunDetail(answer.runId)
  const snapshot = run.data?.projectId === projectId && run.data.id === answer.runId
    ? run.data.snapshots?.find(item => item.id === answer.answerId && item.runId === answer.runId && item.provider === answer.provider)
    : undefined
  const grounding = snapshot?.groundingSources ?? []
  const urls = answer.sources.length ? answer.sources : snapshot?.citedUrls ?? []
  const sources = urls.length ? urls.map(uri => ({ uri, title: grounding.find(source => source.uri === uri)?.title })) : grounding
  const domains = snapshot?.citedDomains ?? []
  const partial = snapshot?.captureStatus === CitedUrlCaptureStatuses.partial
  const linkedHosts = new Set(urls.map(hostOf))
  const remaining = partial && urls.length ? new Set([
    ...domains.filter(domain => !linkedHosts.has(hostOf(domain))),
    ...grounding.flatMap(source => source.title && !urls.includes(source.uri) ? [source.title] : []),
  ]) : null
  return <article className="min-w-0 space-y-3 [overflow-wrap:anywhere]" aria-label={formatSweepInstant(answer.createdAt)}>
    <div>
      <time dateTime={answer.createdAt} className="text-copy-13 text-secondary">{formatSweepInstant(answer.createdAt)}</time>
      <h3 className="text-heading-16 text-heading">{providerDisplayName(answer.provider)}</h3>
      <p className="mt-1 text-copy-13 text-secondary">{observation.context}{observation.revision && ` · Revision ${observation.revision}`}</p>
      <p className="text-copy-13 text-primary">Served model · {answer.model ?? 'Not disclosed'}</p>
      {snapshot && <p className="text-copy-13 text-secondary">Requested model · {snapshot.model ?? 'Not recorded'}</p>}
      {snapshot?.supportedContext && <p className="text-copy-13 text-secondary">Provider location · {snapshot.supportedContext.status}{snapshot.supportedContext.resolved ? ` · ${snapshot.supportedContext.resolved.label}` : ''}</p>}
      {observation.partial && <p className="text-copy-13 text-caution">Partial check</p>}
    </div>
    <HistorySignals answer={answer} />
    {run.isPending ? <p role="status">Loading saved answer…</p>
      : !snapshot || run.isError ? <div role="alert" className="text-copy-14 text-secondary">
        Saved answer unavailable. <Button variant="outline" size="sm" onClick={() => { void run.refetch() }}>Retry answer</Button>
      </div> : snapshot.answerText ? <AnswerMarkdown headingLevel={4} copyable>{snapshot.answerText}</AnswerMarkdown>
        : <p className="text-copy-14 text-secondary">Answer text unavailable.</p>}
    {sources.length || domains.length ? <details open className="border-t border-default pt-2">
      <summary className="cursor-pointer py-1 text-label-14-strong text-heading">{urls.length ? ANSWER_SOURCES_LABEL : sources.length ? 'Grounding sources' : 'Cited domains'} ({sources.length || domains.length})</summary>
      {partial && <p className="text-copy-13 text-caution">
        {snapshot.resolvedCount != null && snapshot.sourceCount != null
          ? `${snapshot.resolvedCount} of ${snapshot.sourceCount} source links resolved`
          : 'Some source links could not be resolved.'}
      </p>}
      <ul className="mt-2 space-y-2 text-copy-14 text-secondary">
        {sources.length ? sources.map(({ uri, title }, index) => <li key={index}><SourceLink url={uri} title={title} /></li>)
          : domains.map(domain => <li key={domain}>{domain}</li>)}
        {remaining && Array.from(remaining, label => <li key={label}>{label}</li>)}
      </ul>
    </details> : !run.isPending && <p className="text-copy-13 text-secondary">{answer.citationUnavailableReason === 'citation-not-measured' ? CITATION_NOT_MEASURED.sources : 'No source links saved.'}</p>}
  </article>
}

function TrackedQueryHistory({ projectName, row, mode, selection, scopeLabel, onClose, onClosed }: {
  projectName: string
  row: QueryTrackingTrackedRow
  mode: QueryTrackingWorkspaceResponse['mode']
  selection: NonNullable<QueriesSectionProps['selection']>
  scopeLabel: string
  onClose: () => void
  onClosed: () => void
}) {
  const [limit, setLimit] = useState(HISTORY_BATCH)
  const [model, setModel] = useState('')
  const [context, setContext] = useState('')
  const [selectedKey, setSelectedKey] = useState('')
  const [earlierKey, setEarlierKey] = useState('')
  const back = useRef<HTMLButtonElement>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  // Reuse the project dashboard's run list. Simple multi-location sweeps
  // have one distinct run ID per location, even at identical timestamps.
  const runsQuery = useQuery({
    ...getApiV1ProjectsByNameRunsOptions({ client: heyClient, path: { name: projectName }, query: { kind: RunKinds['answer-visibility'] } }),
    staleTime: RUNS_STALE_MS,
  })
  const runs = (runsQuery.data ?? []).filter(run => run.trigger !== RunTriggers.probe
    && (run.status === RunStatuses.completed || run.status === RunStatuses.partial)
    && Boolean(run.measurementPlanVersionId) === (mode === 'advanced')).reverse()
  const loaded = runs.slice(0, limit)
  function reportOptions(runId: string, identity: { queryId: string } | { queryKey: string }) {
    return {
      ...getApiV1ProjectsByNameVisibilityReportOptions({
        client: heyClient, path: { name: projectName },
        query: {
          mode, runId, ...identity, limit: 100,
          scope: selection.measurementScope, scopeKey: selection.measurementScopeKey,
          queryClass: mode === 'advanced' ? selection.queryClass : 'all',
        },
      }),
      retry: false,
      staleTime: RUNS_STALE_MS,
    }
  }
  // Simple executions use the tracked ID as their report key. Advanced
  // executions have separate frozen keys which only the report can supply.
  const reports = useQueries({ queries: loaded.map(run => reportOptions(run.id,
    mode === 'simple' ? { queryKey: row.queryId } : { queryId: row.queryId })) })
  const observations = reports.flatMap(({ data }, index) => data && data.selection.run.id === loaded[index].id
    ? savedObservations(data, loaded[index].projectId).filter(item => item.answer.runId === loaded[index].id) : [])
    .sort((a, b) => b.answer.createdAt.localeCompare(a.answer.createdAt) || a.key.localeCompare(b.key))
  const models = new Map(observations.map(({ modelChoice, answer }) => [modelChoice,
    [providerDisplayName(answer.provider), answer.model && answer.model === openRouterRouteModel(answer.provider) ? null : answer.model ?? 'Model not disclosed'].filter(Boolean).join(' · ')]))
  const contexts = new Map(observations.map(item => [item.contextKey, item.context]))
  const visible = observations.filter(item => (!model || item.modelChoice === model) && (!context || item.contextKey === context))
  const sharedContext = visible.length > 0 && visible.every(item => item.contextKey === visible[0].contextKey) ? visible[0].context : null

  // Query-ID reports omit bodies. Ask for one execution at most per check,
  // never a request per row. Ambiguous checks wait for a narrower filter.
  const previewRequests = mode === 'simple' ? [] : loaded.flatMap(run => {
    const rows = visible.filter(item => item.answer.runId === run.id)
    const first = rows.at(0)
    if (!first?.revision || rows.every(item => item.answer.answerText)
      || rows.some(item => item.answer.queryKey !== first.answer.queryKey)) return []
    return [{ run, queryKey: first.answer.queryKey }]
  })
  const previews = useQueries({ queries: previewRequests.map(({ run, queryKey }) => ({
    ...reportOptions(run.id, { queryKey }), enabled: !selectedKey,
  })) })
  const excerpts = new Map<string, SavedObservation>()
  const loadingPreviews = new Set<string>()
  previews.forEach(({ data, isPending }, index) => {
    const { run, queryKey } = previewRequests[index]
    if (isPending) loadingPreviews.add(run.id)
    if (!data || data.selection.run.id !== run.id) return
    for (const item of savedObservations(data, run.projectId)) {
      if (item.answer.runId === run.id && item.answer.queryKey === queryKey) excerpts.set(item.key, item)
    }
  })
  function excerpt(item: SavedObservation) {
    if (item.answer.answerText) return item.answer.answerText
    const candidate = excerpts.get(item.key)
    if (candidate && candidate.revision === item.revision && candidate.answer.provider === item.answer.provider
      && candidate.contextKey === item.contextKey && candidate.answer.model === item.answer.model) return candidate.answer.answerText
    return null
  }
  const selected = observations.find(item => item.key === selectedKey)
  const previous = selected?.comparisonScope ? observations.filter(item => item.comparisonScope === selected.comparisonScope
    && item.answer.runId !== selected.answer.runId && item.answer.createdAt < selected.answer.createdAt) : []
  const earlier = previous.find(item => item.key === earlierKey)
  const pending = reports.some(report => report.isPending)
  const more = runs.length > loaded.length && <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => setLimit(value => value + HISTORY_BATCH)}>Load older checks</Button>
  const progress = <>
    {runsQuery.isError && <p role="alert">Could not load checks. <Button variant="outline" size="sm" onClick={() => { void runsQuery.refetch() }}>Retry</Button></p>}
    {reports.map((report, index) => {
      const run = loaded[index]
      const unavailable = parseVisibilityReportScopeErrorDetails(apiErrorDetails(report.error))
      const capped = report.data?.populations.some(population => population.evidence.nextCursor || population.queries.nextCursor)
      const reason = unavailable ? 'Scope unavailable for this check' : report.isError ? 'Check unavailable'
        : report.data?.selection.availability.state === 'unsupported' ? 'Saved plan unsupported'
          : capped ? 'First 100 observations per class' : null
      return reason && <p key={run.id} className="mt-2 text-copy-13 text-secondary" role="status">
        {formatSweepInstant(run.createdAt)} · {reason} {report.isError && !unavailable && <Button variant="outline" size="sm" onClick={() => { void report.refetch() }}>Retry</Button>}
      </p>
    })}
    {(runsQuery.isPending || pending) && <p role="status" className="py-3 text-copy-14 text-secondary">Loading saved checks…</p>}
  </>
  function showList() {
    setSelectedKey('')
    setEarlierKey('')
  }
  useEffect(() => {
    if (selectedKey) back.current?.focus()
    else opener.current?.focus()
  }, [selectedKey])

  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay-scrim/80 backdrop-blur-sm" />
      <Dialog.Content className="evidence-modal max-w-[62rem]" onCloseAutoFocus={event => { event.preventDefault(); onClosed() }}
        onEscapeKeyDown={event => { if (selectedKey) { event.preventDefault(); showList() } }}>
        <div className="evidence-modal-header">
          <div className="min-w-0 flex-1">
            <Dialog.Title className="text-heading-16 text-heading">Query history</Dialog.Title>
            <Dialog.Description className="mt-5 max-h-[18dvh] overflow-y-auto [overflow-wrap:anywhere]">
              <span className="block text-heading-16 text-heading">{row.queryText}</span>
              <span className="mt-1 block text-copy-13 text-secondary">{scopeLabel}{!selectedKey && sharedContext && ` · ${sharedContext}`}</span>
            </Dialog.Description>
          </div>
          <Dialog.Close asChild><Button variant="ghost" size="icon" aria-label="Close query history"><X size={16} /></Button></Dialog.Close>
        </div>
        <div hidden={Boolean(selectedKey)} className="min-h-0 overflow-y-auto px-4 py-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            {(contexts.size > 1 || context) && <select className={`${QUERY_PICKER} min-w-0 md:max-w-xs`} aria-label="Filter by saved scope and location" value={context} onChange={event => setContext(event.target.value)}>
              <option value="">All scopes and locations</option>
              {[...contexts].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>}
            {(models.size > 1 || model) && <select className={QUERY_PICKER} aria-label="Filter by engine and served model" value={model} onChange={event => setModel(event.target.value)}>
              <option value="">All engines and models</option>
              {[...models].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>}
            {runsQuery.data && <span className="text-copy-13 text-secondary sm:ml-auto">Saved checks · {loaded.length} of {runs.length}</span>}
          </div>
          {!selectedKey && progress}
          {visible.length ? <table aria-label="Saved observations" className="mt-3 w-full text-left text-copy-14 max-md:block">
            <thead className="text-label-13 text-secondary max-md:sr-only"><tr>
              <th className="w-24 py-2 pr-2">Saved</th>
              <th className="w-44 pr-3">Engine and model</th>
              <th>Answer</th>
              <th className="w-24 px-1 text-center">Mentioned</th>
              <th className="w-20 px-1 text-center">Cited</th>
              <th className="w-9"><span className="sr-only">Open</span></th>
            </tr></thead>
            <tbody className="max-md:block">{visible.map(item => {
              const text = excerpt(item)
              return <tr key={item.key} className="relative border-t border-default hover:bg-surface-subtle focus-within:bg-surface-subtle max-md:grid max-md:grid-cols-[1fr_1fr_auto] max-md:items-center max-md:gap-2 max-md:py-3">
                <td className="pr-3 text-copy-13 text-secondary md:py-3">
                  <time dateTime={item.answer.createdAt} title={formatTimestamp(item.answer.createdAt)}>{formatSweepDay(item.answer.createdAt)}
                    <span className="block">{formatSweepInstant(item.answer.createdAt, item.answer.createdAt)}</span>
                  </time>
                  {item.partial && <span className="block text-copy-13 text-caution">Partial</span>}
                </td>
                <td className="pr-3 text-primary [overflow-wrap:anywhere]">
                  <div className="flex items-start gap-2">
                    <ConnectionMark id={`provider-${item.answer.provider}`} fallback={Bot} />
                    <div className="min-w-0">
                      {providerDisplayName(item.answer.provider)}
                      {item.answer.model !== openRouterRouteModel(item.answer.provider) || !item.answer.model ? <span className="block text-copy-13 text-secondary">{item.answer.model ?? 'Model not disclosed'}</span> : null}
                    </div>
                  </div>
                </td>
                <td className="pr-3 text-copy-13 text-secondary [overflow-wrap:anywhere] max-md:col-span-full md:py-3">
                  {item.answer.query !== row.queryText && <span className="block text-primary">{item.answer.query}</span>}
                  {!sharedContext && <span className="mb-1 block">{item.context}</span>}
                  {text ? <div inert className="line-clamp-2 [&_.answer-markdown]:text-copy-13 [&_.answer-markdown]:text-primary [&_a]:text-primary [&_a]:no-underline"><AnswerMarkdown previewLength={140}>{text}</AnswerMarkdown></div>
                    : <span>{loadingPreviews.has(item.answer.runId) ? 'Loading preview…' : 'Preview unavailable'}</span>}
                </td>
                <HistorySignalCell signal="mentioned" answer={item.answer} />
                <HistorySignalCell signal="cited" answer={item.answer} />
                <td className="max-md:col-start-3 max-md:row-start-1">
                  <Button type="button" size="icon" variant="ghost" aria-label="View answer" title="View answer and sources"
                    className="cursor-pointer after:absolute after:inset-0" onClick={event => {
                      opener.current = event.currentTarget
                      setSelectedKey(item.key)
                    }}><ChevronRight size={16} aria-hidden="true" /></Button>
                </td>
              </tr>
            })}</tbody>
          </table> : !runsQuery.isPending && !pending && !runsQuery.isError && !reports.some(report => report.isError) && <p className="py-4 text-copy-14 text-secondary">
            {model || context ? 'No matching observations in the loaded checks.' : 'No saved observations for this query in the loaded checks.'}
          </p>}
          {more && <div className="mt-3">{more}</div>}
        </div>
        {selectedKey && <div className="min-h-0 space-y-4 overflow-y-auto p-4 sm:p-6">
          <div className="flex flex-wrap items-center gap-3">
            <Button ref={back} variant="outline" size="sm" onClick={showList}>Back to history</Button>
            {previous.length > 0 && <label className="flex min-w-0 flex-wrap items-center gap-2 text-label-14">
              Compare models
              <select className={QUERY_PICKER} value={earlier?.key ?? ''} onChange={event => setEarlierKey(event.target.value)}>
                <option value="">Choose an earlier answer</option>
                {previous.map(item => <option key={item.key} value={item.key}>{formatSweepInstant(item.answer.createdAt)} · {item.answer.model}</option>)}
              </select>
            </label>}
            {more}
          </div>
          {progress}
          {!selected ? <p role="status">This observation is no longer available in the loaded checks.</p> : <>
            {selected.answer.query !== row.queryText && <p className="text-copy-14-strong [overflow-wrap:anywhere]">{selected.answer.query}</p>}
            {earlier && <p className="text-copy-13 text-secondary">{earlier.answer.model === selected.answer.model
              ? 'Both answers report the same model ID. Provider changes may still affect results.'
              : 'The reported models differ. Other factors may also affect the answers.'}</p>}
            <div className={earlier ? 'grid gap-6 md:grid-cols-2' : 'max-w-prose'}>
              {earlier && <HistoryAnswer key={earlier.key} observation={earlier} />}
              <HistoryAnswer key={selected.key} observation={selected} />
            </div>
          </>}
        </div>}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>
}

type QueryTopic = QueryTopicListDto['topics'][number]
type TopicGroup = { topic: QueryTopic | null; rows: QueryTrackingTrackedRow[] }

const NO_TOPICS: readonly QueryTopic[] = []

/** Membership is keyed by the normalized query text, as the API stores it. */
function topicIdsByQuery(topics: readonly QueryTopic[]): Map<string, string> {
  const ids = new Map<string, string>()
  for (const topic of topics) {
    for (const query of topic.queries) ids.set(normalizeQueryText(query), topic.id)
  }
  return ids
}

/**
 * Rows under their topic, in the API's topic order, then Unassigned. An empty
 * topic keeps its heading so it can be renamed or deleted; a search shows only
 * the groups it matches.
 */
function groupRowsByTopic(
  rows: readonly QueryTrackingTrackedRow[],
  topics: readonly QueryTopic[],
  topicOf: (row: QueryTrackingTrackedRow) => string | null,
  searching: boolean,
): TopicGroup[] {
  const rowsByTopic = new Map<string | null, QueryTrackingTrackedRow[]>()
  for (const row of rows) {
    const topicId = topicOf(row)
    const list = rowsByTopic.get(topicId)
    if (list) list.push(row)
    else rowsByTopic.set(topicId, [row])
  }
  return [
    ...topics.map(topic => ({ topic, rows: rowsByTopic.get(topic.id) ?? [] })),
    { topic: null, rows: rowsByTopic.get(null) ?? [] },
  ].filter(group => group.rows.length > 0 || (!searching && group.topic !== null))
}

/** The list after the API moved these queries: every spelling of each one leaves its old place. */
function withQueriesMoved(list: QueryTopicListDto, queries: readonly string[], topicId: string | null): QueryTopicListDto {
  const keys = new Set(queries.map(normalizeQueryText))
  const moving: string[] = []
  const keep = (texts: readonly string[]) => texts.filter(text => {
    if (!keys.has(normalizeQueryText(text))) return true
    moving.push(text)
    return false
  })
  const topics = list.topics.map(topic => ({ ...topic, queries: keep(topic.queries) }))
  const unassigned = keep(list.unassigned)
  return topicId === null
    ? { ...list, topics, unassigned: [...unassigned, ...moving] }
    : { ...list, topics: topics.map(topic => topic.id === topicId ? { ...topic, queries: [...topic.queries, ...moving] } : topic), unassigned }
}

/**
 * Topic writes. Each success also refreshes every read of the project (see
 * `refreshQueriesAfterWrite`); the list is updated from the response first so
 * a heading or a moved row never shows its old state in between. A move shows
 * at once and an error reloads the list from the API.
 */
function useTopicWrites(projectName: string) {
  const queryClient = useQueryClient()
  const listKey = getApiV1ProjectsByNameTopicsQueryKey({ client: heyClient, path: { name: projectName } })
  const updateList = (update: (list: QueryTopicListDto) => QueryTopicListDto) => {
    queryClient.setQueryData<QueryTopicListDto>(listKey, list => list ? update(list) : list)
  }
  return {
    create: useMutation({
      ...postApiV1ProjectsByNameTopicsMutation(),
      meta: { skipGlobalErrorToast: true },
      onSuccess: topic => updateList(list => list.topics.some(entry => entry.id === topic.id) ? list : { ...list, topics: [...list.topics, topic] }),
    }),
    rename: useMutation({
      ...patchApiV1ProjectsByNameTopicsByTopicMutation(),
      meta: { skipGlobalErrorToast: true },
      onSuccess: topic => updateList(list => ({ ...list, topics: list.topics.map(entry => entry.id === topic.id ? topic : entry) })),
    }),
    remove: useMutation({
      ...deleteApiV1ProjectsByNameTopicsByTopicMutation(),
      meta: { skipGlobalErrorToast: true },
      onSuccess: result => updateList(list => ({
        ...list,
        topics: list.topics.filter(entry => entry.id !== result.deleted.id),
        unassigned: [...list.unassigned, ...result.unassigned],
      })),
    }),
    assign: useMutation({
      ...putApiV1ProjectsByNameTopicAssignmentsMutation(),
      meta: { skipGlobalErrorToast: true },
      onMutate: async variables => {
        await queryClient.cancelQueries({ queryKey: listKey })
        updateList(list => withQueriesMoved(list, variables.body.queries, variables.body.topic))
      },
      onError: () => { void queryClient.invalidateQueries({ queryKey: listKey }) },
    }),
  }
}

function TopicCreateForm({ onCreate, onCancel }: {
  /** Resolves to the API's refusal, or null once the topic exists. */
  onCreate: (name: string) => Promise<string | null>
  onCancel: () => void
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const errorId = useId()

  useEffect(() => { inputRef.current?.focus() }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!name.trim() || saving) return
    setSaving(true)
    setError(null)
    const refusal = await onCreate(name.trim())
    setSaving(false)
    if (refusal) setError(refusal)
  }

  return (
    <form
      aria-label="New topic"
      className="tracking-topic-form"
      onSubmit={event => { void submit(event) }}
      onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => { if (event.key === 'Escape' && !saving) onCancel() }}
    >
      <label className="tracking-topic-name-field">
        <span className="mb-1 block text-label-12-strong text-secondary">Topic name</span>
        <input
          ref={inputRef}
          className="topic-field w-full"
          value={name}
          maxLength={QUERY_TOPIC_NAME_MAX_LENGTH}
          placeholder="e.g. Urgent care"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={event => { setName(event.target.value); setError(null) }}
        />
      </label>
      <Button type="submit" size="sm" disabled={saving || !name.trim()}>{saving ? 'Creating…' : 'Create topic'}</Button>
      <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
      {error ? <p id={errorId} role="alert" className="w-full text-copy-13 text-negative">{error}</p> : null}
    </form>
  )
}

/**
 * The heading row of one topic's queries: its name and query count, and for
 * people who can change topics, Rename and Delete in place. Unassigned is not
 * a topic, so it has neither.
 */
function TopicGroupHeading({ topic, queryCount, colSpan, canWrite, onRename, onDelete, collapsed, onToggle }: {
  collapsed: boolean
  onToggle?: () => void
  topic: QueryTopic | null
  queryCount: number
  colSpan: number
  canWrite: boolean
  /** Resolves to the API's refusal, or null once renamed. */
  onRename: (topic: QueryTopic, name: string) => Promise<string | null>
  onDelete: (topic: QueryTopic) => Promise<boolean>
}) {
  const name = topic?.name ?? UNASSIGNED_TOPIC_NAME
  const [mode, setMode] = useState<'view' | 'rename' | 'delete'>('view')
  const [draft, setDraft] = useState(name)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const cancelDeleteRef = useRef<HTMLButtonElement>(null)
  const renameRef = useRef<HTMLButtonElement>(null)
  const deleteRef = useRef<HTMLButtonElement>(null)
  const returnFocus = useRef<'rename' | 'delete' | null>(null)
  const errorId = useId()
  const count = queryCount === 0 ? 'No queries' : `${queryCount} ${queryCount === 1 ? 'query' : 'queries'}`

  useEffect(() => {
    if (mode === 'rename') inputRef.current?.focus()
    else if (mode === 'delete') cancelDeleteRef.current?.focus()
    else if (returnFocus.current) {
      ;(returnFocus.current === 'rename' ? renameRef : deleteRef).current?.focus()
      returnFocus.current = null
    }
  }, [mode])

  function close(from: 'rename' | 'delete') {
    returnFocus.current = from
    setError(null)
    setMode('view')
  }

  async function submitRename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!topic || saving) return
    const next = draft.trim()
    if (!next || next === topic.name) {
      close('rename')
      return
    }
    setSaving(true)
    setError(null)
    const refusal = await onRename(topic, next)
    setSaving(false)
    if (refusal) setError(refusal)
    else close('rename')
  }

  async function confirmDelete() {
    if (!topic || saving) return
    setSaving(true)
    const deleted = await onDelete(topic)
    setSaving(false)
    if (!deleted) close('delete')
  }

  let content: ReactNode
  if (topic && mode === 'rename') {
    content = (
      <form
        aria-label={`Rename ${name}`}
        className="tracking-topic-form mt-0"
        onSubmit={event => { void submitRename(event) }}
        onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => { if (event.key === 'Escape' && !saving) close('rename') }}
      >
        <label className="tracking-topic-name-field">
          <span className="sr-only">Topic name</span>
          <input
            ref={inputRef}
            className="topic-field w-full"
            value={draft}
            maxLength={QUERY_TOPIC_NAME_MAX_LENGTH}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            onChange={event => { setDraft(event.target.value); setError(null) }}
          />
        </label>
        <Button type="submit" size="sm" disabled={saving || !draft.trim()}>{saving ? 'Saving…' : 'Save'}</Button>
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => close('rename')}>Cancel</Button>
        {error ? <p id={errorId} role="alert" className="w-full text-copy-13 text-negative">{error}</p> : null}
      </form>
    )
  } else if (topic && mode === 'delete') {
    content = (
      <div role="group" aria-label={`Delete ${name}`} className="tracking-topic-heading-row">
        <span className="text-copy-14 text-primary">
          Delete “{name}”? {queryCount === 0 ? 'It holds no queries.' : `${queryCount === 1 ? 'Its query moves' : `Its ${count} move`} to ${UNASSIGNED_TOPIC_NAME}; answers stay.`}
        </span>
        <span className="flex gap-2">
          <Button type="button" size="sm" variant="destructive" disabled={saving} onClick={() => { void confirmDelete() }}>{saving ? 'Deleting…' : 'Delete topic'}</Button>
          <Button ref={cancelDeleteRef} type="button" size="sm" variant="ghost" disabled={saving} onClick={() => close('delete')}>Cancel</Button>
        </span>
      </div>
    )
  } else {
    content = (
      <div className="tracking-topic-heading-row">
        {onToggle ? (
          <button type="button" aria-expanded={!collapsed} onClick={onToggle}
            className="flex min-h-8 min-w-0 items-center gap-2 rounded text-left text-label-14-strong text-heading hover:underline focus-visible:outline-2 focus-visible:outline-mono-400 pointer-coarse:min-h-11">
            <ChevronRight aria-hidden="true" size={16} className={collapsed ? 'shrink-0' : 'shrink-0 rotate-90'} />
            <span className="wrap-anywhere">{name}</span>
          </button>
        ) : <span className="min-w-0 break-words text-label-14-strong text-heading">{name}</span>}
        <span className="order-last ml-auto text-label-13 text-secondary">{count}</span>
        {topic && canWrite ? (
          <span className="tracking-topic-actions">
            <Button ref={renameRef} type="button" variant="ghost" size="icon" className="size-8" aria-label={`Rename ${name}`} title="Rename" onClick={() => { setDraft(name); setError(null); setMode('rename') }}>
              <Pencil aria-hidden="true" size={16} />
            </Button>
            <Button ref={deleteRef} type="button" variant="ghost" size="icon" className="size-8" aria-label={`Delete ${name}`} title="Delete" onClick={() => setMode('delete')}>
              <Trash2 aria-hidden="true" size={16} />
            </Button>
          </span>
        ) : null}
      </div>
    )
  }

  return (
    <tr className="tracking-topic-heading">
      <th scope="rowgroup" colSpan={colSpan}><div className="tracking-topic-sticky">{content}</div></th>
    </tr>
  )
}

type TrackingAction =
  | { kind: 'add' }
  | { kind: 'edit'; row: QueryTrackingTrackedRow; audience?: QueryTrackingMutation['removals'][number]['audience']; scopeLabel: string }
  | { kind: 'remove'; row: QueryTrackingTrackedRow; audience?: QueryTrackingMutation['removals'][number]['audience']; scopeLabel: string }

type TrackingDraft = {
  source: 'manual' | 'template' | 'research' | 'discovery'
  text: string
  templateId: string
  templateVersion: string
  template: string
  researchRunQueryId: string
  discoveryProbeId: string
  wholeSite: boolean
  targetKeys: string[]
  groupKeys: string[]
  marketKeys: string[]
  contexts: QueryTrackingContextInput[]
  queryClass: 'keep' | 'auto' | 'branded' | 'non-brand'
}

function defaultTrackingDraft(selection: NonNullable<QueriesSectionProps['selection']>): TrackingDraft {
  return {
    source: 'manual', text: '', templateId: '', templateVersion: '', template: '', researchRunQueryId: '', discoveryProbeId: '',
    wholeSite: false,
    targetKeys: selection.measurementScope === 'property' && selection.measurementScopeKey ? [selection.measurementScopeKey] : [],
    groupKeys: selection.measurementScope === 'group' && selection.measurementScopeKey ? [selection.measurementScopeKey] : [],
    marketKeys: selection.measurementScope === 'market' && selection.measurementScopeKey ? [selection.measurementScopeKey] : [],
    contexts: [],
    queryClass: 'auto',
  }
}

function draftForRow(
  row: QueryTrackingTrackedRow,
  selection: NonNullable<QueriesSectionProps['selection']>,
): TrackingDraft {
  return {
    ...defaultTrackingDraft(selection),
    text: row.queryText,
    queryClass: 'keep',
  }
}

function mutationForAction(
  action: TrackingAction,
  draft: TrackingDraft,
  workspace: QueryTrackingWorkspaceResponse,
): QueryTrackingMutation | null {
  const advanced = workspace.mode === 'advanced'
  if (action.kind === 'remove') return { additions: [], removals: [{ queryId: action.row.queryId, ...(action.audience ? { audience: action.audience } : {}) }] }
  if (action.kind === 'edit') {
    if (!draft.text.trim()) return null
    return {
      additions: [],
      removals: [],
      edits: [{
        queryId: action.row.queryId,
        text: draft.text.trim(),
        ...(action.audience ? { audience: action.audience } : {}),
        ...(advanced && draft.queryClass !== 'keep' ? { queryClass: draft.queryClass === 'auto' ? null : draft.queryClass } : {}),
      }],
    }
  }
  const input = sourceInputForDraft(draft)
  if (!input || needsTemplateMarket(draft) || (advanced && !draft.wholeSite && draft.targetKeys.length + draft.groupKeys.length + draft.marketKeys.length === 0)) return null
  // Simple projects take no audience. Advanced ones always name it, because
  // the server reads an omitted addition audience as every location.
  const audience = advanced ? audienceForDraft(draft, workspace) : undefined
  return {
    additions: [{
      input,
      ...(audience ? { audience } : {}),
      ...(advanced && !hasMarketOnlyAudience(draft) && draft.contexts.length > 0 ? { contexts: draft.contexts } : {}),
      ...(advanced && draft.queryClass !== 'auto' && draft.queryClass !== 'keep' ? { queryClass: draft.queryClass } : {}),
    }],
    removals: [],
  }
}

function sourceInputForDraft(draft: TrackingDraft): QueryTrackingMutation['additions'][number]['input'] | null {
  if (draft.source === 'manual') return draft.text.trim() ? { source: 'manual', text: draft.text.trim() } : null
  if (draft.source === 'template') return draft.templateId && draft.templateVersion && draft.template
    ? { source: 'template', templateId: draft.templateId, templateVersion: draft.templateVersion, template: draft.template }
    : null
  if (draft.source === 'research') return draft.researchRunQueryId ? { source: 'research', researchRunQueryId: draft.researchRunQueryId } : null
  return draft.discoveryProbeId ? { source: 'discovery', discoveryProbeId: draft.discoveryProbeId } : null
}

function audienceForDraft(draft: TrackingDraft, workspace: QueryTrackingWorkspaceResponse): QueryTrackingMutation['additions'][number]['audience'] | undefined {
  if (draft.wholeSite) return { targetKeys: workspace.targets.map(target => target.stableKey) }
  const audience = {
    ...(draft.targetKeys.length > 0 ? { targetKeys: draft.targetKeys } : {}),
    ...(draft.groupKeys.length > 0 ? { groupKeys: draft.groupKeys } : {}),
    ...(draft.marketKeys.length > 0 ? { marketKeys: draft.marketKeys } : {}),
  }
  return Object.keys(audience).length > 0 ? audience : undefined
}

function hasMarketOnlyAudience(draft: TrackingDraft): boolean {
  return draft.marketKeys.length > 0 && draft.targetKeys.length === 0 && draft.groupKeys.length === 0
}

function needsTemplateMarket(draft: TrackingDraft): boolean {
  return draft.source === 'template' && draft.template.includes('{market}') && (draft.wholeSite || draft.marketKeys.length === 0)
}

function audienceForSelection(selection: NonNullable<QueriesSectionProps['selection']>): QueryTrackingMutation['removals'][number]['audience'] {
  if (!selection.measurementScopeKey) return undefined
  if (selection.measurementScope === 'property') return { targetKeys: [selection.measurementScopeKey] }
  if (selection.measurementScope === 'group') return { groupKeys: [selection.measurementScopeKey] }
  if (selection.measurementScope === 'market') return { marketKeys: [selection.measurementScopeKey] }
  return undefined
}

function selectionScopeLabel(selection: NonNullable<QueriesSectionProps['selection']>, workspace: QueryTrackingWorkspaceResponse): string {
  const collection = selection.measurementScope === 'property' ? workspace.targets : selection.measurementScope === 'group' ? workspace.groups : selection.measurementScope === 'market' ? workspace.markets : []
  const label = collection.find(scope => scope.stableKey === selection.measurementScopeKey)?.label
  if (!label) return 'Whole site'
  return selection.measurementScope === 'group' ? `${label} · Group` : selection.measurementScope === 'market' ? `${label} · Market` : label
}

function assignmentMatchesSelection(
  assignment: QueryTrackingTrackedRow['assignments'][number],
  selection: NonNullable<QueriesSectionProps['selection']>,
): boolean {
  if (selection.queryClass !== 'all' && (assignment.queryClass ?? 'unknown') !== selection.queryClass) return false
  if (selection.measurementScope === 'project' || !selection.measurementScopeKey) return true
  if (selection.measurementScope === 'property') return assignment.targetKey === selection.measurementScopeKey
  if (selection.measurementScope === 'group') return assignment.groupKeys.includes(selection.measurementScopeKey)
  return assignment.marketKeys.includes(selection.measurementScopeKey)
}

function filterTrackedRows(
  rows: readonly QueryTrackingTrackedRow[],
  selection: NonNullable<QueriesSectionProps['selection']>,
  mode: QueryTrackingWorkspaceResponse['mode'],
): QueryTrackingTrackedRow[] {
  // Simple workspaces do not store per-row class assignments. The shared
  // report URL can retain its class filter, but it cannot classify this list.
  if (mode === 'simple') return [...rows]
  return rows.filter(row => {
    // Legacy project-wide records have no assignment to inspect. They remain
    // reachable through Unclassified, rather than silently becoming non-brand.
    if (row.assignments.length === 0) {
      return selection.measurementScope === 'project' && (selection.queryClass === 'all' || selection.queryClass === 'unknown')
    }
    return row.assignments.some(assignment => assignmentMatchesSelection(assignment, selection))
  })
}

function TrackingQueryTypeFilter({
  selection,
  onSelectionChange,
}: {
  selection: NonNullable<QueriesSectionProps['selection']>
  onSelectionChange?: QueriesSectionProps['onSelectionChange']
}) {
  return (
    <label className="min-w-0">
      <span className="sr-only">Query type</span>
      <select
        aria-label="Query type"
        className={QUERY_PICKER}
        value={selection.queryClass}
        onChange={event => onSelectionChange?.({ queryClass: event.target.value })}
      >
        <option value="all">All query types</option>
        <option value="non-brand">Non-brand</option>
        <option value="branded">Branded</option>
        <option value="unknown">Unclassified</option>
      </select>
    </label>
  )
}

function scopeValue(selection: NonNullable<QueriesSectionProps['selection']>): string {
  return selection.measurementScopeKey && selection.measurementScope !== 'project'
    ? `${selection.measurementScope}:${selection.measurementScopeKey}`
    : 'project'
}

function provenanceLabel(row: QueryTrackingTrackedRow): string {
  switch (row.provenance?.source) {
    case 'manual': return 'Manual'
    case 'template': return 'Template'
    case 'research': return 'Saved research'
    case 'discovery': return 'Discovery'
    default: return 'Not recorded'
  }
}

function assignmentLabels(workspace: QueryTrackingWorkspaceResponse) {
  const targetLabels = new Map(workspace.targets.map(target => [target.stableKey, target.label]))
  const groupLabels = new Map(workspace.groups.map(group => [group.stableKey, group.label]))
  const marketLabels = new Map(workspace.markets.map(market => [market.stableKey, market.label]))
  return { targetLabels, groupLabels, marketLabels }
}

function assignmentSummary(
  row: QueryTrackingTrackedRow,
  labels: ReturnType<typeof assignmentLabels>,
  selection?: NonNullable<QueriesSectionProps['selection']>,
) {
  const { targetLabels, marketLabels } = labels
  const assignments = selection
    ? row.assignments.filter(assignment => assignmentMatchesSelection(assignment, selection))
    : row.assignments
  const targets = new Set(assignments.map(assignment => assignment.targetKey))
  const groups = new Set(assignments.flatMap(assignment => assignment.groupKeys))
  const markets = new Set(assignments.flatMap(assignment => assignment.marketKeys))
  const selectedMarket = selection?.measurementScope === 'market' ? selection.measurementScopeKey : undefined
  const marketKey = selectedMarket ?? (markets.size === 1 ? [...markets][0] : undefined)
  const market = marketKey ? marketLabels.get(marketKey) ?? marketKey : markets.size ? `${markets.size} markets` : null
  const target = [...targets][0]
  let property = !target ? 'Whole site' : targets.size === 1 ? targetLabels.get(target) ?? target : `${targets.size} properties`
  if (selection?.measurementScope === 'group' || selection?.measurementScope === 'property') {
    const allTargetKeys = new Set(row.assignments.map(assignment => assignment.targetKey))
    const shared = allTargetKeys.size - targets.size
    property = selection.measurementScope === 'group'
      ? `${targets.size} ${targets.size === 1 ? 'property' : 'properties'} in this group`
      : shared ? 'This property' : 'This property only'
    if (shared) property += ` · Shared with ${shared} other ${shared === 1 ? 'property' : 'properties'}`
  }
  return { property, groups, markets, market }
}

function AssignedQueryRow({ row, labels, selection, columnCount, showMarket, queryCell, metadata, assignmentScope }: {
  assignmentScope: string
  row: QueryTrackingTrackedRow
  labels: ReturnType<typeof assignmentLabels>
  selection: NonNullable<QueriesSectionProps['selection']>
  columnCount: number
  showMarket: boolean
  queryCell: ReactNode
  metadata: ReactNode
}) {
  // Reset details on refresh without remounting the history and editor triggers.
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(false), [assignmentScope])
  const id = useId()
  const { property, market } = assignmentSummary(row, labels, selection)
  const value = showMarket ? market ?? 'None' : property
  const disclosure = row.assignments.length ? (
    <button type="button" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-label={`${value} · Assigned relationships for ${row.queryText}`} title="View assigned relationships"
      className="tracking-assignment" onClick={() => setOpen(previous => !previous)}>
      <span>{value}</span>
      <ChevronRight aria-hidden="true" size={14} />
    </button>
  ) : value
  return <>
    <tr>
      {queryCell}
      <td className="tracking-scope-cell text-copy-13" data-label="Property">{showMarket ? property : disclosure}</td>
      {showMarket && <td className="tracking-scope-cell text-copy-13" data-label="Market">{disclosure}</td>}
      {metadata}
    </tr>
    {open && <tr id={id} className="tracking-relationships">
      <td colSpan={columnCount}>
        <p className="text-copy-13-strong text-strong">Assigned relationships</p>
        <ul className="mt-1 space-y-1 text-copy-13 text-secondary">
          {assignmentRelationships(row, labels, selection).map(relationship => <li key={relationship}>{relationship}</li>)}
        </ul>
      </td>
    </tr>}
  </>
}

function assignmentRelationships(
  row: QueryTrackingTrackedRow,
  labels: ReturnType<typeof assignmentLabels>,
  selection: NonNullable<QueriesSectionProps['selection']>,
): string[] {
  const { targetLabels, groupLabels, marketLabels } = labels
  const relevantAssignments = row.assignments.filter(assignment => assignmentMatchesSelection(assignment, selection))
  const relationships = relevantAssignments.map(assignment => {
    const target = targetLabels.get(assignment.targetKey) ?? assignment.targetKey ?? 'Whole site'
    const groups = selection.measurementScope === 'group' && selection.measurementScopeKey
      ? assignment.groupKeys.filter(key => key === selection.measurementScopeKey).map(key => groupLabels.get(key) ?? key)
      : assignment.groupKeys.map(key => groupLabels.get(key) ?? key)
    const markets = selection.measurementScope === 'market' && selection.measurementScopeKey
      ? assignment.marketKeys.filter(key => key === selection.measurementScopeKey).map(key => marketLabels.get(key) ?? key)
      : assignment.marketKeys.map(key => marketLabels.get(key) ?? key)
    return [
      target,
      groups.length ? `Groups: ${groups.join(', ')}` : null,
      markets.length ? `Markets: ${markets.join(', ')}` : null,
    ].filter((part): part is string => part !== null).join(' · ')
  })
  return [...new Set(relationships)].length ? [...new Set(relationships)] : ['Whole site']
}

function assignmentClasses(row: QueryTrackingTrackedRow, selection: NonNullable<QueriesSectionProps['selection']>): string {
  const classes = new Set(row.assignments
    .filter(assignment => assignmentMatchesSelection(assignment, selection))
    .map(assignment => TRACKED_CLASS[assignment.queryClass ?? 'unknown']))
  return [...classes].join(', ') || TRACKED_CLASS.unknown
}

/**
 * A row's measurement. `dateOnly` is for a column whose rows differ: a
 * measured query shows just its day, so the exceptions' badges stand out.
 */
function MeasurementStateBadge({ row, outsidePlan = false, dateOnly = false }: { row: QueryTrackingTrackedRow; outsidePlan?: boolean; dateOnly?: boolean }) {
  if (outsidePlan) return <ToneBadge tone="neutral">Not in current plan</ToneBadge>
  if (row.state !== 'tracked') return <ToneBadge tone="caution">Awaiting check for current setup</ToneBadge>
  const day = row.lastMeasuredAt
    ? <time className="text-copy-13 text-secondary" dateTime={row.lastMeasuredAt} title={formatTimestamp(row.lastMeasuredAt)}>{formatSweepDay(row.lastMeasuredAt)}</time>
    : null
  if (dateOnly && day) return day
  return <span className="inline-flex items-center gap-2"><ToneBadge tone="positive">Measured</ToneBadge>{day}</span>
}

/**
 * The row standing for every row's measurement when they all read the same
 * (one state, one day), the latest-measured of them; null when they differ.
 */
function sharedMeasurementState(rows: readonly QueryTrackingTrackedRow[]): QueryTrackingTrackedRow | null {
  if (rows.length === 0) return null
  const reading = (row: QueryTrackingTrackedRow) => row.state === 'tracked' && row.lastMeasuredAt ? `tracked ${formatSweepDay(row.lastMeasuredAt)}` : row.state
  const shared = reading(rows[0])
  if (!rows.every(row => reading(row) === shared)) return null
  return rows.reduce((latest, row) => (row.lastMeasuredAt ?? '') > (latest.lastMeasuredAt ?? '') ? row : latest)
}

function TrackingComposer({
  workspace,
  templates,
  action,
  draft,
  onDraftChange,
  onClose,
  canReview,
  isPreviewing,
  editorHeadingRef,
  onReview,
}: {
  workspace: QueryTrackingWorkspaceResponse
  templates: readonly MeasurementQueryTemplate[]
  action: TrackingAction
  draft: TrackingDraft
  onDraftChange: (draft: TrackingDraft) => void
  onClose: () => void
  canReview: boolean
  isPreviewing: boolean
  editorHeadingRef: RefObject<HTMLHeadingElement | null>
  onReview: () => void
}) {
  const hasSavedTemplates = templates.length > 0
  const hasSavedSources = hasSavedTemplates || workspace.savedSources.research.length > 0 || workspace.savedSources.discovery.length > 0
  if (action.kind === 'remove') {
    return (
      <Card className="surface-card">
        <div className="section-head">
          <div>
            <h3 ref={editorHeadingRef} tabIndex={-1} className="scroll-mt-24">Remove query</h3>
            <p className="mt-1 text-copy-14 text-secondary">Remove “{action.row.queryText}” from future tracking?</p>
            <p className="mt-1 text-copy-14 text-secondary">{workspace.mode === 'advanced' ? `${action.audience ? `Only assignments in ${action.scopeLabel} will be removed.` : 'All assignments will be removed.'} ` : ''}Earlier results stay unchanged.</p>
          </div>
        </div>
        <ComposerActions canReview={canReview} isPreviewing={isPreviewing} onCancel={onClose} onReview={onReview} />
      </Card>
    )
  }

  if (action.kind === 'edit') {
    return (
      <Card className="surface-card">
        <div className="section-head section-head-inline gap-4">
          <h3 ref={editorHeadingRef} tabIndex={-1} className="scroll-mt-24">Edit query</h3>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
        </div>
        <p className="mt-3 text-copy-14 text-secondary">
          {workspace.mode === 'advanced' ? `${action.audience ? `Changes apply only to assignments in ${action.scopeLabel}.` : 'Changes apply to every assignment of this query.'} ` : ''}Earlier results stay unchanged.
        </p>
        <div className="mt-4 max-w-2xl space-y-4">
          <label className="block" htmlFor="tracking-query-text">
            <span className="text-label-12-strong text-secondary">Query text</span>
            <textarea
              id="tracking-query-text"
              className="mt-1 min-h-28 w-full rounded-md border border-default bg-surface px-3 py-2 text-copy-14 text-strong focus:border-mono-500 focus:outline-none focus:ring-1 focus:ring-mono-500"
              value={draft.text}
              onChange={event => onDraftChange({ ...draft, text: event.target.value })}
            />
          </label>
          {workspace.mode === 'advanced' && (
            <label className="block" htmlFor="tracking-query-class">
              <span className="text-label-12-strong text-secondary">Classification</span>
              <select
                id="tracking-query-class"
                className="mt-1 h-9 w-full rounded-md border border-default bg-surface px-3 py-2 text-label-14 text-strong focus:border-mono-500 focus:outline-none focus:ring-1 focus:ring-mono-500"
                value={draft.queryClass}
                onChange={event => onDraftChange({ ...draft, queryClass: event.target.value as TrackingDraft['queryClass'] })}
              >
                <option value="keep">Keep existing classifications</option>
                <option value="auto">Automatic</option>
                <option value="branded">Branded</option>
                <option value="non-brand">Non-brand</option>
              </select>
            </label>
          )}
          {workspace.mode === 'advanced' ? <p className="text-copy-14 text-secondary">Locations and engines stay unchanged.</p> : null}
        </div>
        <ComposerActions canReview={canReview} isPreviewing={isPreviewing} onCancel={onClose} onReview={onReview} />
      </Card>
    )
  }

  return (
    <Card className="surface-card">
      <div className="section-head section-head-inline gap-4">
        <h3 ref={editorHeadingRef} tabIndex={-1} className="scroll-mt-24">Add query</h3>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
      </div>

      <div className={`mt-4 grid gap-4 ${workspace.mode === 'advanced' ? 'lg:grid-cols-[minmax(250px,0.8fr)_minmax(0,1.2fr)]' : 'max-w-2xl'}`}>
        <div className="space-y-4">
          {draft.source === 'manual' ? (
            <label className="block" htmlFor="tracking-query-text">
              <span className="text-label-14-strong text-secondary">Query</span>
              <textarea
                id="tracking-query-text"
                className="mt-1 min-h-28 w-full rounded-md border border-default bg-surface px-3 py-2 text-copy-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none focus:ring-1 focus:ring-mono-500"
                placeholder="e.g. How do teams compare AEO platforms?"
                value={draft.text}
                onChange={(event) => onDraftChange({ ...draft, text: event.target.value })}
              />
            </label>
          ) : null}

          {draft.source === 'template' ? (
            <TemplateSourceField templates={templates} advanced={workspace.mode === 'advanced'} draft={draft} onDraftChange={onDraftChange} />
          ) : null}

          {draft.source === 'research' ? (
            <SavedSourceField
              id="tracking-research-source"
              label="Saved research query"
              value={draft.researchRunQueryId}
              options={workspace.savedSources.research.map(candidate => ({ id: candidate.researchRunQueryId, label: candidate.queryText, detail: candidate.researchRunId }))}
              onChange={(researchRunQueryId) => onDraftChange({ ...draft, researchRunQueryId })}
            />
          ) : null}

          {draft.source === 'discovery' ? (
            <SavedSourceField
              id="tracking-discovery-source"
              label="Discovery query"
              value={draft.discoveryProbeId}
              options={workspace.savedSources.discovery.map(candidate => ({ id: candidate.discoveryProbeId, label: candidate.queryText, detail: candidate.discoverySessionId }))}
              onChange={(discoveryProbeId) => onDraftChange({ ...draft, discoveryProbeId })}
            />
          ) : null}

          {hasSavedSources ? <label className="block" htmlFor="tracking-query-source">
            <span className="text-label-14-strong text-secondary">Query source</span>
            <select
              id="tracking-query-source"
              className="mt-1 h-9 w-full rounded-md border border-default bg-surface px-3 text-label-14 text-strong focus:border-mono-500 focus:outline-none focus:ring-1 focus:ring-mono-500"
              value={draft.source}
              onChange={(event) => onDraftChange({ ...draft, source: event.target.value as TrackingDraft['source'] })}
            >
              <option value="manual">Write a query</option>
              {hasSavedTemplates ? <option value="template">Saved template</option> : null}
              {workspace.savedSources.research.length > 0 ? <option value="research">Saved research</option> : null}
              {workspace.savedSources.discovery.length > 0 ? <option value="discovery">Discovery result</option> : null}
            </select>
          </label> : null}
        </div>

        {workspace.mode === 'advanced' ? <AssignmentSelector workspace={workspace} draft={draft} onDraftChange={onDraftChange} /> : null}
      </div>

      {workspace.mode === 'advanced' && !hasMarketOnlyAudience(draft) ? (
        <div className="mt-4">
          <TrackingContextSelector workspace={workspace} draft={draft} onDraftChange={onDraftChange} />
        </div>
      ) : null}
      {workspace.mode === 'advanced' ? <details className="mt-4 border-t border-default text-label-14 text-secondary">
        <summary className="min-h-11 cursor-pointer py-3">Measurement options</summary>
        <div className="grid gap-4 pb-3 sm:grid-cols-2">
            <div className="block">
              <label className="text-label-12-strong text-secondary" htmlFor="tracking-query-class">Classification</label>
              <select
                id="tracking-query-class"
                className="mt-1 h-9 w-full rounded-md border border-default bg-surface px-3 text-label-14 text-strong focus:border-mono-500 focus:outline-none focus:ring-1 focus:ring-mono-500"
                value={draft.queryClass}
                onChange={(event) => onDraftChange({ ...draft, queryClass: event.target.value as TrackingDraft['queryClass'] })}
              >
                <option value="auto">Automatic</option>
                <option value="branded">Branded</option>
                <option value="non-brand">Non-brand</option>
              </select>
            </div>
        </div>
      </details> : null}

      {draft.source === 'research' && (
        <p className="mt-4 material-base px-3 py-2 text-copy-14 text-secondary">
          Only the saved query is added.
        </p>
      )}
      <ComposerActions canReview={canReview} isPreviewing={isPreviewing} onCancel={onClose} onReview={onReview} />
    </Card>
  )
}

function TemplateSourceField({
  templates,
  advanced,
  draft,
  onDraftChange,
}: {
  templates: readonly MeasurementQueryTemplate[]
  advanced: boolean
  draft: TrackingDraft
  onDraftChange: (draft: TrackingDraft) => void
}) {
  return (
    <div>
      <label className="block" htmlFor="tracking-template-source">
        <span className="text-label-12-strong text-secondary">Saved template</span>
        <select
          id="tracking-template-source"
          aria-describedby={needsTemplateMarket(draft) ? 'tracking-template-market-required' : undefined}
          className="mt-1 h-9 w-full rounded-md border border-default bg-surface px-3 text-label-14 text-strong focus:border-mono-500 focus:outline-none focus:ring-1 focus:ring-mono-500"
          value={draft.templateId}
          onChange={(event) => {
            const template = templates.find(candidate => candidate.id === event.target.value)
            onDraftChange({
              ...draft,
              templateId: template?.id ?? '',
              templateVersion: template?.updatedAt ?? '',
              template: template?.pattern ?? '',
            })
          }}
        >
          <option value="">Choose a template</option>
          {templates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
        </select>
        {draft.template ? <span className="mt-1 block text-label-12 text-muted">{draft.template}</span> : null}
      </label>
      {needsTemplateMarket(draft) ? (
        <p id="tracking-template-market-required" role="status" className="mt-2 text-copy-14 text-caution">
          {advanced
            ? 'Choose a Market under Apply to for this template. A Property alone does not select a market.'
            : 'This template needs a market, and this project has no markets. Write a query instead.'}
        </p>
      ) : null}
    </div>
  )
}

function SavedSourceField({
  id,
  label,
  value,
  options,
  onChange,
}: {
  id: string
  label: string
  value: string
  options: readonly { id: string; label: string; detail: string }[]
  onChange: (value: string) => void
}) {
  return (
    <label className="block" htmlFor={id}>
      <span className="text-label-12-strong text-secondary">{label}</span>
      <select
        id={id}
        className="mt-1 h-9 w-full rounded-md border border-default bg-surface px-3 text-label-14 text-strong focus:border-mono-500 focus:outline-none focus:ring-1 focus:ring-mono-500"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        <option value="">Choose a saved query</option>
        {options.map(option => <option key={option.id} value={option.id}>{option.label} · {option.detail}</option>)}
      </select>
    </label>
  )
}

function contextInput(context: QueryTrackingWorkspaceResponse['defaultContexts'][number]): QueryTrackingContextInput {
  return {
    providers: [...context.providers],
    models: { ...context.models },
    location: context.location?.label ?? null,
  }
}

function contextKey(context: QueryTrackingContextInput): string {
  return JSON.stringify({
    providers: [...context.providers].sort(),
    models: Object.fromEntries(Object.entries(context.models).sort(([left], [right]) => left.localeCompare(right))),
    location: context.location,
  })
}

function uniqueContextInputs(contexts: readonly QueryTrackingContextInput[]): QueryTrackingContextInput[] {
  return [...new Map(contexts.map(context => [contextKey(context), context])).values()]
}

function contextLabel(context: QueryTrackingContextInput): string {
  const engines = context.providers.map(provider => {
    const model = context.models[provider]
    return model && model !== openRouterRouteModel(provider) ? `${providerDisplayName(provider)} (${openRouterRouteModel(provider) ? formatModelName(model) : model})` : providerDisplayName(provider)
  }).join(', ')
  return `${context.location ?? 'No location'} · ${engines}`
}

function TrackingContextSelector({
  workspace,
  draft,
  onDraftChange,
}: {
  workspace: QueryTrackingWorkspaceResponse
  draft: TrackingDraft
  onDraftChange: (draft: TrackingDraft) => void
}) {
  const options = useMemo(
    () => uniqueContextInputs([...workspace.defaultContexts.map(contextInput), ...draft.contexts]),
    [draft.contexts, workspace.defaultContexts],
  )
  const selected = draft.contexts.length === 1 ? contextKey(draft.contexts[0]!) : draft.contexts.length > 1 ? '__existing__' : ''

  return (
    <label className="block" htmlFor="tracking-query-context">
      <span className="text-label-12-strong text-secondary">Location and engines</span>
      <select
        id="tracking-query-context"
        aria-label="Location and engines"
        className="mt-1 h-9 w-full rounded-md border border-default bg-surface px-3 text-label-14 text-strong focus:border-mono-500 focus:outline-none focus:ring-1 focus:ring-mono-500"
        value={selected}
        onChange={event => {
          const selectedContext = options.find(context => contextKey(context) === event.target.value)
          const next = event.target.value === '__existing__'
            ? draft.contexts
            : selectedContext ? [selectedContext] : []
          onDraftChange({ ...draft, contexts: next })
        }}
      >
        <option value="">Choose a location and engines</option>
        {draft.contexts.length > 1 ? <option value="__existing__">Keep {draft.contexts.length} existing contexts</option> : null}
        {options.map(context => <option key={contextKey(context)} value={contextKey(context)}>{contextLabel(context)}</option>)}
      </select>
      <span className="mt-1 block text-label-12 text-secondary">
        {options.length === 0 ? 'No configured measurement context is available.' : 'Choose where this query will be measured.'}
      </span>
    </label>
  )
}

function AssignmentSelector({
  workspace,
  draft,
  onDraftChange,
}: {
  workspace: QueryTrackingWorkspaceResponse
  draft: TrackingDraft
  onDraftChange: (draft: TrackingDraft) => void
}) {
  const { canWrite } = useAccount()
  const [filter, setFilter] = useState('')
  const [changingDestination, setChangingDestination] = useState(() => draft.wholeSite || draft.targetKeys.length !== 1 || draft.groupKeys.length > 0 || draft.marketKeys.length > 0)
  const options = useMemo(() => [
    ...workspace.targets.map(target => ({ kind: 'target' as const, key: target.stableKey, label: target.label, detail: 'Property' })),
    ...workspace.groups.map(group => ({ kind: 'group' as const, key: group.stableKey, label: group.label, detail: 'Group' })),
    ...workspace.markets.map(market => ({ kind: 'market' as const, key: market.stableKey, label: market.label, detail: 'Market' })),
  ], [workspace.groups, workspace.markets, workspace.targets])
  const normalizedFilter = filter.trim().toLocaleLowerCase()
  const visible = normalizedFilter ? options.filter(option => `${option.label} ${option.detail}`.toLocaleLowerCase().includes(normalizedFilter)) : options
  const hasAudience = draft.targetKeys.length + draft.groupKeys.length + draft.marketKeys.length > 0

  function toggle(kind: 'target' | 'group' | 'market', key: string, checked: boolean) {
    const field = kind === 'target' ? 'targetKeys' : kind === 'group' ? 'groupKeys' : 'marketKeys'
    const values = draft[field]
    onDraftChange({ ...draft, wholeSite: false, [field]: checked ? [...values, key] : values.filter(value => value !== key) })
  }

  function isChecked(kind: 'target' | 'group' | 'market', key: string): boolean {
    return (kind === 'target' ? draft.targetKeys : kind === 'group' ? draft.groupKeys : draft.marketKeys).includes(key)
  }

  if (!changingDestination) {
    const target = workspace.targets.find(candidate => candidate.stableKey === draft.targetKeys[0])
    return (
      <fieldset className="self-start material-base p-3">
        <legend className="px-1 text-label-12-strong text-secondary">Apply to</legend>
        <div className="flex items-center justify-between gap-3">
          <p className="text-copy-14 text-strong">Property: {target?.label ?? draft.targetKeys[0]}</p>
          <Button type="button" variant="ghost" size="sm" aria-label="Change tracking destination" onClick={() => setChangingDestination(true)}>Change</Button>
        </div>
      </fieldset>
    )
  }

  return (
    <fieldset className="material-base p-3">
      <legend className="px-1 text-label-12-strong text-secondary">Apply to</legend>
      <p className="text-copy-14 text-secondary">Choose where this query should be tracked.</p>
      {canWrite ? (
        <label className="mt-3 flex min-h-9 items-center gap-2 rounded px-1 text-label-14 text-strong">
          <input
            type="checkbox"
            checked={draft.wholeSite}
            onChange={(event) => {
              onDraftChange({ ...draft, wholeSite: event.target.checked, targetKeys: [], groupKeys: [], marketKeys: [] })
            }}
          />
          Every Property ({workspace.targets.length})
        </label>
      ) : null}
      {!draft.wholeSite && !hasAudience ? <p role="status" className="mt-2 text-copy-14 text-caution">Choose at least one Property, group, or market.</p> : null}
      <p className="mt-2 text-copy-14 text-secondary">Group: properties grouped together. Market: search context.</p>
      <DataTableSearch value={filter} onChange={setFilter} label="Filter assignments" placeholder="Search Properties, Groups, Markets" className="mt-3" />
      <div className="mt-3 max-h-64 space-y-1 overflow-y-auto pr-1">
        {visible.length === 0 ? <p className="px-1 py-2 text-copy-14 text-muted">No assignment matches that search.</p> : visible.map(option => (
          <label key={`${option.kind}:${option.key}`} className="flex min-h-9 items-center gap-2 rounded px-1 py-1 text-label-14 text-strong hover:bg-surface-hover">
            <input
              type="checkbox"
              aria-label={`${option.label}, ${option.detail}`}
              checked={isChecked(option.kind, option.key)}
              onChange={(event) => toggle(option.kind, option.key, event.target.checked)}
            />
            <span className="min-w-0 flex-1 truncate">{option.label}</span>
            <span className="text-label-12 text-muted">{option.detail}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function ComposerActions({
  canReview,
  isPreviewing,
  onCancel,
  onReview,
}: {
  canReview: boolean
  isPreviewing: boolean
  onCancel: () => void
  onReview: () => void
}) {
  return (
    <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-default pt-4">
      <WriteButton type="button" size="sm" disabled={!canReview} onClick={onReview}>
        {isPreviewing ? 'Reviewing…' : 'Review changes'}
      </WriteButton>
      <Button type="button" variant="ghost" size="sm" onClick={onCancel}>Cancel</Button>
      <p className="text-copy-14 text-secondary">Publishing does not run a check.</p>
    </div>
  )
}

function TrackingPreview({
  preview,
  workspace,
  isCommitting,
  sweepActive,
  onConfirm,
}: {
  preview: QueryTrackingPreviewResponse
  workspace: QueryTrackingWorkspaceResponse
  isCommitting: boolean
  sweepActive: boolean
  onConfirm: () => void
}) {
  const headingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const heading = headingRef.current
    if (!heading) return
    if (typeof heading.scrollIntoView === 'function') heading.scrollIntoView({ block: 'start' })
    heading.focus({ preventScroll: true })
  }, [preview])
  const hasChanges = !preview.diff.noOp
  // An advanced commit writes a new revision with no continuity link, so
  // location and competitor reads blank while AI Visibility falls back.
  const subcopy = !hasChanges
    ? 'This request leaves tracking unchanged.'
    : preview.mode === 'advanced'
      ? 'After you publish, AI Visibility keeps showing the last check until the next check. Property pages and competitor results show no numbers until then. Past answers are kept.'
      : 'Changes apply to future checks. Earlier results stay unchanged.'
  const changed = [
    { label: 'Added', rows: preview.diff.added },
    { label: 'Removed', rows: preview.diff.removed },
    { label: 'Reused', rows: preview.diff.reused },
  ].filter(group => group.rows.length > 0)
  return (
    <Card className="surface-card">
      <div className="section-head section-head-inline gap-4">
        <div>
          <h3 ref={headingRef} tabIndex={-1} className="scroll-mt-24">{hasChanges ? 'Confirm tracked query changes' : 'No tracking changes'}</h3>
          <p className="mt-1 text-copy-14-strong text-strong">{previewWorkloadLine(preview)}</p>
          <p className="mt-1 text-copy-14 text-secondary">{subcopy}</p>
        </div>
        <ToneBadge tone={hasChanges ? 'caution' : 'neutral'}>{hasChanges ? 'Ready to confirm' : 'No-op'}</ToneBadge>
      </div>
      {changed.length > 0 ? <div className="mt-4 space-y-4">
        {changed.map(group => <PreviewChangeList key={group.label} label={group.label} rows={group.rows} workspace={workspace} tracked={preview.tracked} />)}
      </div> : null}
      {preview.diff.unchanged.length > 0 ? <details className="mt-4 border-t border-default pt-2 text-label-14 text-secondary">
        <summary className="min-h-11 cursor-pointer py-3">{preview.diff.unchanged.length} unchanged {preview.diff.unchanged.length === 1 ? 'query' : 'queries'}</summary>
        <PreviewChangeList label="Unchanged" rows={preview.diff.unchanged} workspace={workspace} tracked={preview.tracked} />
      </details> : null}
      <div className="mt-5 flex flex-wrap items-center gap-3 border-t border-default pt-4">
        <WriteButton type="button" size="sm" disabled={!hasChanges || isCommitting || sweepActive} onClick={onConfirm}>
          {isCommitting ? 'Confirming…' : 'Confirm changes'}
        </WriteButton>
        {hasChanges && sweepActive ? <p role="status" className="text-copy-14 text-caution">A check is queued or running. Publish after it finishes.</p> : null}
      </div>
    </Card>
  )
}

/** One provider call is one answer; added and removed answers stay separate. */
function previewWorkloadLine(preview: QueryTrackingPreviewResponse): string {
  const { added } = preview.diff
  // A scoped removal lists a query that stays tracked elsewhere; only rows gone
  // from the post-change `tracked` leave tracking. Answers still count the rest.
  const stillTracked = new Set(preview.tracked.map(row => row.queryId))
  const removed = preview.diff.removed.filter(row => !stillTracked.has(row.queryId))
  const { addedProviderCalls, removedProviderCalls, nextSweepProviderCalls } = preview.workload
  const count = (value: number) => value.toLocaleString('en-US')
  return [
    added.length > 0 ? `+${count(added.length)} ${added.length === 1 ? 'query' : 'queries'}` : null,
    removed.length > 0 ? `−${count(removed.length)} ${removed.length === 1 ? 'query' : 'queries'}` : null,
    `+${count(addedProviderCalls)} / −${count(removedProviderCalls)} answers per check`,
    `next check asks ${count(nextSweepProviderCalls)}`,
  ].filter((part): part is string => part !== null).join(' · ')
}

function PreviewChangeList({
  label,
  rows,
  workspace,
  tracked,
}: {
  label: string
  rows: QueryTrackingPreviewResponse['diff']['added']
  workspace: QueryTrackingWorkspaceResponse
  tracked: readonly QueryTrackingTrackedRow[]
}) {
  const labels = useMemo(() => assignmentLabels(workspace), [workspace])
  return (
    <section aria-label={`${label} queries`}>
      <p className="text-copy-13-strong text-secondary">{rows.length} {label.toLocaleLowerCase()}</p>
      <ul className="mt-2 divide-y divide-default">
        {rows.map(row => <li key={`${label}:${row.queryId}`} className="py-2 text-label-14">
          <p className="text-copy-14-strong text-strong">{row.queryText}</p>
          <p className="mt-1 text-secondary">{label === 'Removed'
            // `tracked` is the post-change state, so its scopes describe what survives.
            ? `${row.assignmentCount} ${row.assignmentCount === 1 ? 'assignment' : 'assignments'} removed`
            : previewRowDetail(row, tracked, labels)}</p>
          {label === 'Added' || label === 'Reused' ? <PreviewClassifications row={tracked.find(candidate => candidate.queryId === row.queryId)} workspace={workspace} /> : null}
        </li>)}
      </ul>
    </section>
  )
}

function PreviewClassifications({ row, workspace }: { row?: QueryTrackingTrackedRow; workspace: QueryTrackingWorkspaceResponse }) {
  if (!row?.assignments.length) return null
  const propertyCount = new Set(row.assignments.map(assignment => assignment.targetKey)).size
  return (
    <details className="mt-2 text-secondary">
      <summary className="min-h-11 cursor-pointer py-3 text-label-14-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-500">Classifications · {propertyCount} {propertyCount === 1 ? 'property' : 'properties'}</summary>
      <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
        {row.assignments.map((assignment, index) => {
          const target = workspace.targets.find(candidate => candidate.stableKey === assignment.targetKey)?.label ?? assignment.targetKey
          const queryClass = assignment.queryClass === 'branded' ? 'Branded' : assignment.queryClass === 'non-brand' ? 'Non-brand' : 'Unknown'
          const contexts = assignment.contexts.map(context => contextLabel(contextInput(context))).join('; ')
          return <li key={`${assignment.targetKey}:${index}`}>{[target, queryClass, contexts].filter(Boolean).join(' · ')}</li>
        })}
      </ul>
    </details>
  )
}

function previewRowDetail(
  row: QueryTrackingPreviewResponse['diff']['added'][number],
  tracked: readonly QueryTrackingTrackedRow[],
  labels: ReturnType<typeof assignmentLabels>,
): string {
  const resolved = tracked.find(candidate => candidate.queryId === row.queryId)
  if (!resolved) return `${row.assignmentCount} ${row.assignmentCount === 1 ? 'assignment' : 'assignments'}`
  const contexts = uniqueContextInputs(resolved.assignments.flatMap(assignment => assignment.contexts).map(contextInput))
  const context = contexts.length === 1
    ? contextLabel(contexts[0]!)
    : contexts.length > 1 ? `${contexts.length} contexts` : null
  const { property, groups, markets, market } = assignmentSummary(resolved, labels)
  const groupKey = groups.size === 1 ? [...groups][0] : undefined
  const group = groupKey ? labels.groupLabels.get(groupKey) ?? groupKey : null
  const parts = [property]
  if (group && markets.size === 1 && group === market) parts.push(`${group} (group and market)`)
  else {
    if (group) parts.push(`Group: ${group}`)
    else if (groups.size > 1) parts.push(`${groups.size} groups`)
    if (market) parts.push(markets.size === 1 ? `Market: ${market}` : market)
  }
  if (context) parts.push(context)
  return parts.join(' · ')
}

function TrackedQueriesSection({
  projectName,
  selection = { measurementScope: 'project', queryClass: 'all' },
  onSelectionChange,
  trackingQueryId,
  onTrackingQueryIdChange,
  pendingTrackingSource,
  onPendingTrackingSourceHandled,
  publishGuard,
}: Pick<QueriesSectionProps, 'projectName' | 'selection' | 'onSelectionChange' | 'trackingQueryId' | 'onTrackingQueryIdChange' | 'publishGuard'> & {
  pendingTrackingSource: PendingTrackingSource | null
  onPendingTrackingSourceHandled: () => void
}) {
  const queryClient = useQueryClient()
  const [preview, setPreview] = useState<QueryTrackingPreviewResponse | null>(null)
  const workspaceQuery = useQuery({
    ...getApiV1ProjectsByNameQueryTrackingOptions({ client: heyClient, path: { name: projectName } }),
  })
  // Report filters can stay in the URL for the return trip. Simple
  // tracking has no class or market assignments to filter on.
  const tracking = workspaceQuery.data
  usePublishAeroView(projectName, workspaceQuery.isError || !tracking
    ? { view: 'queries', unavailableReason: 'The tracked query list is unavailable.' }
    : unavailableTrackingScope(tracking, selection)
      ? { view: 'queries', unavailableReason: 'The selected scope is unavailable for these queries.' }
      : trackedQueriesAeroView(tracking.mode === 'simple' ? { measurementScope: 'project', queryClass: 'all' } : selection))
  const templatesQuery = useQuery({
    ...getApiV1ProjectsByNameMeasurementQueryTemplatesOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: 60_000,
  })
  const previewMutation = useMutation({
    ...postApiV1ProjectsByNameQueryTrackingPreviewMutation(),
    onSuccess: (result) => setPreview(result),
    onError: async (error) => {
      setPreview(null)
      // Refresh the optimistic version while keeping the user's draft intact.
      await queryClient.invalidateQueries({
        queryKey: getApiV1ProjectsByNameQueryTrackingQueryKey({ client: heyClient, path: { name: projectName } }),
      })
      addToast({
        title: 'Could not review tracking changes',
        detail: error instanceof Error ? error.message : 'Update the draft and review it again.',
        tone: 'negative',
      })
    },
  })
  const commitMutation = useMutation({
    ...postApiV1ProjectsByNameQueryTrackingCommitMutation(),
    onSuccess: async (result) => {
      setPreview(null)
      onTrackingQueryIdChange?.(undefined)
      await invalidateQueryTrackingPublication(queryClient, projectName)
      addToast({
        title: result.committed ? 'Tracked queries updated' : 'No tracked-query change',
        detail: result.committed && result.mode === 'advanced' ? 'New numbers after the next check.' : undefined,
        tone: result.committed ? 'positive' : 'neutral',
        dedupeKey: `query-tracking:commit:${projectName}`,
        dedupeMode: 'replace',
      })
    },
    onError: async (error) => {
      setPreview(null)
      // A concurrent publication can make both the review and the report stale.
      await invalidateQueryTrackingPublication(queryClient, projectName)
      addToast({
        title: 'Could not confirm tracking changes',
        detail: error instanceof Error ? error.message : 'The review may be stale. Review the changes again.',
        tone: 'negative',
      })
    },
  })

  if (workspaceQuery.isLoading) {
    return <Card className="surface-card"><p className="text-copy-14 text-muted">Loading tracked queries…</p></Card>
  }
  if (workspaceQuery.isError || !workspaceQuery.data) {
    return (
      <Card className="surface-card">
        <p className="text-copy-14 text-negative">Could not load tracked queries.</p>
        <Button type="button" variant="outline" size="sm" className="mt-3" onClick={() => void workspaceQuery.refetch()}>
          Try again
        </Button>
      </Card>
    )
  }

  return (
    <TrackedQueriesWorkspace
      projectName={projectName}
      workspace={workspaceQuery.data}
      selection={selection}
      onSelectionChange={onSelectionChange}
      trackingQueryId={trackingQueryId}
      onTrackingQueryIdChange={onTrackingQueryIdChange}
      pendingTrackingSource={pendingTrackingSource}
      onPendingTrackingSourceHandled={onPendingTrackingSourceHandled}
      publishGuard={publishGuard}
      templates={templatesQuery.data?.templates ?? []}
      preview={preview}
      isPreviewing={previewMutation.isPending}
      isCommitting={commitMutation.isPending}
      onPreview={(mutation) => {
        setPreview(null)
        previewMutation.mutate({
          client: heyClient,
          path: { name: projectName },
          body: { ...mutation, expectedWorkspaceVersion: workspaceQuery.data.workspaceVersion },
        })
      }}
      onCommit={async (request) => {
        try {
          await commitMutation.mutateAsync({ client: heyClient, path: { name: projectName }, body: request })
          return true
        } catch {
          return false
        }
      }}
    />
  )
}

export function DiscoverySection({ projectName }: { projectName: string }) {
  const [workflow, setWorkflow] = useState<'find' | 'research'>('find')
  const tabsId = useId()

  return (
    <section className="page-section-divider">
      <div className="section-head section-head-inline">
        <div>
          <p className="eyebrow eyebrow-soft">Query discovery</p>
          <h2>Discover or research queries</h2>
        </div>
      </div>
      <WorkspaceTabs
        id={tabsId}
        label="Query discovery workflow"
        value={workflow}
        onChange={setWorkflow}
        className="inline-flex material-base p-1"
        tabClassName="rounded px-3 py-1.5 text-button-14 transition-colors"
        activeTabClassName="bg-bg-elevated text-heading shadow-sm"
        inactiveTabClassName="text-muted hover:text-strong"
        options={[
          ['find', 'Find queries'],
          ['research', 'Research queries'],
        ]}
      />
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${workflow}`} tabIndex={0} className="mt-4">
        {workflow === 'find' ? <FindQueriesSection projectName={projectName} /> : <ResearchQueriesSection projectName={projectName} />}
      </div>
    </section>
  )
}

function FindQueriesSection({
  projectName,
  onReviewDiscoveryProbe,
}: {
  projectName: string
  onReviewDiscoveryProbe?: (discoveryProbeId: string) => void
}) {
  const queryClient = useQueryClient()
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null)
  const [icpDescription, setIcpDescription] = useState('')
  const [maxProbes, setMaxProbes] = useState('100')

  const sessionsQuery = useQuery({
    ...getApiV1ProjectsByNameDiscoverSessionsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { limit: '10' },
    }),
    refetchInterval: (query) => {
      const sessions = query.state.data
      return sessions?.some(session => ACTIVE_DISCOVERY_STATUSES.has(session.status)) ? 3000 : false
    },
  })

  const sessions = sessionsQuery.data ?? []

  useEffect(() => {
    if (!selectedSessionId && sessions[0]) {
      setSelectedSessionId(sessions[0].id)
    }
  }, [selectedSessionId, sessions])

  const selectedSession = sessions.find(session => session.id === selectedSessionId) ?? null

  const detailQuery = useQuery({
    ...getApiV1ProjectsByNameDiscoverSessionsByIdOptions({
      client: heyClient,
      path: { name: projectName, id: selectedSessionId ?? '' },
    }),
    enabled: Boolean(selectedSessionId),
    refetchInterval: selectedSession && ACTIVE_DISCOVERY_STATUSES.has(selectedSession.status) ? 3000 : false,
  })

  const detail = detailQuery.data ?? null

  const startMutation = useMutation({
    mutationFn: () => {
      const body: { icpDescription?: string; maxProbes?: number } = {}
      const trimmedIcp = icpDescription.trim()
      if (trimmedIcp) body.icpDescription = trimmedIcp
      const parsedMax = Number.parseInt(maxProbes, 10)
      if (Number.isFinite(parsedMax) && parsedMax > 0) body.maxProbes = parsedMax
      return triggerDiscoveryRun(projectName, body)
    },
    onSuccess: async (result) => {
      setSelectedSessionId(result.sessionId)
      setIcpDescription('')
      await refreshDiscovery(queryClient, projectName, result.sessionId)
      addToast({
        title: 'Discovery started',
        detail: `Run ${shortId(result.sessionId)} is testing questions your customers might ask.`,
        tone: 'neutral',
        dedupeKey: `discovery:start:${result.sessionId}`,
        dedupeMode: 'replace',
      })
    },
    onError: (error) => {
      addToast({
        title: 'Discovery failed to start',
        detail: error instanceof Error ? error.message : 'Could not start discovery.',
        tone: 'negative',
      })
    },
  })

  const activeSession = detail ?? selectedSession
  const probeRows = useMemo(() => (detail?.probes ?? []).slice(0, 30), [detail?.probes])

  async function handleRefreshSessions() {
    try {
      const result = await sessionsQuery.refetch()
      if (result.error) throw result.error
      const count = result.data?.length ?? 0
      addToast({
        title: 'Discovery sessions refreshed',
        detail: `${count} recent session${count === 1 ? '' : 's'} loaded.`,
        tone: 'positive',
        dedupeKey: `discovery:refresh:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (error) {
      addToast({
        title: 'Discovery refresh failed',
        detail: error instanceof Error ? error.message : 'Could not reload discovery sessions.',
        tone: 'negative',
        dedupeKey: `discovery:refresh:${projectName}`,
        dedupeMode: 'replace',
      })
    }
  }

  return (
    <div className="@container min-w-0">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex items-center gap-1">
            <h2 className="text-heading-18 text-primary">Describe your customer</h2>
            <InfoTooltip text="Generate questions your customers might ask, check current visibility, then choose which queries to track." />
          </span>
          <span className="text-copy-14 text-secondary">Runs on Gemini</span>
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-10 rounded-lg px-4 text-copy-15-strong"
          disabled={sessionsQuery.isFetching}
          onClick={() => void handleRefreshSessions()}
        >
          <RefreshCw className={`size-4 ${sessionsQuery.isFetching ? 'animate-spin' : ''}`} aria-hidden="true" />
          Refresh
        </Button>
      </div>

      <div className="grid grid-cols-1 gap-12 @min-[920px]:grid-cols-[344px_minmax(0,1fr)] @min-[920px]:gap-16">
        <div className="min-w-0">
          <Fields one>
            <Field
              htmlFor="discovery-customer-profile"
              label="Who is your ideal customer?"
              help="Leave blank to use the customer profile saved on this project"
            >
              <textarea
                id="discovery-customer-profile"
                rows={4}
                placeholder="e.g. Small e-commerce stores that want AI-powered customer support."
                value={icpDescription}
                onChange={(event) => setIcpDescription(event.target.value)}
              />
            </Field>
            <Field
              htmlFor="discovery-probe-limit"
              label="Questions to test"
              help="More questions cover more but take longer. The default is 100."
            >
              <input
                id="discovery-probe-limit"
                inputMode="numeric"
                value={maxProbes}
                onChange={(event) => setMaxProbes(event.target.value)}
              />
            </Field>
          </Fields>
          {!isEmbed() && (
            <WriteButton
              type="button"
              className="mt-5 h-10 rounded-lg px-4 text-copy-15-strong"
              disabled={startMutation.isPending}
              onClick={() => startMutation.mutate()}
            >
              <Play size={16} aria-hidden="true" />
              {startMutation.isPending ? 'Starting…' : 'Find queries'}
            </WriteButton>
          )}

          {(sessions.length > 0 || sessionsQuery.isPending || sessionsQuery.isError) && <section className="mt-12">
            <div className="mb-2 flex items-center gap-3">
              <h3 className="text-heading-18 text-primary">Recent runs</h3>
              {sessionsQuery.isFetching && <span className="text-copy-14 text-secondary">Loading</span>}
            </div>
            {sessionsQuery.isError ? (
              <p role="alert" className="text-copy-15 text-negative">Could not load discovery runs. Refresh to try again.</p>
            ) : sessions.length === 0 ? (
              <p role="status" className="text-copy-15 text-secondary">Loading discovery runs…</p>
            ) : (
              // Pulled out by its own padding, so the names stay on the column's edge.
              <div className="-mx-3 grid gap-0.5">
                {sessions.map(session => (
                  <button
                    key={session.id}
                    type="button"
                    aria-pressed={selectedSessionId === session.id}
                    className="grid w-full gap-1 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-(--picked) aria-pressed:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--you)"
                    onClick={() => setSelectedSessionId(session.id)}
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span className="text-copy-15 font-medium text-primary">{shortId(session.id)}</span>
                      <ToneBadge tone={toneForSession(session.status)}>{sessionStatusLabel(session.status)}</ToneBadge>
                    </span>
                    <span className="flex flex-wrap gap-x-4 text-copy-14 tabular-nums text-secondary">
                      <span>Cited queries {session.citedCount ?? 0}</span>
                      <span>Worth tracking {session.aspirationalCount ?? 0}</span>
                      <span>Skip {session.wastedCount ?? 0}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>}
        </div>

        <div className="min-w-0">
          {!activeSession ? (
            <div className="grid place-items-center gap-3 py-16 text-center">
              <h3 className="text-heading-18 text-primary">Results will appear here</h3>
              <p className="max-w-[480px] text-copy-15 text-secondary">Find queries to review their answers and choose what to track.</p>
            </div>
          ) : (
            <>
              <section>
                <div className="flex flex-wrap items-center gap-3">
                  <h3 className="text-heading-18 text-primary">Run {shortId(activeSession.id)}</h3>
                  <ToneBadge tone={toneForSession(activeSession.status)}>{sessionStatusLabel(activeSession.status)}</ToneBadge>
                </div>

                <dl className="mt-5 flex flex-wrap gap-x-10 gap-y-6 border-b border-(--line-row) pb-7">
                  <DiscoveryMetric label="Questions tested" value={activeSession.probeCount ?? 0} />
                  <DiscoveryMetric label="Cited queries" value={activeSession.citedCount ?? 0} />
                  <DiscoveryMetric label="Worth tracking" value={activeSession.aspirationalCount ?? 0} />
                  <DiscoveryMetric label="Skip" value={activeSession.wastedCount ?? 0} />
                </dl>

                <div className="mt-6 grid gap-5 empty:hidden">
                  {activeSession.error && (
                    <p className="flex items-start gap-2 text-copy-14 text-negative">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />{activeSession.error}
                    </p>
                  )}

                  {activeSession.warning && (
                    <p className="flex items-start gap-2 text-copy-14 text-primary">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-caution" aria-hidden="true" />{activeSession.warning}
                    </p>
                  )}

                  {activeSession.icpDescription && (
                    <div>
                      <p className="text-copy-14 text-secondary">Customer profile</p>
                      <p className="mt-1 max-w-[640px] text-copy-15 text-primary">{activeSession.icpDescription}</p>
                    </div>
                  )}

                  {activeSession.competitorMap.length > 0 && (
                    <div>
                      <p className="text-copy-14 text-secondary">Sites that keep getting cited</p>
                      <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-copy-15 text-primary">
                        {activeSession.competitorMap.slice(0, 8).map(entry => (
                          <span key={entry.domain} className="wrap-anywhere">
                            {entry.domain} <span className="tabular-nums text-secondary">{entry.hits}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </section>

              <section className="mt-12">
                <div className="mb-3 flex items-center gap-3">
                  <span className="flex items-center gap-1">
                    <h3 className="text-heading-18 text-primary">Results</h3>
                    <InfoTooltip text="Choose a Cited query or Worth tracking result to review for tracking. The review keeps its saved discovery source and lets you choose scope before confirming. Research does not add competitors or start a check." />
                  </span>
                  {detailQuery.isFetching && <span className="text-copy-14 text-secondary">Loading</span>}
                </div>
                {probeRows.length === 0 ? (
                  <p className="border-t border-(--line-control) py-10 text-copy-15 text-secondary">Results show up here once the run starts testing questions.</p>
                ) : (
                  <div className="stack-table overflow-x-auto">
                    <table className="w-full table-fixed border-collapse">
                      <thead>
                        <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                          <th scope="col" className="h-11 pr-4 font-normal">Question</th>
                          <th scope="col" className="h-11 w-[150px] pr-4 font-normal">Result</th>
                          <th scope="col" className="h-11 w-[200px] pr-4 font-normal">Sites cited</th>
                          <th scope="col" className="h-11 w-[170px]"><span className="sr-only">Tracking review</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {probeRows.map(probe => (
                          <tr key={probe.id} className="h-15 border-b border-(--line-row) text-copy-15 text-primary">
                            <td className="py-2 pr-4 font-medium wrap-anywhere">{probe.query}</td>
                            <td data-label="Result" className="py-2 pr-4">
                              <ToneBadge tone={toneForBucket(probe.bucket)}>{bucketLabel(probe.bucket)}</ToneBadge>
                            </td>
                            <td data-label="Sites cited" className="py-2 pr-4 text-secondary wrap-anywhere">
                              {probe.citedDomains.length > 0 ? probe.citedDomains.slice(0, 3).join(', ') : 'None'}
                            </td>
                            <td data-label="Tracking" className="py-2 text-right whitespace-nowrap">
                              {!isEmbed() && onReviewDiscoveryProbe && (probe.bucket === 'cited' || probe.bucket === 'aspirational') && (
                                <WriteButton type="button" variant="outline" size="sm" onClick={() => onReviewDiscoveryProbe(probe.id)}>
                                  Review for tracking
                                </WriteButton>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function DiscoveryMetric({ label, value }: { label: string; value: number }) {
  return (
    <div className="min-w-[110px]">
      <dt className="text-copy-15 font-medium text-secondary">{label}</dt>
      <dd className="mt-1.5 text-heading-32 tabular-nums text-primary">{value.toLocaleString('en-US')}</dd>
    </div>
  )
}

function sessionStatusLabel(status: DiscoverySessionDto['status']): string {
  return status.charAt(0).toUpperCase() + status.slice(1)
}

function toneForSession(status: DiscoverySessionDto['status']) {
  if (status === 'completed') return 'positive'
  if (status === 'failed') return 'negative'
  if (ACTIVE_DISCOVERY_STATUSES.has(status)) return 'caution'
  return 'neutral'
}

function toneForBucket(bucket: DiscoveryBucket | null) {
  if (bucket === 'cited') return 'positive'
  if (bucket === 'aspirational') return 'caution'
  if (bucket === 'wasted-surface') return 'negative'
  return 'neutral'
}

const BUCKET_LABELS: Record<DiscoveryBucket, string> = {
  cited: 'Cited queries',
  aspirational: 'Worth tracking',
  'wasted-surface': 'Skip',
}

function bucketLabel(bucket: DiscoveryBucket | null): string {
  return bucket ? BUCKET_LABELS[bucket] : 'Not classified'
}

function shortId(id: string): string {
  return id.length > 8 ? id.slice(0, 8) : id
}

async function refreshDiscovery(
  queryClient: QueryClientLike,
  _projectName: string,
  _sessionId: string,
) {
  // Generated `<op>QueryKey` helpers produce flat keys with no shared
  // hierarchical prefix, so match every discovery op by name pattern —
  // catches the list, detail, promote-preview, and any future discovery
  // variant. Runs list uses the exact key to avoid invalidating
  // run-detail caches unnecessarily.
  await Promise.all([
    invalidateProjectQueryDomain(queryClient, 'discovery'),
    queryClient.invalidateQueries({ queryKey: getApiV1RunsQueryKey({ client: heyClient }) }),
  ])
}

type QueryClientLike = Pick<ReturnType<typeof useQueryClient>, 'invalidateQueries'>
