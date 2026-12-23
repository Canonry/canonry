import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { Link, useRouter } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  BarChart3,
  Globe,
  MapPin,
  Search,
  Server,
  Tag,
} from 'lucide-react'
import {
  formatLocaleLabel,
  formatRunErrorOneLine,
  measurementConfigSchema,
  parseRunError,
  RunKinds,
  SeoAvailability,
  type RunKind,
  type SeoCapability,
  type SeoQuote,
  type WebAnalyticsProviderDescriptor,
} from '@canonry/canonry-contracts'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import {
  deleteApiV1ProjectsByNameWebAnalyticsConnectionsByProvider,
  patchApiV1ProjectsByName,
  postApiV1ProjectsByNameWebAnalyticsConnect,
} from '@canonry/canonry-api-client'
import {
  deleteApiV1ProjectsByNameGbpConnectionMutation,
  deleteApiV1ProjectsByNameGoogleAdsConnectionMutation,
  deleteApiV1ProjectsByNameGtmConnectionMutation,
  getApiV1ProjectsByNameBingSitesOptions,
  getApiV1ProjectsByNameBingStatusOptions,
  getApiV1ProjectsByNameGaPropertiesOptions,
  getApiV1ProjectsByNameGaStatusOptions,
  getApiV1ProjectsByNameGbpAccountsOptions,
  getApiV1ProjectsByNameGbpLocationsOptions,
  getApiV1ProjectsByNameGoogleAdsCustomersOptions,
  getApiV1ProjectsByNameGoogleAdsStatusOptions,
  getApiV1ProjectsByNameGoogleConnectionsOptions,
  getApiV1ProjectsByNameGooglePropertiesOptions,
  getApiV1ProjectsByNameGtmAccountsByAccountIdContainersByContainerIdWorkspacesOptions,
  getApiV1ProjectsByNameGtmAccountsByAccountIdContainersOptions,
  getApiV1ProjectsByNameGtmAccountsOptions,
  getApiV1ProjectsByNameGtmStatusOptions,
  getApiV1ProjectsByNameQueryKey,
  getApiV1ProjectsByNameRunsOptions,
  getApiV1ProjectsByNameSeoContextOptions,
  getApiV1ProjectsByNameSeoOverviewOptions,
  getApiV1ProjectsByNameSeoProfilesOptions,
  getApiV1ProjectsByNameWebAnalyticsStatusOptions,
  getApiV1ProjectsQueryKey,
  getApiV1WebAnalyticsProvidersOptions,
  postApiV1ProjectsByNameGbpLocationsDiscoverMutation,
  postApiV1ProjectsByNameGbpSyncMutation,
  postApiV1ProjectsByNameGoogleAdsOauthConnectMutation,
  postApiV1ProjectsByNameGoogleAdsSyncMutation,
  postApiV1ProjectsByNameGtmOauthConnectMutation,
  postApiV1ProjectsByNameGtmSyncMutation,
  postApiV1ProjectsByNameSeoRefreshIntentsMutation,
  postApiV1ProjectsByNameSeoSyncMutation,
  putApiV1ProjectsByNameGbpLocationsByLocationNameSelectionMutation,
  putApiV1ProjectsByNameGoogleAdsSelectionMutation,
  putApiV1ProjectsByNameGtmSelectionMutation,
} from '@canonry/canonry-api-client/react-query'

import {
  apiErrorDetails,
  bingConnect,
  bingDisconnect,
  bingSetSite,
  connectGa,
  disconnectGa,
  fetchSettings,
  googleDisconnect,
  heyClient,
  invokeWeb,
  isEmbed,
  isPublicDemo,
  saveGoogleProperty,
  triggerBingSync,
  type ApiProject,
  type ProjectSettingsPatch,
} from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { startGoogleOAuthPopup } from '../../lib/google-oauth-popup.js'
import { getRunTrackerState, subscribeRunTracker, trackRun } from '../../lib/run-tracker-store.js'
import { addToast } from '../../lib/toast-store.js'
import { useTriggerGscSync } from '../../queries/mutations.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { useServerTrafficSources } from '../../queries/server-traffic.js'
import { Drawer } from '../layout/Drawer.js'
import { ConnectSourceDrawer } from '../server-traffic/ConnectSourceDrawer.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
import { Field, Fields, Saves, SettingRow, SettingSection, Tick, Ticks } from '../shared/SettingRows.js'

const OUTLINE_BTN_CLASS =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50'

const TEXT_DANGER_BTN_CLASS =
  'inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg px-2 text-copy-15-strong text-negative hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50'

const PRIMARY_BTN_CLASS =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50'

const FEEDS = {
  seo: 'Feeds SEO',
  gsc: 'Feeds Search engines',
  ga: 'Feeds Activity',
  amp: 'Feeds Activity',
  bing: 'Feeds Search engines',
  gbp: 'Feeds Local presence',
  ads: 'Feeds Conversions',
  gtm: 'Feeds Conversions',
  logs: 'Feeds Server traffic and Journeys',
} as const

const SEO_CAPABILITY_LABELS: Record<SeoCapability, string> = {
  'domain-intelligence': 'Domain overview',
  'market-rankings': 'Market rankings',
  'ranked-keywords': 'Ranked searches',
  'keyword-gaps': 'Search gaps',
  'competitor-discovery': 'Search competitors',
  'keyword-metrics': 'Search demand',
}

/** `undefined` is a date that has not loaded, so it prints nothing. */
function updatedLabel(iso: string | null | undefined): string | undefined {
  if (iso === undefined) return undefined
  return iso ? `Updated ${formatSweepDay(iso)}` : 'No update yet'
}

function readError(query: { isError: boolean; error: unknown }): string | undefined {
  return query.isError ? extractErrorMessage(query.error) : undefined
}

function openExternalOauthPopup(url: string, onClosed: () => void): void {
  const popup = window.open(url, '_blank', 'width=600,height=700')
  if (!popup) {
    window.location.assign(url)
    return
  }
  const timer = window.setInterval(() => {
    if (!popup.closed) return
    window.clearInterval(timer)
    onClosed()
  }, 1_000)
}

function useLatestCompletedRunDate(projectName: string, kind: RunKind, enabled: boolean): string | null | undefined {
  const query = useQuery({
    ...getApiV1ProjectsByNameRunsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { kind, status: 'completed', limit: 1 },
    }),
    enabled: Boolean(projectName) && enabled,
    staleTime: 30_000,
    retry: false,
  })
  return query.data ? query.data[0]?.finishedAt ?? null : undefined
}

export interface ProjectConnectionsTabProps {
  project: Pick<ApiProject, 'id' | 'name' | 'country' | 'language' | 'configRevision' | 'measurement'>
  onUpdateProject?: (projectName: string, updates: ProjectSettingsPatch) => Promise<void>
  openRowId?: string | null
  onOpenRowChange?: (rowId: string | null) => void
}

