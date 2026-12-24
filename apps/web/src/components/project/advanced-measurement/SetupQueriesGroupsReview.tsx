import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'

import { cn } from '../../../lib/utils.js'
import { DataTableSearch } from '../../shared/DataTableControls.js'
import { Fold, FoldRow, FoldRows } from '../../shared/Fold.js'
import { InfoTooltip } from '../../shared/InfoTooltip.js'
import { Field, Fields, Tick, TickBox } from '../../shared/SettingRows.js'
import { ToneBadge } from '../../shared/ToneBadge.js'
import { Button } from '../../ui/button.js'
import { ACTION, CELL, HEAD_CELL, HEAD_ROW, ListFoot, Notice, ROW, StepActions, StepHeading, TABLE, ViewerNotice } from './setup-parts.js'
import { PropertyIdentityReview, type DraftPropertyIdentity, type DraftPropertyInput } from './SetupImportProperties.js'

export type AdvancedMeasurementAccess = 'editor' | 'viewer'

export type AdvancedMeasurementAvailability =
  | { status: 'available' }
  | { status: 'unavailable'; message: string }

export interface AdvancedMeasurementProperty {
  id: string
  label: string
  urlCount?: number
}

export type AdvancedMeasurementQuerySource =
  | 'saved-project-queries'
  | 'query-sets'
  | 'generated-drafts-from-templates'
  | 'unavailable-tracked-query'

export type AdvancedMeasurementQueryState = 'available' | 'missing'

export interface AdvancedMeasurementQuery {
  id: string
  text?: string
  source?: AdvancedMeasurementQuerySource
  state?: AdvancedMeasurementQueryState
  sourceDetail?: string
  /** Retained while callers migrate. This is intentionally not shown in the setup UI. */
  assignmentClass?: 'branded' | 'non-brand'
  propertyIds?: readonly string[]
}

export interface AdvancedMeasurementApplySelection {
  queryIds: readonly string[]
  propertyIds: readonly string[]
  groupIds?: readonly string[]
}

export interface AdvancedMeasurementExecutionOption {
  id: string
  provider: string
  label: string
  model?: string
}

export interface AdvancedMeasurementMarketRoutingOption {
  id: string
  label: string
  measurementCount: number
  assignmentIds?: readonly string[]
  groupId?: string
}

export interface AdvancedMeasurementMarketAssignment {
  id: string
  property: string
  query: string
  context: string
  queryClass: string
  groupIds: readonly string[]
}

export interface AdvancedMeasurementMarketInput {
  id?: string
  name: string
  assignmentIds: readonly string[]
}

export interface AdvancedMeasurementMarketRoutingImpact {
  matchedMeasurements: number
  changedMeasurements: number
  addedProviderCalls: number
  fullRunProviderCalls: number
}

/** A group is an assignment shortcut. Published assignments still name Properties. */
export type AdvancedMeasurementAudience =
  | { kind: 'none' }
  | { kind: 'all' }
  | { kind: 'groups'; groupIds: readonly string[] }
  | { kind: 'specific'; propertyIds: readonly string[] }

export interface AdvancedMeasurementAssignmentImpact {
  assignmentCount: number
  addedAssignments: number
  alreadyPresentAssignments: number
  resolvedPropertyCount: number
  resolvedPropertyIds?: readonly string[]
  overlapCount: number
  addedProviderCalls: number
  fullRunProviderCalls: number
}

export interface AdvancedMeasurementReplaceAssignmentsSelection {
  queryId: string
  propertyIds: readonly string[]
}

export interface AdvancedMeasurementQueriesStepProps {
  access?: AdvancedMeasurementAccess
  availability?: AdvancedMeasurementAvailability
  properties: readonly AdvancedMeasurementProperty[]
  queries: readonly AdvancedMeasurementQuery[]
  selectedQueryIds: readonly string[]
  isApplying?: boolean
  isBusy?: boolean
  canContinue?: boolean
  onSelectedQueryIdsChange: (queryIds: readonly string[]) => void
  onApplySelectedQueries: (selection: AdvancedMeasurementApplySelection) => void | Promise<void>
  onClearQueryAssignments?: (queryId: string) => void | Promise<void>
  /** Compatibility fallback for callers that have not split clearing from removal yet. */
  onRemoveQuery: (queryId: string) => void | Promise<void>
  /**
   * Adds new tracked queries to the project from inside setup. Without this the
   * step can only consume queries that already exist, which sends a first-time
   * operator out of the wizard to create them and back again.
   */
  onCreateQueries?: (texts: readonly string[]) => void | Promise<unknown>
  /** Writes one query per Property and assigns each to the Property it names. */
  onCreateAndPairQuestions?: (pairs: readonly { propertyId: string; text: string }[]) => void | Promise<void>
  isCreatingQueries?: boolean
  createQueriesError?: string | null
  /** Opens the project's normal query-management surface for anything setup does not cover. */
  onManageProjectQueries?: () => void
  groups: readonly AdvancedMeasurementGroup[]
  audience: AdvancedMeasurementAudience
  onAudienceChange: (audience: AdvancedMeasurementAudience) => void
  executionOptions?: readonly AdvancedMeasurementExecutionOption[]
  executionOptionId?: string
  onExecutionOptionChange?: (optionId: string) => void
  markets?: readonly AdvancedMeasurementMarketRoutingOption[]
  marketAssignments?: readonly AdvancedMeasurementMarketAssignment[]
  onSaveMarket?: (input: AdvancedMeasurementMarketInput) => Promise<boolean>
  marketId?: string
  onMarketChange?: (marketId: string) => void
  marketExecutionOptionId?: string
  onMarketExecutionOptionChange?: (optionId: string) => void
  onRouteMarket?: () => void | Promise<void>
  isRoutingMarket?: boolean
  isPreviewingMarketRouting?: boolean
  marketRoutingImpact?: AdvancedMeasurementMarketRoutingImpact | null
  marketRoutingError?: string | null
  onRetryMarketRouting?: () => void
  marketRoutingNotice?: string | null
  needsEngine?: boolean
  assignmentImpact?: AdvancedMeasurementAssignmentImpact | null
  isPreviewingAssignmentImpact?: boolean
  assignmentImpactError?: ReactNode
  onRetryAssignmentImpact?: () => void
  assignmentNotice?: string | null
  onReplaceAssignments?: (selection: AdvancedMeasurementReplaceAssignmentsSelection) => void | Promise<void>
  isReplacingAssignments?: boolean
  onBack?: () => void
  onContinue: () => void
}

export interface AdvancedMeasurementGroup {
  id: string
  name: string
  propertyIds: readonly string[]
  competitors: readonly string[]
}

export interface AdvancedMeasurementGroupDraft {
  name: string
  propertyIds: readonly string[]
  competitorDomains: string
}

export type AdvancedMeasurementGroupMembershipStatus =
  | 'matched'
  | 'ambiguous'
  | 'unmatched'
  | 'invalid'
  | 'duplicate'
  | 'proposed'
  | 'excluded'

export interface AdvancedMeasurementGroupMembershipRow {
  dataRow: number
  property: string
  group: string
  url?: string | null
  status: AdvancedMeasurementGroupMembershipStatus
  reason?: string
  duplicateOfRow?: number
  candidateTargetKeys?: readonly string[]
  candidateGroupKeys?: readonly string[]
  groupKeyConflict?: {
    proposedGroupKey: string
    evidence: readonly { source: string; stableKey: string }[]
  }
}

export interface AdvancedMeasurementGroupMembershipPreview {
  draftEtag: string
  sourceChecksum: string
  previewChecksum: string
  rows: readonly AdvancedMeasurementGroupMembershipRow[]
  groupChanges: readonly {
    groupKey: string
    label: string
    action: 'create' | 'extend'
    targetKeys: readonly string[]
    addedTargetKeys: readonly string[]
    unchangedTargetKeys: readonly string[]
  }[]
  counts: {
    dataRows: number
    matchedRows: number
    needsAttention: number
    groupsReady: number
  }
}

export interface AdvancedMeasurementGroupImport {
  csv: string
  preview: AdvancedMeasurementGroupMembershipPreview | null
  isReviewing?: boolean
  isApplying?: boolean
  error?: string | null
  notice?: string | null
  onCsvChange: (csv: string) => void
  onReview: () => void | Promise<void>
  onApply: (acceptedRows: readonly number[]) => void | Promise<void>
}

export interface AdvancedMeasurementGroupsStepProps {
  access?: AdvancedMeasurementAccess
  availability?: AdvancedMeasurementAvailability
  properties: readonly AdvancedMeasurementProperty[]
  groups: readonly AdvancedMeasurementGroup[]
  groupDraft: AdvancedMeasurementGroupDraft
  isSaving?: boolean
  onGroupDraftChange: (draft: AdvancedMeasurementGroupDraft) => void
  onSaveGroup: (draft: AdvancedMeasurementGroupDraft) => void | Promise<void>
  onEditGroup?: (group: AdvancedMeasurementGroup) => void
  onRemoveGroup?: (groupId: string) => void | Promise<void>
  onClearGroupDraft?: () => void
  membershipImport?: AdvancedMeasurementGroupImport
  /** Compatibility-only. The UI has a single continuation action. */
  onSkipGroups?: () => void
  onBack?: () => void
  onContinue: () => void
}

export interface AdvancedMeasurementReviewCounts {
  properties: number
  queries: number
  groups: number
  assignments?: number
  providerCalls?: number
}

export interface AdvancedMeasurementFlaggedException {
  id: string
  title: string
  detail?: string
  tone?: 'caution' | 'negative' | 'neutral'
}

export interface AdvancedMeasurementSitemapReviewItem {
  url: string
  reason: string
}

export interface AdvancedMeasurementCoverageReviewItem {
  property: string
  savedUrls: readonly string[]
  currentSitemapUrls: readonly string[]
}

export interface AdvancedMeasurementReviewedChanges {
  title: string
  items: readonly string[]
}

