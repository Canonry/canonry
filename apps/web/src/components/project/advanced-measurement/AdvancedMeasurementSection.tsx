import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useUnsavedChanges } from '../../../hooks/use-unsaved-changes.js'
import { extractErrorMessage } from '../../../lib/extract-error-message.js'
import { addToast } from '../../../lib/toast-store.js'
import type { MeasurementDraftContextOverride, MeasurementDraftResponse, MeasurementSetupResponse } from '@canonry/canonry-contracts'
import { hostOf, renamedMeasurementTarget } from '@canonry/canonry-contracts'
import type { QueryDto } from '@canonry/canonry-api-client'
import type { MeasurementPlanResponse } from '@canonry/canonry-api-client'

import { Notice } from '../../shared/Notice.js'
import { Button } from '../../ui/button.js'
import type { QueryForProperty } from './AddQueries.js'
import { AdvancedMeasurementSetup } from './AdvancedMeasurementSetup.js'
import { publishedAuthoring } from './published-setup.js'
import { UnsavedInput } from './setup-forms.js'
import {
  domainsIn, folderId, newStableKey, sameName, samePage, stableKey,
  type SetupAssignmentImpact, type SetupAudience, type SetupEngine, type SetupGroupInput, type SetupImportDraft, type SetupMarketInput, type SetupMarketRoutingImpact, type SetupNewProperty, type SetupPropertyNames, type SetupSitemap,
} from './setup-model.js'
import { publishedChanges } from './setup-checks.js'
import { ACTION, SetupHead } from './setup-parts.js'
import { initialStepFor, recoveredStepFor, setupContents, setupStepStatuses, type AdvancedMeasurementSetupStep } from './setup-steps.js'
import { counted, countedProperties, folderPath } from './setup-text.js'
import {
  importSummary, setupEngines, setupGroups, setupMarketAssignments, setupMarkets, setupProperties, setupQueries,
} from './setup-view.js'
import {
  advancedMeasurementService,
  assignmentPreviewErrorMessage,
  isDraftConflict,
  setupErrorMessage,
  type AdvancedMeasurementService,
  type GroupMembershipPreview,
  type MeasurementAudienceAssignmentInput,
  type MeasurementAudienceAssignmentPreview,
  type MeasurementMarketRoutingInput,
  type MeasurementMarketRoutingPreview,
  type SitemapImportInput,
} from './service.js'
import { folderImportInput, normalizedHost, normalizedSitemapUrl, sitemapImportInput } from './sitemap-rules.js'
import { useSetupCheck } from './use-setup-check.js'

type Draft = NonNullable<MeasurementDraftResponse['draft']>

export interface AdvancedMeasurementSectionProps {
  projectName: string
  projectDomain?: string
  /** Goes up with every change of the project's settings, which the setup is checked against too. */
  projectRevision?: number
  /** What the project is called, which a Property's own names are checked against. */
  brandNames?: readonly string[]
  queries: readonly QueryDto[]
  isQueryLoading: boolean
  isQueryError: boolean
  onRetryQueries?: () => void
  publishedPlan?: MeasurementPlanResponse['active']
  canEdit?: boolean
  /** A queued or running sweep is pinned to the current plan, so Publish waits for it. */
  sweepActive?: boolean
  /** Current project engines remain available when a frozen portfolio draft uses older defaults. */
  executionProviders?: readonly string[]
  /** The project page refreshes this server decision when a settings tab closes. */
  engineReady?: boolean
  engineSettingsLink?: ReactNode
  executionProviderModels?: Readonly<Record<string, string>>
  /** Adds tracked queries to the project from inside setup. */
  /** Returns the project's queries AFTER the write, so a pairing can resolve text -> id. */
  onCreateQueries?: (texts: readonly string[]) => Promise<readonly { id: string; query: string }[]>
  onManageProjectQueries?: () => void
  onPublished?: () => void
  service?: AdvancedMeasurementService
}

const DEFAULT_IMPORT_DRAFT: SetupImportDraft = {
  sitemapUrl: '',
  folderIds: [],
  skippedPages: '',
  examplePropertyUrl: '',
  preferredHost: '',
  propertyPathPattern: '',
  additionalHost: '',
  additionalPathPattern: '',
}
const NO_NAMES: readonly string[] = []
const NO_MODELS: Readonly<Record<string, string>> = {}

const UNSAVED_INPUT = {
  title: 'Discard what you typed?',
  detail: 'It is not saved yet. The rest of the setup stays as it is.',
  discard: 'Discard it',
}

/** What a form shows when its change did not run, because another one was still being saved. */
const STILL_SAVING = 'Another change is still being saved. Try again in a moment.'
const LATEST_LOADED = 'This setup changed in another session. The latest one is loaded, so check it and save again.'

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}

function uniqueSorted(values: readonly string[]): string[] {
  return unique(values).sort()
}

function importDraftFor(projectDomain: string | undefined): SetupImportDraft {
  const host = projectDomain ? hostOf(projectDomain) : null
  return { ...DEFAULT_IMPORT_DRAFT, sitemapUrl: host ? `https://${host}/sitemap.xml` : '' }
}

function assignmentStorageKey(projectName: string) {
  return `canonry.assignment-selection.v1:${window.__CANONRY_CONFIG__?.basePath ?? '/'}:${projectName}`
}

/** Restore only public IDs. A preview or publication approval is never persisted. */
function readAssignmentSelection(projectName: string, draft: Draft, etag: string) {
  try {
    const raw: unknown = JSON.parse(window.sessionStorage.getItem(assignmentStorageKey(projectName)) ?? 'null')
    if (!raw || typeof raw !== 'object') return null
    const saved = raw as Record<string, unknown>
    if (saved.id !== draft.id || saved.etag !== etag) return null
    const ids = (value: unknown): string[] => Array.isArray(value) && value.every(id => typeof id === 'string') ? value : []
    const text = (value: unknown): string => typeof value === 'string' ? value : ''
    const audience: SetupAudience = saved.kind === 'all' ? { kind: 'all' }
      : saved.kind === 'specific' ? { kind: 'specific', propertyIds: ids(saved.propertyIds) }
        : saved.kind === 'group' && text(saved.groupId) ? { kind: 'group', groupId: text(saved.groupId) } : { kind: 'none' }
    return {
      audience,
      selectedQueryIds: ids(saved.selectedQueryIds),
      marketId: text(saved.marketId),
      marketEngineId: text(saved.marketEngineId),
      assignmentEngineId: text(saved.assignmentEngineId),
    }
  } catch {
    return null
  }
}