export function ProjectConnectionsTab({
  project,
  onUpdateProject: _onUpdateProject,
  openRowId,
  onOpenRowChange,
}: ProjectConnectionsTabProps) {
  const projectName = project.name
  const queryClient = useQueryClient()
  const { canWrite, isAdmin } = useAccount()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const editable = canWrite && !embed && !demo
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  const fieldId = useId()

  const [localOpen, setLocalOpen] = useState<string | null>(null)
  const currentOpen = openRowId !== undefined ? openRowId : localOpen
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({})

  const setRowOpen = (rowId: string, nextOpen: boolean, restoreFocus = false) => {
    const next = nextOpen ? rowId : null
    if (!nextOpen && restoreFocus) {
      queueMicrotask(() => buttonRefs.current[rowId]?.focus())
    }
    setConfirmDisconnect(null)
    setChangingProperty(null)
    setActionError(null)
    setActionNotice(null)
    if (openRowId === undefined) setLocalOpen(next)
    onOpenRowChange?.(next)
  }

  const [confirmDisconnect, setConfirmDisconnect] = useState<string | null>(null)
  const [changingProperty, setChangingProperty] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [actionNotice, setActionNotice] = useState<string | null>(null)

  const trackerState = useSyncExternalStore(subscribeRunTracker, getRunTrackerState, getRunTrackerState)
  const hasActiveRun = (kind: RunKind) => Object.values(trackerState.runs).some(
    run => run.projectId === project.id && run.kind === kind,
  )

  // --- Shared connection status reads ---
  const settingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    staleTime: 60_000,
    enabled: isAdmin && !embed,
    retry: false,
  })
  const googleConfigured = Boolean(settingsQuery.data?.google?.configured)

  const googleConnectionsQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleConnectionsOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !embed,
    retry: false,
  })
  const googleConnections = googleConnectionsQuery.data ?? []
  const gscConn = googleConnections.find(conn => conn.connectionType === 'gsc')
  const gbpConn = googleConnections.find(conn => conn.connectionType === 'gbp')

  const gaStatusOptions = getApiV1ProjectsByNameGaStatusOptions({ client: heyClient, path: { name: projectName } })
  const gaStatusQuery = useQuery({
    ...gaStatusOptions,
    enabled: !embed,
    retry: false,
  })
  const gaStatus = gaStatusQuery.data
  const gaConnected = gaStatus?.connected === true
  const gaGrantExists = googleConnections.some(conn => conn.connectionType === 'ga4')

  const bingStatusQuery = useQuery({
    ...getApiV1ProjectsByNameBingStatusOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !embed,
    retry: false,
  })
  const bingConnected = bingStatusQuery.data?.connected === true

  const googleAdsStatusQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleAdsStatusOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !embed,
    retry: false,
  })
  const googleAdsStatus = googleAdsStatusQuery.data
  const googleAdsConnected = Boolean(googleAdsStatus && googleAdsStatus.status !== 'not-connected')

  const gtmStatusQuery = useQuery({
    ...getApiV1ProjectsByNameGtmStatusOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !embed,
    retry: false,
  })
  const gtmStatus = gtmStatusQuery.data
  const gtmConnected = Boolean(gtmStatus && gtmStatus.status !== 'not-connected')

  const webAnalyticsCatalogQuery = useQuery({
    ...getApiV1WebAnalyticsProvidersOptions({ client: heyClient }),
    enabled: !embed && !demo,
    retry: false,
  })
  const webAnalyticsStatusQuery = useQuery({
    ...getApiV1ProjectsByNameWebAnalyticsStatusOptions({
      client: heyClient,
      path: { name: projectName },
      query: { includeConflicts: editable },
    }),
    enabled: !embed && !demo,
    retry: false,
  })
  const webAnalyticsProviders = webAnalyticsCatalogQuery.data?.providers ?? []
  const webAnalyticsConnections = webAnalyticsStatusQuery.data?.connections ?? []

  const trafficSourcesQuery = useServerTrafficSources(embed ? null : projectName)
  const trafficSources = trafficSourcesQuery.data?.sources ?? []

  const seoContextQuery = useQuery({
    ...getApiV1ProjectsByNameSeoContextOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !embed,
    retry: false,
  })
  const seoProfilesQuery = useQuery({
    ...getApiV1ProjectsByNameSeoProfilesOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !embed,
    retry: false,
  })
  const primarySeoProfile = seoProfilesQuery.data?.profiles[0]
  const seoOverviewQuery = useQuery({
    ...getApiV1ProjectsByNameSeoOverviewOptions({
      client: heyClient,
      path: { name: projectName },
      query: { profileId: primarySeoProfile?.id ?? '' },
    }),
    enabled: Boolean(primarySeoProfile) && !embed,
    retry: false,
  })
  const seoConnected = (seoProfilesQuery.data?.profiles.length ?? 0) > 0

  // A source counts as not connected only once its own status says so. Until then, or when
  // that read fails, a Connect button could replace a connection that works.
  const statusReads = [
    { names: ['Google Search Console', 'Google Business Profile'], query: googleConnectionsQuery },
    { names: ['Google Analytics'], query: gaStatusQuery },
    { names: ['Bing Webmaster Tools'], query: bingStatusQuery },
    { names: ['Google Ads'], query: googleAdsStatusQuery },
    { names: ['Google Tag Manager'], query: gtmStatusQuery },
    { names: ['Web analytics'], query: webAnalyticsStatusQuery },
    { names: ['Web analytics providers'], query: webAnalyticsCatalogQuery },
    { names: ['Server logs'], query: trafficSourcesQuery },
    { names: ['Search data'], query: seoProfilesQuery },
  ]
  const statusesLoading = statusReads.some(({ query }) => query.isLoading)
  const failedStatusReads = statusReads.filter(({ query }) => query.isError && query.data === undefined)

  // --- Latest completed run timestamps per connected source ---
  const gscFinishedAt = useLatestCompletedRunDate(projectName, RunKinds['gsc-sync'], Boolean(gscConn))
  const gaFinishedAt = useLatestCompletedRunDate(projectName, RunKinds['ga-sync'], gaConnected)
  const bingFinishedAt = useLatestCompletedRunDate(projectName, RunKinds['bing-sync'], bingConnected)
  const gbpFinishedAt = useLatestCompletedRunDate(projectName, RunKinds['gbp-sync'], Boolean(gbpConn))
  const adsFinishedAt = useLatestCompletedRunDate(projectName, RunKinds['google-ads-sync'], googleAdsConnected)
  const gtmFinishedAt = useLatestCompletedRunDate(projectName, RunKinds['gtm-sync'], gtmConnected)
  const waFinishedAt = useLatestCompletedRunDate(
    projectName,
    RunKinds['web-analytics-sync'],
    webAnalyticsConnections.length > 0,
  )

  // --- GSC state & mutations ---
  const [gscSelectedProp, setGscSelectedProp] = useState(gscConn?.propertyId ?? '')
  useEffect(() => {
    setGscSelectedProp(gscConn?.propertyId ?? '')
  }, [gscConn?.propertyId])
  const gscPropertiesQuery = useQuery({
    ...getApiV1ProjectsByNameGooglePropertiesOptions({ client: heyClient, path: { name: projectName } }),
    enabled: Boolean(gscConn) && isAdmin && (changingProperty === 'c-gsc' || !gscConn?.propertyId) && !embed,
    retry: false,
  })
  const triggerGscSync = useTriggerGscSync()
  const [gscBusy, setGscBusy] = useState(false)

  // --- GA4 state ---
  const [gaPropertyInput, setGaPropertyInput] = useState(gaStatus?.propertyId ?? '')
  const [gaServiceMode, setGaServiceMode] = useState(false)
  const [gaKeyJson, setGaKeyJson] = useState<string | null>(null)
  const [gaKeyFileName, setGaKeyFileName] = useState<string | null>(null)
  const [leadEventsDraft, setLeadEventsDraft] = useState((project.measurement?.leadEventNames ?? ['generate_lead']).join(', '))
  const [leadEventsError, setLeadEventsError] = useState<string | undefined>(undefined)
  const [gaBusy, setGaBusy] = useState(false)
  const gaFileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setLeadEventsDraft((project.measurement?.leadEventNames ?? ['generate_lead']).join(', '))
  }, [project.measurement?.leadEventNames])

  const gaPropertiesQuery = useQuery({
    ...getApiV1ProjectsByNameGaPropertiesOptions({ client: heyClient, path: { name: projectName } }),
    enabled: isAdmin && !embed && (gaConnected || gaGrantExists),
    retry: false,
  })
  const gaMatchedProperty = (gaPropertiesQuery.data?.properties ?? []).find(
    prop => prop.propertyId === gaStatus?.propertyId,
  )
  const gaValueLabel = gaMatchedProperty
    ? `${gaMatchedProperty.displayName} (${gaMatchedProperty.propertyId})`
    : gaStatus?.propertyId || 'Connected'

  // --- Bing state ---
  const [bingApiKey, setBingApiKey] = useState('')
  const [bingSelectedSite, setBingSelectedSite] = useState(bingStatusQuery.data?.siteUrl ?? '')
  const [bingBusy, setBingBusy] = useState(false)
  useEffect(() => {
    setBingSelectedSite(bingStatusQuery.data?.siteUrl ?? '')
  }, [bingStatusQuery.data?.siteUrl])
  const bingSitesQuery = useQuery({
    ...getApiV1ProjectsByNameBingSitesOptions({ client: heyClient, path: { name: projectName } }),
    enabled: bingConnected && isAdmin && (changingProperty === 'c-bing' || !bingStatusQuery.data?.siteUrl) && !embed,
    retry: false,
  })

  // --- GBP state & mutations ---
  const gbpLocationsQuery = useQuery({
    ...getApiV1ProjectsByNameGbpLocationsOptions({ client: heyClient, path: { name: projectName } }),
    enabled: Boolean(gbpConn) && !embed,
    retry: false,
  })
  const gbpLocations = gbpLocationsQuery.data?.locations ?? []
  const awaitingGbpDiscovery = Boolean(gbpConn) && gbpLocationsQuery.data !== undefined && gbpLocations.length === 0
  const gbpAccountsQuery = useQuery({
    ...getApiV1ProjectsByNameGbpAccountsOptions({ client: heyClient, path: { name: projectName } }),
    enabled: Boolean(gbpConn) && isAdmin && currentOpen === 'c-gbp' && !embed,
    retry: false,
  })
  const [gbpSelectedAccount, setGbpSelectedAccount] = useState('')
  const [gbpDraftSelected, setGbpDraftSelected] = useState<Record<string, boolean>>({})
  const gbpLocationsKey = gbpLocations.map(l => `${l.locationName}:${l.selected}`).join('|')
  useEffect(() => {
    setGbpDraftSelected(Object.fromEntries(gbpLocations.map(l => [l.locationName, l.selected])))
  }, [gbpLocationsKey])

  const gbpDiscoverMutation = useMutation({
    ...postApiV1ProjectsByNameGbpLocationsDiscoverMutation(),
    onSuccess: data => {
      void invalidateProjectQueryDomain(queryClient, 'gbp')
      addToast({
        title: 'Business Profile locations discovered',
        detail: `${data.totalDiscovered} found, ${data.totalSelected} tracked.`,
        tone: 'neutral',
      })
    },
  })
  const gbpSelectionMutation = useMutation({
    ...putApiV1ProjectsByNameGbpLocationsByLocationNameSelectionMutation(),
    onSuccess: () => void invalidateProjectQueryDomain(queryClient, 'gbp'),
  })
  const gbpSyncMutation = useMutation({
    ...postApiV1ProjectsByNameGbpSyncMutation(),
    onSuccess: data => {
      trackRun({
        id: data.runId,
        projectId: project.id,
        kind: RunKinds['gbp-sync'],
        projectLabel: projectName,
        sourceAction: 'gbp-sync',
      })
      addToast({
        title: 'Business Profile sync started',
        detail: `${projectName} will refresh when the sync completes.`,
        tone: 'neutral',
      })
    },
  })
  const gbpDisconnectMutation = useMutation({
    ...deleteApiV1ProjectsByNameGbpConnectionMutation(),
    meta: { skipGlobalErrorToast: true },
    onSuccess: () => {
      setConfirmDisconnect(null)
      void invalidateProjectQueryDomain(queryClient, 'google')
      void invalidateProjectQueryDomain(queryClient, 'gbp')
    },
  })
  const gbpDisconnectDetails = apiErrorDetails(gbpDisconnectMutation.error)
  const gbpSharedDisconnect = gbpDisconnectDetails?.reason === 'gbp-shared-disconnect-unconfirmed'
    && typeof gbpDisconnectDetails.confirmShared === 'string'
    && Array.isArray(gbpDisconnectDetails.affectedProjects)
    ? {
        confirmation: gbpDisconnectDetails.confirmShared,
        projects: gbpDisconnectDetails.affectedProjects.filter((p): p is string => typeof p === 'string'),
      }
    : null

  // --- Google Ads state & mutations ---
  const [adsDevToken, setAdsDevToken] = useState('')
  const [adsCustomerId, setAdsCustomerId] = useState('')
  const [adsLoginCustomerId, setAdsLoginCustomerId] = useState('')
  const adsCustomersQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleAdsCustomersOptions({ client: heyClient, path: { name: projectName } }),
    enabled: googleAdsConnected && (changingProperty === 'c-ads' || googleAdsStatus?.status === 'selection-required') && !embed,
    retry: false,
  })
  useEffect(() => {
    if (googleAdsStatus?.connection?.selection.customerId) {
      setAdsCustomerId(googleAdsStatus.connection.selection.customerId)
      setAdsLoginCustomerId(googleAdsStatus.connection.selection.loginCustomerId ?? '')
    }
  }, [googleAdsStatus?.connection?.selection.customerId, googleAdsStatus?.connection?.selection.loginCustomerId])

  const adsOauthMutation = useMutation({
    ...postApiV1ProjectsByNameGoogleAdsOauthConnectMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })
  const adsSelectionMutation = useMutation({
    ...putApiV1ProjectsByNameGoogleAdsSelectionMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })
  const adsSyncMutation = useMutation({
    ...postApiV1ProjectsByNameGoogleAdsSyncMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })
  const adsDisconnectMutation = useMutation({
    ...deleteApiV1ProjectsByNameGoogleAdsConnectionMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })

  // --- GTM state & mutations ---
  const [gtmAccountId, setGtmAccountId] = useState('')
  const [gtmContainerId, setGtmContainerId] = useState('')
  const [gtmWorkspaceId, setGtmWorkspaceId] = useState('')
  useEffect(() => {
    if (gtmStatus?.selection) {
      setGtmAccountId(gtmStatus.selection.accountId ?? '')
      setGtmContainerId(gtmStatus.selection.containerId ?? '')
      setGtmWorkspaceId(gtmStatus.selection.workspaceId ?? '')
    }
  }, [gtmStatus?.selection])
  const gtmSelectActive = gtmConnected && (changingProperty === 'c-gtm' || gtmStatus?.status === 'selection-required') && !embed
  const gtmAccountsQuery = useQuery({
    ...getApiV1ProjectsByNameGtmAccountsOptions({ client: heyClient, path: { name: projectName } }),
    enabled: gtmSelectActive,
    retry: false,
  })
  const gtmContainersQuery = useQuery({
    ...getApiV1ProjectsByNameGtmAccountsByAccountIdContainersOptions({
      client: heyClient,
      path: { name: projectName, accountId: gtmAccountId },
    }),
    enabled: gtmSelectActive && Boolean(gtmAccountId),
    retry: false,
  })
  const gtmWorkspacesQuery = useQuery({
    ...getApiV1ProjectsByNameGtmAccountsByAccountIdContainersByContainerIdWorkspacesOptions({
      client: heyClient,
      path: { name: projectName, accountId: gtmAccountId, containerId: gtmContainerId },
    }),
    enabled: gtmSelectActive && Boolean(gtmAccountId) && Boolean(gtmContainerId),
    retry: false,
  })
  const gtmOauthMutation = useMutation({
    ...postApiV1ProjectsByNameGtmOauthConnectMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })
  const gtmSelectionMutation = useMutation({
    ...putApiV1ProjectsByNameGtmSelectionMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })
  const gtmSyncMutation = useMutation({
    ...postApiV1ProjectsByNameGtmSyncMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })
  const gtmDisconnectMutation = useMutation({
    ...deleteApiV1ProjectsByNameGtmConnectionMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })

  // --- Server logs drawer ---
  const [trafficDrawerOpen, setTrafficDrawerOpen] = useState(false)

  // --- Web analytics state ---
  const [waFields, setWaFields] = useState<Record<string, string>>({})
  const [waBusy, setWaBusy] = useState(false)

  // --- SEO refresh review drawer ---
  const [seoReview, setSeoReview] = useState<SeoQuote | null>(null)
  const seoIntentMutation = useMutation({ ...postApiV1ProjectsByNameSeoRefreshIntentsMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const seoSyncMutation = useMutation({ ...postApiV1ProjectsByNameSeoSyncMutation({ client: heyClient }), meta: { skipGlobalErrorToast: true } })
  const seoPendingIdempotency = useRef<string | null>(null)

  async function refreshAllConnections() {
    await Promise.all([
      invalidateProjectQueryDomain(queryClient, 'google'),
      invalidateProjectQueryDomain(queryClient, 'ga'),
      invalidateProjectQueryDomain(queryClient, 'gbp'),
      invalidateProjectQueryDomain(queryClient, 'bing'),
      googleAdsStatusQuery.refetch(),
      gtmStatusQuery.refetch(),
      webAnalyticsStatusQuery.refetch(),
    ])
  }

  // --- Handlers ---
  async function handleStartGooglePopup(type: 'gsc' | 'ga4' | 'gbp') {
    if (!editable) return
    setActionError(null)
    setActionNotice(null)
    try {
      const opened = await startGoogleOAuthPopup(projectName, type, () => {
        setActionNotice('Refreshing Google access…')
        void refreshAllConnections().finally(() => setActionNotice(null))
      })
      if (opened === 'popup') {
        setActionNotice('Finish signing in with Google in the popup window.')
      }
    } catch (err) {
      setActionError(extractErrorMessage(err))
    }
  }

  async function handleSaveGscProperty() {
    if (!editable || !gscSelectedProp) return
    setGscBusy(true)
    setActionError(null)
    try {
      await saveGoogleProperty(projectName, 'gsc', gscSelectedProp)
      await invalidateProjectQueryDomain(queryClient, 'google')
      await invalidateProjectQueryDomain(queryClient, 'gsc')
      setChangingProperty(null)
      addToast({ title: 'Saved', detail: `Search Console linked to ${gscSelectedProp}.`, tone: 'positive' })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    } finally {
      setGscBusy(false)
    }
  }

  async function handleSaveGaLeadEvents() {
    if (!editable || gaBusy) return
    const names = leadEventsDraft.split(/[\n,]/).map(item => item.trim()).filter(Boolean)
    const parsed = measurementConfigSchema.shape.leadEventNames.safeParse(names)
    if (!parsed.success) {
      setLeadEventsError(parsed.error.issues[0]?.message ?? 'Enter valid GA4 event names.')
      return
    }
    setLeadEventsError(undefined)
    setGaBusy(true)
    setActionError(null)
    try {
      const updated = await invokeWeb<ApiProject>(() =>
        patchApiV1ProjectsByName({
          client: heyClient,
          path: { name: projectName },
          body: {
            expectedConfigRevision: project.configRevision,
            measurement: {
              marketingHosts: project.measurement?.marketingHosts ?? [],
              brandTerms: project.measurement?.brandTerms ?? [],
              leadEventNames: parsed.data,
              ...(project.measurement?.countKeyEvents !== undefined
                ? { countKeyEvents: project.measurement.countKeyEvents }
                : {}),
            },
          },
        }),
      )
      queryClient.setQueryData(
        getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: projectName } }),
        updated,
      )
      queryClient.setQueryData<ApiProject[]>(
        getApiV1ProjectsQueryKey({ client: heyClient }),
        items => items?.map(item => (item.name === updated.name ? updated : item)),
      )
      setRowOpen('c-ga', false, true)
      addToast({ title: 'Saved', detail: 'Lead event names updated.', tone: 'positive' })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    } finally {
      setGaBusy(false)
    }
  }

  async function handleConnectGa() {
    const id = gaPropertyInput.trim()
    if (!editable || !/^\d+$/.test(id) || gaBusy) return
    setGaBusy(true)
    setActionError(null)
    try {
      await connectGa(projectName, {
        propertyId: id,
        ...(gaServiceMode && gaKeyJson ? { keyJson: gaKeyJson } : {}),
        ...(gaStatus?.revision ? { expectedRevision: gaStatus.revision } : {}),
      })
      setGaKeyJson(null)
      setGaKeyFileName(null)
      setChangingProperty(null)
      await refreshAllConnections()
      setRowOpen('c-ga', false, true)
      addToast({ title: 'Google Analytics connected', detail: `Property ${id} connected.`, tone: 'positive' })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    } finally {
      setGaBusy(false)
    }
  }

  async function handleSaveGbpPlaces() {
    if (!editable || gbpLocations.length === 0) return
    const changed = gbpLocations.filter(loc => Boolean(gbpDraftSelected[loc.locationName]) !== loc.selected)
    if (changed.length === 0) {
      setRowOpen('c-gbp', false, true)
      return
    }
    setActionError(null)
    try {
      for (const loc of changed) {
        await gbpSelectionMutation.mutateAsync({
          client: heyClient,
          path: { name: projectName, locationName: loc.locationName },
          body: { selected: Boolean(gbpDraftSelected[loc.locationName]) },
        })
      }
      setRowOpen('c-gbp', false, true)
      addToast({ title: 'Saved', detail: 'Business Profile places updated.', tone: 'positive' })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    }
  }

  async function handleStartGoogleAdsOauth() {
    if (!editable) return
    setActionError(null)
    try {
      const result = await adsOauthMutation.mutateAsync({
        path: { name: projectName },
        body: {
          provider: 'google-ads',
          ...(adsDevToken.trim() ? { developerToken: adsDevToken.trim() } : {}),
        },
      })
      setAdsDevToken('')
      setActionNotice('Finish Google Ads sign-in in the popup window.')
      openExternalOauthPopup(result.authorizationUrl, () => {
        setActionNotice(null)
        void googleAdsStatusQuery.refetch()
      })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    }
  }

  async function handleStartGtmOauth() {
    if (!editable) return
    setActionError(null)
    try {
      const result = await gtmOauthMutation.mutateAsync({
        path: { name: projectName },
        body: { provider: 'gtm' },
      })
      setActionNotice('Finish Tag Manager sign-in in the popup window.')
      openExternalOauthPopup(result.authorizationUrl, () => {
        setActionNotice(null)
        void gtmStatusQuery.refetch()
      })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    }
  }

  async function handleConnectWebAnalytics(descriptor: WebAnalyticsProviderDescriptor) {
    if (!editable || waBusy) return
    setWaBusy(true)
    setActionError(null)
    try {
      const existing = webAnalyticsConnections.find(c => c.provider === descriptor.id)
      const credentials = Object.fromEntries(
        descriptor.credentials.flatMap(f => {
          const val = (waFields[`${descriptor.id}.credentials.${f.key}`] ?? '').trim()
          return val ? [[f.key, val] as const] : []
        }),
      )
      const settings = Object.fromEntries(
        descriptor.settings.flatMap(f => {
          const val = (waFields[`${descriptor.id}.settings.${f.key}`] ?? '').trim()
          return val ? [[f.key, val] as const] : []
        }),
      )
      await postApiV1ProjectsByNameWebAnalyticsConnect({
        client: heyClient,
        path: { name: projectName },
        body: {
          provider: descriptor.id,
          expectedRevision: existing ? existing.revision : 'absent',
          credentials,
          settings,
        },
        throwOnError: true,
      })
      setWaFields({})
      await invalidateProjectQueryDomain(queryClient, 'webAnalytics', { projectName })
      setRowOpen(`c-wa-${descriptor.id}`, false, true)
      addToast({ title: `${descriptor.displayName} connected`, tone: 'positive' })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    } finally {
      setWaBusy(false)
    }
  }

  async function handleDisconnectWebAnalytics(providerId: string, revision: string, label: string) {
    if (!editable || waBusy) return
    setWaBusy(true)
    setActionError(null)
    try {
      await deleteApiV1ProjectsByNameWebAnalyticsConnectionsByProvider({
        client: heyClient,
        path: { name: projectName, provider: providerId },
        query: { expectedRevision: revision },
        throwOnError: true,
      })
      setConfirmDisconnect(null)
      await invalidateProjectQueryDomain(queryClient, 'webAnalytics', { projectName })
      addToast({ title: `${label} disconnected`, tone: 'neutral' })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    } finally {
      setWaBusy(false)
    }
  }

  async function handleOpenSeoReview() {
    if (!primarySeoProfile || !editable) return
    setActionError(null)
    try {
      const quote = await seoIntentMutation.mutateAsync({
        path: { name: projectName },
        body: { profileId: primarySeoProfile.id },
      })
      if (quote.availability !== SeoAvailability.ready) {
        setActionError(quote.reason ?? 'Search data cannot be updated right now.')
        return
      }
      seoPendingIdempotency.current = crypto.randomUUID()
      setSeoReview(quote)
    } catch (err) {
      setActionError(extractErrorMessage(err))
    }
  }

  async function handleConfirmSeoRefresh() {
    if (!seoReview || !seoPendingIdempotency.current || !editable) return
    try {
      const run = await seoSyncMutation.mutateAsync({
        path: { name: projectName },
        body: { quoteToken: seoReview.token, idempotencyKey: seoPendingIdempotency.current },
      })
      seoPendingIdempotency.current = null
      setSeoReview(null)
      trackRun({
        id: run.id,
        projectId: run.projectId,
        projectName,
        projectLabel: projectName,
        kind: RunKinds['seo-sync'],
        sourceAction: 'seo-sync',
        lastAnnouncedStatus: run.status,
      })
      void invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
      addToast({ title: 'Search data update started', tone: 'neutral' })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    }
  }

  // Determine which web-analytics providers are connected vs not connected
  const connectedWebAnalyticsProviders = webAnalyticsConnections.map(conn => ({
    conn,
    descriptor: webAnalyticsProviders.find(p => p.id === conn.provider),
  }))
  const notConnectedWebAnalyticsProviders = webAnalyticsStatusQuery.data
    ? webAnalyticsProviders.filter(provider => !webAnalyticsConnections.some(conn => conn.provider === provider.id))
    : []
  const gscNotConnected = Boolean(googleConnectionsQuery.data) && !gscConn
  const gbpNotConnected = Boolean(googleConnectionsQuery.data) && !gbpConn
  const gaNotConnected = Boolean(gaStatus) && !gaConnected
  const bingNotConnected = Boolean(bingStatusQuery.data) && !bingConnected
  const googleAdsNotConnected = Boolean(googleAdsStatus) && !googleAdsConnected
  const gtmNotConnected = Boolean(gtmStatus) && !gtmConnected
  const logsNotConnected = Boolean(trafficSourcesQuery.data) && trafficSources.length === 0
  const seoNotConnected = Boolean(seoProfilesQuery.data) && !seoConnected

  const hasAnyConnected = Boolean(
    gscConn
    || gaConnected
    || bingConnected
    || gbpConn
    || googleAdsConnected
    || gtmConnected
    || connectedWebAnalyticsProviders.length > 0
    || trafficSources.length > 0
    || seoConnected,
  )

  // The public demo cannot read web analytics, so it names Amplitude without a status.
  const hasAnyNotConnected = gscNotConnected
    || gaNotConnected
    || notConnectedWebAnalyticsProviders.length > 0
    || demo
    || bingNotConnected
    || gbpNotConnected
    || googleAdsNotConnected
    || gtmNotConnected
    || logsNotConnected
    || seoNotConnected

  const trackedGbpLocations = gbpLocations.filter(l => l.selected)
  const gbpSummaryValue = trackedGbpLocations.length > 0
    ? trackedGbpLocations.slice(0, 2).map(l => l.displayName).join(', ')
      + (trackedGbpLocations.length > 2 ? ` and ${trackedGbpLocations.length - 2} more` : '')
    : gbpLocations[0]?.accountName || gbpConn?.domain || 'Connected'

  const adsCustomerLabel = googleAdsStatus?.status === 'connected'
    ? (googleAdsStatus.selectedCustomer.descriptiveName ?? `Customer ${googleAdsStatus.selectedCustomer.customerId}`)
    : googleAdsStatus?.connection?.selection.customerId
      ? `Customer ${googleAdsStatus.connection.selection.customerId}`
      : 'Needs customer'

  const gtmContainerLabel = gtmStatus?.selection?.containerId
    ? `Container ${gtmStatus.selection.containerId}`
    : 'Needs container'

  const countryName = formatLocaleLabel(project.country, project.language).split(' · ')[0] || project.country
  const seoEvidenceAt = seoOverviewQuery.data ? seoOverviewQuery.data.evidenceRun?.finishedAt ?? null : undefined
  const primarySeoConnection = seoContextQuery.data?.connections.find(c => c.id === primarySeoProfile?.connectionId)

  return (
    <>
      {failedStatusReads.length > 0 ? (
        <div role="alert" className="mb-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          <p className="text-copy-14 text-negative">
            Could not load {failedStatusReads.flatMap(read => read.names).join(', ')}: {extractErrorMessage(failedStatusReads[0]!.query.error)}
          </p>
          <button
            type="button"
            onClick={() => { for (const { query } of failedStatusReads) void query.refetch() }}
            className={OUTLINE_BTN_CLASS}
          >
            Try again
          </button>
        </div>
      ) : null}

      {hasAnyConnected ? (
        <SettingSection id="connected-sources" title="Connected">
          {gscConn ? (
            <SettingRow
              id="c-gsc"
              name="Google Search Console"
              mark={<ConnectionMark id="google" fallback={Globe} />}
              value={gscConn.propertyId || 'Needs property'}
              quiet={updatedLabel(gscFinishedAt)}
              open={currentOpen === 'c-gsc'}
              onToggle={next => setRowOpen('c-gsc', next)}
              buttonRef={el => { buttonRefs.current['c-gsc'] = el }}
            >
              <p>{FEEDS.gsc}</p>
              {(changingProperty === 'c-gsc' || !gscConn.propertyId) && editable && isAdmin ? (
                <Fields>
                  <Field label="Property" htmlFor={`${fieldId}-gsc-prop`} error={readError(gscPropertiesQuery)}>
                    <select
                      id={`${fieldId}-gsc-prop`}
                      disabled={gscPropertiesQuery.isPending || gscBusy}
                      value={gscSelectedProp}
                      onChange={event => setGscSelectedProp(event.target.value)}
                    >
                      <option value="">
                        {gscPropertiesQuery.isPending ? 'Loading properties…' : 'Choose a website'}
                      </option>
                      {(gscPropertiesQuery.data?.sites ?? []).map(site => (
                        <option key={site.siteUrl} value={site.siteUrl}>
                          {site.siteUrl} · {site.permissionLevel}
                        </option>
                      ))}
                    </select>
                  </Field>
                </Fields>
              ) : null}

              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}

              {editable && isAdmin && confirmDisconnect === 'c-gsc' ? (
                <>
                  <p>
                    Disconnects Google Search Console for {projectName} and for every other project on its domain. The saved history is kept, and returns when you select the same property again.
                  </p>
                  <Saves
                    destructive
                    primaryLabel={gscBusy ? 'Disconnecting…' : 'Disconnect'}
                    saving={gscBusy}
                    onSave={asyncHandler(async () => {
                      setGscBusy(true)
                      try {
                        await googleDisconnect(projectName, 'gsc')
                        setConfirmDisconnect(null)
                        await invalidateProjectQueryDomain(queryClient, 'google')
                        await invalidateProjectQueryDomain(queryClient, 'gsc')
                      } catch (err) {
                        setActionError(extractErrorMessage(err))
                      } finally {
                        setGscBusy(false)
                      }
                    })}
                    cancelLabel="Keep it"
                    onCancel={() => setConfirmDisconnect(null)}
                  />
                </>
              ) : editable ? (
                <Saves
                  primary={
                    (changingProperty === 'c-gsc' || !gscConn.propertyId) && isAdmin ? (
                      <button
                        type="button"
                        disabled={gscBusy || !gscSelectedProp}
                        onClick={asyncHandler(handleSaveGscProperty)}
                        className={PRIMARY_BTN_CLASS}
                      >
                        {gscBusy ? 'Saving…' : 'Save'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={triggerGscSync.isPending || hasActiveRun(RunKinds['gsc-sync']) || !gscConn.propertyId}
                        onClick={asyncHandler(async () => {
                          await triggerGscSync.mutateAsync({ projectName, projectLabel: projectName })
                          await invalidateProjectQueryDomain(queryClient, 'gsc')
                        })}
                        className={OUTLINE_BTN_CLASS}
                      >
                        {triggerGscSync.isPending || hasActiveRun(RunKinds['gsc-sync']) ? 'Updating…' : 'Update now'}
                      </button>
                    )
                  }
                  cancel={changingProperty === 'c-gsc' ? undefined : false}
                  onCancel={() => setChangingProperty(null)}
                  extras={
                    <>
                      {isAdmin && changingProperty !== 'c-gsc' && gscConn.propertyId ? (
                        <button
                          type="button"
                          onClick={() => setChangingProperty('c-gsc')}
                          className={OUTLINE_BTN_CLASS}
                        >
                          Change property
                        </button>
                      ) : null}
                      {isAdmin ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDisconnect('c-gsc')}
                          className={TEXT_DANGER_BTN_CLASS}
                        >
                          Disconnect
                        </button>
                      ) : null}
                    </>
                  }
                />
              ) : null}
            </SettingRow>
          ) : null}

          {gaConnected && gaStatus ? (
            <SettingRow
              id="c-ga"
              name="Google Analytics"
              mark={<ConnectionMark id="google" fallback={Activity} />}
              value={gaValueLabel}
              quiet={updatedLabel(gaFinishedAt ?? gaStatus.lastSyncedAt)}
              open={currentOpen === 'c-ga'}
              onToggle={next => setRowOpen('c-ga', next)}
              buttonRef={el => { buttonRefs.current['c-ga'] = el }}
            >
              <p>{FEEDS.ga}</p>
              <Fields>
                <Field
                  label="Events that count as leads"
                  wide
                  htmlFor={`${fieldId}-ga-leads`}
                  help="Key events from Google Analytics"
                  error={leadEventsError}
                >
                  <input
                    id={`${fieldId}-ga-leads`}
                    type="text"
                    readOnly={!editable}
                    disabled={gaBusy}
                    value={leadEventsDraft}
                    onChange={event => {
                      setLeadEventsDraft(event.target.value)
                      setLeadEventsError(undefined)
                    }}
                  />
                </Field>
              </Fields>

              {changingProperty === 'c-ga' && editable && isAdmin ? (
                <Fields>
                  <Field label="Google Analytics property" htmlFor={`${fieldId}-ga-prop`} error={readError(gaPropertiesQuery)}>
                    <select
                      id={`${fieldId}-ga-prop`}
                      disabled={gaPropertiesQuery.isPending || gaBusy}
                      value={gaPropertyInput}
                      onChange={event => setGaPropertyInput(event.target.value)}
                    >
                      <option value="">{gaPropertiesQuery.isPending ? 'Loading properties…' : 'Choose a property'}</option>
                      {(gaPropertiesQuery.data?.properties ?? []).map(prop => (
                        <option key={prop.propertyId} value={prop.propertyId}>
                          {prop.accountName} · {prop.displayName} ({prop.propertyId})
                        </option>
                      ))}
                    </select>
                  </Field>
                </Fields>
              ) : null}

              {actionNotice ? <p role="status" className="text-copy-14 text-secondary">{actionNotice}</p> : null}
              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}

              {editable && isAdmin && confirmDisconnect === 'c-ga' ? (
                <>
                  <p>
                    Disconnects GA4 property {gaStatus.propertyId} for {projectName}. A Google sign-in made here serves every project on its domain, so those are disconnected too. The saved reports are kept, and return when you connect the same property again.
                  </p>
                  <Saves
                    destructive
                    primaryLabel={gaBusy ? 'Disconnecting…' : 'Disconnect'}
                    saving={gaBusy}
                    onSave={asyncHandler(async () => {
                      if (!gaStatus.revision) return
                      setActionError(null)
                      setActionNotice(null)
                      setGaBusy(true)
                      try {
                        await disconnectGa(projectName, gaStatus.revision)
                        setConfirmDisconnect(null)
                        await refreshAllConnections()
                        // A sign-in that another project made stays, and this project reads through it.
                        // An unchanged revision is the old answer: the status could not be read again.
                        const left = queryClient.getQueryData(gaStatusOptions.queryKey)
                        if (left?.connected && left.revision !== gaStatus.revision) {
                          setActionNotice(`The service account is removed. ${projectName} still reads property ${left.propertyId} through a Google sign-in that another project on its domain made. To stop that too, disconnect Google Analytics in that project.`)
                        }
                      } catch (err) {
                        setActionError(extractErrorMessage(err))
                      } finally {
                        setGaBusy(false)
                      }
                    })}
                    cancelLabel="Keep it"
                    onCancel={() => setConfirmDisconnect(null)}
                  />
                </>
              ) : editable ? (
                <Saves
                  primaryLabel={gaBusy ? 'Saving…' : 'Save'}
                  saving={gaBusy}
                  onSave={
                    changingProperty === 'c-ga'
                      ? () => void handleConnectGa()
                      : () => void handleSaveGaLeadEvents()
                  }
                  onCancel={() => {
                    if (changingProperty === 'c-ga') setChangingProperty(null)
                    else setRowOpen('c-ga', false, true)
                  }}
                  extras={
                    <>
                      {isAdmin && changingProperty !== 'c-ga' ? (
                        <button
                          type="button"
                          onClick={() => {
                            setGaPropertyInput(gaStatus.propertyId ?? '')
                            setChangingProperty('c-ga')
                          }}
                          className={OUTLINE_BTN_CLASS}
                        >
                          Change property
                        </button>
                      ) : null}
                      {isAdmin && gaStatus.revision ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDisconnect('c-ga')}
                          className={TEXT_DANGER_BTN_CLASS}
                        >
                          Disconnect
                        </button>
                      ) : null}
                    </>
                  }
                />
              ) : null}
            </SettingRow>
          ) : null}

          {connectedWebAnalyticsProviders.map(({ conn, descriptor }) => {
            const rowId = `c-wa-${conn.provider}`
            return (
              <SettingRow
                key={rowId}
                id={rowId}
                name={conn.displayName}
                mark={<Activity className="size-5" />}
                value={conn.reconnectRequired ? 'Reconnect required' : (conn.targetKey ?? 'Whole project')}
                quiet={updatedLabel(waFinishedAt ?? conn.lastSync?.finishedAt)}
                open={currentOpen === rowId}
                onToggle={next => setRowOpen(rowId, next)}
                buttonRef={el => { buttonRefs.current[rowId] = el }}
              >
                <p>{FEEDS.amp}</p>
                {conn.lastSync?.error ? (
                  <p role="alert" className="text-copy-14 text-negative">{formatRunErrorOneLine(parseRunError(conn.lastSync.error)!)}</p>
                ) : null}
                {changingProperty === rowId && descriptor && editable ? (
                  <Fields>
                    {[...descriptor.credentials, ...descriptor.settings].map(field => {
                      const group = descriptor.credentials.includes(field) ? 'credentials' : 'settings'
                      const key = `${descriptor.id}.${group}.${field.key}`
                      return (
                        <Field key={key} label={field.label} htmlFor={`${fieldId}-${key}`}>
                          <input
                            id={`${fieldId}-${key}`}
                            type={group === 'credentials' ? 'password' : 'text'}
                            value={waFields[key] ?? ''}
                            placeholder={group === 'credentials' ? 'Saved. Leave empty to keep it' : ''}
                            onChange={event => setWaFields(current => ({ ...current, [key]: event.target.value }))}
                          />
                        </Field>
                      )
                    })}
                  </Fields>
                ) : null}
                {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
                {editable && confirmDisconnect === rowId ? (
                  <>
                    <p>
                      Removes the credentials and permanently deletes the stored {conn.displayName} counts for {projectName}. This can’t be undone.
                    </p>
                    <Saves
                      destructive
                      primaryLabel={waBusy ? 'Disconnecting…' : 'Disconnect'}
                      saving={waBusy}
                      onSave={asyncHandler(() => handleDisconnectWebAnalytics(conn.provider, conn.revision ?? '', conn.displayName))}
                      cancelLabel="Keep it"
                      onCancel={() => setConfirmDisconnect(null)}
                    />
                  </>
                ) : editable ? (
                  <Saves
                    primary={
                      changingProperty === rowId && descriptor ? (
                        <button
                          type="button"
                          disabled={waBusy}
                          onClick={asyncHandler(() => handleConnectWebAnalytics(descriptor))}
                          className={PRIMARY_BTN_CLASS}
                        >
                          {waBusy ? 'Saving…' : 'Save'}
                        </button>
                      ) : descriptor ? (
                        <button
                          type="button"
                          onClick={() => setChangingProperty(rowId)}
                          className={OUTLINE_BTN_CLASS}
                        >
                          Reconnect
                        </button>
                      ) : null
                    }
                    cancel={changingProperty === rowId ? undefined : false}
                    onCancel={() => setChangingProperty(null)}
                    extras={
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnect(rowId)}
                        className={TEXT_DANGER_BTN_CLASS}
                      >
                        Disconnect
                      </button>
                    }
                  />
                ) : null}
              </SettingRow>
            )
          })}

          {bingConnected && bingStatusQuery.data ? (
            <SettingRow
              id="c-bing"
              name="Bing Webmaster Tools"
              mark={<ConnectionMark id="bing" fallback={Search} />}
              value={bingStatusQuery.data.siteUrl || 'Needs site'}
              quiet={updatedLabel(bingFinishedAt)}
              open={currentOpen === 'c-bing'}
              onToggle={next => setRowOpen('c-bing', next)}
              buttonRef={el => { buttonRefs.current['c-bing'] = el }}
            >
              <p>{FEEDS.bing}</p>
              {(changingProperty === 'c-bing' || !bingStatusQuery.data.siteUrl) && editable ? (
                <Fields>
                  {isAdmin ? (
                    <Field label="Verified site" htmlFor={`${fieldId}-bing-site`} error={readError(bingSitesQuery)}>
                      <select
                        id={`${fieldId}-bing-site`}
                        disabled={bingSitesQuery.isPending || bingBusy}
                        value={bingSelectedSite}
                        onChange={event => setBingSelectedSite(event.target.value)}
                      >
                        <option value="">{bingSitesQuery.isPending ? 'Loading sites…' : 'Select a site…'}</option>
                        {(bingSitesQuery.data?.sites ?? []).map(site => (
                          <option key={site.url} value={site.url}>
                            {site.url}{site.verified ? ' (verified)' : ''}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : (
                    <Field label="Verified site URL" htmlFor={`${fieldId}-bing-site-url`}>
                      <input
                        id={`${fieldId}-bing-site-url`}
                        type="url"
                        value={bingSelectedSite}
                        placeholder="https://example.com/"
                        onChange={event => setBingSelectedSite(event.target.value)}
                      />
                    </Field>
                  )}
                </Fields>
              ) : null}

              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}

              {editable && confirmDisconnect === 'c-bing' ? (
                <>
                  <p>
                    Disconnects Bing Webmaster Tools for {projectName} and for every other project on its domain. The saved history is kept, and returns when you select the same site again.
                  </p>
                  <Saves
                    destructive
                    primaryLabel={bingBusy ? 'Disconnecting…' : 'Disconnect'}
                    saving={bingBusy}
                    onSave={asyncHandler(async () => {
                      setBingBusy(true)
                      try {
                        await bingDisconnect(projectName)
                        setConfirmDisconnect(null)
                        await invalidateProjectQueryDomain(queryClient, 'bing')
                      } catch (err) {
                        setActionError(extractErrorMessage(err))
                      } finally {
                        setBingBusy(false)
                      }
                    })}
                    cancelLabel="Keep it"
                    onCancel={() => setConfirmDisconnect(null)}
                  />
                </>
              ) : editable ? (
                <Saves
                  primary={
                    changingProperty === 'c-bing' || !bingStatusQuery.data.siteUrl ? (
                      <button
                        type="button"
                        disabled={bingBusy || !bingSelectedSite.trim()}
                        onClick={asyncHandler(async () => {
                          setBingBusy(true)
                          try {
                            await bingSetSite(projectName, bingSelectedSite.trim())
                            setChangingProperty(null)
                            await invalidateProjectQueryDomain(queryClient, 'bing')
                            addToast({ title: 'Saved', detail: 'Bing site updated.', tone: 'positive' })
                          } catch (err) {
                            setActionError(extractErrorMessage(err))
                          } finally {
                            setBingBusy(false)
                          }
                        })}
                        className={PRIMARY_BTN_CLASS}
                      >
                        {bingBusy ? 'Saving…' : 'Save'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={bingBusy || hasActiveRun(RunKinds['bing-sync'])}
                        onClick={asyncHandler(async () => {
                          setBingBusy(true)
                          try {
                            const run = await triggerBingSync(projectName)
                            trackRun({
                              id: run.id,
                              projectId: run.projectId,
                              kind: RunKinds['bing-sync'],
                              projectLabel: projectName,
                              sourceAction: 'bing-sync',
                            })
                            addToast({ title: 'Bing sync started', tone: 'neutral' })
                          } catch (err) {
                            setActionError(extractErrorMessage(err))
                          } finally {
                            setBingBusy(false)
                          }
                        })}
                        className={OUTLINE_BTN_CLASS}
                      >
                        {bingBusy || hasActiveRun(RunKinds['bing-sync']) ? 'Updating…' : 'Update now'}
                      </button>
                    )
                  }
                  cancel={changingProperty === 'c-bing' ? undefined : false}
                  onCancel={() => setChangingProperty(null)}
                  extras={
                    <>
                      {changingProperty !== 'c-bing' && bingStatusQuery.data.siteUrl ? (
                        <button
                          type="button"
                          onClick={() => setChangingProperty('c-bing')}
                          className={OUTLINE_BTN_CLASS}
                        >
                          Change property
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnect('c-bing')}
                        className={TEXT_DANGER_BTN_CLASS}
                      >
                        Disconnect
                      </button>
                    </>
                  }
                />
              ) : null}
            </SettingRow>
          ) : null}

          {gbpConn ? (
            <SettingRow
              id="c-gbp"
              name="Google Business Profile"
              mark={<ConnectionMark id="google" fallback={MapPin} />}
              value={gbpSummaryValue}
              quiet={updatedLabel(gbpFinishedAt)}
              open={currentOpen === 'c-gbp'}
              onToggle={next => setRowOpen('c-gbp', next)}
              buttonRef={el => { buttonRefs.current['c-gbp'] = el }}
            >
              <p>{FEEDS.gbp}</p>
              {editable && isAdmin ? (
                <Fields>
                  {awaitingGbpDiscovery ? (
                    <Field label="Account" htmlFor={`${fieldId}-gbp-account`} error={readError(gbpAccountsQuery)}>
                      <select
                        id={`${fieldId}-gbp-account`}
                        disabled={gbpAccountsQuery.isPending || gbpDiscoverMutation.isPending}
                        value={gbpSelectedAccount || gbpAccountsQuery.data?.accounts[0]?.name || ''}
                        onChange={event => setGbpSelectedAccount(event.target.value)}
                      >
                        <option value="">
                          {gbpAccountsQuery.isPending ? 'Loading accounts…' : 'Select an account'}
                        </option>
                        {(gbpAccountsQuery.data?.accounts ?? []).map(acc => (
                          <option key={acc.name} value={acc.name}>
                            {acc.accountName ? `${acc.accountName} (${acc.name})` : acc.name}
                          </option>
                        ))}
                      </select>
                    </Field>
                  ) : gbpLocations.length > 0 ? (
                    <Field label="Account" htmlFor={`${fieldId}-gbp-account-ro`}>
                      <input
                        id={`${fieldId}-gbp-account-ro`}
                        type="text"
                        readOnly
                        value={gbpLocations[0]?.accountName ?? gbpConn.domain}
                      />
                    </Field>
                  ) : null}
                </Fields>
              ) : null}

              {gbpLocationsQuery.isError ? (
                <p role="alert" className="text-copy-14 text-negative">Could not load places: {extractErrorMessage(gbpLocationsQuery.error)}</p>
              ) : null}

              {editable && isAdmin && awaitingGbpDiscovery ? (
                <div>
                  <button
                    type="button"
                    disabled={gbpDiscoverMutation.isPending}
                    onClick={() => {
                      const accountName = gbpSelectedAccount || gbpAccountsQuery.data?.accounts[0]?.name
                      gbpDiscoverMutation.mutate({
                        client: heyClient,
                        path: { name: projectName },
                        body: accountName ? { accountName, selectAllNew: true } : { selectAllNew: true },
                      })
                    }}
                    className={OUTLINE_BTN_CLASS}
                  >
                    {gbpDiscoverMutation.isPending ? 'Discovering…' : 'Discover locations'}
                  </button>
                </div>
              ) : null}

              {gbpLocations.length > 0 ? (
                <div className="grid gap-2">
                  <h3 className="text-copy-15-strong text-primary">Places to follow</h3>
                  <Ticks rows label="Business Profile places to follow">
                    {gbpLocations.map(loc => (
                      <Tick
                        key={loc.locationName}
                        label={<span data-quote="">{loc.displayName}</span>}
                        quiet={
                          loc.websiteMatchesProject === false
                            ? `${loc.websiteDomain ?? 'Other website'}${loc.storefrontAddress ? ` · ${loc.storefrontAddress}` : ''}`
                            : loc.storefrontAddress ?? undefined
                        }
                        checked={Boolean(gbpDraftSelected[loc.locationName])}
                        disabled={!editable || gbpSelectionMutation.isPending}
                        onChange={checked => setGbpDraftSelected(current => ({ ...current, [loc.locationName]: checked }))}
                      />
                    ))}
                  </Ticks>
                  <p className="text-copy-14 text-secondary">
                    Leaving one out deletes its saved reviews and ratings. They don’t come back.
                  </p>
                </div>
              ) : null}

              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}

              {editable && isAdmin && confirmDisconnect === 'c-gbp' ? (
                <>
                  <p>
                    Disconnecting permanently clears saved locations, reviews and metrics. This can’t be undone.
                  </p>
                  {gbpSharedDisconnect ? (
                    <p role="alert" className="text-copy-14 text-negative">
                      This will permanently delete locations, reviews and metrics for {gbpSharedDisconnect.projects.join(', ')}.
                    </p>
                  ) : gbpDisconnectMutation.isError ? (
                    <p role="alert" className="text-copy-14 text-negative">
                      {extractErrorMessage(gbpDisconnectMutation.error)}
                    </p>
                  ) : null}
                  <Saves
                    destructive
                    primaryLabel={
                      gbpDisconnectMutation.isPending
                        ? 'Disconnecting…'
                        : gbpSharedDisconnect
                          ? 'Disconnect all listed projects'
                          : 'Disconnect'
                    }
                    saving={gbpDisconnectMutation.isPending}
                    onSave={() => {
                      gbpDisconnectMutation.mutate({
                        client: heyClient,
                        path: { name: projectName },
                        query: gbpSharedDisconnect ? { confirmShared: gbpSharedDisconnect.confirmation } : undefined,
                      })
                    }}
                    cancelLabel="Keep it"
                    onCancel={() => {
                      gbpDisconnectMutation.reset()
                      setConfirmDisconnect(null)
                    }}
                  />
                </>
              ) : editable ? (
                <Saves
                  primary={
                    gbpLocations.length > 0 ? (
                      <button
                        type="button"
                        disabled={gbpSelectionMutation.isPending}
                        onClick={asyncHandler(handleSaveGbpPlaces)}
                        className={PRIMARY_BTN_CLASS}
                      >
                        {gbpSelectionMutation.isPending ? 'Saving…' : 'Save'}
                      </button>
                    ) : undefined
                  }
                  cancel={gbpLocations.length > 0 ? undefined : false}
                  onCancel={() => setRowOpen('c-gbp', false, true)}
                  extras={
                    <>
                      <button
                        type="button"
                        disabled={gbpSyncMutation.isPending || hasActiveRun(RunKinds['gbp-sync'])}
                        onClick={() => gbpSyncMutation.mutate({ client: heyClient, path: { name: projectName }, body: {} })}
                        className={OUTLINE_BTN_CLASS}
                      >
                        {gbpSyncMutation.isPending || hasActiveRun(RunKinds['gbp-sync']) ? 'Updating…' : 'Update now'}
                      </button>
                      {isAdmin && gbpLocations.length > 0 ? (
                        <button
                          type="button"
                          disabled={gbpDiscoverMutation.isPending}
                          onClick={() => gbpDiscoverMutation.mutate({
                            client: heyClient,
                            path: { name: projectName },
                            body: { selectAllNew: true },
                          })}
                          className={OUTLINE_BTN_CLASS}
                        >
                          {gbpDiscoverMutation.isPending ? 'Refreshing…' : 'Refresh places'}
                        </button>
                      ) : null}
                      {isAdmin ? (
                        <button
                          type="button"
                          onClick={() => setConfirmDisconnect('c-gbp')}
                          className={TEXT_DANGER_BTN_CLASS}
                        >
                          Disconnect
                        </button>
                      ) : null}
                    </>
                  }
                />
              ) : null}
            </SettingRow>
          ) : null}

          {googleAdsConnected ? (
            <SettingRow
              id="c-ads"
              name="Google Ads"
              mark={<ConnectionMark id="google" fallback={BarChart3} />}
              value={adsCustomerLabel}
              quiet={updatedLabel(adsFinishedAt ?? googleAdsStatus?.connection?.lastInventorySnapshotAt)}
              open={currentOpen === 'c-ads'}
              onToggle={next => setRowOpen('c-ads', next)}
              buttonRef={el => { buttonRefs.current['c-ads'] = el }}
            >
              <p>{FEEDS.ads}</p>
              {(changingProperty === 'c-ads' || googleAdsStatus?.status === 'selection-required') && editable ? (
                <Fields>
                  <Field label="Customer account" htmlFor={`${fieldId}-ads-customer`} error={readError(adsCustomersQuery)}>
                    <select
                      id={`${fieldId}-ads-customer`}
                      disabled={adsCustomersQuery.isPending || adsSelectionMutation.isPending}
                      value={adsCustomerId}
                      onChange={event => {
                        const customerId = event.target.value
                        setAdsCustomerId(customerId)
                        const matched = adsCustomersQuery.data?.customers.find(c => c.customerId === customerId)
                        setAdsLoginCustomerId(matched?.parentCustomerId ?? '')
                      }}
                    >
                      <option value="">
                        {adsCustomersQuery.isPending ? 'Loading accessible customers…' : 'Select a customer'}
                      </option>
                      {(adsCustomersQuery.data?.customers ?? []).map(customer => (
                        <option key={customer.customerId} value={customer.customerId}>
                          {customer.descriptiveName ?? `Customer ${customer.customerId}`}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Manager account ID" htmlFor={`${fieldId}-ads-login-customer`} hint="Optional">
                    <input
                      id={`${fieldId}-ads-login-customer`}
                      type="text"
                      value={adsLoginCustomerId}
                      onChange={event => setAdsLoginCustomerId(event.target.value)}
                    />
                  </Field>
                </Fields>
              ) : null}

              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}

              {editable && confirmDisconnect === 'c-ads' ? (
                <>
                  <p>
                    Disconnects Google Ads from {projectName}. Stored evidence and conversion links stay intact. This can’t be undone.
                  </p>
                  <Saves
                    destructive
                    primaryLabel={adsDisconnectMutation.isPending ? 'Disconnecting…' : 'Disconnect'}
                    saving={adsDisconnectMutation.isPending}
                    onSave={asyncHandler(async () => {
                      await adsDisconnectMutation.mutateAsync({ path: { name: projectName } })
                      setConfirmDisconnect(null)
                      await googleAdsStatusQuery.refetch()
                    })}
                    cancelLabel="Keep it"
                    onCancel={() => setConfirmDisconnect(null)}
                  />
                </>
              ) : editable ? (
                <Saves
                  primary={
                    changingProperty === 'c-ads' || googleAdsStatus?.status === 'selection-required' ? (
                      <button
                        type="button"
                        disabled={adsSelectionMutation.isPending || !adsCustomerId}
                        onClick={asyncHandler(async () => {
                          await adsSelectionMutation.mutateAsync({
                            path: { name: projectName },
                            body: {
                              customerId: adsCustomerId,
                              ...(adsLoginCustomerId.trim() ? { loginCustomerId: adsLoginCustomerId.trim() } : {}),
                            },
                          })
                          setChangingProperty(null)
                          await googleAdsStatusQuery.refetch()
                          addToast({ title: 'Saved', detail: 'Google Ads customer updated.', tone: 'positive' })
                        })}
                        className={PRIMARY_BTN_CLASS}
                      >
                        {adsSelectionMutation.isPending ? 'Saving…' : 'Save'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={adsSyncMutation.isPending || hasActiveRun(RunKinds['google-ads-sync'])}
                        onClick={asyncHandler(async () => {
                          const run = await adsSyncMutation.mutateAsync({ path: { name: projectName } })
                          trackRun({
                            id: run.id,
                            projectId: run.projectId,
                            kind: run.kind,
                            projectLabel: projectName,
                            sourceAction: 'google-ads-sync',
                          })
                          addToast({ title: 'Google Ads sync started', tone: 'neutral' })
                        })}
                        className={OUTLINE_BTN_CLASS}
                      >
                        {adsSyncMutation.isPending || hasActiveRun(RunKinds['google-ads-sync']) ? 'Updating…' : 'Update now'}
                      </button>
                    )
                  }
                  cancel={changingProperty === 'c-ads' ? undefined : false}
                  onCancel={() => setChangingProperty(null)}
                  extras={
                    <>
                      {changingProperty !== 'c-ads' && googleAdsStatus?.status !== 'selection-required' ? (
                        <button
                          type="button"
                          onClick={() => setChangingProperty('c-ads')}
                          className={OUTLINE_BTN_CLASS}
                        >
                          Change property
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnect('c-ads')}
                        className={TEXT_DANGER_BTN_CLASS}
                      >
                        Disconnect
                      </button>
                    </>
                  }
                />
              ) : null}
            </SettingRow>
          ) : null}

          {gtmConnected ? (
            <SettingRow
              id="c-gtm"
              name="Google Tag Manager"
              mark={<ConnectionMark id="google" fallback={Tag} />}
              value={gtmContainerLabel}
              quiet={updatedLabel(gtmFinishedAt ?? gtmStatus?.connection?.lastSnapshotAt)}
              open={currentOpen === 'c-gtm'}
              onToggle={next => setRowOpen('c-gtm', next)}
              buttonRef={el => { buttonRefs.current['c-gtm'] = el }}
            >
              <p>{FEEDS.gtm}</p>
              {(changingProperty === 'c-gtm' || gtmStatus?.status === 'selection-required') && editable ? (
                <Fields>
                  <Field label="Account" third htmlFor={`${fieldId}-gtm-account`} error={readError(gtmAccountsQuery)}>
                    <select
                      id={`${fieldId}-gtm-account`}
                      disabled={gtmAccountsQuery.isPending}
                      value={gtmAccountId}
                      onChange={event => {
                        const val = event.target.value
                        if (val !== gtmAccountId) {
                          setGtmContainerId('')
                          setGtmWorkspaceId('')
                        }
                        setGtmAccountId(val)
                      }}
                    >
                      <option value="">{gtmAccountsQuery.isPending ? 'Loading accounts…' : 'Select an account'}</option>
                      {(gtmAccountsQuery.data?.accounts ?? []).map(acc => (
                        <option key={acc.id} value={acc.id}>{acc.name}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Container" third htmlFor={`${fieldId}-gtm-container`} error={readError(gtmContainersQuery)}>
                    <select
                      id={`${fieldId}-gtm-container`}
                      disabled={!gtmAccountId || gtmContainersQuery.isPending}
                      value={gtmContainerId}
                      onChange={event => {
                        const val = event.target.value
                        if (val !== gtmContainerId) setGtmWorkspaceId('')
                        setGtmContainerId(val)
                      }}
                    >
                      <option value="">{gtmContainersQuery.isPending ? 'Loading containers…' : 'Select a container'}</option>
                      {(gtmContainersQuery.data?.containers ?? []).map(container => (
                        <option key={container.id} value={container.id}>{container.name}</option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Draft workspace" third htmlFor={`${fieldId}-gtm-workspace`} hint="Optional" error={readError(gtmWorkspacesQuery)}>
                    <select
                      id={`${fieldId}-gtm-workspace`}
                      disabled={!gtmContainerId || gtmWorkspacesQuery.isPending}
                      value={gtmWorkspaceId}
                      onChange={event => setGtmWorkspaceId(event.target.value)}
                    >
                      <option value="">{gtmWorkspacesQuery.isPending ? 'Loading workspaces…' : 'No draft workspace'}</option>
                      {(gtmWorkspacesQuery.data?.workspaces ?? []).map(ws => (
                        <option key={ws.id} value={ws.id}>{ws.name}</option>
                      ))}
                    </select>
                  </Field>
                </Fields>
              ) : null}

              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}

              {editable && confirmDisconnect === 'c-gtm' ? (
                <>
                  <p>
                    Disconnects Google Tag Manager from {projectName}. Stored evidence and conversion links stay intact. This can’t be undone.
                  </p>
                  <Saves
                    destructive
                    primaryLabel={gtmDisconnectMutation.isPending ? 'Disconnecting…' : 'Disconnect'}
                    saving={gtmDisconnectMutation.isPending}
                    onSave={asyncHandler(async () => {
                      await gtmDisconnectMutation.mutateAsync({ path: { name: projectName } })
                      setConfirmDisconnect(null)
                      await gtmStatusQuery.refetch()
                    })}
                    cancelLabel="Keep it"
                    onCancel={() => setConfirmDisconnect(null)}
                  />
                </>
              ) : editable ? (
                <Saves
                  primary={
                    changingProperty === 'c-gtm' || gtmStatus?.status === 'selection-required' ? (
                      <button
                        type="button"
                        disabled={gtmSelectionMutation.isPending || !gtmAccountId || !gtmContainerId}
                        onClick={asyncHandler(async () => {
                          await gtmSelectionMutation.mutateAsync({
                            path: { name: projectName },
                            body: {
                              accountId: gtmAccountId,
                              containerId: gtmContainerId,
                              ...(gtmWorkspaceId ? { workspaceId: gtmWorkspaceId } : {}),
                            },
                          })
                          setChangingProperty(null)
                          await gtmStatusQuery.refetch()
                          addToast({ title: 'Saved', detail: 'Tag Manager container updated.', tone: 'positive' })
                        })}
                        className={PRIMARY_BTN_CLASS}
                      >
                        {gtmSelectionMutation.isPending ? 'Saving…' : 'Save'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={gtmSyncMutation.isPending || hasActiveRun(RunKinds['gtm-sync'])}
                        onClick={asyncHandler(async () => {
                          const run = await gtmSyncMutation.mutateAsync({ path: { name: projectName } })
                          trackRun({
                            id: run.id,
                            projectId: run.projectId,
                            kind: run.kind,
                            projectLabel: projectName,
                            sourceAction: 'gtm-sync',
                          })
                          addToast({ title: 'Tag Manager sync started', tone: 'neutral' })
                        })}
                        className={OUTLINE_BTN_CLASS}
                      >
                        {gtmSyncMutation.isPending || hasActiveRun(RunKinds['gtm-sync']) ? 'Updating…' : 'Update now'}
                      </button>
                    )
                  }
                  cancel={changingProperty === 'c-gtm' ? undefined : false}
                  onCancel={() => setChangingProperty(null)}
                  extras={
                    <>
                      {changingProperty !== 'c-gtm' && gtmStatus?.status !== 'selection-required' ? (
                        <button
                          type="button"
                          onClick={() => setChangingProperty('c-gtm')}
                          className={OUTLINE_BTN_CLASS}
                        >
                          Change property
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => setConfirmDisconnect('c-gtm')}
                        className={TEXT_DANGER_BTN_CLASS}
                      >
                        Disconnect
                      </button>
                    </>
                  }
                />
              ) : null}
            </SettingRow>
          ) : null}

          {trafficSources.map(source => {
            const rowId = `c-logs-${source.id}`
            return (
              <SettingRow
                key={rowId}
                id={rowId}
                name="Server logs"
                mark={<Server className="size-5" />}
                value={source.displayName}
                quiet={updatedLabel(source.lastSyncedAt)}
                open={currentOpen === rowId}
                onToggle={next => setRowOpen(rowId, next)}
                buttonRef={el => { buttonRefs.current[rowId] = el }}
              >
                <p>{FEEDS.logs}</p>
                {editable ? (
                  <Saves
                    cancel={false}
                    primary={
                      <button
                        type="button"
                        onClick={() => setTrafficDrawerOpen(true)}
                        className={OUTLINE_BTN_CLASS}
                      >
                        Change
                      </button>
                    }
                  />
                ) : null}
              </SettingRow>
            )
          })}

          {seoConnected ? (
            <SettingRow
              id="c-seo"
              name="Search data"
              mark={<Search className="size-5" />}
              value={`Google, ${countryName}`}
              quiet={updatedLabel(seoEvidenceAt)}
              open={currentOpen === 'c-seo'}
              onToggle={next => setRowOpen('c-seo', next)}
              buttonRef={el => { buttonRefs.current['c-seo'] = el }}
            >
              <p>{FEEDS.seo}. Each update is billed by the search data company.</p>
              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
              {editable && primarySeoProfile ? (
                <Saves
                  cancel={false}
                  primary={
                    <button
                      type="button"
                      disabled={seoIntentMutation.isPending || seoSyncMutation.isPending}
                      onClick={asyncHandler(handleOpenSeoReview)}
                      className={OUTLINE_BTN_CLASS}
                    >
                      {seoIntentMutation.isPending ? 'Preparing…' : 'Update'}
                    </button>
                  }
                />
              ) : null}
            </SettingRow>
          ) : null}
        </SettingSection>
      ) : null}

      {hasAnyNotConnected ? (
        <SettingSection id="not-connected-sources" title="Not connected">
          {gscNotConnected ? (
            <SettingRow
              id="c-gsc"
              name="Google Search Console"
              mark={<ConnectionMark id="google" fallback={Globe} />}
              quiet={FEEDS.gsc}
              open={currentOpen === 'c-gsc'}
              onToggle={next => setRowOpen('c-gsc', next)}
              buttonRef={el => { buttonRefs.current['c-gsc'] = el }}
            >
              <p>{FEEDS.gsc}</p>
              {actionNotice ? <p role="status" className="text-copy-14 text-secondary">{actionNotice}</p> : null}
              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
              {editable ? (
                isAdmin && settingsQuery.data && !googleConfigured ? (
                  <p className="text-copy-14 text-secondary">
                    Configure the shared Google sign-in app in{' '}
                    {hasRouter ? (
                      <Link to="/settings" hash="google" className="text-link hover:underline">Settings</Link>
                    ) : (
                      <a href="/settings#google" className="text-link hover:underline">Settings</a>
                    )}{' '}
                    first.
                  </p>
                ) : (
                  <Saves
                    cancel={false}
                    primaryLabel="Connect"
                    disabled={!isAdmin}
                    onSave={() => void handleStartGooglePopup('gsc')}
                  />
                )
              ) : null}
            </SettingRow>
          ) : null}

          {gaNotConnected ? (
            <SettingRow
              id="c-ga"
              name="Google Analytics"
              mark={<ConnectionMark id="google" fallback={Activity} />}
              quiet={FEEDS.ga}
              open={currentOpen === 'c-ga'}
              onToggle={next => setRowOpen('c-ga', next)}
              buttonRef={el => { buttonRefs.current['c-ga'] = el }}
            >
              <p>{FEEDS.ga}</p>
              {actionNotice ? <p role="status" className="text-copy-14 text-secondary">{actionNotice}</p> : null}
              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}

              {editable && !gaServiceMode ? (
                <>
                  {gaGrantExists ? (
                    <Fields>
                      {(gaPropertiesQuery.data?.properties.length ?? 0) > 0 ? (
                        <Field label="Google Analytics property" htmlFor={`${fieldId}-ga-connect-prop`}>
                          <select
                            id={`${fieldId}-ga-connect-prop`}
                            disabled={gaBusy}
                            value={gaPropertyInput}
                            onChange={event => setGaPropertyInput(event.target.value)}
                          >
                            <option value="">Choose a property</option>
                            {(gaPropertiesQuery.data?.properties ?? []).map(prop => (
                              <option key={prop.propertyId} value={prop.propertyId}>
                                {prop.accountName} · {prop.displayName} ({prop.propertyId})
                              </option>
                            ))}
                          </select>
                        </Field>
                      ) : null}
                      <Field label="GA4 Property ID" htmlFor={`${fieldId}-ga-connect-id`} hint="e.g. 123456789" error={readError(gaPropertiesQuery)}>
                        <input
                          id={`${fieldId}-ga-connect-id`}
                          type="text"
                          inputMode="numeric"
                          placeholder="e.g. 123456789"
                          value={gaPropertyInput}
                          onChange={event => setGaPropertyInput(event.target.value)}
                        />
                      </Field>
                    </Fields>
                  ) : null}
                  <Saves
                    cancel={false}
                    primary={
                      gaGrantExists ? (
                        <button
                          type="button"
                          disabled={gaBusy || !/^\d+$/.test(gaPropertyInput.trim())}
                          onClick={asyncHandler(handleConnectGa)}
                          className={PRIMARY_BTN_CLASS}
                        >
                          {gaBusy ? 'Connecting…' : 'Connect'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={!isAdmin}
                          onClick={() => void handleStartGooglePopup('ga4')}
                          className={PRIMARY_BTN_CLASS}
                        >
                          Connect
                        </button>
                      )
                    }
                    extras={
                      <button
                        type="button"
                        onClick={() => setGaServiceMode(true)}
                        className="text-copy-15-strong text-link hover:underline"
                      >
                        Use a service account
                      </button>
                    }
                  />
                </>
              ) : editable ? (
                <>
                  <Fields>
                    <Field label="GA4 Property ID" htmlFor={`${fieldId}-ga-sa-id`} hint="e.g. 123456789">
                      <input
                        id={`${fieldId}-ga-sa-id`}
                        type="text"
                        inputMode="numeric"
                        placeholder="e.g. 123456789"
                        value={gaPropertyInput}
                        onChange={event => setGaPropertyInput(event.target.value)}
                      />
                    </Field>
                    <Field label="Service account key file" htmlFor={`${fieldId}-ga-sa-file`} help="JSON key from Google Cloud Console">
                      <input
                        ref={gaFileInputRef}
                        id={`${fieldId}-ga-sa-file`}
                        type="file"
                        accept=".json,application/json"
                        className="sr-only"
                        onChange={event => {
                          const file = event.target.files?.[0]
                          if (!file) return
                          setGaKeyFileName(file.name)
                          const reader = new FileReader()
                          reader.onload = () => {
                            const text = typeof reader.result === 'string' ? reader.result : ''
                            try {
                              const parsed = JSON.parse(text) as { client_email?: string; private_key?: string }
                              if (!parsed.client_email || !parsed.private_key) {
                                setActionError('JSON file is missing client_email or private_key.')
                                setGaKeyJson(null)
                                return
                              }
                              setActionError(null)
                              setGaKeyJson(text)
                            } catch {
                              setActionError('File is not valid JSON.')
                              setGaKeyJson(null)
                            }
                          }
                          reader.readAsText(file)
                        }}
                      />
                      <button
                        type="button"
                        onClick={() => gaFileInputRef.current?.click()}
                        className={OUTLINE_BTN_CLASS}
                      >
                        {gaKeyFileName ?? 'Choose file'}
                      </button>
                    </Field>
                  </Fields>
                  <Saves
                    primaryLabel={gaBusy ? 'Connecting…' : 'Connect'}
                    saving={gaBusy}
                    disabled={!/^\d+$/.test(gaPropertyInput.trim()) || !gaKeyJson}
                    onSave={() => void handleConnectGa()}
                    onCancel={() => setGaServiceMode(false)}
                  />
                </>
              ) : null}
            </SettingRow>
          ) : null}

          {notConnectedWebAnalyticsProviders.map(descriptor => {
            const rowId = `c-wa-${descriptor.id}`
            return (
              <SettingRow
                key={rowId}
                id={rowId}
                name={descriptor.displayName}
                mark={<Activity className="size-5" />}
                quiet={FEEDS.amp}
                open={currentOpen === rowId}
                onToggle={next => setRowOpen(rowId, next)}
                buttonRef={el => { buttonRefs.current[rowId] = el }}
              >
                <p>{FEEDS.amp}</p>
                {editable ? (
                  <>
                    <Fields>
                      {[...descriptor.credentials, ...descriptor.settings].map(field => {
                        const group = descriptor.credentials.includes(field) ? 'credentials' : 'settings'
                        const key = `${descriptor.id}.${group}.${field.key}`
                        return (
                          <Field key={key} label={field.label} htmlFor={`${fieldId}-${key}`}>
                            <input
                              id={`${fieldId}-${key}`}
                              type={group === 'credentials' ? 'password' : 'text'}
                              value={waFields[key] ?? ''}
                              onChange={event => setWaFields(current => ({ ...current, [key]: event.target.value }))}
                            />
                          </Field>
                        )
                      })}
                    </Fields>
                    {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
                    <Saves
                      cancel={false}
                      primaryLabel={waBusy ? 'Connecting…' : 'Connect'}
                      saving={waBusy}
                      onSave={() => void handleConnectWebAnalytics(descriptor)}
                    />
                  </>
                ) : null}
              </SettingRow>
            )
          })}

          {demo ? (
            <SettingRow
              id="c-amp"
              name="Amplitude"
              mark={<Activity className="size-5" />}
              quiet={FEEDS.amp}
              open={currentOpen === 'c-amp'}
              onToggle={next => setRowOpen('c-amp', next)}
              buttonRef={el => { buttonRefs.current['c-amp'] = el }}
            >
              <p>{FEEDS.amp}</p>
            </SettingRow>
          ) : null}

          {bingNotConnected ? (
            <SettingRow
              id="c-bing"
              name="Bing Webmaster Tools"
              mark={<ConnectionMark id="bing" fallback={Search} />}
              quiet={FEEDS.bing}
              open={currentOpen === 'c-bing'}
              onToggle={next => setRowOpen('c-bing', next)}
              buttonRef={el => { buttonRefs.current['c-bing'] = el }}
            >
              <p>{FEEDS.bing}</p>
              {editable ? (
                <>
                  <Fields>
                    <Field
                      label="API key"
                      htmlFor={`${fieldId}-bing-key`}
                      help={isAdmin ? 'Leave blank to use the key in Settings' : undefined}
                    >
                      <input
                        id={`${fieldId}-bing-key`}
                        type="password"
                        value={bingApiKey}
                        placeholder={isAdmin ? 'Saved in Settings' : 'Bing Webmaster Tools API key'}
                        onChange={event => setBingApiKey(event.target.value)}
                      />
                    </Field>
                  </Fields>
                  {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
                  <Saves
                    cancel={false}
                    primaryLabel={bingBusy ? 'Connecting…' : 'Connect'}
                    saving={bingBusy}
                    disabled={!isAdmin && !bingApiKey.trim()}
                    onSave={asyncHandler(async () => {
                      setBingBusy(true)
                      setActionError(null)
                      try {
                        await bingConnect(projectName, bingApiKey.trim() || undefined)
                        setBingApiKey('')
                        await invalidateProjectQueryDomain(queryClient, 'bing')
                      } catch (err) {
                        setActionError(extractErrorMessage(err))
                      } finally {
                        setBingBusy(false)
                      }
                    })}
                  />
                </>
              ) : null}
            </SettingRow>
          ) : null}

          {gbpNotConnected ? (
            <SettingRow
              id="c-gbp"
              name="Google Business Profile"
              mark={<ConnectionMark id="google" fallback={MapPin} />}
              quiet={FEEDS.gbp}
              open={currentOpen === 'c-gbp'}
              onToggle={next => setRowOpen('c-gbp', next)}
              buttonRef={el => { buttonRefs.current['c-gbp'] = el }}
            >
              <p>{FEEDS.gbp}</p>
              {actionNotice ? <p role="status" className="text-copy-14 text-secondary">{actionNotice}</p> : null}
              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
              {editable ? (
                <Saves
                  cancel={false}
                  primaryLabel="Connect"
                  disabled={!isAdmin}
                  onSave={() => void handleStartGooglePopup('gbp')}
                />
              ) : null}
            </SettingRow>
          ) : null}

          {googleAdsNotConnected ? (
            <SettingRow
              id="c-ads"
              name="Google Ads"
              mark={<ConnectionMark id="google" fallback={BarChart3} />}
              quiet={FEEDS.ads}
              open={currentOpen === 'c-ads'}
              onToggle={next => setRowOpen('c-ads', next)}
              buttonRef={el => { buttonRefs.current['c-ads'] = el }}
            >
              <p>{FEEDS.ads}</p>
              {editable ? (
                <>
                  <Fields>
                    <Field
                      label="Developer token"
                      htmlFor={`${fieldId}-ads-dev-token`}
                      help="Required only when this project has no saved token"
                    >
                      <input
                        id={`${fieldId}-ads-dev-token`}
                        type="password"
                        autoComplete="off"
                        value={adsDevToken}
                        onChange={event => setAdsDevToken(event.target.value)}
                      />
                    </Field>
                  </Fields>
                  {actionNotice ? <p role="status" className="text-copy-14 text-secondary">{actionNotice}</p> : null}
                  {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
                  <Saves
                    cancel={false}
                    primaryLabel={adsOauthMutation.isPending ? 'Opening…' : 'Connect'}
                    saving={adsOauthMutation.isPending}
                    onSave={() => void handleStartGoogleAdsOauth()}
                  />
                </>
              ) : null}
            </SettingRow>
          ) : null}

          {gtmNotConnected ? (
            <SettingRow
              id="c-gtm"
              name="Google Tag Manager"
              mark={<ConnectionMark id="google" fallback={Tag} />}
              quiet={FEEDS.gtm}
              open={currentOpen === 'c-gtm'}
              onToggle={next => setRowOpen('c-gtm', next)}
              buttonRef={el => { buttonRefs.current['c-gtm'] = el }}
            >
              <p>{FEEDS.gtm}</p>
              {actionNotice ? <p role="status" className="text-copy-14 text-secondary">{actionNotice}</p> : null}
              {actionError ? <p role="alert" className="text-copy-14 text-negative">{actionError}</p> : null}
              {editable ? (
                <Saves
                  cancel={false}
                  primaryLabel={gtmOauthMutation.isPending ? 'Opening…' : 'Connect'}
                  saving={gtmOauthMutation.isPending}
                  onSave={() => void handleStartGtmOauth()}
                />
              ) : null}
            </SettingRow>
          ) : null}

          {logsNotConnected ? (
            <SettingRow
              id="c-logs"
              name="Server logs"
              mark={<Server className="size-5" />}
              quiet={FEEDS.logs}
              open={currentOpen === 'c-logs'}
              onToggle={next => setRowOpen('c-logs', next)}
              buttonRef={el => { buttonRefs.current['c-logs'] = el }}
            >
              <p>{FEEDS.logs}</p>
              {editable ? (
                <Saves
                  cancel={false}
                  primaryLabel="Connect"
                  onSave={() => setTrafficDrawerOpen(true)}
                />
              ) : null}
            </SettingRow>
          ) : null}

          {seoNotConnected ? (
            <SettingRow
              id="c-seo"
              name="Search data"
              mark={<Search className="size-5" />}
              quiet={FEEDS.seo}
              open={currentOpen === 'c-seo'}
              onToggle={next => setRowOpen('c-seo', next)}
              buttonRef={el => { buttonRefs.current['c-seo'] = el }}
            >
              <p>{FEEDS.seo}</p>
              {editable ? (
                <Saves
                  cancel={false}
                  primary={
                    hasRouter ? (
                      <Link to="/projects/$projectName/seo-data" params={{ projectName }} className={PRIMARY_BTN_CLASS}>
                        Connect
                      </Link>
                    ) : (
                      <a href={`/projects/${encodeURIComponent(projectName)}/seo-data`} className={PRIMARY_BTN_CLASS}>
                        Connect
                      </a>
                    )
                  }
                />
              ) : null}
            </SettingRow>
          ) : null}
        </SettingSection>
      ) : null}

      {statusesLoading ? <p role="status" className="mt-6 text-copy-14 text-secondary">Loading connections</p> : null}

      {editable ? (
        <ConnectSourceDrawer
          open={trafficDrawerOpen}
          onOpenChange={setTrafficDrawerOpen}
          onSourceConnected={() => {
            void trafficSourcesQuery.refetch()
          }}
          projectName={projectName}
        />
      ) : null}

      <Drawer
        title="Review refresh"
        subtitle={primarySeoProfile?.name ?? projectName}
        open={Boolean(seoReview)}
        onClose={() => setSeoReview(null)}
      >
        {seoReview ? (
          <div className="grid gap-5">
            <dl className="grid gap-3 text-copy-14">
              <div>
                <dt className="text-secondary">Source</dt>
                <dd className="text-primary">{primarySeoConnection?.label ?? 'Search data'}</dd>
              </div>
              <div>
                <dt className="text-secondary">Reports</dt>
                <dd className="text-primary">
                  {seoReview.capabilities.map(cap => SEO_CAPABILITY_LABELS[cap]).join(', ')}
                </dd>
              </div>
            </dl>
            <p className="border-t border-(--line-row) pt-4 text-copy-15 text-primary">
              {seoReview.taskCount.toLocaleString('en-US')} planned provider{' '}
              {seoReview.taskCount === 1 ? 'request' : 'requests'}. Charges may apply.
            </p>
            <Saves
              primaryLabel={seoSyncMutation.isPending ? 'Starting…' : 'Confirm refresh'}
              saving={seoSyncMutation.isPending}
              onSave={() => void handleConfirmSeoRefresh()}
              onCancel={() => setSeoReview(null)}
            />
          </div>
        ) : null}
      </Drawer>
    </>
  )
}