export interface AdvancedMeasurementReviewStepProps {
  access?: AdvancedMeasurementAccess
  availability?: AdvancedMeasurementAvailability
  counts: AdvancedMeasurementReviewCounts
  flaggedExceptions: readonly AdvancedMeasurementFlaggedException[]
  properties?: readonly DraftPropertyIdentity[]
  onSaveProperty?: (id: string, input: DraftPropertyInput) => Promise<boolean>
  sitemapReview?: {
    exceptionCount: number
    coverageReviewCount: number
    coverageResolution: 'keep-existing' | 'replace-with-imported'
    items?: readonly AdvancedMeasurementSitemapReviewItem[]
    coverageItems?: readonly AdvancedMeasurementCoverageReviewItem[]
    onCoverageResolutionChange: (resolution: 'keep-existing' | 'replace-with-imported') => void
    onResolve: () => void | Promise<void>
  }
  onBack?: () => void
  onReviewChanges?: () => void | Promise<void>
  isReviewing?: boolean
  canReviewChanges?: boolean
  reviewedChanges?: AdvancedMeasurementReviewedChanges | null
  reviewChangesError?: string | null
  canPublish: boolean
  /** Explains why Publish is paused; the caller also folds it into `canPublish`. */
  sweepActive?: boolean
  isPublishing?: boolean
  onPublish: () => void | Promise<void>
}

const INITIAL_REVIEW_ITEM_LIMIT = 20
const REVIEW_ITEM_PAGE_SIZE = 50

const PROPERTY_CHECKLIST_PAGE_SIZE = 50
const QUERY_LIST_PAGE_SIZE = 50

function isViewer(access: AdvancedMeasurementAccess | undefined): boolean {
  return access === 'viewer'
}

function isUnavailable(availability: AdvancedMeasurementAvailability | undefined): availability is Extract<AdvancedMeasurementAvailability, { status: 'unavailable' }> {
  return availability?.status === 'unavailable'
}

function changeSelection(values: readonly string[], value: string, checked: boolean): string[] {
  if (checked) return values.includes(value) ? [...values] : [...values, value]
  return values.filter(item => item !== value)
}

function propertyNames(ids: readonly string[], properties: readonly AdvancedMeasurementProperty[]): string {
  const labels = new Map(properties.map(property => [property.id, property.label]))
  const names = ids.map(id => labels.get(id)).filter((name): name is string => Boolean(name))
  if (names.length === 0) return 'Not applied'
  return names.length > 3 ? `${names.length} Properties` : names.join(', ')
}

function selectedAudiencePropertyIds(
  audience: AdvancedMeasurementAudience,
  properties: readonly AdvancedMeasurementProperty[],
  groups: readonly AdvancedMeasurementGroup[],
): string[] {
  if (audience.kind === 'none') return []
  if (audience.kind === 'all') return properties.map(property => property.id)
  if (audience.kind === 'specific') return properties
    .filter(property => audience.propertyIds.includes(property.id))
    .map(property => property.id)

  const selectedGroups = new Set(audience.groupIds)
  const selectedProperties = new Set(groups
    .filter(group => selectedGroups.has(group.id))
    .flatMap(group => group.propertyIds))
  return properties.filter(property => selectedProperties.has(property.id)).map(property => property.id)
}

function audienceLabel(
  audience: Exclude<AdvancedMeasurementAudience, { kind: 'none' }>,
  groups: readonly AdvancedMeasurementGroup[],
  propertyCount: number,
): string {
  if (audience.kind === 'all') return `every Property (${propertyCount})`
  if (audience.kind === 'specific') return propertyCount === 1 ? '1 Property' : `${propertyCount} Properties`
  const labels = audience.groupIds
    .map(id => groups.find(group => group.id === id)?.name)
    .filter((label): label is string => Boolean(label))
  return labels.length === 0 ? 'selected groups' : labels.join(' + ')
}

function audienceOptionLabel(group: AdvancedMeasurementGroup, properties: readonly AdvancedMeasurementProperty[]): string {
  const known = new Set(properties.map(property => property.id))
  const count = group.propertyIds.filter(id => known.has(id)).length
  return `${group.name} · ${count === 1 ? '1 Property' : `${count} Properties`}`
}

function membershipTone(status: AdvancedMeasurementGroupMembershipStatus): 'positive' | 'caution' | 'negative' | 'neutral' {
  if (status === 'matched') return 'positive'
  if (status === 'duplicate') return 'neutral'
  if (status === 'ambiguous' || status === 'proposed' || status === 'excluded') return 'caution'
  return 'negative'
}

function membershipLabel(status: AdvancedMeasurementGroupMembershipStatus): string {
  if (status === 'matched') return 'Matched'
  if (status === 'duplicate') return 'Duplicate'
  if (status === 'ambiguous') return 'Ambiguous'
  if (status === 'proposed') return 'Property needs review'
  if (status === 'excluded') return 'Property excluded'
  if (status === 'invalid') return 'Invalid row'
  return 'Not matched'
}

function membershipMessage(row: AdvancedMeasurementGroupMembershipRow): string | null {
  if (row.status === 'duplicate' && row.duplicateOfRow) return `Duplicates row ${row.duplicateOfRow}.`
  if (row.status === 'matched') return null
  if (row.reason === 'group-label-ambiguous') return `More than one group matches “${row.group}”. Rename duplicate groups, then preview again.`
  if (row.status === 'ambiguous') return 'More than one Property matches this row. Add an exact URL to choose one.'
  if (row.status === 'unmatched') return 'No included Property matches this row.'
  if (row.reason === 'group-key-conflict') return `The group name “${row.group}” conflicts with an existing setup identity. Rename the group, then preview again.`
  if (row.status === 'invalid') return 'Check the Property, group, and optional URL fields.'
  if (row.status === 'proposed') return 'Review this proposed Property before importing it.'
  if (row.status === 'excluded') return 'Include this Property before importing it.'
  return row.reason ?? null
}

function isMissingQuery(query: AdvancedMeasurementQuery): boolean {
  return query.state === 'missing' || query.source === 'unavailable-tracked-query' || !query.source
}

function queryLabel(query: AdvancedMeasurementQuery): string {
  return isMissingQuery(query) ? 'Unavailable tracked query' : query.text?.trim() || 'Unavailable tracked query'
}

function PropertyChecklist({
  properties,
  selectedPropertyIds,
  onSelectedPropertyIdsChange,
  legend,
  showBulkActions = true,
}: {
  properties: readonly AdvancedMeasurementProperty[]
  selectedPropertyIds: readonly string[]
  onSelectedPropertyIdsChange: (propertyIds: readonly string[]) => void
  legend: string
  showBulkActions?: boolean
}) {
  const [search, setSearch] = useState('')
  const [showAll, setShowAll] = useState(false)
  const normalizedSearch = search.trim().toLocaleLowerCase()
  const filteredProperties = normalizedSearch
    ? properties.filter(property => property.label.toLocaleLowerCase().includes(normalizedSearch))
    : properties
  const visibleProperties = showAll ? filteredProperties : filteredProperties.slice(0, PROPERTY_CHECKLIST_PAGE_SIZE)
  const hasHiddenProperties = visibleProperties.length < filteredProperties.length

  function selectAllShown(): void {
    const selected = new Set([...selectedPropertyIds, ...visibleProperties.map(property => property.id)])
    onSelectedPropertyIdsChange(properties.filter(property => selected.has(property.id)).map(property => property.id))
  }

  return (
    <fieldset>
      <legend className="text-copy-15-strong text-primary">{legend}</legend>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <DataTableSearch className="max-w-sm flex-auto" label="Search Properties" placeholder="Search Properties" value={search} onChange={setSearch} />
        {showBulkActions ? <>
          <Button type="button" variant="outline" className={ACTION} disabled={visibleProperties.length === 0} onClick={selectAllShown}>Select all shown</Button>
          <Button type="button" variant="ghost" className={ACTION} disabled={selectedPropertyIds.length === 0} onClick={() => onSelectedPropertyIdsChange([])}>Clear selection</Button>
        </> : null}
      </div>

      {filteredProperties.length === 0 ? <p className="mt-4 text-copy-15 text-secondary">No Properties match this search.</p> : (
        <>
          <p className="mt-4 text-copy-14 text-secondary">Showing {visibleProperties.length} of {filteredProperties.length} Properties</p>
          <div className="mt-2 max-h-96 overflow-y-auto border-t border-(--line-control)">
            {visibleProperties.map(property => (
              <label key={property.id} className="flex min-h-12 cursor-pointer items-center gap-3 border-b border-(--line-row) py-2 pl-0.5 text-copy-15 text-primary">
                <TickBox
                  aria-label={`Select ${property.label}`}
                  checked={selectedPropertyIds.includes(property.id)}
                  onChange={checked => onSelectedPropertyIdsChange(changeSelection(selectedPropertyIds, property.id, checked))}
                />
                <span className="min-w-0 flex-1 wrap-anywhere">{property.label}</span>
                {property.urlCount === undefined ? null : <span className="tabular-nums text-secondary">{property.urlCount === 1 ? '1 URL' : `${property.urlCount} URLs`}</span>}
              </label>
            ))}
          </div>
          {hasHiddenProperties ? <Button type="button" variant="outline" className={cn(ACTION, 'mt-4')} onClick={() => setShowAll(true)}>Show all Properties</Button> : null}
        </>
      )}
    </fieldset>
  )
}

function UnavailableState({ message }: { message: string }) {
  return (
    <Notice tone="caution">
      <h2 className="text-copy-15-strong">Measurement setup unavailable</h2>
      <p className="mt-1 text-secondary">{message}</p>
    </Notice>
  )
}

