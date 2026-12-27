import { Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, Check, ChevronDown, LoaderCircle } from 'lucide-react'
import {
  getApiV1ProjectsByNameRunPreview,
  postApiV1ProjectsByNameGbpLocationsDiscover,
} from '@canonry/canonry-api-client'
import {
  getApiV1CdpStatusOptions,
  getApiV1ProjectsByNameGbpAccountsOptions,
  getApiV1ProjectsByNameGoogleConnectionsOptions,
  getApiV1ProjectsByNameGoogleConnectionsQueryKey,
  getApiV1ProjectsByNameSetupOptions,
  getApiV1ProjectsOptions,
  getApiV1ProjectsQueryKey,
  getApiV1SettingsOptions,
  getApiV1TelemetryOptions,
  getApiV1TelemetryQueryKey,
  putApiV1TelemetryMutation,
} from '@canonry/canonry-api-client/react-query'
import {
  GoogleApps,
  ONBOARDING_FLOW_VERSION,
  ProviderNames,
  RunKinds,
  SITE_AUDIT_ONBOARDING_PAGE_LIMIT,
  SchedulableRunKinds,
  formatLocaleLabel,
  normalizeProjectName,
  suggestedBrandName,
  uniqueQueryTexts,
  type LocationContext,
} from '@canonry/canonry-contracts'
import { extractErrorMessage } from '../lib/extract-error-message.js'

import {
  ApiError,
  createOnboardingProject,
  fetchGaProperties,
  fetchGoogleProperties,
  generateQueries,
  getOnboardingMode,
  hasExplicitBrowserApiKey,
  heyClient,
  saveGoogleProperty,
  saveSchedule,
  setCompetitors,
  setQueries,
  triggerRun,
  triggerSiteAudit,
  updateProject,
  type ApiApplyResult,
  type ApiGoogleProperty,
  type ApiProject,
} from '../api.js'
import { ConnectionMark } from '../components/settings/ConnectionMark.js'
import { YamlApplyPanel } from '../components/project/YamlApplyPanel.js'
import { savedQueriesBase } from '../components/setup/use-setup-queries.js'
import { AdminOnly } from '../components/shared/AccessControls.js'
import { Field, Fields, Saves, Tick, Ticks } from '../components/shared/SettingRows.js'
import { Button } from '../components/ui/button.js'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../components/ui/sheet.js'
import { asyncHandler } from '../lib/async-handler.js'
import { startGoogleOAuthPopup, type GoogleOAuthConnectionType } from '../lib/google-oauth-popup.js'
import { googleSignInApp } from '../lib/google-sign-in.js'
import { OneClickSignInHelp } from '../components/project/GoogleSignIn.js'
import { clearOnboardingDraft, readOnboardingDraft, writeOnboardingDraft } from '../lib/onboarding-draft.js'
import { markOnboardingRunLaunched, onboardingErrorReason } from '../lib/onboarding-telemetry.js'
import { cn } from '../lib/utils.js'
import { providerDisplayName } from '../lib/visibility-trend-helpers.js'
import { useOnboardingTelemetry } from '../hooks/use-onboarding-telemetry.js'
import { ProjectSetupTracker, type SetupTrackName } from './ProjectSetupTracker.js'
import { SetupPage } from '../router/sections.js'

export interface LaunchpadIdentity {
  canonicalDomain: string
  projectName: string
  /** The brand name suggested for the website, used when the field is left blank. */
  displayName: string
}

export const LAUNCHPAD_COUNTRIES = [
  { value: 'US', label: 'United States' },
  { value: 'CA', label: 'Canada' },
  { value: 'GB', label: 'United Kingdom' },
  { value: 'AU', label: 'Australia' },
  { value: 'NZ', label: 'New Zealand' },
  { value: 'IE', label: 'Ireland' },
  { value: 'DE', label: 'Germany' },
  { value: 'FR', label: 'France' },
  { value: 'ES', label: 'Spain' },
  { value: 'IT', label: 'Italy' },
  { value: 'NL', label: 'Netherlands' },
  { value: 'BR', label: 'Brazil' },
  { value: 'MX', label: 'Mexico' },
  { value: 'IN', label: 'India' },
  { value: 'SG', label: 'Singapore' },
  { value: 'JP', label: 'Japan' },
] as const

export const LAUNCHPAD_LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Spanish' },
  { value: 'fr', label: 'French' },
  { value: 'de', label: 'German' },
  { value: 'it', label: 'Italian' },
  { value: 'pt', label: 'Portuguese' },
  { value: 'nl', label: 'Dutch' },
  { value: 'ja', label: 'Japanese' },
] as const

type AddStepId = 'website' | 'google' | 'ai-visibility'
type RepeatChoice = 'not-scheduled' | 'weekly' | 'biweekly' | 'monthly'

const GOOGLE_ORDER: readonly GoogleOAuthConnectionType[] = ['gsc', 'ga4', 'gbp']

const GOOGLE_LABELS: Record<GoogleOAuthConnectionType, string> = {
  gsc: 'Search Console',
  ga4: 'Analytics',
  gbp: 'Business Profile',
}

/** Keep project creation on the locale values the website form explicitly supports. */
export function validateLaunchpadLocale(country: string, language: string): {
  countryValid: boolean
  languageValid: boolean
} {
  const normalizedCountry = country.trim().toUpperCase()
  const normalizedLanguage = language.trim().toLowerCase()
  return {
    countryValid: LAUNCHPAD_COUNTRIES.some(option => option.value === normalizedCountry),
    languageValid: LAUNCHPAD_LANGUAGES.some(option => option.value === normalizedLanguage),
  }
}

function isIpLiteralHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '')
  return /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host) || host.includes(':')
}

/**
 * Accept a public host or URL and make the intended server values visible
 * before submission. The server remains the authority for normalization and
 * validation; this protects the form from submitting obvious non-host input.
 */