function assignmentInputFor(
  audience: SetupAudience,
  includedIds: readonly string[],
  queryIds: readonly string[],
  contextOverride?: MeasurementDraftContextOverride,
): MeasurementAudienceAssignmentInput {
  const rest = { queryIds: uniqueSorted(queryIds), ...(contextOverride ? { contextOverride } : {}) }
  if (audience.kind === 'group') return { groupKeys: [audience.groupId], ...rest }
  return {
    targetKeys: uniqueSorted(audience.kind === 'all' ? includedIds : audience.kind === 'specific' ? audience.propertyIds.filter(id => includedIds.includes(id)) : []),
    ...rest,
  }
}

function engineOverride(engines: readonly SetupEngine[], engineId: string) {
  const engine = engines.find(candidate => candidate.id === engineId)
  return engine ? { providers: [engine.provider], models: engine.model ? { [engine.provider]: engine.model } : {} } : undefined
}

/** What an import did. A page that waits for a choice can be from an earlier import too. */
function importedMessage(added: number, waiting: number): Parameters<typeof addToast>[0] {
  const choice = waiting > 0 ? { detail: `${counted(waiting, 'new page')} ${waiting === 1 ? 'waits' : 'wait'} for your choice.` } : {}
  if (added > 0) return { title: `${counted(added, 'page')} added.`, tone: 'positive', ...choice }
  return { title: 'No pages were added.', detail: 'The setup already has all of them.', tone: 'neutral', ...choice }
}

function assignmentImpactFor(preview: MeasurementAudienceAssignmentPreview): SetupAssignmentImpact {
  return {
    addedAssignments: preview.assignments.added,
    addedProviderCalls: preview.execution.addedProviderCalls,
    fullRunProviderCalls: preview.execution.fullRunProviderCalls,
  }
}

function marketImpactFor(preview: MeasurementMarketRoutingPreview): SetupMarketRoutingImpact {
  return {
    matchedMeasurements: preview.matchedEdges,
    changedMeasurements: preview.changedEdges,
    addedProviderCalls: preview.execution.addedProviderCalls,
    fullRunProviderCalls: preview.execution.fullRunProviderCalls,
  }
}