function GroupMembershipImportPanel({ value }: { value: AdvancedMeasurementGroupImport }) {
  const [rowPage, setRowPage] = useState(0)
  const [attentionPage, setAttentionPage] = useState(0)
  const [acknowledgedPreview, setAcknowledgedPreview] = useState<string | null>(null)
  const preview = value.preview
  const attentionCount = preview?.counts.needsAttention ?? 0
  const matchedRows = preview?.rows.filter(row => row.status === 'matched') ?? []
  const previewRows = preview?.rows ?? []
  const attentionRows = previewRows.filter(row => row.status !== 'matched')
  const rowPageCount = Math.max(1, Math.ceil(previewRows.length / REVIEW_ITEM_PAGE_SIZE))
  const shownRowPage = Math.min(rowPage, rowPageCount - 1)
  const shownRows = previewRows.slice(shownRowPage * REVIEW_ITEM_PAGE_SIZE, (shownRowPage + 1) * REVIEW_ITEM_PAGE_SIZE)
  const attentionPageCount = Math.max(1, Math.ceil(attentionRows.length / REVIEW_ITEM_PAGE_SIZE))
  const shownAttentionPage = Math.min(attentionPage, attentionPageCount - 1)
  const shownAttentionRows = attentionRows.slice(shownAttentionPage * REVIEW_ITEM_PAGE_SIZE, (shownAttentionPage + 1) * REVIEW_ITEM_PAGE_SIZE)
  const canReview = value.csv.trim().length > 0 && !value.isReviewing && !value.isApplying
  const canApply = matchedRows.length > 0 && !value.isApplying
  const skippedRowsAcknowledged = preview !== null && acknowledgedPreview === preview.previewChecksum
  const reviewedAllAttentionRows = attentionRows.length > 0 && shownAttentionPage === attentionPageCount - 1

  useEffect(() => {
    setRowPage(0)
    setAttentionPage(0)
    setAcknowledgedPreview(null)
  }, [preview?.previewChecksum])

  async function readCsvFile(file: File | undefined): Promise<void> {
    if (!file) return
    try {
      value.onCsvChange(await file.text())
    } catch {
      // File.text() is the only browser read here. The controlled textarea keeps
      // the prior input intact if the browser refuses the read.
    }
  }

  return (
    <section aria-label="Import groups from CSV">
      <p className="max-w-[640px] text-copy-15 text-secondary">Import group membership once instead of selecting the same Properties repeatedly.</p>
      <div className="mt-5 max-w-[664px] space-y-5">
        <label className="block">
          <span className="text-copy-15-strong text-primary">CSV file</span>
          <input
            aria-label="Group membership CSV file"
            type="file"
            accept=".csv,text/csv"
            disabled={value.isReviewing || value.isApplying}
            onChange={event => { void readCsvFile(event.currentTarget.files?.[0]) }}
            className="mt-1.5 block w-full text-copy-15 text-secondary file:mr-3 file:h-10 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-(--line-control) file:bg-transparent file:px-4 file:text-copy-15-strong file:text-primary hover:file:bg-(--picked) disabled:opacity-50 pointer-coarse:file:h-11"
          />
        </label>
        <Field size="wide" label="Or paste CSV" help="Use columns named property and group. URL is optional.">
          <textarea
            aria-label="Group membership CSV"
            rows={5}
            value={value.csv}
            disabled={value.isReviewing || value.isApplying}
            onChange={event => value.onCsvChange(event.currentTarget.value)}
            placeholder={'property,group,url\nHarbor House,Dallas,https://example.com/harbor-house'}
          />
        </Field>
        <Button type="button" variant="outline" className={ACTION} disabled={!canReview} onClick={() => { void value.onReview() }}>
          {value.isReviewing ? 'Reviewing CSV…' : 'Review CSV'}
        </Button>
        {value.error ? <p role="alert" className="text-copy-15 text-negative">{value.error}</p> : null}
        {value.notice ? <p role="status" className="text-copy-15 text-secondary">{value.notice}</p> : null}
      </div>

      {preview ? (
        <div className="mt-10" aria-live="polite">
          <h3 className="text-heading-18 text-primary">Review group membership</h3>
          <p className="mt-1 text-copy-15 text-secondary">
            {preview.counts.matchedRows} matched · {preview.counts.groupsReady} group{preview.counts.groupsReady === 1 ? '' : 's'} ready
            {attentionCount > 0 ? ` · ${attentionCount} need${attentionCount === 1 ? 's' : ''} attention` : ''}
          </p>
          {preview.groupChanges.length > 0 ? (
            <div className="stack-table mt-3 overflow-x-auto">
              <table className={TABLE}>
                <caption className="sr-only">Groups and memberships ready to apply</caption>
                <thead><tr className={HEAD_ROW}><th scope="col" className={HEAD_CELL}>Group</th><th scope="col" className={HEAD_CELL}>Change</th><th scope="col" className={cn(HEAD_CELL, 'w-[130px]')}>Properties</th><th scope="col" className={cn(HEAD_CELL, 'w-[240px]')}>New memberships</th></tr></thead>
                <tbody>
                  {preview.groupChanges.map(change => (
                    <tr key={change.groupKey} className={ROW}>
                      <td className={cn(CELL, 'font-medium')}>{change.label}</td>
                      <td data-label="Change" className={cn(CELL, 'text-secondary')}>{change.action === 'create' ? 'Create group' : 'Add to existing group'}</td>
                      <td data-label="Properties" className={cn(CELL, 'tabular-nums')}>{change.targetKeys.length}</td>
                      <td data-label="New memberships" className={cn(CELL, 'tabular-nums')}>{change.addedTargetKeys.length}{change.unchangedTargetKeys.length > 0 ? ` · ${change.unchangedTargetKeys.length} already members` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {preview.rows.length > 0 ? (
            <Fold strong className="mt-6" summary={`Review CSV rows (${preview.counts.dataRows})`}>
              <div className="stack-table mt-3 overflow-x-auto">
                <table className={TABLE}>
                  <caption className="sr-only">CSV group membership review</caption>
                  <thead><tr className={HEAD_ROW}><th scope="col" className={cn(HEAD_CELL, 'w-16')}>Row</th><th scope="col" className={HEAD_CELL}>Property</th><th scope="col" className={HEAD_CELL}>Group</th><th scope="col" className={cn(HEAD_CELL, 'w-[36%]')}>Status</th></tr></thead>
                  <tbody>
                    {shownRows.map(row => (
                      <tr key={row.dataRow} className={ROW}>
                        <td className={cn(CELL, 'tabular-nums text-secondary')}>{row.dataRow}</td>
                        <td data-label="Property" className={cn(CELL, 'font-medium')}>{row.property}</td>
                        <td data-label="Group" className={cn(CELL, 'text-secondary')}>{row.group}</td>
                        <td data-label="Status" className={CELL}>
                          <ToneBadge tone={membershipTone(row.status)}>{membershipLabel(row.status)}</ToneBadge>
                          {membershipMessage(row) ? <p className="mt-1 text-copy-14 text-secondary">{membershipMessage(row)}</p> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ListFoot>
                <span>Page {shownRowPage + 1} of {rowPageCount} · {preview.rows.length} rows</span>
                <Button type="button" size="sm" variant="outline" disabled={shownRowPage === 0} onClick={() => setRowPage(page => Math.max(0, page - 1))}>Previous 50 rows</Button>
                <Button type="button" size="sm" variant="outline" disabled={shownRowPage === rowPageCount - 1} onClick={() => setRowPage(page => Math.min(rowPageCount - 1, page + 1))}>Next 50 rows</Button>
              </ListFoot>
            </Fold>
          ) : null}
          {attentionCount > 0 ? (
            <Fold strong className="mt-6" summary={`Fix ${attentionCount} row${attentionCount === 1 ? '' : 's'} before applying`}>
              <p className="max-w-[640px] text-copy-15 text-secondary">Correct these rows, or explicitly continue with only the reviewed matches. Rows needing attention are not added.</p>
              <div className="stack-table mt-3 overflow-x-auto">
                <table className={TABLE}>
                  <caption className="sr-only">CSV rows that need attention</caption>
                  <thead><tr className={HEAD_ROW}><th scope="col" className={cn(HEAD_CELL, 'w-16')}>Row</th><th scope="col" className={HEAD_CELL}>Property</th><th scope="col" className={HEAD_CELL}>Group</th><th scope="col" className={cn(HEAD_CELL, 'w-[36%]')}>Issue</th></tr></thead>
                  <tbody>
                    {shownAttentionRows.map(row => (
                      <tr key={row.dataRow} className={ROW}>
                        <td className={cn(CELL, 'tabular-nums text-secondary')}>{row.dataRow}</td>
                        <td data-label="Property" className={cn(CELL, 'font-medium')}>{row.property}</td>
                        <td data-label="Group" className={cn(CELL, 'text-secondary')}>{row.group}</td>
                        <td data-label="Issue" className={CELL}><ToneBadge tone={membershipTone(row.status)}>{membershipLabel(row.status)}</ToneBadge>{membershipMessage(row) ? <p className="mt-1 text-copy-14 text-secondary">{membershipMessage(row)}</p> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ListFoot>
                <span>Exception page {shownAttentionPage + 1} of {attentionPageCount}</span>
                <Button type="button" size="sm" variant="outline" disabled={shownAttentionPage === 0} onClick={() => setAttentionPage(page => Math.max(0, page - 1))}>Previous 50 exceptions</Button>
                <Button type="button" size="sm" variant="outline" disabled={shownAttentionPage === attentionPageCount - 1} onClick={() => setAttentionPage(page => Math.min(attentionPageCount - 1, page + 1))}>Review next 50 exceptions</Button>
              </ListFoot>
              <Tick
                className="mt-4 max-w-[640px]"
                label={`I reviewed the exceptions and understand that ${attentionCount} row${attentionCount === 1 ? '' : 's'} will be skipped.`}
                checked={skippedRowsAcknowledged}
                disabled={value.isApplying || !reviewedAllAttentionRows}
                onChange={checked => setAcknowledgedPreview(checked ? preview.previewChecksum : null)}
              />
              <Button type="button" className={cn(ACTION, 'mt-4')} disabled={!canApply || !skippedRowsAcknowledged} onClick={() => { void value.onApply(matchedRows.map(row => row.dataRow)) }}>
                {value.isApplying ? 'Applying groups…' : `Apply ${matchedRows.length} matched row${matchedRows.length === 1 ? '' : 's'}`}
              </Button>
            </Fold>
          ) : (
            <Button type="button" className={cn(ACTION, 'mt-6')} disabled={!canApply} onClick={() => { void value.onApply(matchedRows.map(row => row.dataRow)) }}>
              {value.isApplying ? 'Creating groups…' : `Create ${preview.counts.groupsReady} group${preview.counts.groupsReady === 1 ? '' : 's'} with ${matchedRows.length} membership${matchedRows.length === 1 ? '' : 's'}`}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  )
}

export function AdvancedMeasurementQueriesStep({
  access,
  availability,
  properties,
  queries,
  selectedQueryIds,
  isApplying = false,
  isBusy = false,
  canContinue = true,
  onSelectedQueryIdsChange,
  onApplySelectedQueries,
  onClearQueryAssignments,
  onRemoveQuery,
  onCreateQueries,
  onCreateAndPairQuestions,
  isCreatingQueries = false,
  createQueriesError = null,
  onManageProjectQueries,
  groups,
  audience,
  onAudienceChange,
  executionOptions = [],
  executionOptionId = '',
  onExecutionOptionChange,
  markets = [],
  marketAssignments = [],
  onSaveMarket,
  marketId = '',
  onMarketChange,
  marketExecutionOptionId = '',
  onMarketExecutionOptionChange,
  onRouteMarket,
  isRoutingMarket = false,
  isPreviewingMarketRouting = false,
  marketRoutingImpact = null,
  marketRoutingError = null,
  onRetryMarketRouting,
  marketRoutingNotice = null,
  needsEngine = false,
  assignmentImpact = null,
  isPreviewingAssignmentImpact = false,
  assignmentImpactError = null,
  onRetryAssignmentImpact,
  assignmentNotice = null,
  onReplaceAssignments,
  isReplacingAssignments = false,
  onBack,
  onContinue,
}: AdvancedMeasurementQueriesStepProps) {
  const [querySearch, setQuerySearch] = useState('')
  const [showAllQueries, setShowAllQueries] = useState(false)
  const [showUnappliedOnly, setShowUnappliedOnly] = useState(false)
  const [newQueriesText, setNewQueriesText] = useState('')
  const [patternText, setPatternText] = useState('')
  const [editingMarket, setEditingMarket] = useState(false)
  const [replacement, setReplacement] = useState<{ queryId: string; propertyIds: string[] } | null>(null)
  if (isUnavailable(availability)) {
    return <section aria-label="Queries"><UnavailableState message={availability.message} /></section>
  }

  const viewer = isViewer(access)
  const activeAudience = audience
  const updateAudience = onAudienceChange
  const resolvedAudiencePropertyIds = selectedAudiencePropertyIds(activeAudience, properties, groups)
  const selectedPropertyCount = resolvedAudiencePropertyIds.length
  const canApply = selectedPropertyCount > 0
    && selectedQueryIds.length > 0
    && !isApplying
    && !isBusy
    && !isPreviewingAssignmentImpact
    && assignmentImpact !== null
    && assignmentImpactError === null
  const clearAssignments = onClearQueryAssignments ?? onRemoveQuery
  const normalizedQuerySearch = querySearch.trim().toLocaleLowerCase()
  const filteredQueries = normalizedQuerySearch
    ? queries.filter(query => queryLabel(query).toLocaleLowerCase().includes(normalizedQuerySearch))
    : queries
  const unappliedQueries = filteredQueries.filter(query => (query.propertyIds?.length ?? 0) === 0)
  const listedQueries = showUnappliedOnly ? unappliedQueries : filteredQueries
  const visibleQueries = showAllQueries ? listedQueries : listedQueries.slice(0, QUERY_LIST_PAGE_SIZE)

  const selectableVisibleQueries = visibleQueries.filter(query => !isMissingQuery(query))
  const parsedNewQueries = [...new Set(
    newQueriesText.split('\n').map(line => line.trim()).filter(Boolean),
  )]
  // One pattern, one query per selected Property. This is the portfolio
  // shape: nobody types "apartments near Harbor Point" two hundred times, and
  // typing two hundred generic queries measures the portfolio rather than the
  // Properties in it.
  const patternPlaceholders = [...patternText.matchAll(/\{([a-z][\w-]*)\}/gi)].map(match => match[1]!)
  const patternTargets = properties.filter(property => resolvedAudiencePropertyIds.includes(property.id))
  // Each expansion stays tied to the Property it was written for, so it can be
  // assigned to that Property alone. Dropping the pairing here is what forced
  // the caller into a cross product.
  const patternPairs = patternPlaceholders.length === 0 || patternText.trim() === ''
    ? []
    : patternTargets.map(property => ({
      propertyId: property.id,
      text: patternPlaceholders.reduce(
        (text, name) => text.replaceAll(`{${name}}`, property.label),
        patternText.trim(),
      ),
    }))
  const patternExpansions = [...new Set(patternPairs.map(pair => pair.text))]

  function selectAllShownQueries(): void {
    const selected = new Set([...selectedQueryIds, ...selectableVisibleQueries.map(query => query.id)])
    onSelectedQueryIdsChange(queries.filter(query => selected.has(query.id)).map(query => query.id))
  }

  return (
    <section aria-labelledby="advanced-measurement-queries-title" className="space-y-10">
      <div className="space-y-3">
        <StepHeading id="advanced-measurement-queries-title" description="Choose queries, then assign them to Properties.">Queries</StepHeading>
        {viewer ? <ViewerNotice /> : null}
      </div>

      {viewer ? null : (
        <fieldset>
          <legend className="text-heading-18 text-primary">Apply to</legend>
          <Fields className="mt-4">
            <Field label="Properties or group">
              <select
                aria-label="Apply to"
                value={activeAudience.kind === 'none'
                  ? ''
                  : activeAudience.kind === 'all'
                    ? 'all'
                    : activeAudience.kind === 'specific'
                      ? 'specific'
                      : `group:${activeAudience.groupIds[0] ?? ''}`}
                onChange={event => {
                  const value = event.currentTarget.value
                  if (value === 'all') updateAudience({ kind: 'all' })
                  else if (value === 'specific') {
                    updateAudience({ kind: 'specific', propertyIds: [] })
                  }
                  else if (value.startsWith('group:')) updateAudience({ kind: 'groups', groupIds: [value.slice('group:'.length)] })
                }}
              >
                <option value="" disabled>Choose where to apply</option>
                <option value="all">Every Property ({properties.length})</option>
                {groups.length > 0 ? (
                  <optgroup label="Groups">
                    {groups.map(group => {
                      const count = selectedAudiencePropertyIds({ kind: 'groups', groupIds: [group.id] }, properties, groups).length
                      return <option key={group.id} value={`group:${group.id}`} disabled={count === 0}>{audienceOptionLabel(group, properties)}</option>
                    })}
                  </optgroup>
                ) : null}
                <option value="specific">Specific Properties…</option>
              </select>
            </Field>
            {executionOptions.length > 0 && onExecutionOptionChange ? (
              <Field label="Answer engine">
                <select
                  aria-label="Answer engine for these assignments"
                  value={executionOptionId}
                  onChange={event => onExecutionOptionChange(event.currentTarget.value)}
                >
                  <option value="">Keep existing or use portfolio defaults</option>
                  {executionOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                </select>
              </Field>
            ) : null}
          </Fields>
          {executionOptions.length > 0 ? <p className="mt-2 max-w-[640px] text-copy-14 text-secondary">The selected engine applies to these Property assignments.</p> : null}

          {activeAudience.kind === 'groups' ? (
            <div className="mt-5 max-w-[664px] space-y-5">
              <div className="flex flex-wrap items-center gap-2">
                {activeAudience.groupIds.map(groupId => {
                  const group = groups.find(candidate => candidate.id === groupId)
                  if (!group) return null
                  return (
                    <span key={group.id} className="inline-flex h-9 items-center rounded-lg bg-(--picked) pl-3 text-copy-15 text-primary pointer-coarse:h-11">
                      {audienceOptionLabel(group, properties)}
                      <button
                        type="button"
                        aria-label={`Remove ${group.name}`}
                        className="grid size-9 place-items-center rounded-lg text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--you) pointer-coarse:size-11"
                        onClick={() => {
                          const groupIds = activeAudience.groupIds.filter(id => id !== group.id)
                          updateAudience(groupIds.length > 0 ? { kind: 'groups', groupIds } : { kind: 'none' })
                        }}
                      >
                        <X className="size-4" aria-hidden="true" />
                      </button>
                    </span>
                  )
                })}
              </div>
              {groups.some(group => !activeAudience.groupIds.includes(group.id) && selectedAudiencePropertyIds({ kind: 'groups', groupIds: [group.id] }, properties, groups).length > 0) ? (
                <Field label="Add another group">
                  <select
                    aria-label="Add another group"
                    value=""
                    onChange={event => {
                      if (!event.currentTarget.value) return
                      updateAudience({ kind: 'groups', groupIds: [...activeAudience.groupIds, event.currentTarget.value] })
                    }}
                  >
                    <option value="">Choose a group</option>
                    {groups.filter(group => !activeAudience.groupIds.includes(group.id)).map(group => {
                      const count = selectedAudiencePropertyIds({ kind: 'groups', groupIds: [group.id] }, properties, groups).length
                      return <option key={group.id} value={group.id} disabled={count === 0}>{audienceOptionLabel(group, properties)}</option>
                    })}
                  </select>
                </Field>
              ) : null}
              {selectedPropertyCount === 0 ? <p role="alert" className="text-copy-15 text-caution">This group has no included Properties. Add Properties to the group, then try again.</p> : null}
            </div>
          ) : null}

          {activeAudience.kind === 'specific' ? (
            <div className="mt-6 max-w-[920px]">
              <PropertyChecklist
                legend="Specific Properties"
                properties={properties}
                selectedPropertyIds={activeAudience.propertyIds}
                showBulkActions={false}
                onSelectedPropertyIdsChange={propertyIds => {
                  updateAudience({ kind: 'specific', propertyIds })
                }}
              />
            </div>
          ) : null}
          {activeAudience.kind === 'groups' ? <p className="mt-3 max-w-[640px] text-copy-14 text-secondary">Assignments use the group’s current Properties. Later membership changes do not change existing assignments.</p> : null}
        </fieldset>
      )}

      {!viewer && (onSaveMarket || markets.length > 0 || onCreateQueries) ? <FoldRows>
      {onSaveMarket || markets.length > 0 ? <FoldRow summary={markets.length > 0 ? `Markets (${markets.length})` : 'Markets (optional)'}>
        {onSaveMarket ? <MarketEditor markets={markets} assignments={marketAssignments} groups={groups} onSave={onSaveMarket} disabled={isBusy} onEditingChange={setEditingMarket} /> : null}
      {markets.length === 0 || executionOptions.length === 0 || !onMarketChange || !onMarketExecutionOptionChange || !onRouteMarket ? null : (
        <fieldset className={onSaveMarket ? 'mt-10' : undefined}>
          <legend className="text-heading-18 text-primary">Market routing</legend>
          <p className="mt-1 max-w-[640px] text-copy-15 text-secondary">Choose the answer engine for one saved market. Its existing answer-engine locations stay unchanged.</p>
          <Fields className="mt-4">
            <Field label="Market">
              <select
                aria-label="Market to route"
                value={marketId}
                onChange={event => onMarketChange(event.currentTarget.value)}
              >
                <option value="">Choose a market</option>
                {markets.map(market => <option key={market.id} value={market.id}>{market.label} · {market.measurementCount} saved measurement{market.measurementCount === 1 ? '' : 's'}</option>)}
              </select>
            </Field>
            <Field label="Answer engine">
              <select
                aria-label="Answer engine for this market"
                value={marketExecutionOptionId}
                onChange={event => onMarketExecutionOptionChange(event.currentTarget.value)}
              >
                <option value="">Choose an answer engine</option>
                {executionOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
              </select>
            </Field>
          </Fields>
          <div className="mt-5 flex flex-wrap items-center gap-3">
            <Button type="button" className={ACTION} disabled={!marketId || !marketExecutionOptionId || isBusy || isRoutingMarket || isPreviewingMarketRouting || marketRoutingImpact === null || marketRoutingImpact.changedMeasurements === 0 || marketRoutingError !== null} onClick={() => { void onRouteMarket() }}>
              {isRoutingMarket ? 'Saving market routing…' : 'Save market routing'}
            </Button>
            {marketRoutingNotice ? <p role="status" className="text-copy-14 text-secondary">{marketRoutingNotice}</p> : null}
          </div>
          <div className="mt-2 min-h-5">
            {isPreviewingMarketRouting ? <p role="status" className="text-copy-14 text-secondary">Calculating market impact…</p> : null}
            {marketRoutingImpact ? (
              <p className="text-copy-14 text-secondary">
                {marketRoutingImpact.changedMeasurements} of {marketRoutingImpact.matchedMeasurements} saved measurement{marketRoutingImpact.matchedMeasurements === 1 ? '' : 's'} will change
                {' · '}{marketRoutingImpact.addedProviderCalls} new provider request{marketRoutingImpact.addedProviderCalls === 1 ? '' : 's'}
                {' · '}{marketRoutingImpact.fullRunProviderCalls} per full run
              </p>
            ) : marketRoutingError ? (
              <div className="flex flex-wrap items-center gap-3">
                <p role="alert" className="text-copy-14 text-negative">{marketRoutingError}</p>
                {onRetryMarketRouting ? <Button type="button" size="sm" variant="outline" onClick={onRetryMarketRouting}>Retry impact</Button> : null}
              </div>
            ) : null}
          </div>
        </fieldset>
      )}
      </FoldRow> : null}

      {!onCreateQueries ? null : (
        <FoldRow open={queries.length === 0} summary="Add queries">
          <div className="max-w-[664px]">
            <Field
              size="wide"
              label={queries.length === 0 ? 'Add the queries you want to track' : 'Add more queries'}
              help="One per line. Add them to the project, then apply them to Properties."
            >
              <textarea
                aria-label="New queries, one per line"
                rows={4}
                value={newQueriesText}
                onChange={event => setNewQueriesText(event.currentTarget.value)}
                placeholder={'best tools for team collaboration\nhow to compare project management software'}
              />
            </Field>
            {createQueriesError ? (
              <p role="alert" className="mt-3 text-copy-15 text-negative">{createQueriesError}</p>
            ) : null}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                className={ACTION}
                disabled={parsedNewQueries.length === 0 || isCreatingQueries || isBusy}
                onClick={() => {
                  void Promise.resolve(onCreateQueries(parsedNewQueries))
                    .then(() => setNewQueriesText(''), () => {})
                }}
              >
                {isCreatingQueries
                  ? 'Adding…'
                  : `Add ${parsedNewQueries.length || ''} ${parsedNewQueries.length === 1 ? 'query' : 'queries'}`.replace('  ', ' ')}
              </Button>
              {onManageProjectQueries ? (
                <Button type="button" variant="ghost" className={ACTION} disabled={isBusy} onClick={onManageProjectQueries}>
                  Manage project queries
                </Button>
              ) : null}
            </div>

            <Fold strong className="mt-8" summary="Write one query for every Property">
              <Field
                size="wide"
                label="Query pattern"
                help={<>Put <code className="rounded bg-(--picked) px-1">{'{property}'}</code> where the Property name belongs. You get one query per selected Property.</>}
              >
                <input
                  aria-label="Query pattern"
                  value={patternText}
                  onChange={event => setPatternText(event.target.value)}
                  placeholder="How does {property} compare with alternatives?"
                />
              </Field>
              {patternText.trim() === '' ? null : patternPlaceholders.length === 0 ? (
                <p className="mt-3 text-copy-15 text-caution">
                  Add {'{property}'} to the pattern, or use the box above for a single query.
                </p>
              ) : patternTargets.length === 0 ? (
                <p className="mt-3 text-copy-15 text-caution">Select at least one Property to write queries for.</p>
              ) : (
                <div className="mt-4">
                  <p className="text-copy-14 text-secondary">
                    {patternExpansions.length} {patternExpansions.length === 1 ? 'query' : 'queries'}, one per selected Property:
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {patternExpansions.slice(0, 3).map(text => (
                      <li key={text} className="text-copy-15 text-primary">{text}</li>
                    ))}
                  </ul>
                  {patternExpansions.length > 3 ? (
                    <p className="mt-1 text-copy-14 text-secondary">
                      and {patternExpansions.length - 3} more
                    </p>
                  ) : null}
                </div>
              )}
              <Button
                type="button"
                variant="outline"
                className={cn(ACTION, 'mt-4')}
                disabled={patternPairs.length === 0 || isCreatingQueries || isBusy || !onCreateAndPairQuestions}
                onClick={() => {
                  if (!onCreateAndPairQuestions) return
                  void Promise.resolve(onCreateAndPairQuestions(patternPairs))
                    .then(() => setPatternText(''), () => {})
                }}
              >
                {isCreatingQueries
                  ? 'Adding…'
                  : `Add ${patternPairs.length || ''} ${patternPairs.length === 1 ? 'query' : 'queries'}`.replace('  ', ' ')}
              </Button>
              {patternPairs.length > 0 ? (
                <p className="mt-2 text-copy-14 text-secondary">
                  Each query is measured on the one Property it names, so this adds{' '}
                  {patternPairs.length} assignment{patternPairs.length === 1 ? '' : 's'}.
                </p>
              ) : null}
            </Fold>
          </div>
        </FoldRow>
      )}
      </FoldRows> : null}

      {queries.length === 0 ? (
        viewer || !assignmentNotice ? null : <p role="status" className="text-copy-15 text-secondary">{assignmentNotice}</p>
      ) : (
      <div>
        <div className="flex flex-wrap items-center gap-3">
          <DataTableSearch
            className="max-w-sm flex-auto"
            label="Search queries"
            placeholder="Search queries"
            value={querySearch}
            onChange={value => {
              setQuerySearch(value)
              setShowAllQueries(false)
            }}
          />
          {viewer ? null : (
            <>
              <Button type="button" variant="outline" className={ACTION} disabled={selectableVisibleQueries.length === 0} onClick={selectAllShownQueries}>
                Select all shown queries
              </Button>
              <Button type="button" variant="ghost" className={ACTION} disabled={selectedQueryIds.length === 0} onClick={() => onSelectedQueryIdsChange([])}>
                Clear query selection
              </Button>
            </>
          )}
        </div>

        {viewer ? null : (
          <div className="mt-5 flex flex-wrap items-start gap-x-5 gap-y-3">
            <Button
              type="button"
              className={ACTION}
              disabled={!canApply}
              onClick={() => {
                void onApplySelectedQueries({
                  queryIds: selectedQueryIds,
                  propertyIds: resolvedAudiencePropertyIds,
                  ...(activeAudience.kind === 'groups' ? { groupIds: activeAudience.groupIds } : {}),
                })
              }}
            >
              {isApplying
                ? 'Assigning queries…'
                : `Assign ${selectedQueryIds.length || ''} ${selectedQueryIds.length === 1 ? 'query' : 'queries'}${activeAudience.kind === 'none' ? '' : ` to ${audienceLabel(activeAudience, groups, selectedPropertyCount)}`}`.replace('  ', ' ')}
            </Button>
            {/*
              Five states share this slot and each is a different height, and the
              impact sentence itself rewraps as the counts change. Without a
              reserved two lines, ticking a box moved the query table under
              the cursor.
            */}
            <div className="min-h-[2.75rem] min-w-0 flex-1 basis-72">
            {isPreviewingAssignmentImpact ? <p role="status" className="text-copy-14 text-secondary">Calculating assignment impact…</p> : null}
            {needsEngine ? (
              <p className="text-copy-14 text-secondary">Connect an engine to preview assignments.</p>
            ) : assignmentImpact ? (
              <>
              <p className="text-copy-14 text-secondary">
                {selectedQueryIds.length} {selectedQueryIds.length === 1 ? 'query' : 'queries'} → {assignmentImpact.assignmentCount} Property assignment{assignmentImpact.assignmentCount === 1 ? '' : 's'}
                {' · '}{assignmentImpact.addedAssignments} new, {assignmentImpact.alreadyPresentAssignments} already assigned
                {' · '}{assignmentImpact.fullRunProviderCalls} provider request{assignmentImpact.fullRunProviderCalls === 1 ? '' : 's'} per full run
                {' · '}{assignmentImpact.addedProviderCalls} new
                {activeAudience.kind === 'groups' ? ` · ${assignmentImpact.resolvedPropertyCount} unique ${assignmentImpact.resolvedPropertyCount === 1 ? 'Property' : 'Properties'}${assignmentImpact.overlapCount > 0 ? `, ${assignmentImpact.overlapCount} in overlapping groups` : ''}` : ''}
                . Existing assignments stay in place.
              </p>
              {assignmentImpact.resolvedPropertyIds?.length ? (
                <Fold className="mt-1" summary="Affected Properties">
                  <ul className="max-h-52 space-y-1 overflow-y-auto">
                    {properties.filter(property => assignmentImpact.resolvedPropertyIds?.includes(property.id)).map(property => <li key={property.id}>{property.label}</li>)}
                  </ul>
                </Fold>
              ) : null}
              </>
            ) : assignmentImpactError ? (
              <div className="flex flex-wrap items-center gap-3">
                <p role="alert" className="text-copy-14 text-negative">{assignmentImpactError}</p>
                {onRetryAssignmentImpact ? <Button type="button" size="sm" variant="outline" onClick={onRetryAssignmentImpact}>Retry impact</Button> : null}
                {onBack ? <Button type="button" size="sm" variant="outline" onClick={onBack}>Back to Groups</Button> : null}
              </div>
            ) : activeAudience.kind === 'none' ? (
              <p className="text-copy-14 text-secondary">Choose where to apply first.</p>
            ) : (
              <p className="text-copy-14 text-secondary">{selectedQueryIds.length} {selectedQueryIds.length === 1 ? 'query' : 'queries'} × {selectedPropertyCount} Properties = {selectedQueryIds.length * selectedPropertyCount} assignments</p>
            )}
            </div>
            {assignmentNotice ? <p role="status" className="basis-full text-copy-15 text-secondary">{assignmentNotice}</p> : null}
          </div>
        )}

        <div className="mt-5 flex min-h-8 flex-wrap items-center gap-3">
          <p className="text-copy-14 text-secondary">
            Showing {visibleQueries.length} of {listedQueries.length} queries,{' '}
            {filteredQueries.length - unappliedQueries.length} of {filteredQueries.length} applied
          </p>
          {viewer || unappliedQueries.length === 0 ? null : (
            <Button type="button" size="sm" variant="outline" onClick={() => { setShowUnappliedOnly(current => !current); setShowAllQueries(false) }}>
              {showUnappliedOnly ? 'Show all queries' : `Show the ${unappliedQueries.length} not applied`}
            </Button>
          )}
        </div>

        {visibleQueries.length > 0 ? (
          <div className="stack-table mt-2 overflow-x-auto">
            <table className={TABLE}>
              <thead>
                <tr className={HEAD_ROW}>
                  {viewer ? null : <th scope="col" className="h-11 w-11"><span className="sr-only">Select query</span></th>}
                  <th scope="col" className={HEAD_CELL}>Query</th>
                  <th scope="col" className={cn(HEAD_CELL, 'w-[26%]')}>Properties</th>
                  {viewer ? null : <th scope="col" className="h-11 w-[340px]"><span className="sr-only">Clear query assignments</span></th>}
                </tr>
              </thead>
              <tbody>
            {visibleQueries.map(query => {
              const missing = isMissingQuery(query)
              const label = queryLabel(query)
              const selected = selectedQueryIds.includes(query.id)
              const hasAssignments = (query.propertyIds?.length ?? 0) > 0
              return (
                <tr key={query.id} className={ROW}>
                  {viewer ? null : missing ? <td aria-hidden="true" /> : (
                    // Stacked on a phone, the box stands beside the query instead of on a line of its own.
                    <td className="@max-[760px]:absolute @max-[760px]:top-1 @max-[760px]:left-0">
                      <label className="-ml-3 flex size-11 cursor-pointer items-center justify-center">
                        <TickBox
                          aria-label={`Select query ${label}`}
                          checked={selected}
                          onChange={checked => onSelectedQueryIdsChange(changeSelection(selectedQueryIds, query.id, checked))}
                        />
                      </label>
                    </td>
                  )}
                  <td className={cn(CELL, 'font-medium @max-[760px]:col-span-full!', !viewer && '@max-[760px]:pl-9!')}>{label}</td>
                  <td data-label="Properties" className={cn(CELL, 'text-secondary')}>{propertyNames(query.propertyIds ?? [], properties)}</td>
                  {viewer ? null : (
                    <td data-label="Assignments" className="py-2 text-right @max-[760px]:col-span-full!">
                      {hasAssignments ? (
                        <div className="flex flex-wrap justify-end gap-2 @max-[760px]:justify-start">
                          {onReplaceAssignments ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isBusy || isReplacingAssignments}
                              onClick={() => setReplacement({ queryId: query.id, propertyIds: [...(query.propertyIds ?? [])] })}
                              aria-label={`Replace query assignments for ${label}`}
                            >
                              Replace assignments
                            </Button>
                          ) : null}
                          <Button type="button" size="sm" variant="ghost" disabled={isBusy} onClick={() => { void clearAssignments(query.id) }} aria-label={`Clear query assignments for ${label}`}>Clear assignments</Button>
                        </div>
                      ) : null}
                    </td>
                  )}
                </tr>
              )
            })}
              </tbody>
            </table>
          </div>
        ) : <p className="mt-2 border-t border-(--line-control) py-10 text-copy-15 text-secondary">No queries match this search.</p>}

        {visibleQueries.length < listedQueries.length ? (
          <Button type="button" variant="outline" className={cn(ACTION, 'mt-4')} onClick={() => setShowAllQueries(true)}>Show all queries</Button>
        ) : null}
      </div>
      )}

      {viewer || !replacement ? null : (() => {
        const query = queries.find(candidate => candidate.id === replacement.queryId)
        const label = query ? queryLabel(query) : 'this query'
        const selected = replacement.propertyIds.filter(propertyId => properties.some(property => property.id === propertyId))
        return (
          <section aria-labelledby="advanced-measurement-replace-assignments-title" className="max-w-[920px]">
            <h3 id="advanced-measurement-replace-assignments-title" className="text-heading-18 text-primary">Replace assigned Properties</h3>
            <p className="mt-1 max-w-[640px] text-copy-15 text-secondary">This replaces every Property assigned to “{label}”.</p>
            <div className="mt-5">
              <PropertyChecklist
                legend="Properties for this query"
                properties={properties}
                selectedPropertyIds={selected}
                onSelectedPropertyIdsChange={propertyIds => setReplacement(current => current ? { ...current, propertyIds: [...propertyIds] } : current)}
              />
            </div>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                className={ACTION}
                disabled={selected.length === 0 || isReplacingAssignments || isBusy || !onReplaceAssignments}
                onClick={() => {
                  if (!onReplaceAssignments) return
                  void Promise.resolve(onReplaceAssignments({ queryId: replacement.queryId, propertyIds: selected }))
                }}
              >
                {isReplacingAssignments ? 'Replacing assignments…' : `Replace with ${selected.length} ${selected.length === 1 ? 'Property' : 'Properties'}`}
              </Button>
              <Button type="button" variant="outline" className={ACTION} disabled={isReplacingAssignments || isBusy} onClick={() => setReplacement(null)}>Keep current assignments</Button>
            </div>
          </section>
        )
      })()}

      {viewer ? null : (
        <>
          {canContinue ? null : <p role="status" className="text-copy-15 text-caution">Apply at least one query to a Property before continuing.</p>}
          {editingMarket ? <p role="status" className="text-copy-15 text-secondary">Save or cancel the market before continuing.</p> : null}
          <StepActions>
            {onBack ? <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={onBack}>Back</Button> : null}
            <Button type="button" variant={canApply ? 'outline' : 'default'} className={ACTION} disabled={!canContinue || isBusy || editingMarket} onClick={onContinue}>Continue</Button>
          </StepActions>
        </>
      )}
    </section>
  )
}

function MarketEditor({ markets, assignments, groups, onSave, disabled, onEditingChange }: {
  markets: readonly AdvancedMeasurementMarketRoutingOption[]
  assignments: readonly AdvancedMeasurementMarketAssignment[]
  groups: readonly AdvancedMeasurementGroup[]
  onSave: (input: AdvancedMeasurementMarketInput) => Promise<boolean>
  disabled: boolean
  onEditingChange: (editing: boolean) => void
}) {
  const [editing, setEditing] = useState<AdvancedMeasurementMarketInput | null>(null)
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const nameRef = useRef<HTMLInputElement>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const wasEditing = useRef(false)
  const currentMarket = markets.find(market => market.id === editing?.id)
  const group = groups.find(candidate => candidate.id === currentMarket?.groupId)
  const eligible = assignments.filter(assignment => !currentMarket?.groupId || assignment.groupIds.includes(currentMarket.groupId))
  const filtered = eligible.filter(assignment => `${assignment.property} ${assignment.query} ${assignment.context} ${assignment.queryClass}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const selected = editing?.assignmentIds ?? []
  useEffect(() => { onEditingChange(editing !== null) }, [editing, onEditingChange])
  useEffect(() => {
    if (editing !== null && !wasEditing.current) nameRef.current?.focus()
    if (editing === null && wasEditing.current) addRef.current?.focus()
    wasEditing.current = editing !== null
  }, [editing])

  async function save() {
    if (!editing) return
    setSaving(true)
    try {
      if (await onSave(editing)) setEditing(null)
    } finally {
      setSaving(false)
    }
  }

  return <div className="space-y-5">
    <p className="max-w-[640px] text-copy-15 text-secondary">A market reports on the specific Property, query, engine, and location assignments you select.</p>
    {markets.length > 0 ? <ul className="border-t border-(--line-control)">
      {markets.map(market => <li key={market.id} className="flex min-h-14 items-center justify-between gap-3 border-b border-(--line-row) py-2">
        <span className="text-copy-15 text-primary">{market.label} <span className="text-secondary">· {market.measurementCount} assignments</span></span>
        {market.assignmentIds ? <Button type="button" size="sm" variant="outline" disabled={disabled || editing !== null} aria-label={`Edit ${market.label} market`} onClick={() => { setEditing({ id: market.id, name: market.label, assignmentIds: market.assignmentIds! }); setSearch('') }}>Edit</Button> : null}
      </li>)}
    </ul> : null}
    {assignments.length === 0 ? <p className="max-w-[640px] text-copy-15 text-secondary">Publish your initial setup, then return here to choose its saved assignments for a market.</p> : editing ? <form className="space-y-5" onSubmit={event => { event.preventDefault(); void save() }}>
      <Field size="wide" label="Market name">
        <input ref={nameRef} required value={editing.name} disabled={disabled || saving} onChange={event => setEditing({ ...editing, name: event.target.value })} />
      </Field>
      {group ? <p className="text-copy-14 text-secondary">Linked group: {group.name}</p> : null}
      <Field size="wide" label="Find assignments">
        <input type="search" value={search} onChange={event => setSearch(event.target.value)} />
      </Field>
      <fieldset disabled={disabled || saving}>
        <legend className="text-copy-14 text-secondary">{selected.length} assignments selected</legend>
        <div className="mt-2 max-h-80 overflow-y-auto border-t border-(--line-control)">
          {filtered.map(assignment => <label key={assignment.id} className="flex min-h-12 cursor-pointer items-start gap-3 border-b border-(--line-row) py-3 pl-0.5 text-copy-15 text-primary">
            <span className="grid h-6 shrink-0 place-items-center"><TickBox checked={selected.includes(assignment.id)} onChange={checked => setEditing({ ...editing, assignmentIds: changeSelection(selected, assignment.id, checked) })} /></span>
            <span><span className="block font-medium">{assignment.property} · {assignment.query}</span><span className="text-copy-14 text-secondary">{assignment.context} · {assignment.queryClass}</span></span>
          </label>)}
          {filtered.length === 0 ? <p className="py-4 text-copy-15 text-secondary">No matching assignments.</p> : null}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className={ACTION} disabled={disabled || saving || !editing.name.trim() || selected.length === 0}>{saving ? 'Saving market…' : 'Save market'}</Button>
        <Button type="button" variant="outline" className={ACTION} disabled={saving} onClick={() => setEditing(null)}>Cancel</Button>
      </div>
    </form> : <Button ref={addRef} type="button" variant="outline" className={ACTION} disabled={disabled} onClick={() => { setEditing({ name: '', assignmentIds: [] }); setSearch('') }}>Add market</Button>}
  </div>
}

export function AdvancedMeasurementGroupsStep({
  access,
  availability,
  properties,
  groups,
  groupDraft,
  isSaving = false,
  onGroupDraftChange,
  onSaveGroup,
  onEditGroup,
  onRemoveGroup,
  onClearGroupDraft,
  membershipImport,
  onBack,
  onContinue,
}: AdvancedMeasurementGroupsStepProps) {
  if (isUnavailable(availability)) {
    return <section aria-label="Groups"><UnavailableState message={availability.message} /></section>
  }

  const viewer = isViewer(access)
  const canSave = groupDraft.name.trim().length > 0 && groupDraft.propertyIds.length > 0 && !isSaving
  const selectedPropertyCount = properties.filter(property => groupDraft.propertyIds.includes(property.id)).length
  const hasUnsavedGroupDraft = groupDraft.name.trim().length > 0 || groupDraft.propertyIds.length > 0 || groupDraft.competitorDomains.trim().length > 0
  const showSavedGroupActions = !viewer && (onEditGroup !== undefined || onRemoveGroup !== undefined)

  function clearGroupForm(): void {
    if (onClearGroupDraft) {
      onClearGroupDraft()
      return
    }
    onGroupDraftChange({ name: '', propertyIds: [], competitorDomains: '' })
  }

  return (
    <section aria-labelledby="advanced-measurement-groups-title" className="space-y-10">
      <div className="space-y-3">
        <StepHeading id="advanced-measurement-groups-title" description="Use groups to organize Properties, apply queries in bulk, and compare competitors.">Groups</StepHeading>
        {viewer ? <ViewerNotice /> : null}
      </div>

      {viewer ? null : (
        <div className="max-w-[920px] space-y-6">
          <Field size="wide" label="Group name">
            <input
              aria-label="Group name"
              value={groupDraft.name}
              onChange={event => onGroupDraftChange({ ...groupDraft, name: event.currentTarget.value })}
              placeholder="e.g. Core products"
            />
          </Field>
          <Fold strong open={properties.length <= 10} summary={`${selectedPropertyCount} of ${properties.length} Properties selected`}>
            <PropertyChecklist
              legend="Properties in this group"
              properties={properties}
              selectedPropertyIds={groupDraft.propertyIds}
              onSelectedPropertyIdsChange={propertyIds => onGroupDraftChange({ ...groupDraft, propertyIds })}
            />
          </Fold>
          <Field size="wide" label="Competitor domains (optional)">
            <input
              aria-label="Competitor domains"
              value={groupDraft.competitorDomains}
              onChange={event => onGroupDraftChange({ ...groupDraft, competitorDomains: event.currentTarget.value })}
              placeholder="one.example, two.example"
            />
          </Field>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant={canSave ? 'default' : 'outline'} className={ACTION} disabled={!canSave} onClick={() => { void onSaveGroup(groupDraft) }}>
              {isSaving ? 'Saving group…' : 'Save group'}
            </Button>
            <Button type="button" variant="ghost" className={ACTION} disabled={!hasUnsavedGroupDraft} onClick={clearGroupForm}>Clear form</Button>
          </div>
          {hasUnsavedGroupDraft ? <p role="status" className="text-copy-15 text-caution">Save this group or clear the form before continuing.</p> : null}
        </div>
      )}

      {groups.length > 0 ? <div className="stack-table overflow-x-auto">
        <table className={TABLE}>
          <thead><tr className={HEAD_ROW}>
            <th scope="col" className={HEAD_CELL}>Group</th>
            <th scope="col" className={HEAD_CELL}>Properties</th>
            <th scope="col" className={HEAD_CELL}>Competitors</th>
            {showSavedGroupActions ? <th scope="col" className="h-11 w-[170px]"><span className="sr-only">Actions</span></th> : null}
          </tr></thead>
          <tbody>
            {groups.map(group => (
              <tr key={group.id} className={ROW}>
                {/* Stacked, the name stays clear of its row's two buttons. */}
                <td className={cn(CELL, 'font-medium', showSavedGroupActions && '@max-[760px]:pr-[152px]!')}>{group.name}</td>
                <td data-label="Properties" className={cn(CELL, 'text-secondary')}>{propertyNames(group.propertyIds, properties)}</td>
                <td data-label="Competitors" className={cn(CELL, 'text-secondary')}>{group.competitors.length > 0 ? group.competitors.join(', ') : 'None'}</td>
                {showSavedGroupActions ? (
                  <td className="py-2">
                    <div className="flex justify-end gap-2">
                      {onEditGroup ? <Button type="button" size="sm" variant="outline" aria-label={`Edit ${group.name}`} onClick={() => onEditGroup(group)}>Edit</Button> : null}
                      {onRemoveGroup ? <Button type="button" size="sm" variant="ghost" aria-label={`Remove ${group.name}`} onClick={() => { void onRemoveGroup(group.id) }}>Remove</Button> : null}
                    </div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div> : null}

      {viewer || !membershipImport ? null : <FoldRows>
        <FoldRow summary="Import groups from CSV">
          <GroupMembershipImportPanel value={membershipImport} />
        </FoldRow>
      </FoldRows>}

      {viewer ? null : (
        <StepActions>
          {onBack ? <Button type="button" variant="outline" className={ACTION} onClick={onBack}>Back</Button> : null}
          <Button type="button" className={ACTION} disabled={hasUnsavedGroupDraft} onClick={onContinue}>{groups.length === 0 && !hasUnsavedGroupDraft ? 'Continue without groups' : 'Continue'}</Button>
        </StepActions>
      )}
    </section>
  )
}

export function AdvancedMeasurementReviewStep({
  access,
  availability,
  counts,
  flaggedExceptions,
  properties,
  onSaveProperty,
  sitemapReview,
  onBack,
  onReviewChanges,
  isReviewing = false,
  canReviewChanges = true,
  reviewedChanges,
  reviewChangesError,
  canPublish,
  sweepActive = false,
  isPublishing = false,
  onPublish,
}: AdvancedMeasurementReviewStepProps) {
  const [sitemapItemLimit, setSitemapItemLimit] = useState(INITIAL_REVIEW_ITEM_LIMIT)
  const [coverageItemLimit, setCoverageItemLimit] = useState(INITIAL_REVIEW_ITEM_LIMIT)
  const [flaggedExceptionLimit, setFlaggedExceptionLimit] = useState(INITIAL_REVIEW_ITEM_LIMIT)
  const [editingProperty, setEditingProperty] = useState(false)
  if (isUnavailable(availability)) {
    return <section aria-label="Review and publish"><UnavailableState message={availability.message} /></section>
  }

  const viewer = isViewer(access)
  const sitemapItems = sitemapReview?.items ?? []
  const coverageItems = sitemapReview?.coverageItems ?? []
  const shownSitemapItems = sitemapItems.slice(0, sitemapItemLimit)
  const shownCoverageItems = coverageItems.slice(0, coverageItemLimit)
  const shownFlaggedExceptions = flaggedExceptions.slice(0, flaggedExceptionLimit)
  const requiresChangeReview = onReviewChanges !== undefined
  const hasReviewedChanges = reviewedChanges !== null && reviewedChanges !== undefined

  return (
    <section aria-labelledby="advanced-measurement-review-title" className="space-y-10">
      <div className="space-y-3">
        <StepHeading id="advanced-measurement-review-title">Review &amp; publish</StepHeading>
        {viewer ? <ViewerNotice /> : null}
      </div>

      <dl className="flex flex-wrap items-start gap-x-10 gap-y-6 border-b border-(--line-row) pb-7">
        <ReviewCount label="Properties" value={counts.properties} />
        <ReviewCount label="Queries" value={counts.queries} />
        <ReviewCount label="Groups" value={counts.groups} />
        <ReviewCount
          label="Assignments"
          value={counts.assignments}
          help={counts.assignments !== undefined && counts.assignments > counts.queries
            ? `An assignment pairs one query with one Property. Applying a query to a group creates one assignment per Property. ${counts.queries} ${counts.queries === 1 ? 'query produces' : 'queries produce'} ${counts.assignments} assignments here.`
            : undefined}
        />
        <ReviewCount
          label="Provider requests per run"
          value={counts.providerCalls}
          note={counts.providerCalls === undefined ? 'Review changes to see how many provider requests one run will make.' : undefined}
        />
      </dl>

      {properties && properties.length > 0 ? <PropertyIdentityReview properties={properties} onSave={viewer ? undefined : onSaveProperty} onEditingChange={setEditingProperty} /> : null}

      {sitemapReview ? (
        <section aria-labelledby="advanced-measurement-sitemap-review-title">
          <div className="max-w-[920px] space-y-5">
            <div>
              <h3 id="advanced-measurement-sitemap-review-title" className="text-heading-18 text-primary">Sitemap changes need review</h3>
              {sitemapReview.exceptionCount > 0 ? <p className="mt-1 text-copy-15 text-secondary">{sitemapReview.exceptionCount} sitemap {sitemapReview.exceptionCount === 1 ? 'entry needs' : 'entries need'} review.</p> : null}
              {sitemapReview.coverageReviewCount > 0 ? <p className="mt-1 text-copy-15 text-secondary">{sitemapReview.coverageReviewCount} {sitemapReview.coverageReviewCount === 1 ? 'Property has' : 'Properties have'} URL coverage changes.</p> : null}
            </div>
            {sitemapReview.exceptionCount > 0 ? (
              <Fold strong summary={`URLs not added to Properties (${sitemapReview.exceptionCount})`}>
                {sitemapItems.length > 0 ? (
                  <ul className="space-y-3 text-copy-15">
                    {shownSitemapItems.map(item => (
                      <li key={`${item.url}-${item.reason}`}>
                        <p className="font-medium text-primary wrap-anywhere">{item.url}</p>
                        <p className="text-secondary">{item.reason}</p>
                      </li>
                    ))}
                  </ul>
                ) : <p className="mt-2 text-copy-14 text-secondary">Review the affected sitemap URLs before confirming.</p>}
                <ListFoot>
                  <span>Showing {shownSitemapItems.length} of {sitemapItems.length}</span>
                  {shownSitemapItems.length < sitemapItems.length ? (
                    <Button type="button" variant="outline" size="sm" onClick={() => setSitemapItemLimit(limit => limit + REVIEW_ITEM_PAGE_SIZE)}>Show next 50 URLs</Button>
                  ) : null}
                </ListFoot>
              </Fold>
            ) : null}
            {viewer ? <p className="text-copy-14 text-secondary">An editor must finish this review before publishing.</p> : (
              <>
                {sitemapReview.coverageReviewCount > 0 ? (
                  <fieldset className="space-y-3">
                    <legend className="text-copy-15-strong text-primary">For changed Property URLs</legend>
                    <p className="text-copy-14 text-secondary">This choice applies to all {sitemapReview.coverageReviewCount} changed {sitemapReview.coverageReviewCount === 1 ? 'Property' : 'Properties'}.</p>
                    <Fold strong summary={`Review Property URL changes (${sitemapReview.coverageReviewCount})`}>
                      {shownCoverageItems.length > 0 ? (
                        <div className="space-y-5">
                          {shownCoverageItems.map(item => (
                            <section key={item.property} aria-label={`${item.property} URL changes`}>
                              <h4 className="text-copy-15-strong text-primary">{item.property}</h4>
                              <div className="mt-2 grid gap-x-6 gap-y-3 text-copy-14 md:grid-cols-2">
                                <div><p className="font-medium text-primary">Saved URLs</p><ul className="mt-1 space-y-1">{item.savedUrls.map(url => <li key={url} className="break-all text-secondary">{url}</li>)}</ul></div>
                                <div><p className="font-medium text-primary">Current sitemap URLs</p>{item.currentSitemapUrls.length > 0 ? <ul className="mt-1 space-y-1">{item.currentSitemapUrls.map(url => <li key={url} className="break-all text-secondary">{url}</li>)}</ul> : <p className="mt-1 text-secondary">No matching URL was found.</p>}</div>
                              </div>
                            </section>
                          ))}
                          <ListFoot>
                            <span>Showing {shownCoverageItems.length} of {coverageItems.length}</span>
                            {shownCoverageItems.length < coverageItems.length ? (
                              <Button type="button" variant="outline" size="sm" onClick={() => setCoverageItemLimit(limit => limit + REVIEW_ITEM_PAGE_SIZE)}>Show next 50 URL changes</Button>
                            ) : null}
                          </ListFoot>
                        </div>
                      ) : <p className="mt-2 text-copy-14 text-secondary">Review the affected Properties before confirming.</p>}
                    </Fold>
                    <label className="flex min-h-10 cursor-pointer items-center gap-3 text-copy-15 text-primary pointer-coarse:min-h-11">
                      <input
                        type="radio"
                        className="size-4 accent-(--you)"
                        name="advanced-measurement-coverage-resolution"
                        checked={sitemapReview.coverageResolution === 'keep-existing'}
                        onChange={() => sitemapReview.onCoverageResolutionChange('keep-existing')}
                      />
                      Keep existing Property URLs
                    </label>
                    <label className="flex min-h-10 cursor-pointer items-center gap-3 text-copy-15 text-primary pointer-coarse:min-h-11">
                      <input
                        type="radio"
                        className="size-4 accent-(--you)"
                        name="advanced-measurement-coverage-resolution"
                        checked={sitemapReview.coverageResolution === 'replace-with-imported'}
                        onChange={() => sitemapReview.onCoverageResolutionChange('replace-with-imported')}
                      />
                      Use current sitemap URLs
                    </label>
                  </fieldset>
                ) : null}
                <Button type="button" className={ACTION} onClick={() => { void sitemapReview.onResolve() }}>Confirm sitemap changes</Button>
              </>
            )}
          </div>
        </section>
      ) : null}

      {reviewedChanges ? (
        <section aria-labelledby="advanced-measurement-reviewed-changes-title" aria-live="polite">
          <h3 id="advanced-measurement-reviewed-changes-title" className="text-heading-18 text-primary">{reviewedChanges.title}</h3>
          {reviewedChanges.items.length > 0 ? (
            <ul className="mt-3 max-w-[640px] list-disc space-y-2 pl-5 text-copy-15 text-secondary">
              {reviewedChanges.items.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}
            </ul>
          ) : null}
        </section>
      ) : null}

      {flaggedExceptions.length > 0 ? <section aria-labelledby="advanced-measurement-flagged-exceptions-title">
        <h3 id="advanced-measurement-flagged-exceptions-title" className="text-heading-18 text-primary">Flagged exceptions</h3>
        <ul className="mt-3 border-t border-(--line-control)">
          {shownFlaggedExceptions.map(exception => (
            <li key={exception.id} className="flex flex-wrap items-start justify-between gap-3 border-b border-(--line-row) py-4">
              <div className="min-w-0 max-w-[640px]"><p className="text-copy-15-strong text-primary">{exception.title}</p>{exception.detail ? <p className="mt-1 text-copy-15 text-secondary wrap-anywhere">{exception.detail}</p> : null}</div>
              <ToneBadge tone={exception.tone ?? 'caution'}>Needs attention</ToneBadge>
            </li>
          ))}
        </ul>
        <ListFoot>
          <span>Showing {shownFlaggedExceptions.length} of {flaggedExceptions.length}</span>
          {shownFlaggedExceptions.length < flaggedExceptions.length ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setFlaggedExceptionLimit(limit => limit + REVIEW_ITEM_PAGE_SIZE)}>Show next 50 exceptions</Button>
          ) : null}
        </ListFoot>
      </section> : null}

      {viewer ? null : (
        <>
          {requiresChangeReview && reviewChangesError ? <p role="alert" className="text-copy-15 text-negative">{reviewChangesError}</p> : null}
          {sweepActive ? <p role="status" className="text-copy-15 text-caution">A check is queued or running. Publish after it finishes.</p> : null}
          {editingProperty ? <p role="status" className="text-copy-15 text-secondary">Save or cancel the Property edit before reviewing or publishing.</p> : null}
          <StepActions>
            {onBack ? <Button type="button" variant="outline" className={ACTION} onClick={onBack}>Back</Button> : null}
            {onReviewChanges !== undefined && !hasReviewedChanges ? (
              <Button type="button" className={ACTION} disabled={editingProperty || isReviewing || !canReviewChanges} onClick={() => { void onReviewChanges() }}>{isReviewing ? 'Reviewing changes…' : 'Review changes'}</Button>
            ) : (
              <Button type="button" className={ACTION} disabled={editingProperty || !canPublish || isPublishing} onClick={() => { void onPublish() }}>{isPublishing ? 'Publishing setup…' : 'Publish setup'}</Button>
            )}
          </StepActions>
        </>
      )}
    </section>
  )
}

function ReviewCount({ label, value, help, note }: { label: string; value: number | undefined; help?: string; note?: string }) {
  return (
    <div className="min-w-[110px]">
      <dt className="flex min-h-6 items-center gap-1 text-copy-15 font-medium text-secondary">{label}{help ? <InfoTooltip placement="bottom" text={help} /> : null}</dt>
      <dd className={value === undefined ? 'mt-1.5 flex min-h-10 items-center text-copy-15 text-secondary' : 'mt-1.5 text-heading-32 tabular-nums text-primary'}>
        {value === undefined ? 'Not counted' : value.toLocaleString('en-US')}
      </dd>
      {note ? <dd className="mt-1 max-w-[280px] text-copy-14 text-secondary">{note}</dd> : null}
    </div>
  )
}