export function deriveLaunchpadIdentity(value: string): LaunchpadIdentity | null {
  const trimmed = value.trim()
  if (!trimmed) return null

  const candidate = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`

  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    return null
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

  const canonicalDomain = parsed.hostname.toLowerCase().replace(/^www\./, '')
  if (
    !canonicalDomain
    || canonicalDomain === 'localhost'
    || isIpLiteralHost(canonicalDomain)
    || !canonicalDomain.includes('.')
  ) {
    return null
  }

  const projectName = normalizeProjectName(canonicalDomain)

  return projectName
    ? { canonicalDomain, projectName, displayName: suggestedBrandName(canonicalDomain) }
    : null
}

function onboardingError(error: unknown, fallback: string): string {
  if (error instanceof ApiError && error.statusCode === 409) {
    return 'A project with this name already exists. Change the project name, or open the existing project.'
  }
  return error instanceof Error && error.message ? error.message : fallback
}

function parseLines(text: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of text.split('\n')) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(trimmed)
  }
  return result
}

function parseServiceArea(text: string, country: string): LocationContext | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  const parts = trimmed.split(',').map(part => part.trim()).filter(Boolean)
  const city = parts[0] ?? trimmed
  const region = parts[1] ?? city
  return {
    label: trimmed,
    city,
    region,
    country,
  }
}

function formatServiceList(items: readonly string[]): string {
  if (items.length === 0) return ''
  if (items.length === 1) return items[0]!
  if (items.length === 2) return `${items[0]} and ${items[1]}`
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

function buildScheduleInput(choice: Exclude<RepeatChoice, 'not-scheduled'>) {
  const now = new Date()
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  const weekdayMap = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
  if (choice === 'weekly') {
    const day = weekdayMap[now.getDay()] ?? 'mon'
    return {
      kind: SchedulableRunKinds['answer-visibility'],
      preset: `weekly@${day}@6`,
      timezone,
    }
  }
  if (choice === 'biweekly') {
    const startDate = now.toISOString().slice(0, 10)
    return {
      kind: SchedulableRunKinds['answer-visibility'],
      recurrence: {
        everyDays: 14,
        startDate,
        time: '06:00',
      },
      timezone,
    }
  }
  return {
    kind: SchedulableRunKinds['answer-visibility'],
    cron: `0 6 ${now.getDate()} * *`,
    timezone,
  }
}

function SetupLoading() {
  return (
    <div className="page-room setup-room" aria-busy="true" aria-live="polite">
      <div className="mb-10">
        <h1 className="text-heading-30 text-primary">Preparing setup</h1>
        <p className="mt-1.5 text-copy-15 text-secondary">Checking the projects already on this install.</p>
      </div>
      <div className="flex max-w-[760px] items-center gap-3 rounded-lg border border-(--line-control) bg-(--card) p-4 text-copy-14 text-secondary" role="status">
        <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" />
        Loading projects…
      </div>
    </div>
  )
}

function SetupRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="page-room setup-room">
      <div className="mb-10">
        <h1 className="text-heading-30 text-primary">Can’t load projects</h1>
        <p className="mt-1.5 text-copy-15 text-secondary">Canonry could not confirm whether this install already has a project.</p>
      </div>
      <div className="max-w-[760px] rounded-lg border border-negative p-4" role="alert" tabIndex={-1}>
        <p className="text-copy-15-strong text-primary">Setup is paused to protect existing projects.</p>
        <p className="mt-1 text-copy-14 text-secondary">Check the connection or sign in again, then retry.</p>
        <Button type="button" className="mt-4" variant="secondary" onClick={onRetry}>
          Retry project check
        </Button>
      </div>
    </div>
  )
}

function StepItem({
  index,
  title,
  status,
  summary,
  isLast,
  onChangeStep,
  children,
}: {
  index: number
  title: string
  status: 'now' | 'done' | 'idle'
  summary?: string | null
  isLast?: boolean
  onChangeStep?: () => void
  children?: ReactNode
}) {
  const isNow = status === 'now'
  const isDone = status === 'done'
  return (
    <li
      className={cn(
        'step relative grid grid-cols-[32px_minmax(0,1fr)_auto] gap-5 pb-10',
        isNow && 'now',
        isDone && 'done',
        !isLast && 'before:absolute before:left-[15.5px] before:top-10 before:bottom-2 before:w-px before:bg-(--line-control) before:content-[""]',
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'mark grid size-8 place-items-center rounded-full border font-medium',
          isNow
            ? 'border-transparent bg-accent text-on-inverse'
            : isDone
              ? 'border-(--line-control) text-positive'
              : 'border-(--line-control) text-secondary',
        )}
      >
        {isDone ? <Check className="size-4" strokeWidth={2.5} /> : index}
      </span>

      <div className={cn('min-w-0', isNow && 'grid gap-6')}>
        <h2 className={cn('text-heading-18 leading-8', !isNow && !isDone ? 'text-secondary' : 'text-primary')}>
          {title}
        </h2>
        {!isNow && summary ? (
          <p className="mt-0.5 text-copy-15 text-secondary">{summary}</p>
        ) : null}
        {isNow ? children : null}
      </div>

      {!isNow && isDone && onChangeStep ? (
        <button
          type="button"
          className="link h-8 self-start text-copy-15-strong text-link hover:underline"
          onClick={onChangeStep}
        >
          Change
        </button>
      ) : (
        <span aria-hidden="true" />
      )}
    </li>
  )
}

/**
 * `/setup`. Preserves `?project=`, `?setupProject=`, `?onboarding=`, and
 * `?experience=` routing semantics:
 * - `?experience=legacy` (or `legacy` mode) opens the established wizard.
 * - `?project=` or `?setupProject=` opens the existing project's tracker.
 * - Bare `/setup` or `?experience=platform` runs the 3-step v8 flow.
 */
export function OnboardingSetupPage() {
  const search = useSearch({ from: '/setup' })
  const legacy = search.experience === 'legacy'
    || (search.experience !== 'platform' && getOnboardingMode() === 'legacy')
  if (legacy) {
    return <Suspense fallback={<SetupLoading />}>
      <SetupPage visibilityProjectName={search.setupProject ?? search.project} />
    </Suspense>
  }

  // `setupProject` and the `onboarding` frames are older first-run links; each
  // named a project, and every one of them was first-run setup.
  const projectName = search.project ?? search.setupProject
  if (projectName) {
    const track: SetupTrackName | undefined = search.track
      ?? (search.onboarding === 'site-health' ? 'agent-readiness' : undefined)
    return <Suspense fallback={<SetupLoading />}>
      <ProjectSetupTracker key={projectName} projectName={projectName} firstRun={search.onboarding !== undefined} track={track} />
    </Suspense>
  }
  // Keyed by the address, so the entry decides afresh after it moves to Add a project.
  const addProject = search.experience === 'platform'
  return <SetupEntry key={addProject ? 'add-project' : 'entry'} addProject={addProject} />
}

/**
 * A bare `/setup`: the first setup, the setup of the install's only project
 * while it is unfinished, or else adding a project, at `?experience=platform` so
 * the address, title and breadcrumb all name the page.
 */
function SetupEntry({ addProject }: { addProject: boolean }) {
  const navigate = useNavigate()
  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    retry: false,
    // A cached list can predate a CLI or API creation; decide on a fresh read.
    refetchOnMount: 'always',
  })
  const fresh = projectsQuery.isSuccess && projectsQuery.isFetchedAfterMount
  // Decided once, on the first fresh read. A later refetch (the form refreshes
  // the list after a name conflict) must not swap the form for a redirect and
  // hide the conflict it is reporting.
  const onlyProject = !addProject && fresh && projectsQuery.data.length === 1 ? projectsQuery.data[0] : undefined
  // Whether the only project finished setup decides where a bare /setup goes.
  const onlySetupQuery = useQuery({
    ...getApiV1ProjectsByNameSetupOptions({ client: heyClient, path: { name: onlyProject?.name ?? '' } }),
    enabled: onlyProject !== undefined,
    retry: false,
  })
  const [entry, setEntry] = useState<{ redirectTo: string } | { addProject: true } | { firstRun: boolean } | null>(null)
  useEffect(() => {
    if (entry || !fresh) return
    const projects = projectsQuery.data
    if (addProject || projects.length === 0) {
      setEntry({ firstRun: projects.length === 0 })
      return
    }
    if (onlyProject) {
      // The install's only project continues its own setup until it is
      // complete. An agent or the CLI may have created it, and the tracker
      // shows exactly where it stands; a read that fails opens it too.
      if (onlySetupQuery.isPending) return
      setEntry(onlySetupQuery.data?.complete === true ? { addProject: true } : { redirectTo: onlyProject.name })
      return
    }
    setEntry({ addProject: true })
  }, [addProject, entry, fresh, onlyProject, onlySetupQuery.data, onlySetupQuery.isPending, projectsQuery.data])
  useEffect(() => {
    if (!entry) return
    if ('redirectTo' in entry) {
      void navigate({ to: '/setup', search: { project: entry.redirectTo, onboarding: 'first-run' }, replace: true })
    } else if ('addProject' in entry) {
      void navigate({ to: '/setup', search: { experience: 'platform' }, replace: true })
    }
  }, [entry, navigate])

  if (!entry && projectsQuery.isError) return <SetupRetry onRetry={() => { void projectsQuery.refetch() }} />
  if (!entry || 'redirectTo' in entry || 'addProject' in entry) return <SetupLoading />
  return <NewProjectSetup firstRun={entry.firstRun} />
}

function NewProjectSetup({ firstRun }: { firstRun: boolean }) {
  return (
    <AdminOnly title={firstRun ? 'Set up Canonry' : 'Add a project'}>
      <NewProjectSetupBody firstRun={firstRun} />
    </AdminOnly>
  )
}

/**
 * 3-step v8 stepper: Website -> Google -> AI Visibility.
 */
function NewProjectSetupBody({ firstRun }: { firstRun: boolean }) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  // Telemetry status is operator-only, and the server grants operator access
  // only to a key sent as a bearer header, never to a session cookie.
  const telemetryReadable = firstRun && hasExplicitBrowserApiKey()
  const telemetryQuery = useQuery({
    ...getApiV1TelemetryOptions({ client: heyClient }),
    enabled: telemetryReadable,
    retry: false,
  })
  const telemetryMutation = useMutation(putApiV1TelemetryMutation())
  const [draft] = useState(() => readOnboardingDraft('platform'))

  // Stepper state
  const [activeStep, setActiveStep] = useState<AddStepId>('website')
  const [createdProject, setCreatedProject] = useState<ApiProject | null>(null)
  const [scanStarted, setScanStarted] = useState(false)
  const [importOpen, setImportOpen] = useState(false)

  // Step 1: Website
  const [domain, setDomain] = useState(draft.domain ?? '')
  const [projectName, setProjectName] = useState(draft.projectName ?? '')
  const [displayName, setDisplayName] = useState(draft.displayName ?? '')
  const [aliasesText, setAliasesText] = useState('')
  const [country, setCountry] = useState(draft.country ?? 'US')
  const [language, setLanguage] = useState(draft.language ?? 'en')
  const [serviceArea, setServiceArea] = useState('')
  const [scanSite, setScanSite] = useState(true)
  const [creating, setCreating] = useState(false)
  const [domainChecked, setDomainChecked] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const [conflictName, setConflictName] = useState<string | null>(null)

  // Step 2: Google (sequential OAuth popups)
  const [selectedGoogle, setSelectedGoogle] = useState<Record<GoogleOAuthConnectionType, boolean>>({
    gsc: true,
    ga4: true,
    gbp: false,
  })
  const [googleStepDone, setGoogleStepDone] = useState(false)
  const [googleSkipped, setGoogleSkipped] = useState(false)
  const [oauthBusyType, setOauthBusyType] = useState<GoogleOAuthConnectionType | null>(null)
  const [googleError, setGoogleError] = useState<string | null>(null)
  const [googleNotice, setGoogleNotice] = useState<string | null>(null)
  const [gscSites, setGscSites] = useState<ApiGoogleProperty[] | null>(null)
  const [selectedGscProperty, setSelectedGscProperty] = useState('')
  const [savingGscProperty, setSavingGscProperty] = useState(false)
  const [gaProperties, setGaProperties] = useState<Array<{ propertyId: string; displayName: string; accountName: string }> | null>(null)
  const [selectedGaProperty, setSelectedGaProperty] = useState('')
  const [savingGaProperty, setSavingGaProperty] = useState(false)
  const [selectedGbpAccount, setSelectedGbpAccount] = useState('')
  const [gbpDiscoverResult, setGbpDiscoverResult] = useState<string | null>(null)
  const [gbpDiscovering, setGbpDiscovering] = useState(false)

  // Step 3: AI Visibility
  const [competitorsText, setCompetitorsText] = useState(draft.competitorsText ?? '')
  const [queriesText, setQueriesText] = useState(draft.queriesText ?? '')
  const [selectedEngines, setSelectedEngines] = useState<string[]>([])
  const [enginesInitialized, setEnginesInitialized] = useState(false)
  const [repeatChoice, setRepeatChoice] = useState<RepeatChoice>('biweekly')
  const [generatingQueries, setGeneratingQueries] = useState(false)
  const [generateMessage, setGenerateMessage] = useState<string | null>(null)
  const [generateError, setGenerateError] = useState<string | null>(null)
  const [step3Busy, setStep3Busy] = useState(false)
  const [step3Error, setStep3Error] = useState<string | null>(null)

  const conflictProjectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    enabled: conflictName !== null,
    retry: false,
  })
  const existingProjectName = conflictName === null
    ? null
    : conflictProjectsQuery.data?.find(project => normalizeProjectName(project.name) === conflictName)?.name ?? conflictName

  // Step 2 & 3 queries (enabled once project exists / step reached)
  const settingsQuery = useQuery({
    ...getApiV1SettingsOptions({ client: heyClient }),
    enabled: createdProject !== null,
    retry: false,
  })
  const cdpStatusQuery = useQuery({
    ...getApiV1CdpStatusOptions({ client: heyClient }),
    enabled: createdProject !== null && activeStep === 'ai-visibility',
    retry: false,
  })
  const googleConnectionsQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleConnectionsOptions({
      client: heyClient,
      path: { name: createdProject?.name ?? '' },
    }),
    enabled: createdProject !== null && activeStep === 'google',
    retry: false,
  })
  const gbpAccountsQuery = useQuery({
    ...getApiV1ProjectsByNameGbpAccountsOptions({
      client: heyClient,
      path: { name: createdProject?.name ?? '' },
    }),
    enabled: createdProject !== null
      && activeStep === 'google'
      && (Array.isArray(googleConnectionsQuery.data) && googleConnectionsQuery.data.some(conn => conn.connectionType === 'gbp')),
    retry: false,
  })

  // Telemetry state
  const telemetryStatus = !telemetryReadable || telemetryQuery.isError ? undefined : telemetryQuery.data
  const telemetryEnabled = typeof telemetryStatus?.enabled === 'boolean'
    ? telemetryStatus.enabled
    : null
  const telemetryChecked = telemetryMutation.isPending
    ? telemetryMutation.variables.body.enabled
    : telemetryEnabled
  const [telemetryError, setTelemetryError] = useState<string | null>(null)

  const errorRef = useRef<HTMLDivElement>(null)
  const projectDetailsRef = useRef<HTMLDetailsElement>(null)
  const projectNameRef = useRef<HTMLInputElement>(null)
  const { onboardingSessionId, emit } = useOnboardingTelemetry('platform')

  useEffect(() => {
    emit({
      flowVersion: ONBOARDING_FLOW_VERSION,
      onboardingSessionId,
      event: 'onboarding.started',
      step: 'project',
      resumed: false,
    }, 'onboarding.started')
  }, [emit, onboardingSessionId])

  useEffect(() => {
    if (createdProject) return
    writeOnboardingDraft('platform', {
      domain,
      projectName,
      displayName,
      country,
      language,
      competitorsText,
      queriesText,
    })
  }, [createdProject, domain, projectName, displayName, country, language, competitorsText, queriesText])

  // Once the project exists, this page is no longer where its setup continues.
  // Keep the lists typed here in the project's own draft: its tracker starts from
  // the queries, and only the established wizard shows the competitors again.
  const savedBaseRef = useRef(savedQueriesBase([]))
  const listDraftScope = createdProject ? `wizard:${createdProject.name}` : null
  useEffect(() => {
    if (!listDraftScope) return
    writeOnboardingDraft(listDraftScope, {
      ...(queriesText.trim() ? { queriesText, queriesBase: savedBaseRef.current } : {}),
      ...(competitorsText.trim() ? { competitorsText } : {}),
    })
  }, [competitorsText, listDraftScope, queriesText])

  // Connected AI engines inventory
  const availableEngines = useMemo(() => {
    const providers = (settingsQuery.data?.providers ?? []).filter(
      provider => provider.configured && provider.kind !== 'answer-service' && provider.name !== ProviderNames.openrouter,
    )
    const list = providers.map(provider => ({
      name: provider.name,
      displayName: provider.displayName ?? providerDisplayName(provider.name),
      model: provider.model || provider.defaultModel || null,
    }))
    if (typeof cdpStatusQuery.data?.browserVersion === 'string') {
      list.push({
        name: ProviderNames.cdpChatgpt,
        displayName: 'ChatGPT in Chrome',
        model: null,
      })
    }
    return list
  }, [cdpStatusQuery.data?.browserVersion, settingsQuery.data?.providers])

  useEffect(() => {
    if (enginesInitialized || availableEngines.length === 0) return
    setSelectedEngines(availableEngines.map(engine => engine.name))
    setEnginesInitialized(true)
  }, [availableEngines, enginesInitialized])

  // Google connection tracking
  const googleConnections = Array.isArray(googleConnectionsQuery.data) ? googleConnectionsQuery.data : []
  const connectedGoogleTypes = useMemo(() => {
    const set = new Set<GoogleOAuthConnectionType>()
    for (const conn of googleConnections) {
      set.add(conn.connectionType)
    }
    return set
  }, [googleConnections])

  useEffect(() => {
    if (!createdProject || activeStep !== 'google') return
    const gscConn = googleConnections.find(c => c.connectionType === 'gsc')
    if (gscConn) {
      if (gscConn.propertyId && !selectedGscProperty) setSelectedGscProperty(gscConn.propertyId)
      if (gscSites === null) {
        void fetchGoogleProperties(createdProject.name)
          .then(res => setGscSites(res.sites))
          .catch(() => setGscSites([]))
      }
    }
    const gaConn = googleConnections.find(c => c.connectionType === 'ga4')
    if (gaConn) {
      if (gaConn.propertyId && !selectedGaProperty) setSelectedGaProperty(gaConn.propertyId)
      if (gaProperties === null) {
        void fetchGaProperties(createdProject.name)
          .then(res => setGaProperties(res.properties))
          .catch(() => setGaProperties([]))
      }
    }
  }, [activeStep, createdProject, gaProperties, googleConnections, gscSites, selectedGaProperty, selectedGscProperty])

  useEffect(() => {
    if (!selectedGbpAccount && gbpAccountsQuery.data && gbpAccountsQuery.data.accounts.length > 0) {
      setSelectedGbpAccount(gbpAccountsQuery.data.accounts[0]!.name)
    }
  }, [gbpAccountsQuery.data?.accounts, selectedGbpAccount])

  const resetDraft = () => {
    clearOnboardingDraft('platform')
    setDomain('')
    setProjectName('')
    setDisplayName('')
    setAliasesText('')
    setCountry('US')
    setLanguage('en')
    setServiceArea('')
    setCreateError(null)
    setConflictName(null)
  }

  const identity = deriveLaunchpadIdentity(domain)
  const resolvedProjectName = projectName.trim() || identity?.projectName || ''
  const resolvedDisplayName = displayName.trim() || identity?.displayName || ''
  const localeLabel = formatLocaleLabel(country, language)
  const { countryValid, languageValid } = validateLaunchpadLocale(country, language)
  const localeValid = countryValid && languageValid
  const dirty = Boolean(
    domain || projectName || displayName || aliasesText || serviceArea || country !== 'US' || language !== 'en',
  )
  const domainInvalid = Boolean(domain && !identity && domainChecked)

  useEffect(() => {
    if (!createError) return
    if (conflictName !== null && projectNameRef.current) {
      if (projectDetailsRef.current) projectDetailsRef.current.open = true
      projectNameRef.current.focus()
      return
    }
    errorRef.current?.focus()
  }, [conflictName, createError])

  const submitStep1 = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setDomainChecked(true)
    if (!identity || !localeValid || creating) return

    setCreating(true)
    setCreateError(null)
    setConflictName(null)

    const aliases = parseLines(aliasesText)
    const location = parseServiceArea(serviceArea, country)

    try {
      let project: ApiProject
      if (createdProject) {
        project = await updateProject(createdProject.name, {
          displayName: resolvedDisplayName,
          canonicalDomain: identity.canonicalDomain,
          country,
          language,
          aliases,
          ...(location ? { locations: [location], defaultLocation: location.label } : {}),
        })
      } else {
        project = await createOnboardingProject({
          name: resolvedProjectName,
          displayName: resolvedDisplayName,
          canonicalDomain: identity.canonicalDomain,
          country,
          language,
          ...(aliases.length > 0 ? { aliases } : {}),
          ...(location ? { locations: [location], defaultLocation: location.label } : {}),
        })
        emit({
          flowVersion: ONBOARDING_FLOW_VERSION,
          onboardingSessionId,
          event: 'onboarding.step_completed',
          step: 'project',
          method: 'manual',
        }, 'onboarding.step_completed:project')
      }

      if (scanSite && !scanStarted) {
        try {
          await triggerSiteAudit(project.name, {
            expectedMainDomain: project.canonicalDomain,
            checkDeadLinks: true,
            maxPages: SITE_AUDIT_ONBOARDING_PAGE_LIMIT,
            sites: [],
          })
          setScanStarted(true)
        } catch {
          // A scan failure never blocks moving forward in setup.
        }
      }

      setCreatedProject(project)
      writeOnboardingDraft('platform', { domain: '', projectName: '', displayName: '', competitorsText: '', queriesText: '' })
      await queryClient.invalidateQueries({
        queryKey: getApiV1ProjectsQueryKey({ client: heyClient }),
      })
      setActiveStep('google')
    } catch (error) {
      const conflict = error instanceof ApiError && error.statusCode === 409
      setConflictName(conflict ? normalizeProjectName(resolvedProjectName) : null)
      setCreateError(onboardingError(error, 'Could not create the project. Try again.'))
      emit({
        flowVersion: ONBOARDING_FLOW_VERSION,
        onboardingSessionId,
        event: 'onboarding.blocked',
        step: 'project',
        action: 'save',
        reasonCode: onboardingErrorReason(error, 'project_create_failed'),
      }, 'onboarding.blocked:project')
      if (conflict) {
        void queryClient.invalidateQueries({
          queryKey: getApiV1ProjectsQueryKey({ client: heyClient }),
        })
      }
    } finally {
      setCreating(false)
    }
  }

  // Sequential OAuth popup handler (one user click per popup)
  const googleReady = (type: GoogleOAuthConnectionType) => googleSignInApp(settingsQuery.data?.google, type) !== null
  const googleConfigured = GOOGLE_ORDER.some(googleReady)
  // The built-in sign-in serves some services only. With no app at all, every choice stays and the step points to Settings.
  const googleNeedsOwnApp = GOOGLE_ORDER.filter(type => googleConfigured && !googleReady(type) && !connectedGoogleTypes.has(type))
  const pendingGoogleTypes = GOOGLE_ORDER.filter(type => (
    selectedGoogle[type] && !connectedGoogleTypes.has(type) && !googleNeedsOwnApp.includes(type)
  ))
  const nextGoogleType = pendingGoogleTypes.at(0) ?? null

  const handleStartNextGoogleOAuth = async () => {
    if (!createdProject || !nextGoogleType || oauthBusyType) return
    setOauthBusyType(nextGoogleType)
    setGoogleError(null)
    setGoogleNotice(null)
    try {
      const outcome = await startGoogleOAuthPopup(createdProject.name, nextGoogleType, (completed) => {
        setOauthBusyType(null)
        setGoogleNotice(
          completed
            ? `${GOOGLE_LABELS[nextGoogleType]} connected.`
            : `${GOOGLE_LABELS[nextGoogleType]} sign-in closed.`,
        )
        void queryClient.invalidateQueries({
          queryKey: getApiV1ProjectsByNameGoogleConnectionsQueryKey({
            client: heyClient,
            path: { name: createdProject.name },
          }),
        })
      })
      if (outcome === 'popup') {
        setGoogleNotice(`Finish ${GOOGLE_LABELS[nextGoogleType]} sign-in in the popup window.`)
      }
    } catch (err) {
      setOauthBusyType(null)
      setGoogleError(extractErrorMessage(err))
    }
  }

  const handleSaveGscProperty = async (siteUrl: string) => {
    if (!createdProject || !siteUrl) return
    setSelectedGscProperty(siteUrl)
    setSavingGscProperty(true)
    setGoogleError(null)
    try {
      await saveGoogleProperty(createdProject.name, 'gsc', siteUrl)
      setGoogleNotice('Search Console property saved.')
    } catch (err) {
      setGoogleError(extractErrorMessage(err))
    } finally {
      setSavingGscProperty(false)
    }
  }

  const handleSaveGaProperty = async (propertyId: string) => {
    if (!createdProject || !propertyId) return
    setSelectedGaProperty(propertyId)
    setSavingGaProperty(true)
    setGoogleError(null)
    try {
      await saveGoogleProperty(createdProject.name, 'ga4', propertyId)
      setGoogleNotice('Google Analytics property saved.')
    } catch (err) {
      setGoogleError(extractErrorMessage(err))
    } finally {
      setSavingGaProperty(false)
    }
  }

  const handleDiscoverGbp = async () => {
    if (!createdProject || gbpDiscovering) return
    setGbpDiscovering(true)
    setGoogleError(null)
    try {
      const response = await postApiV1ProjectsByNameGbpLocationsDiscover({
        client: heyClient,
        path: { name: createdProject.name },
        body: {
          ...(selectedGbpAccount ? { accountName: selectedGbpAccount } : {}),
          selectAllNew: true,
        },
      })
      if (response.error !== undefined) {
        setGoogleError(extractErrorMessage(response.error))
      } else {
        setGbpDiscoverResult(`${response.data.totalSelected} of ${response.data.totalDiscovered} locations followed`)
      }
    } catch (err) {
      setGoogleError(extractErrorMessage(err))
    } finally {
      setGbpDiscovering(false)
    }
  }

  const handleContinueGoogle = () => {
    setGoogleSkipped(connectedGoogleTypes.size === 0)
    setGoogleStepDone(true)
    setActiveStep('ai-visibility')
  }

  const handleSkipGoogle = () => {
    setGoogleSkipped(true)
    setGoogleStepDone(true)
    setActiveStep('ai-visibility')
  }

  // Step 3: Query suggestions + save / launch
  const parsedCompetitors = parseLines(competitorsText)
  const parsedQueries = uniqueQueryTexts(queriesText.split('\n'))
  const generateProvider = availableEngines.find(
    engine => engine.name !== ProviderNames.cdpChatgpt && selectedEngines.includes(engine.name),
  ) ?? availableEngines.find(engine => engine.name !== ProviderNames.cdpChatgpt)

  const handleSuggestQueries = async () => {
    if (!createdProject || !generateProvider || generatingQueries) return
    setGeneratingQueries(true)
    setGenerateError(null)
    setGenerateMessage(null)
    try {
      const result = await generateQueries(createdProject.name, generateProvider.name, 5)
      const existingKeys = new Set(parsedQueries.map(q => q.toLowerCase()))
      const added = result.queries.map(q => q.trim()).filter(q => q && !existingKeys.has(q.toLowerCase()))
      if (added.length > 0) {
        setQueriesText(prev => prev.trim() ? `${prev.trimEnd()}\n${added.join('\n')}` : added.join('\n'))
        setGenerateMessage(`Added ${added.length} ${added.length === 1 ? 'query' : 'queries'}.`)
      } else {
        setGenerateMessage('No new queries suggested.')
      }
    } catch (err) {
      setGenerateError(extractErrorMessage(err))
    } finally {
      setGeneratingQueries(false)
    }
  }

  /** Saves the typed competitors and queries. The project then holds them, so their draft goes. */
  const saveTypedLists = async (project: ApiProject): Promise<void> => {
    if (parsedCompetitors.length > 0) {
      await setCompetitors(project.name, parsedCompetitors, { acknowledgeBulkAdd: true })
    }
    if (parsedQueries.length > 0) {
      const saved = await setQueries(project.name, parsedQueries)
      savedBaseRef.current = savedQueriesBase(saved.map(row => row.query))
    }
    clearOnboardingDraft(`wizard:${project.name}`)
  }

  const saveStep3Config = async (): Promise<ApiProject> => {
    if (!createdProject) throw new Error('Create the website step first.')
    await saveTypedLists(createdProject)
    let updated = createdProject
    if (selectedEngines.length > 0) {
      updated = await updateProject(createdProject.name, { providers: selectedEngines })
      setCreatedProject(updated)
    }
    if (repeatChoice !== 'not-scheduled') {
      await saveSchedule(createdProject.name, buildScheduleInput(repeatChoice))
    }
    return updated
  }

  const handleRunFirstCheck = async () => {
    if (!createdProject || step3Busy || parsedQueries.length === 0 || selectedEngines.length === 0) return
    setStep3Busy(true)
    setStep3Error(null)
    try {
      const project = await saveStep3Config()
      const previewResponse = await getApiV1ProjectsByNameRunPreview({
        client: heyClient,
        path: { name: project.name },
      })
      if (previewResponse.error !== undefined) {
        throw previewResponse.error
      }
      const preview = previewResponse.data
      if (!preview.canStart || !preview.previewToken) {
        throw new Error('Connect an AI engine and add at least one query before starting a check.')
      }
      const run = await triggerRun(project.name, { previewToken: preview.previewToken })
      markOnboardingRunLaunched(project.name, run.id, RunKinds['answer-visibility'])
      clearOnboardingDraft('platform')
      await queryClient.invalidateQueries({
        queryKey: getApiV1ProjectsQueryKey({ client: heyClient }),
      })
      await navigate({
        to: '/setup',
        search: { project: project.name, ...(firstRun ? { onboarding: 'first-run' as const } : {}) },
        replace: true,
      })
    } catch (err) {
      setStep3Error(extractErrorMessage(err))
      setStep3Busy(false)
    }
  }

  /** Leaves for Settings with the typed lists saved. Starts no check and saves no schedule. */
  const handleConnectEngine = async () => {
    if (!createdProject || step3Busy) return
    setStep3Busy(true)
    setStep3Error(null)
    try {
      await saveTypedLists(createdProject)
      await navigate({ to: '/settings' })
    } catch (err) {
      setStep3Error(extractErrorMessage(err))
      setStep3Busy(false)
    }
  }

  const handleFinishLater = async () => {
    if (!createdProject || step3Busy) return
    setStep3Busy(true)
    setStep3Error(null)
    try {
      const project = await saveStep3Config()
      clearOnboardingDraft('platform')
      await queryClient.invalidateQueries({
        queryKey: getApiV1ProjectsQueryKey({ client: heyClient }),
      })
      await navigate({
        to: '/projects/$projectName',
        params: { projectName: project.name },
        replace: true,
      })
    } catch (err) {
      setStep3Error(extractErrorMessage(err))
      setStep3Busy(false)
    }
  }

  const handleImported = async (applied?: ApiApplyResult[]) => {
    setImportOpen(false)
    clearOnboardingDraft('platform')
    await queryClient.invalidateQueries({
      queryKey: getApiV1ProjectsQueryKey({ client: heyClient }),
    })
    if (applied && applied.length === 1) {
      await navigate({
        to: '/projects/$projectName',
        params: { projectName: applied[0]!.name },
        replace: true,
      })
      return
    }
    if (applied && applied.length > 1) {
      await navigate({ to: '/projects', replace: true })
    }
  }

  const updateTelemetry = async (enabled: boolean) => {
    setTelemetryError(null)
    try {
      const status = await telemetryMutation.mutateAsync({ client: heyClient, body: { enabled } })
      queryClient.setQueryData(
        getApiV1TelemetryQueryKey({ client: heyClient }),
        status,
      )
      if (status.enabled !== enabled) {
        setTelemetryError(`The server kept telemetry ${status.enabled ? 'on' : 'off'}. Check its telemetry settings.`)
      }
    } catch {
      setTelemetryError('Could not update telemetry. Try again.')
    }
  }

  const step1Summary = createdProject
    ? `${createdProject.canonicalDomain}, ${localeLabel}${scanStarted ? '. Agent Readiness audit scan started' : ''}`
    : null
  const connectedLabels = GOOGLE_ORDER.filter(type => connectedGoogleTypes.has(type)).map(type => GOOGLE_LABELS[type])
  const step2Summary = connectedLabels.length > 0
    ? formatServiceList(connectedLabels)
    : googleSkipped
      ? 'Skipped'
      : null

  return (
    <div className="page-room setup-room">
      <header className="mb-10 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-heading-30 text-primary">{firstRun ? 'Set up Canonry' : 'Add a project'}</h1>
          <p className="mt-1.5 max-w-prose text-copy-15 text-secondary">
            {firstRun
              ? 'Add your first website to get its Agent Readiness score and first AI Visibility result.'
              : 'About five minutes'}
          </p>
        </div>
        {firstRun ? (
          <Button asChild variant="ghost" className="shrink-0">
            <Link to="/agent-setup">
              <Bot className="size-4" aria-hidden="true" />
              Set up with an agent
            </Link>
          </Button>
        ) : null}
      </header>

      <ol className="steps m-0 max-w-[760px] list-none p-0" aria-label="Setup steps">
        <StepItem
          index={1}
          title="Website"
          status={activeStep === 'website' ? 'now' : createdProject ? 'done' : 'idle'}
          summary={step1Summary}
          onChangeStep={createdProject ? () => setActiveStep('website') : undefined}
        >
          <p className="-mt-5 text-copy-15 text-secondary">
            The site to measure, and the names AI answers use for it
          </p>

          <form aria-label="Website" className="grid gap-6" onSubmit={asyncHandler(submitStep1)} noValidate>
            <Fields one>
              <Field
                label="Website URL"
                htmlFor="launchpad-domain"
                error={domainInvalid ? 'Enter a public domain, such as example.com.' : undefined}
              >
                <input
                  id="launchpad-domain"
                  type="text"
                  inputMode="url"
                  autoComplete="url"
                  autoCapitalize="none"
                  spellCheck={false}
                  required
                  aria-invalid={domainInvalid}
                  aria-describedby={domainInvalid ? 'launchpad-domain-error' : undefined}
                  placeholder="https://example.com"
                  value={domain}
                  onBlur={() => setDomainChecked(true)}
                  onChange={(event) => {
                    setDomain(event.target.value)
                    setCreateError(null)
                    setConflictName(null)
                  }}
                />
              </Field>

              <Field
                label="Brand name"
                htmlFor="launchpad-display-name"
                help={<span id="launchpad-display-name-hint">Answers that name this brand count as mentions.</span>}
              >
                <input
                  id="launchpad-display-name"
                  type="text"
                  autoComplete="organization"
                  aria-describedby="launchpad-display-name-hint"
                  placeholder={identity?.displayName ?? 'Your brand'}
                  value={displayName}
                  onChange={event => setDisplayName(event.target.value)}
                />
              </Field>

              <Field
                label="Other names"
                htmlFor="launchpad-aliases"
                size="wide"
                help="Short names, old names, the owner’s name"
              >
                <textarea
                  id="launchpad-aliases"
                  rows={2}
                  placeholder="One on each line"
                  value={aliasesText}
                  onChange={event => setAliasesText(event.target.value)}
                />
              </Field>
            </Fields>

            <details ref={projectDetailsRef} className="group border-y border-(--line-row)">
              <summary className="flex min-h-11 cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-copy-15 [&::-webkit-details-marker]:hidden">
                <span className="text-copy-15-strong text-primary">Project details</span>
                <span className="flex items-center gap-2 text-copy-14 text-secondary">
                  {localeLabel}
                  <ChevronDown className="size-4 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden="true" />
                </span>
              </summary>
              <div className="pb-5 pt-3">
                <Fields>
                  {identity && !createdProject ? (
                    <Field
                      label="Project name"
                      htmlFor="launchpad-project-name"
                      size="wide"
                    >
                      <input
                        ref={projectNameRef}
                        id="launchpad-project-name"
                        type="text"
                        placeholder={identity.projectName}
                        aria-invalid={conflictName !== null}
                        aria-describedby={conflictName !== null ? 'launchpad-create-error' : undefined}
                        value={projectName}
                        onChange={(event) => {
                          setProjectName(event.target.value)
                          if (conflictName !== null) {
                            setConflictName(null)
                            setCreateError(null)
                          }
                        }}
                      />
                    </Field>
                  ) : null}

                  <Field label="Country" htmlFor="launchpad-country" size="third">
                    <select
                      id="launchpad-country"
                      value={country}
                      onChange={event => setCountry(event.target.value)}
                    >
                      {LAUNCHPAD_COUNTRIES.map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </Field>

                  <Field label="Language" htmlFor="launchpad-language" size="third">
                    <select
                      id="launchpad-language"
                      value={language}
                      onChange={event => setLanguage(event.target.value)}
                    >
                      {LAUNCHPAD_LANGUAGES.map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </Field>

                  <Field
                    label="Service area"
                    htmlFor="launchpad-service-area"
                    help="For a local business. Leave it empty for one that serves everywhere"
                  >
                    <input
                      id="launchpad-service-area"
                      type="text"
                      placeholder="Austin, TX"
                      value={serviceArea}
                      onChange={event => setServiceArea(event.target.value)}
                    />
                  </Field>
                </Fields>
              </div>
            </details>

            <Tick
              id="launchpad-scan-site"
              label="Scan the site for Agent Readiness"
              quiet="Costs nothing, takes a few minutes"
              checked={scanSite}
              disabled={creating}
              onChange={setScanSite}
            />

            {createError ? (
              <div ref={errorRef} className="rounded-lg border border-negative p-3" role="alert" tabIndex={-1}>
                <p id="launchpad-create-error" className="text-copy-14 text-negative">{createError}</p>
                {existingProjectName !== null ? (
                  <Button asChild variant="secondary" size="sm" className="mt-3">
                    <Link to="/projects/$projectName" params={{ projectName: existingProjectName }}>Open {existingProjectName}</Link>
                  </Button>
                ) : null}
              </div>
            ) : null}

            <Saves
              primaryType="submit"
              primaryLabel={creating ? 'Creating project…' : createdProject ? 'Save and continue' : 'Continue'}
              disabled={!identity || !localeValid || creating}
              saving={creating}
              cancel={firstRun ? false : (
                <Button asChild variant="outline">
                  <Link to="/projects" onClick={() => clearOnboardingDraft('platform')}>Cancel</Link>
                </Button>
              )}
              extras={
                <>
                  {dirty && !createdProject ? (
                    <Button type="button" variant="ghost" disabled={creating} onClick={resetDraft}>
                      Reset unsaved fields
                    </Button>
                  ) : null}
                  {!createdProject ? (
                    <button
                      type="button"
                      className="link text-copy-15-strong text-link hover:underline"
                      title="The project file that cnry export makes, or one written by hand"
                      onClick={() => setImportOpen(true)}
                    >
                      Import a project file
                    </button>
                  ) : null}
                </>
              }
            />
          </form>
        </StepItem>

        <StepItem
          index={2}
          title="Google"
          status={activeStep === 'google' ? 'now' : googleStepDone ? 'done' : 'idle'}
          summary={step2Summary}
          onChangeStep={createdProject && googleStepDone ? () => setActiveStep('google') : undefined}
        >
          <p className="-mt-5 text-copy-15 text-secondary">
            Visits, searches and the business profile come from Google. Sign in sequentially for each service you choose.
          </p>

          <Ticks rows label="Google services">
            {GOOGLE_ORDER.map(type => (
              <Tick
                key={type}
                label={GOOGLE_LABELS[type]}
                quiet={
                  connectedGoogleTypes.has(type)
                    ? 'Connected'
                    : googleNeedsOwnApp.includes(type)
                      ? 'Needs your own Google app'
                      : type === 'gsc'
                        ? 'Searches and clicks'
                        : type === 'ga4'
                          ? 'Visits and key events'
                          : 'For a local business'
                }
                checked={selectedGoogle[type] && !googleNeedsOwnApp.includes(type)}
                disabled={oauthBusyType !== null || connectedGoogleTypes.has(type) || googleNeedsOwnApp.includes(type)}
                onChange={checked => setSelectedGoogle(prev => ({ ...prev, [type]: checked }))}
              />
            ))}
          </Ticks>

          {googleNeedsOwnApp.length > 0 ? (
            <p className="text-copy-14 text-secondary">
              For {formatServiceList(googleNeedsOwnApp.map(type => GOOGLE_LABELS[type]))}, add your own Google app in{' '}
              <Link to="/settings" hash="google" className="text-link hover:underline">Settings</Link>. You can do it later.
            </p>
          ) : null}

          {createdProject && connectedGoogleTypes.has('gsc') ? (
            <Field label="Search Console property" htmlFor="step2-gsc-property">
              <select
                id="step2-gsc-property"
                value={selectedGscProperty}
                disabled={savingGscProperty || gscSites === null}
                onChange={event => { void handleSaveGscProperty(event.target.value) }}
              >
                <option value="">{gscSites === null ? 'Loading properties…' : 'Choose a property'}</option>
                {(gscSites ?? []).map(site => (
                  <option key={site.siteUrl} value={site.siteUrl}>{site.siteUrl}</option>
                ))}
              </select>
            </Field>
          ) : null}

          {createdProject && connectedGoogleTypes.has('ga4') ? (
            <Field label="Google Analytics property" htmlFor="step2-ga-property">
              <select
                id="step2-ga-property"
                value={selectedGaProperty}
                disabled={savingGaProperty || gaProperties === null}
                onChange={event => { void handleSaveGaProperty(event.target.value) }}
              >
                <option value="">{gaProperties === null ? 'Loading properties…' : 'Choose a property'}</option>
                {(gaProperties ?? []).map(prop => (
                  <option key={prop.propertyId} value={prop.propertyId}>
                    {prop.accountName} · {prop.displayName} ({prop.propertyId})
                  </option>
                ))}
              </select>
            </Field>
          ) : null}

          {createdProject && connectedGoogleTypes.has('gbp') ? (
            <div className="grid gap-3">
              <Fields>
                <Field label="Business Profile account" htmlFor="step2-gbp-account">
                  <select
                    id="step2-gbp-account"
                    value={selectedGbpAccount}
                    disabled={gbpAccountsQuery.isPending || gbpDiscovering}
                    onChange={event => setSelectedGbpAccount(event.target.value)}
                  >
                    {gbpAccountsQuery.isPending ? <option value="">Loading accounts…</option> : null}
                    {(gbpAccountsQuery.data?.accounts ?? []).map(acc => (
                      <option key={acc.name} value={acc.name}>
                        {acc.accountName ? `${acc.accountName} (${acc.name})` : acc.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </Fields>
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  type="button"
                  variant="outline"
                  disabled={gbpDiscovering}
                  onClick={asyncHandler(handleDiscoverGbp)}
                >
                  {gbpDiscovering ? 'Finding locations…' : 'Discover locations'}
                </Button>
                {gbpDiscoverResult ? (
                  <span className="text-copy-14 text-secondary">{gbpDiscoverResult}</span>
                ) : null}
              </div>
            </div>
          ) : null}

          {!googleConfigured && nextGoogleType !== null ? (
            <p className="text-copy-14 text-secondary">
              Google sign-in is not configured yet. Set client credentials in{' '}
              <Link to="/settings" hash="google" className="text-link hover:underline">Settings</Link>, or skip this step.
            </p>
          ) : null}

          {googleNotice ? (
            <p role="status" className="text-copy-14 text-secondary">{googleNotice}</p>
          ) : null}

          {googleError ? (
            <p role="alert" className="text-copy-14 text-negative">{googleError}</p>
          ) : null}

          <Saves
            primaryLabel={
              nextGoogleType !== null && googleConfigured
                ? oauthBusyType
                  ? `Signing in to ${GOOGLE_LABELS[oauthBusyType]}…`
                  : 'Sign in with Google'
                : 'Continue'
            }
            disabled={oauthBusyType !== null || (nextGoogleType !== null && !googleConfigured)}
            onSave={
              nextGoogleType !== null && googleConfigured
                ? asyncHandler(handleStartNextGoogleOAuth)
                : handleContinueGoogle
            }
            cancel={
              <>
                {nextGoogleType !== null && googleSignInApp(settingsQuery.data?.google, nextGoogleType) === GoogleApps.canonry ? <OneClickSignInHelp /> : null}
                <Button type="button" variant="outline" disabled={oauthBusyType !== null} onClick={handleSkipGoogle}>
                  Skip
                </Button>
              </>
            }
            status={
              nextGoogleType !== null && googleConfigured
                ? `Next: ${GOOGLE_LABELS[nextGoogleType]}${pendingGoogleTypes.length > 1 ? ` (${pendingGoogleTypes.length} remaining)` : ''}`
                : undefined
            }
          />
        </StepItem>

        <StepItem
          index={3}
          title="AI Visibility"
          status={activeStep === 'ai-visibility' ? 'now' : 'idle'}
          isLast
        >
          <p className="-mt-5 text-copy-15 text-secondary">
            Asks AI assistants what your buyers ask, and counts how often they name and cite you and your competitors
          </p>

          <Fields one>
            <Field
              label="Competitors"
              htmlFor="step3-competitors"
              size="wide"
              help="One website or name on each line"
            >
              <textarea
                id="step3-competitors"
                rows={3}
                placeholder="One website or name on each line"
                value={competitorsText}
                disabled={step3Busy}
                onChange={event => setCompetitorsText(event.target.value)}
              />
            </Field>

            <div className="grid gap-2">
              <Field
                label="Queries"
                htmlFor="step3-queries"
                size="wide"
              >
                <textarea
                  id="step3-queries"
                  rows={5}
                  placeholder="One query per line"
                  value={queriesText}
                  disabled={step3Busy}
                  onChange={event => setQueriesText(event.target.value)}
                />
              </Field>
              {generateProvider ? (
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={generatingQueries || step3Busy}
                    className="link text-copy-14 text-link hover:underline disabled:opacity-50"
                    onClick={asyncHandler(handleSuggestQueries)}
                  >
                    {generatingQueries ? 'Suggesting queries…' : 'Suggest some from the website'}
                  </button>
                  <span className="text-copy-14 text-secondary">
                    Asks {generateProvider.displayName} once
                  </span>
                  {generateMessage ? (
                    <span role="status" className="text-copy-14 text-secondary">{generateMessage}</span>
                  ) : null}
                </div>
              ) : null}
              {generateError ? (
                <p role="alert" className="text-copy-14 text-negative">{generateError}</p>
              ) : null}
            </div>
          </Fields>

          <div className="grid gap-3">
            <h3 className="text-copy-15-strong text-primary">AI engines</h3>
            {availableEngines.length > 0 ? (
              <Ticks rows label="AI engines">
                {availableEngines.map(engine => (
                  <Tick
                    key={engine.name}
                    label={
                      <span className="inline-flex items-center gap-3">
                        <span className="grid size-5 shrink-0 place-items-center">
                          <ConnectionMark
                            id={engine.name === ProviderNames.cdpChatgpt ? 'browser-connection' : `provider-${engine.name}`}
                            fallback={Bot}
                          />
                        </span>
                        <span>{engine.displayName}</span>
                      </span>
                    }
                    quiet={engine.model ?? undefined}
                    checked={selectedEngines.includes(engine.name)}
                    disabled={step3Busy}
                    onChange={(checked) => {
                      setSelectedEngines(prev => (
                        checked ? [...new Set([...prev, engine.name])] : prev.filter(item => item !== engine.name)
                      ))
                    }}
                  />
                ))}
              </Ticks>
            ) : (
              <p className="text-copy-14 text-secondary">
                No AI engines connected yet.{' '}
                <Link
                  to="/settings"
                  className="text-link hover:underline"
                  onClick={(event) => {
                    // A new tab leaves this page, and what was typed, in place.
                    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                    event.preventDefault()
                    void handleConnectEngine()
                  }}
                >
                  Connect an AI engine in Settings
                </Link>{' '}
                or finish later.
              </p>
            )}
          </div>

          <Field label="Repeats" htmlFor="step3-repeats" size="normal">
            <select
              id="step3-repeats"
              value={repeatChoice}
              disabled={step3Busy}
              onChange={event => setRepeatChoice(event.target.value as RepeatChoice)}
            >
              <option value="not-scheduled">Not scheduled</option>
              <option value="weekly">Every week</option>
              <option value="biweekly">Every 2 weeks</option>
              <option value="monthly">Every month</option>
            </select>
          </Field>

          <p className="text-copy-14 text-secondary">
            {parsedQueries.length > 0 && selectedEngines.length > 0
              ? `${parsedQueries.length} ${parsedQueries.length === 1 ? 'query' : 'queries'} on ${selectedEngines.length} ${selectedEngines.length === 1 ? 'AI engine' : 'AI engines'}, ${parsedQueries.length * selectedEngines.length} ${parsedQueries.length * selectedEngines.length === 1 ? 'answer' : 'answers'} · Each answer is billed by its AI engine`
              : 'Each answer is billed by its AI engine'}
          </p>

          {step3Error ? (
            <p role="alert" className="text-copy-14 text-negative">{step3Error}</p>
          ) : null}

          <Saves
            primaryLabel={step3Busy ? 'Starting…' : 'Run the first check'}
            disabled={step3Busy || parsedQueries.length === 0 || selectedEngines.length === 0}
            saving={step3Busy}
            onSave={asyncHandler(handleRunFirstCheck)}
            cancel={
              <Button type="button" variant="outline" disabled={step3Busy} onClick={asyncHandler(handleFinishLater)}>
                Later
              </Button>
            }
          />
        </StepItem>
      </ol>

      {telemetryEnabled !== null ? (
        <section className="mt-6 max-w-[760px] border-t border-(--line-row) pt-5" aria-labelledby="telemetry-title">
          <label className={`flex min-h-11 items-start gap-3 py-2 ${telemetryMutation.isPending ? 'cursor-wait' : 'cursor-pointer'}`}>
            <input
              className="mt-0.5 size-4 shrink-0 rounded border-(--line-control) bg-bg accent-(--you) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:cursor-wait"
              type="checkbox"
              checked={telemetryChecked ?? false}
              disabled={telemetryMutation.isPending}
              onChange={(event) => { void updateTelemetry(event.target.checked) }}
              aria-describedby="telemetry-detail"
            />
            <span className="grid gap-0.5">
              <span id="telemetry-title" className="text-copy-15 text-primary">Share anonymous product telemetry</span>
              <span id="telemetry-detail" className="max-w-[70ch] text-copy-14 text-secondary">
                Helps prioritize improvements. Canonry does not send raw domains, URLs, queries, answer content, or credentials.
              </span>
            </span>
          </label>
          {telemetryMutation.isPending ? <p className="mt-1 text-copy-14 text-secondary" role="status">Saving preference…</p> : null}
          {telemetryError ? <p className="mt-1 text-copy-14 text-negative" role="alert">{telemetryError}</p> : null}
        </section>
      ) : null}

      <Sheet open={importOpen} onOpenChange={setImportOpen}>
        <SheetContent>
          <SheetHeader className="border-b border-(--line-row) pb-4">
            <SheetTitle>Import a project file</SheetTitle>
            <SheetDescription>
              The project file that cnry export makes, or one written by hand
            </SheetDescription>
          </SheetHeader>
          <div className="mt-6 overflow-y-auto pr-1">
            <YamlApplyPanel
              mode="import"
              onCancel={() => setImportOpen(false)}
              onApplied={(applied) => { void handleImported(applied) }}
            />
          </div>
        </SheetContent>
      </Sheet>
    </div>
  )
}