export function AdvancedMeasurementSection({
  projectName,
  projectDomain,
  projectRevision,
  brandNames = NO_NAMES,
  queries,
  isQueryLoading,
  isQueryError,
  onRetryQueries,
  publishedPlan,
  canEdit = true,
  sweepActive = false,
  executionProviders = NO_NAMES,
  engineReady,
  engineSettingsLink,
  executionProviderModels = NO_MODELS,
  onCreateQueries,
  onManageProjectQueries,
  onPublished,
  service = advancedMeasurementService,
}: AdvancedMeasurementSectionProps) {
  const [setup, setSetup] = useState<MeasurementSetupResponse | null>(null)
  const [draftResponse, setDraftResponse] = useState<MeasurementDraftResponse | null>(null)
  const [step, setStep] = useState<AdvancedMeasurementSetupStep>('import')
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyAction, setBusyAction] = useState<string | null>(null)

  const [importDraft, setImportDraft] = useState<SetupImportDraft>(() => importDraftFor(projectDomain))
  const [sitemap, setSitemap] = useState<SetupSitemap | null>(null)
  const [sitemapError, setSitemapError] = useState<string | null>(null)
  const [isReadingSitemap, setIsReadingSitemap] = useState(false)

  const [groupMembershipCsv, setGroupMembershipCsv] = useState('')
  const [groupMembershipPreview, setGroupMembershipPreview] = useState<GroupMembershipPreview | null>(null)
  const [isReviewingGroupMembership, setIsReviewingGroupMembership] = useState(false)
  const [isApplyingGroupMembership, setIsApplyingGroupMembership] = useState(false)
  const [groupMembershipError, setGroupMembershipError] = useState<string | null>(null)
  const [groupMembershipNotice, setGroupMembershipNotice] = useState<string | null>(null)

  const [selectedQueryIds, setSelectedQueryIds] = useState<readonly string[]>([])
  const [audience, setAudience] = useState<SetupAudience>({ kind: 'none' })
  const [assignmentEngineId, setAssignmentEngineId] = useState('')
  const [assignmentPreview, setAssignmentPreview] = useState<MeasurementAudienceAssignmentPreview | null>(null)
  const [assignmentPreviewSelectionKey, setAssignmentPreviewSelectionKey] = useState<string | null>(null)
  const [assignmentPreviewError, setAssignmentPreviewError] = useState<ReturnType<typeof assignmentPreviewErrorMessage> | null>(null)
  const [assignmentPreviewRetry, setAssignmentPreviewRetry] = useState(0)

  const [marketId, setMarketId] = useState('')
  const [marketEngineId, setMarketEngineId] = useState('')
  const [marketPreview, setMarketPreview] = useState<MeasurementMarketRoutingPreview | null>(null)
  const [marketPreviewSelectionKey, setMarketPreviewSelectionKey] = useState<string | null>(null)
  const [isPreviewingMarket, setIsPreviewingMarket] = useState(false)
  const [marketError, setMarketError] = useState<string | null>(null)
  const [marketPreviewRetry, setMarketPreviewRetry] = useState(0)

  /** Open forms with typed input in them. */
  const [unsavedForms, setUnsavedForms] = useState(0)
  const unsavedInput = useUnsavedChanges(unsavedForms > 0, false, UNSAVED_INPUT)
  const holdUnsavedInput = useCallback(() => {
    setUnsavedForms(count => count + 1)
    return () => setUnsavedForms(count => count - 1)
  }, [])

  const requestVersionRef = useRef(0)
  const assignmentPreviewVersionRef = useRef(0)
  const marketPreviewVersionRef = useRef(0)
  const actionErrorRef = useRef<HTMLDivElement>(null)

  const draft = draftResponse?.draft ?? null
  const etag = draftResponse?.etag ?? null
  const publishedDraftView = useMemo(() => (
    !canEdit && publishedPlan
      ? { baseActiveRevision: publishedPlan.revision, authoring: publishedAuthoring(publishedPlan) }
      : null
  ), [canEdit, publishedPlan])
  const authoring = (draft ?? publishedDraftView)?.authoring ?? null

  async function loadCurrent(createIfMissing: boolean): Promise<void> {
    const requestVersion = ++requestVersionRef.current
    setIsLoading(true)
    setLoadError(null)
    try {
      let [nextSetup, nextDraft] = await Promise.all([
        service.loadSetup(projectName),
        service.loadDraft(projectName),
      ])
      if (!nextDraft.draft && createIfMissing && canEdit) {
        await service.createDraft(projectName, nextSetup.activeRevision)
        ;[nextSetup, nextDraft] = await Promise.all([
          service.loadSetup(projectName),
          service.loadDraft(projectName),
        ])
      }
      if (requestVersion !== requestVersionRef.current) return
      setSetup(nextSetup)
      setDraftResponse(nextDraft)
      const restore = canEdit && nextDraft.draft && nextDraft.etag
        ? readAssignmentSelection(projectName, nextDraft.draft, nextDraft.etag) : null
      const hasProperties = nextDraft.draft?.authoring.targets.some(target => target.status === 'included') === true
      const openQueries = canEdit && hasProperties && (restore || window.location.hash === '#assign-queries')
      setStep(openQueries ? 'queries' : initialStepFor(setupContents(nextDraft.draft?.authoring), typeof nextDraft.draft?.baseActiveRevision === 'number'))
      if (restore) {
        setSelectedQueryIds(restore.selectedQueryIds)
        setAudience(restore.audience)
        setMarketId(restore.marketId)
        setMarketEngineId(restore.marketEngineId)
        setAssignmentEngineId(restore.assignmentEngineId)
      }
    } catch (error) {
      if (requestVersion !== requestVersionRef.current) return
      setLoadError(setupErrorMessage(error, 'Could not load advanced measurement setup.'))
    } finally {
      if (requestVersion === requestVersionRef.current) setIsLoading(false)
    }
  }

  useEffect(() => {
    void loadCurrent(true)
    return () => { requestVersionRef.current += 1 }
  }, [projectName, canEdit, service])

  useEffect(() => {
    if (!isLoading && !draft && publishedDraftView) setStep('properties')
  }, [draft, isLoading, publishedDraftView])

  useEffect(() => {
    if (!canEdit || isLoading || !draft || !etag) return
    try {
      const key = assignmentStorageKey(projectName)
      if (step !== 'queries' || (!selectedQueryIds.length && audience.kind === 'none' && !marketId)) {
        window.sessionStorage.removeItem(key)
        return
      }
      window.sessionStorage.setItem(key, JSON.stringify({
        id: draft.id, etag, ...audience, selectedQueryIds, marketId, marketEngineId, assignmentEngineId,
      }))
    } catch {
      // Settings opens separately, so the current form also works without storage.
    }
  }, [assignmentEngineId, audience, canEdit, draft, etag, isLoading, marketEngineId, marketId, projectName, selectedQueryIds, step])

  const availableQueryIds = useMemo(() => new Set(queries.map(query => query.id)), [queries])
  useEffect(() => {
    if (isQueryLoading || isQueryError || !selectedQueryIds.some(id => !availableQueryIds.has(id))) return
    setSelectedQueryIds(ids => ids.filter(id => availableQueryIds.has(id)))
    addToast({ title: 'Some selected queries are no longer saved.', detail: 'Check what is still selected.', tone: 'caution' })
  }, [availableQueryIds, isQueryError, isQueryLoading, selectedQueryIds])

  // A step can be longer than the window, and this message stands above it.
  useEffect(() => {
    if (actionError) actionErrorRef.current?.scrollIntoView?.({ block: 'nearest' })
  }, [actionError])

  /** Opens another step, or first asks about what is typed in this one and not saved. */
  function openStep(next: AdvancedMeasurementSetupStep) {
    unsavedInput.request(() => {
      setStep(next)
      setActionError(null)
    })
  }

  async function refreshDraft(): Promise<MeasurementDraftResponse> {
    const next = await service.loadDraft(projectName)
    setDraftResponse(next)
    return next
  }

  async function recoverConflict(message: string): Promise<void> {
    try {
      const [nextSetup, nextDraft] = await Promise.all([
        service.loadSetup(projectName),
        service.loadDraft(projectName),
      ])
      setSetup(nextSetup)
      setDraftResponse(nextDraft)
      setStep(current => recoveredStepFor(setupContents(nextDraft.draft?.authoring), current))
      setActionError(message)
    } catch (error) {
      setActionError(setupErrorMessage(error, message))
    }
  }

  /**
   * Runs one change of the saved draft and loads what it became. `run` gets the version the change is for and
   * answers with the one it made. A form passes `onError` to show the message beside its own button.
   */
  async function mutate(
    action: string,
    run: (currentEtag: string) => Promise<unknown>,
    fallback: string,
    options: { preserveBusyAction?: boolean; onError?: (message: string) => void } = {},
  ): Promise<MeasurementDraftResponse | null> {
    const { preserveBusyAction = false, onError = setActionError } = options
    if (!canEdit || !etag || (busyAction && !preserveBusyAction)) return null
    if (!preserveBusyAction) setBusyAction(action)
    setActionError(null)
    try {
      await run(etag)
      return await refreshDraft()
    } catch (error) {
      if (isDraftConflict(error)) {
        await recoverConflict('This setup changed in another session. The latest draft is loaded; review your changes again.')
        if (options.onError) options.onError(LATEST_LOADED)
      } else {
        // A change of several calls can stop halfway. The next one then needs the version it stopped at.
        await refreshDraft().catch(() => null)
        onError(setupErrorMessage(error, fallback))
      }
      return null
    } finally {
      if (!preserveBusyAction) setBusyAction(null)
    }
  }

  /** The same for a form: what went wrong, or null once the change is saved. */
  async function save(action: string, run: (currentEtag: string) => Promise<unknown>, fallback: string): Promise<string | null> {
    let failure = STILL_SAVING
    const next = await mutate(action, run, fallback, { onError: message => { failure = message } })
    return next ? null : failure
  }

  const check = useSetupCheck({
    service,
    projectName,
    projectRevision,
    draft,
    etag,
    queries,
    engineReady,
    ready: canEdit && !isQueryLoading && !isQueryError && setup !== null && draft?.baseActiveRevision === setup.activeRevision,
    isSaving: busyAction !== null,
    onPublishedElsewhere: () => { void recoverConflict('The published setup changed while this one was being checked. The latest draft is loaded; review it again.') },
  })
  const reviewed = check.reviewed

  const properties = useMemo(() => authoring ? setupProperties(authoring, check.sharedNames, brandNames) : [], [authoring, brandNames, check.sharedNames])
  const includedProperties = useMemo(() => (
    (authoring?.targets ?? []).filter(target => target.status === 'included').map(target => ({ id: target.stableKey, name: target.label }))
  ), [authoring])
  const groups = useMemo(() => authoring ? setupGroups(authoring) : [], [authoring])
  const allQueries = useMemo(() => authoring && !isQueryLoading && !isQueryError ? setupQueries(authoring, queries) : [], [authoring, isQueryError, isQueryLoading, queries])
  const markets = useMemo(() => authoring ? setupMarkets(authoring) : [], [authoring])
  const marketAssignments = useMemo(() => authoring ? setupMarketAssignments(authoring, queries) : [], [authoring, queries])
  const engines = useMemo(() => authoring ? setupEngines(authoring, executionProviders, executionProviderModels) : [], [authoring, executionProviderModels, executionProviders])

  const assignmentContextOverride = useMemo(() => engineOverride(engines, assignmentEngineId), [assignmentEngineId, engines])
  // Project readiness covers inherited defaults only. The compiler resolves
  // frozen providers and explicit assignment or market choices independently.
  const needsEngine = canEdit && (engineReady ?? setup?.answerVisibilityProviderReady) === false
    && !authoring?.defaultContext.providers.length && !assignmentContextOverride

  useEffect(() => {
    if (assignmentEngineId && !engines.some(engine => engine.id === assignmentEngineId)) setAssignmentEngineId('')
    if (marketEngineId && !engines.some(engine => engine.id === marketEngineId)) setMarketEngineId('')
  }, [assignmentEngineId, engines, marketEngineId])

  useEffect(() => {
    if (marketId && !markets.some(market => market.id === marketId)) setMarketId('')
  }, [marketId, markets])

  const assignmentPreviewInput = useMemo<MeasurementAudienceAssignmentInput | null>(() => {
    if (needsEngine || isQueryLoading || isQueryError || selectedQueryIds.length === 0
      || selectedQueryIds.some(id => !availableQueryIds.has(id))) return null
    const input = assignmentInputFor(audience, includedProperties.map(property => property.id), selectedQueryIds, assignmentContextOverride)
    return (input.groupKeys ?? input.targetKeys ?? []).length > 0 ? input : null
  }, [assignmentContextOverride, audience, availableQueryIds, includedProperties, isQueryError, isQueryLoading, needsEngine, selectedQueryIds])
  const assignmentPreviewKey = assignmentPreviewInput ? JSON.stringify(assignmentPreviewInput) : ''

  useEffect(() => {
    const request = assignmentPreviewInput
    const requestVersion = ++assignmentPreviewVersionRef.current
    setAssignmentPreview(null)
    setAssignmentPreviewSelectionKey(null)
    setAssignmentPreviewError(null)
    if (!canEdit || !draft || !etag || !request) return
    const timer = window.setTimeout(() => {
      void service.previewAssignments(projectName, request)
        .then(preview => {
          if (requestVersion !== assignmentPreviewVersionRef.current) return
          if (preview.draftEtag !== etag) {
            setAssignmentPreviewError('The setup changed while this was being checked.')
            return
          }
          setAssignmentPreview(preview)
          setAssignmentPreviewSelectionKey(assignmentPreviewKey)
        })
        .catch(error => {
          if (requestVersion === assignmentPreviewVersionRef.current) setAssignmentPreviewError(assignmentPreviewErrorMessage(error))
        })
    }, 250)
    return () => {
      window.clearTimeout(timer)
      assignmentPreviewVersionRef.current += 1
    }
  }, [assignmentPreviewInput, assignmentPreviewKey, assignmentPreviewRetry, canEdit, draft, etag, projectName, service])

  const marketRoutingInput = useMemo<MeasurementMarketRoutingInput | null>(() => {
    const contextOverride = engineOverride(engines, marketEngineId)
    return marketId && contextOverride ? { marketKeys: [marketId], contextOverride } : null
  }, [engines, marketEngineId, marketId])
  const marketPreviewKey = marketRoutingInput ? JSON.stringify(marketRoutingInput) : ''

  useEffect(() => {
    const request = marketRoutingInput
    const requestVersion = ++marketPreviewVersionRef.current
    setMarketPreview(null)
    setMarketPreviewSelectionKey(null)
    setMarketError(null)
    setIsPreviewingMarket(false)
    if (!canEdit || !draft || !etag || !request) return
    setIsPreviewingMarket(true)
    const timer = window.setTimeout(() => {
      void service.previewMarketRouting(projectName, request)
        .then(preview => {
          if (requestVersion !== marketPreviewVersionRef.current) return
          if (preview.draftEtag !== etag) {
            setMarketError('The setup changed while this was being checked.')
            return
          }
          setMarketPreview(preview)
          setMarketPreviewSelectionKey(marketPreviewKey)
        })
        .catch(error => {
          if (requestVersion === marketPreviewVersionRef.current) setMarketError(setupErrorMessage(error, 'Could not check what this changes.'))
        })
        .finally(() => {
          if (requestVersion === marketPreviewVersionRef.current) setIsPreviewingMarket(false)
        })
    }, 250)
    return () => {
      window.clearTimeout(timer)
      marketPreviewVersionRef.current += 1
    }
  }, [canEdit, draft, etag, marketPreviewKey, marketPreviewRetry, marketRoutingInput, projectName, service])

  /** A check can fail because the draft moved on, so another try starts from the latest one. */
  async function retryFromLatest(retry: (next: (count: number) => number) => void): Promise<void> {
    await refreshDraft().catch(() => null)
    retry(count => count + 1)
  }

  async function readSitemap(): Promise<void> {
    const typed = importDraft.sitemapUrl
    setSitemapError(null)
    let sitemapUrl: string
    try {
      sitemapUrl = normalizedSitemapUrl(typed)
    } catch (error) {
      setSitemapError(setupErrorMessage(error, 'Check the sitemap address and try again.'))
      return
    }
    setIsReadingSitemap(true)
    try {
      const folders = await service.sitemapFolders(projectName, sitemapUrl)
      setSitemap(folders.length > 0 ? { url: typed, folders } : null)
      setImportDraft(current => ({ ...current, folderIds: folders.length === 1 ? folders.map(folderId) : [] }))
      if (folders.length === 0) setSitemapError('No pages on your project’s domain were found in this sitemap.')
    } catch {
      setSitemapError('Could not read this sitemap. Check the address and try again.')
    } finally {
      setIsReadingSitemap(false)
    }
  }

  /**
   * Adds the pages of each import and includes the new ones, because the operator picked their folder. A page that
   * may be a Property the setup already has waits for a choice in Properties instead.
   */
  async function importPages(inputs: () => SitemapImportInput[]): Promise<void> {
    if (!draft || !etag || busyAction) return
    const known = new Set(draft.authoring.targets.map(target => target.stableKey))
    let added = 0
    const next = await mutate('import', async currentEtag => {
      const moved = new Set<unknown>()
      let latestEtag = currentEtag
      let stopped: string | null = null
      for (const input of inputs()) {
        try {
          const result = await service.importSitemap(projectName, latestEtag, input)
          latestEtag = result.etag
          for (const { path: [, pageId, link] } of result.warnings) if (link === 'rebind') moved.add(pageId)
        } catch (error) {
          if (latestEtag === currentEtag || isDraftConflict(error)) throw error
          const folder = `${input.rule.primary.host}${folderPath(input.rule.primary.pathTemplate)}`
          stopped = [`Could not import ${folder}.`, setupErrorMessage(error, ''), 'The folders before it were added.'].filter(Boolean).join(' ')
          break
        }
      }
      const imported = await service.loadDraft(projectName)
      const accepted = (imported.draft?.authoring.targets ?? []).flatMap(target => (
        target.status === 'proposed' && target.discoveryIdentity && !known.has(target.stableKey) && !moved.has(target.stableKey)
          ? [{ discoveryIdentity: target.discoveryIdentity, action: 'create' as const }] : []
      ))
      if (accepted.length > 0) {
        try {
          await service.applySitemapSelection(projectName, latestEtag, accepted)
        } catch (error) {
          if (isDraftConflict(error)) throw error
          throw new Error('The pages are imported, but they are not in the setup yet. Add them in Properties.')
        }
      }
      added = accepted.length
      if (stopped) throw new Error(stopped)
    }, 'Could not import these pages. Check the sitemap and the folder, then try again.')
    if (!next?.draft) return
    setImportDraft(current => ({ ...current, folderIds: [] }))
    openStep('properties')
    addToast(importedMessage(added, next.draft.authoring.targets.filter(target => target.status === 'proposed').length))
  }

  function importFolders(): Promise<void> {
    const folders = sitemap?.folders.filter(folder => importDraft.folderIds.includes(folderId(folder))) ?? []
    return importPages(() => folders.map(folder => folderImportInput(importDraft, folder)))
  }

  async function addProperty({ name, url }: SetupNewProperty): Promise<string | null> {
    if (properties.some(property => property.urls.some(page => samePage(page, url)))) return 'This page is already in the setup. Find it in Properties.'
    const failure = await save('property', currentEtag => service.upsertTarget(projectName, currentEtag, {
      stableKey: newStableKey(url, 'property', properties.map(property => property.id)),
      label: name,
      status: 'included',
      source: 'manual',
      aliases: [name],
      urlMatchers: [url],
    }), 'Could not add this Property.')
    if (failure === null) addToast({ title: `${name} added.`, tone: 'positive' })
    return failure
  }

  async function saveNames(changes: readonly SetupPropertyNames[]): Promise<string | null> {
    if (changes.length === 0) return null
    const renamed = changes.flatMap(({ id, name, aliases, identityAliases }) => {
      const target = draft?.authoring.targets.find(candidate => candidate.stableKey === id)
      if (!target) return []
      const { identityAliases: _oldQualifiedNames, ...preserved } = target
      const named = aliases.length > 0 || target.aliases.length > 0
        ? { ...preserved, label: name, aliases: [...aliases] }
        : renamedMeasurementTarget(preserved, name, brandNames)
      return [{ ...named, ...(identityAliases.length > 0 ? { identityAliases: [...identityAliases] } : {}) }]
    })
    if (renamed.length < changes.length) return 'This Property is no longer in the setup.'
    return save('property-names', async currentEtag => {
      let latestEtag = currentEtag
      for (const target of renamed) latestEtag = (await service.upsertTarget(projectName, latestEtag, target)).etag
    }, 'Could not save these names.')
  }

  /** An import leaves a name without the brand out of the mention names until someone says that it counts. */
  async function countNames(propertyIds: readonly string[]): Promise<boolean> {
    const next = await mutate('count-names', currentEtag => service.confirmTargetNames(projectName, currentEtag, [...propertyIds]), 'Could not count these names.')
    if (!next) return false
    addToast({ title: propertyIds.length === 1 ? '1 name now counts as a mention.' : `${propertyIds.length} names now count as mentions.`, tone: 'positive' })
    return true
  }

  /** Includes Properties or leaves them out, new pages among them, and answers with the version that made. */
  async function changeIncluded(currentEtag: string, propertyIds: readonly string[], include: boolean): Promise<string> {
    const targets = draft?.authoring.targets ?? []
    const changed = targets.filter(target => propertyIds.includes(target.stableKey) && target.status !== (include ? 'included' : 'excluded'))
    if (changed.length === 0) return currentEtag
    const decisions = changed.flatMap(target => target.status === 'proposed' && target.discoveryIdentity
      ? [{ discoveryIdentity: target.discoveryIdentity, action: include ? 'create' as const : 'ignore' as const }] : [])
    if (!targets.some(target => target.status === 'proposed' && !propertyIds.includes(target.stableKey))) {
      const included = targets.filter(target => propertyIds.includes(target.stableKey) ? include : target.status === 'included')
      return (await service.applySitemapSelection(projectName, currentEtag, decisions, included.map(target => target.stableKey))).etag
    }
    // The complete selection would also decide the new pages that still wait, so each Property is changed on its own.
    let latestEtag = decisions.length > 0 ? (await service.applySitemapSelection(projectName, currentEtag, decisions)).etag : currentEtag
    for (const target of changed) {
      if (target.status === 'proposed' && target.discoveryIdentity) continue
      latestEtag = (include
        ? await service.upsertTarget(projectName, latestEtag, { ...target, status: 'included' })
        : await service.excludeTarget(projectName, latestEtag, target.stableKey)).etag
    }
    return latestEtag
  }

  async function setIncluded(propertyIds: readonly string[], include: boolean): Promise<boolean> {
    return await mutate('properties', currentEtag => changeIncluded(currentEtag, propertyIds, include), 'Could not change these Properties.') !== null
  }

  async function matchProperty(pageId: string, targetKey: string): Promise<boolean> {
    const discoveryIdentity = draft?.authoring.targets.find(target => target.stableKey === pageId)?.discoveryIdentity
    if (!discoveryIdentity) return false
    return await mutate(
      'match-property',
      currentEtag => service.applySitemapSelection(projectName, currentEtag, [{ discoveryIdentity, action: 'rebind', targetKey }]),
      'Could not move this Property to the new page.',
    ) !== null
  }

  async function saveGroup({ id, name, propertyIds, addedIds = NO_NAMES, competitorDomains }: SetupGroupInput): Promise<string | null> {
    const label = name.trim()
    const saved = draft?.authoring.groups ?? []
    if (!id && saved.some(group => sameName(group.label, label))) return `A group named “${label}” already exists. Add to it, or choose a different name.`
    const existing = saved.find(group => group.stableKey === id)
    const typed = competitorDomains === undefined ? undefined : domainsIn(competitorDomains)
    const invalid = typed?.find(value => normalizedHost(value) === null)
    if (invalid) return `“${invalid}” is not a valid competitor domain.`
    const domains = typed && unique(typed.map(value => normalizedHost(value)!))
    return save('group', async currentEtag => service.upsertGroup(projectName, await changeIncluded(currentEtag, addedIds, true), {
      stableKey: id ?? newStableKey(label, 'group', saved.map(group => group.stableKey)),
      label,
      targetKeys: unique(propertyIds),
      ...(domains ? {
        competitors: domains.map(domain => existing?.competitors.find(competitor => competitor.domain === domain) ?? {
          stableKey: stableKey(domain, 'competitor'),
          label: domain,
          domain,
          aliases: [],
        }),
      } : {}),
    }), 'Could not save this group.')
  }

  async function removeGroup(groupId: string): Promise<boolean> {
    const next = await mutate('remove-group', currentEtag => service.removeGroup(projectName, currentEtag, groupId), 'Could not remove this group.')
    if (!next) return false
    setAudience(current => current.kind === 'group' && current.groupId === groupId ? { kind: 'none' } : current)
    return true
  }

  function changeGroupMembershipCsv(csv: string): void {
    setGroupMembershipCsv(csv)
    setGroupMembershipPreview(null)
    setGroupMembershipError(null)
    setGroupMembershipNotice(null)
  }

  async function reviewGroupMembership(): Promise<void> {
    if (!canEdit || !groupMembershipCsv.trim() || isReviewingGroupMembership || isApplyingGroupMembership) return
    setIsReviewingGroupMembership(true)
    setGroupMembershipError(null)
    setGroupMembershipNotice(null)
    try {
      setGroupMembershipPreview(await service.previewGroupMembership(projectName, { csv: groupMembershipCsv }))
    } catch (error) {
      setGroupMembershipPreview(null)
      setGroupMembershipError(setupErrorMessage(error, 'Could not review this CSV.'))
    } finally {
      setIsReviewingGroupMembership(false)
    }
  }

  async function applyGroupMembership(acceptedRows: readonly number[]): Promise<void> {
    if (!canEdit || !etag || !groupMembershipPreview || acceptedRows.length === 0 || busyAction) return
    if (groupMembershipPreview.draftEtag !== etag) {
      setGroupMembershipError('The setup changed while this CSV was open. Review the latest CSV before applying it.')
      return
    }
    setIsApplyingGroupMembership(true)
    setBusyAction('group-import')
    setGroupMembershipError(null)
    setGroupMembershipNotice(null)
    try {
      const result = await service.applyGroupMembership(projectName, etag, {
        csv: groupMembershipCsv,
        sourceChecksum: groupMembershipPreview.sourceChecksum,
        previewChecksum: groupMembershipPreview.previewChecksum,
        acceptedRows: [...new Set(acceptedRows)],
      })
      await refreshDraft()
      setGroupMembershipCsv('')
      setGroupMembershipPreview(null)
      setGroupMembershipNotice(`${result.addedMemberships} membership${result.addedMemberships === 1 ? '' : 's'} added${result.unchangedMemberships > 0 ? `; ${result.unchangedMemberships} already present` : ''}.`)
    } catch (error) {
      if (isDraftConflict(error)) {
        await recoverConflict('This setup changed in another session. The latest draft is loaded; review the CSV again.')
        setGroupMembershipError('The setup changed while this CSV was open. Review the latest CSV before applying it.')
      } else {
        setGroupMembershipError(setupErrorMessage(error, 'Could not apply this CSV.'))
      }
    } finally {
      setBusyAction(null)
      setIsApplyingGroupMembership(false)
    }
  }

  /** Adds queries to the project. The server says which one it refused and why, so its message is shown. */
  async function addQueries(texts: readonly string[]): Promise<string | null> {
    if (!onCreateQueries || busyAction) return STILL_SAVING
    setBusyAction('create-queries')
    try {
      await onCreateQueries(texts)
      return null
    } catch (error) {
      return extractErrorMessage(error)
    } finally {
      setBusyAction(null)
    }
  }

  /**
   * Writes one query per Property and assigns each to the Property it names, and to no other: 213 such queries on
   * all of their 213 Properties would be 45,369 assignments, with the whole portfolio in every Property's figures.
   * One operation owns both halves, because the pairing is by text and the ids exist only after the write.
   */
  async function addQueryPerProperty(wanted: readonly QueryForProperty[]): Promise<string | null> {
    if (!canEdit || !onCreateQueries || busyAction) return STILL_SAVING
    setBusyAction('create-and-pair-queries')
    try {
      let saved: readonly { id: string; query: string }[]
      try {
        saved = await onCreateQueries(unique(wanted.map(query => query.text)))
      } catch (error) {
        return extractErrorMessage(error)
      }
      const idByText = new Map(saved.map(query => [query.query, query.id]))
      const pairs = wanted.flatMap(({ propertyId, text }) => {
        const queryId = idByText.get(text)
        return queryId ? [{ targetKey: propertyId, queryId }] : []
      })
      const next = pairs.length < wanted.length ? null : await mutate(
        'paired-assignments',
        currentEtag => service.applyPairedAssignments(projectName, currentEtag, pairs, ...(assignmentContextOverride ? [assignmentContextOverride] : [])),
        'Could not assign these queries.',
        { preserveBusyAction: true, onError: () => {} },
      )
      return next ? null : 'The queries were added to the project, but not assigned to their Properties. Try again to assign them.'
    } finally {
      setBusyAction(null)
    }
  }

  async function assignSelectedQueries(): Promise<void> {
    const input = assignmentPreviewInput
    if (!input || !assignmentPreview || assignmentPreviewSelectionKey !== assignmentPreviewKey || !etag || assignmentPreview.draftEtag !== etag) {
      setActionError('Wait until this assignment has been checked, then assign again.')
      return
    }
    const next = await mutate('assignments', currentEtag => service.applyAssignments(projectName, currentEtag, input), 'Could not assign these queries.')
    if (!next) return
    const to = audience.kind === 'all' ? 'every Property'
      : audience.kind === 'group' ? groups.find(group => group.id === audience.groupId)?.name ?? 'the group'
        : countedProperties(assignmentPreview.resolvedTargetKeys.length)
    addToast({ title: `${counted(input.queryIds.length, 'query', 'queries')} assigned to ${to}.`, tone: 'positive' })
    setSelectedQueryIds([])
  }

  async function setQueryProperties(queryId: string, propertyIds: readonly string[]): Promise<string | null> {
    const failure = await save('replace-assignments', currentEtag => service.replaceAssignments(projectName, currentEtag, {
      targetKeys: unique(propertyIds),
      queryIds: [queryId],
      ...(assignmentContextOverride ? { contextOverride: assignmentContextOverride } : {}),
    }), 'Could not change the Properties of this query.')
    if (failure === null) {
      setSelectedQueryIds(current => current.filter(id => id !== queryId))
      addToast({ title: `Query assigned to ${countedProperties(propertyIds.length)}.`, tone: 'positive' })
    }
    return failure
  }

  async function unassignQuery(queryId: string): Promise<void> {
    const targetKeys = unique((draft?.authoring.assignments ?? []).filter(assignment => assignment.queryId === queryId).map(assignment => assignment.targetKey))
    if (targetKeys.length === 0) return
    const next = await mutate('unassign', currentEtag => service.removeAssignment(projectName, currentEtag, targetKeys, queryId), 'Could not unassign this query.')
    if (!next) return
    setSelectedQueryIds(current => current.filter(id => id !== queryId))
    addToast({ title: 'Query unassigned.', tone: 'positive' })
  }

  async function saveMarket(input: SetupMarketInput): Promise<string | null> {
    const scopes = draft?.authoring.reportingScopes ?? []
    const existing = scopes.find(market => market.stableKey === input.id)
    if (input.id && !existing) return 'This market is no longer in the setup. Cancel, and check the latest one.'
    if (!existing && scopes.some(market => sameName(market.label, input.name))) return 'A market with this name already exists. Edit it, or choose another name.'
    const usageEdges = marketAssignments.filter(assignment => input.assignmentIds.includes(assignment.id)).map(assignment => assignment.edge)
    if (usageEdges.length < input.assignmentIds.length) return 'A selected assignment changed. Cancel, open the market again and check its assignments.'
    return save('market', currentEtag => service.upsertMarket(projectName, currentEtag, {
      stableKey: existing?.stableKey ?? newStableKey(input.name, 'market', scopes.map(market => market.stableKey)),
      label: input.name.trim(),
      kind: 'market',
      ...(existing?.groupKey ? { groupKey: existing.groupKey } : {}),
      usageEdges,
    }), 'Could not save this market.')
  }

  async function routeSelectedMarket(): Promise<void> {
    if (!marketRoutingInput || !marketPreview || marketPreviewSelectionKey !== marketPreviewKey || !etag || marketPreview.draftEtag !== etag) {
      setActionError('Wait until this market has been checked, then move it again.')
      return
    }
    const label = markets.find(market => market.id === marketId)?.label ?? 'The market'
    const next = await mutate('route-markets', currentEtag => service.routeMarkets(projectName, currentEtag, marketRoutingInput), 'Could not move this market.')
    if (next) addToast({ title: `${label} moved.`, detail: 'Its locations stayed as they were.', tone: 'positive' })
  }

  async function publishSetup(): Promise<void> {
    if (!draft || !etag || !reviewed || busyAction) return
    if (etag !== reviewed.etag || draft.baseActiveRevision !== reviewed.baseActiveRevision) {
      setActionError('The setup changed after it was checked. Wait for the new check before publishing.')
      return
    }
    setBusyAction('publish')
    setActionError(null)
    try {
      await service.publish(projectName, etag, {
        expectedActiveRevision: reviewed.baseActiveRevision,
        expectedCompiledChecksum: reviewed.compiledChecksum,
      })
      setDraftResponse({ draft: null, etag: null })
      onPublished?.()
    } catch (error) {
      if (isDraftConflict(error)) await recoverConflict('The setup changed before it could be published. Review the latest draft and publish again.')
      else setActionError(setupErrorMessage(error, 'Could not publish this setup.'))
      // What the server refused is no longer what was checked, even where the draft itself stayed the same.
      check.checkAgain()
    } finally {
      setBusyAction(null)
    }
  }

  async function discardDraft(): Promise<void> {
    if (!etag || busyAction) return
    setBusyAction('discard')
    setActionError(null)
    try {
      await service.discard(projectName, etag)
      setDraftResponse({ draft: null, etag: null })
      onPublished?.()
    } catch (error) {
      if (isDraftConflict(error)) await recoverConflict('This setup changed in another session. The latest draft is loaded.')
      else setActionError(setupErrorMessage(error, 'Could not discard these changes.'))
    } finally {
      setBusyAction(null)
    }
  }

  async function restartStaleDraft(): Promise<void> {
    if (!draft || !etag || !setup || busyAction) return
    setBusyAction('restart')
    setActionError(null)
    try {
      await service.discard(projectName, etag)
      await service.createDraft(projectName, setup.activeRevision)
      setImportDraft(importDraftFor(projectDomain))
      setSitemap(null)
      setSelectedQueryIds([])
      setAudience({ kind: 'none' })
      changeGroupMembershipCsv('')
      await loadCurrent(false)
    } catch (error) {
      if (isDraftConflict(error)) await recoverConflict('The setup changed again. Reloaded the latest draft and published setup.')
      else setActionError(setupErrorMessage(error, 'Could not restart this setup.'))
    } finally {
      setBusyAction(null)
    }
  }

  if (isLoading) {
    return (
      <section aria-label="Advanced measurement setup" className="space-y-8">
        <SetupHead />
        <div className="h-28 animate-pulse rounded-lg bg-(--card)" role="status" aria-label="Loading advanced measurement setup" />
      </section>
    )
  }

  if (loadError) {
    return (
      <section aria-label="Advanced measurement setup" className="space-y-8">
        <SetupHead />
        <Notice tone="negative" role="alert" action={<Button className={ACTION} type="button" variant="outline" onClick={() => { void loadCurrent(true) }}>Try again</Button>}>
          <p>{loadError}</p>
        </Notice>
      </section>
    )
  }

  if (!authoring || (canEdit && !etag)) {
    return (
      <section aria-label="Advanced measurement setup" className="space-y-8">
        <SetupHead />
        <p className="py-10 text-copy-15 text-secondary">{canEdit ? 'Start setup from the project Overview.' : 'No advanced setup is available to review.'}</p>
      </section>
    )
  }

  if (canEdit && draft && setup && draft.baseActiveRevision !== setup.activeRevision) {
    return (
      <section aria-label="Advanced measurement setup" className="space-y-8">
        <SetupHead />
        <Notice
          tone="caution"
          role="alert"
          action={(
            <Button className={ACTION} type="button" variant="outline" disabled={busyAction === 'restart'} onClick={() => { void restartStaleDraft() }}>
              {busyAction === 'restart' ? 'Restarting…' : 'Discard draft and restart'}
            </Button>
          )}
        >
          <p className="font-medium">This draft is based on an older published setup.</p>
          <p className="mt-1 text-secondary">Restart from the latest setup before making more changes.</p>
        </Notice>
        {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
      </section>
    )
  }

  // Without a draft this is the published setup, which was checked before it went live.
  const statuses = setupStepStatuses(authoring, allQueries, draft ? check.issues : [])

  return <UnsavedInput.Provider value={holdUnsavedInput}>
    <div className="space-y-6">
      {needsEngine ? (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-copy-15 text-secondary">
          <span>Keep drafting. Assigning queries requires an AI engine.</span>
          {engineSettingsLink ?? <span>Ask an administrator to connect one.</span>}
        </div>
      ) : null}
      {setup?.mode === 'active-v1' ? (
        <Notice tone="caution"><p>Review and publish this setup to enable class-filtered reporting.</p></Notice>
      ) : null}
      {actionError ? <div ref={actionErrorRef} className="scroll-mt-28"><Notice tone="negative" role="alert"><p>{actionError}</p></Notice></div> : null}
      {step === 'import' ? (
        <AdvancedMeasurementSetup
          currentStep="import"
          statuses={statuses}
          hasDraft={draft !== null}
          canEdit={canEdit}
          isBusy={busyAction !== null}
          onStepChange={openStep}
          onDiscard={() => { void discardDraft() }}
          pages={{
            draft: importDraft,
            onDraftChange: next => {
              setImportDraft(next)
              setSitemapError(null)
              setActionError(null)
            },
            sitemap: sitemap?.url === importDraft.sitemapUrl ? sitemap : null,
            isReading: isReadingSitemap,
            readError: sitemapError,
            onReadSitemap: () => { void readSitemap() },
            onImportFolders: () => { void importFolders() },
            onImportPattern: () => { void importPages(() => [sitemapImportInput(importDraft)]) },
            isImporting: busyAction === 'import',
            propertyCount: includedProperties.length,
            pageCount: properties.length,
            importSummary: importSummary(authoring),
            onAddProperty: addProperty,
            onContinue: () => openStep('properties'),
            isBusy: busyAction !== null,
          }}
        />
      ) : step === 'properties' ? (
        <AdvancedMeasurementSetup
          currentStep="properties"
          statuses={statuses}
          hasDraft={draft !== null}
          canEdit={canEdit}
          isBusy={busyAction !== null}
          onStepChange={openStep}
          onDiscard={() => { void discardDraft() }}
          properties={{
            properties,
            groups,
            brandNames,
            membershipImport: {
              csv: groupMembershipCsv,
              preview: groupMembershipPreview,
              isReviewing: isReviewingGroupMembership,
              isApplying: isApplyingGroupMembership,
              error: groupMembershipError,
              notice: groupMembershipNotice,
              onCsvChange: changeGroupMembershipCsv,
              onReview: reviewGroupMembership,
              onApply: applyGroupMembership,
            },
            isBusy: busyAction !== null,
            onAddProperty: addProperty,
            onSaveNames: saveNames,
            onCountNames: countNames,
            onSetIncluded: setIncluded,
            onMatchProperty: matchProperty,
            onSaveGroup: saveGroup,
            onRemoveGroup: removeGroup,
            onBack: () => openStep('import'),
            onContinue: () => openStep('queries'),
          }}
        />
      ) : step === 'queries' ? (
        <AdvancedMeasurementSetup
          currentStep="queries"
          statuses={statuses}
          hasDraft={draft !== null}
          canEdit={canEdit}
          isBusy={busyAction !== null}
          onStepChange={openStep}
          onDiscard={() => { void discardDraft() }}
          queries={{
            availability: isQueryLoading ? 'loading' : isQueryError ? 'failed' : 'ready',
            onRetryQueries,
            properties: includedProperties,
            groups,
            queries: allQueries,
            selectedQueryIds,
            onSelectedQueryIdsChange: setSelectedQueryIds,
            audience,
            onAudienceChange: setAudience,
            engines,
            engineId: assignmentEngineId,
            onEngineChange: setAssignmentEngineId,
            needsEngine,
            assignmentImpact: !needsEngine && assignmentPreview && assignmentPreviewSelectionKey === assignmentPreviewKey && assignmentPreview.draftEtag === etag
              ? assignmentImpactFor(assignmentPreview)
              : null,
            assignmentError: assignmentPreviewError && typeof assignmentPreviewError !== 'string'
              ? <>No answer engine is available for some assignments. {engineSettingsLink ?? 'Ask an administrator to connect one.'}</>
              : assignmentPreviewError,
            onRetryAssignment: () => { void retryFromLatest(setAssignmentPreviewRetry) },
            onAssign: () => { void assignSelectedQueries() },
            isAssigning: busyAction === 'assignments',
            onSetProperties: setQueryProperties,
            onUnassign: unassignQuery,
            onAddQueries: canEdit && onCreateQueries ? addQueries : undefined,
            onAddQueryPerProperty: canEdit && !needsEngine && onCreateQueries ? addQueryPerProperty : undefined,
            onManageProjectQueries,
            markets,
            marketAssignments,
            marketRouting: {
              marketId,
              onMarketChange: setMarketId,
              engineId: marketEngineId,
              onEngineChange: setMarketEngineId,
              impact: marketPreview && marketPreviewSelectionKey === marketPreviewKey && marketPreview.draftEtag === etag ? marketImpactFor(marketPreview) : null,
              isPreviewing: isPreviewingMarket,
              isSaving: busyAction === 'route-markets',
              error: marketError,
              onRetry: () => { void retryFromLatest(setMarketPreviewRetry) },
              onSave: () => { void routeSelectedMarket() },
            },
            onSaveMarket: saveMarket,
            isBusy: busyAction !== null,
            onBack: () => openStep('properties'),
            onContinue: () => openStep('review'),
          }}
        />
      ) : (
        <AdvancedMeasurementSetup
          currentStep="review"
          statuses={statuses}
          hasDraft={draft !== null}
          canEdit={canEdit}
          isBusy={busyAction !== null}
          onStepChange={openStep}
          onDiscard={() => { void discardDraft() }}
          review={{
            statuses,
            importSummary: importSummary(authoring),
            properties,
            groups,
            queries: allQueries,
            brandNames,
            check: isQueryError ? 'failed' : check.state,
            onCheckAgain: () => {
              if (isQueryError) onRetryQueries?.()
              else check.checkAgain()
            },
            issues: check.issues ?? [],
            eachRun: reviewed?.eachRun ?? null,
            changes: reviewed && publishedChanges(reviewed, publishedPlan),
            onSaveNames: saveNames,
            onCountNames: countNames,
            onEditStep: openStep,
            sweepActive,
            canPublish: reviewed !== null && !busyAction && !sweepActive,
            isPublishing: busyAction === 'publish',
            isBusy: busyAction !== null,
            onPublish: () => { void publishSetup() },
            onBack: () => openStep('queries'),
          }}
        />
      )}
    </div>
    {unsavedInput.dialog}
  </UnsavedInput.Provider>
}
