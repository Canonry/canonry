import { useCallback, useId, useRef, useState, type RefCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { getApiV1CdpStatusOptions, getApiV1ProjectsByNameMeasurementSetupOptions } from '@canonry/canonry-api-client/react-query'
import { describeError, isOpenRouterRoute, openRouterRouteModel, providerConnectionName, type OnboardingBlockReason } from '@canonry/canonry-contracts'

import { ApiError, fetchProject, fetchSettings, heyClient, updateProject, type ApiProject } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { useUnsavedChanges } from '../../hooks/use-unsaved-changes.js'
import { CDP_PROVIDER_NAME, normalizeProviderName, resolveAiVisibilityProviderReadiness } from '../../lib/ai-visibility-provider-readiness.js'
import { getLaunchBlockedReason } from '../../lib/health-helpers.js'
import { onboardingSystemBlockReason } from '../../lib/onboarding-telemetry.js'
import { connectionRoutes, isAnswerService, isConnected, isOpenRouterConnection, setupEngineOrder, setupRouteFamilies, withEngines } from '../../lib/setup-engines.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { useProviderConnectionTests } from '../../queries/provider-connection-tests.js'
import type { HealthSnapshot, ProviderStatusVm, SettingsVm } from '../../view-models.js'
import { PROVIDER_CONNECTION_TEST_COPY, connectionUsesProviderAccount, providerConnectionStatus } from '../settings/ProviderConnectionTest.js'

export type AiEngineSetup = ReturnType<typeof useAiEngineSetup>

/** The engines a project holds a model or a dispatch mode for. */
function savedEngineSettings(project: Pick<ApiProject, 'providerModels' | 'providerDispatchModes'>): string[] {
  return Object.keys({ ...project.providerModels, ...project.providerDispatchModes })
}

/**
 * The AI engines a setup surface can run its first check on: which are ready,
 * how far each saved connection is proven, and the provider form that connects
 * one. The wizard, the project's Set up AI Visibility page and the setup
 * tracker's AI Visibility panel all show it through `AiEnginesSection`.
 */
export function useAiEngineSetup({ settings, project, projectScoped, refresh }: {
  /** Provider settings as an administrator's settings read lists them; other accounts see none. */
  settings: SettingsVm
  /** The project as last read; null until the wizard creates one. */
  project: ApiProject | null
  /** Setup for one existing project (its page or the tracker's panel), not the whole wizard. */
  projectScoped: boolean
  /** Reads provider settings and the project again: after a save, and on Refresh connections. */
  refresh: () => Promise<unknown>
}) {
  const { isAdmin } = useAccount()
  const queryClient = useQueryClient()
  // Engines saved here win over a project read taken before the save, until the next read this hook asks for.
  const [savedProject, setEngineProject] = useState<ApiProject | null>(null)
  const engineProject = savedProject && (!project || savedProject.id === project.id) ? savedProject : project
  const openRouterConnected = settings.providerStatuses.some(provider => provider.name === 'openrouter' && (provider.state === 'ready' || provider.state === 'configured'))
  const projectProviders = (engineProject?.providers ?? []).map(normalizeProviderName)
  // OpenRouter routes are named from OpenRouter's catalog (the administrator
  // settings read), so setup shows a readable model name via OpenRouter rather
  // than the raw model ID.
  const settingsCatalogQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    staleTime: 60_000,
    enabled: isAdmin && openRouterConnected && projectProviders.some(isOpenRouterRoute),
  })
  const readyProviders = [
    ...settings.providerStatuses.filter(provider => isConnected(provider) && !isOpenRouterConnection(provider) && !isAnswerService(provider)),
    ...(openRouterConnected ? projectProviders.filter(isOpenRouterRoute).map(name => ({ name, displayName: providerDisplayName(name, settingsCatalogQuery.data?.providerCatalog), model: openRouterRouteModel(name), state: 'ready' as const, detail: 'OpenRouter model configured.' })) : []),
    // A search answer service runs only the profiles a project picks: its key alone never makes setup ready.
    ...settings.providerStatuses.filter(provider => isConnected(provider) && isAnswerService(provider)).flatMap(service => (service.profiles ?? [])
      .filter(profile => projectProviders.includes(profile.route))
      .map(profile => ({ name: profile.route, displayName: `${profile.displayName} via ${service.displayName ?? service.name}`, kind: service.kind, model: undefined, state: 'ready' as const, detail: profile.description }))),
  ]
  const runnableApiProviders = readyProviders.filter(provider => (
    projectProviders.length === 0 || projectProviders.includes(normalizeProviderName(provider.name))
  ))
  const configuredApiProviders = readyProviders.map(provider => normalizeProviderName(provider.name))
  const selectedApiProviderReady = runnableApiProviders.length > 0
  const selectionCanUseCdp = projectProviders.length === 0 || projectProviders.includes(CDP_PROVIDER_NAME)
  // Scoped writers cannot read the administrator's provider catalog. The
  // project-readable setup response exposes readiness without credentials or
  // instance capability inventory, using the server's exact run preflight.
  const usesProjectProviderReadiness = projectScoped && !isAdmin
  const projectName = project?.name
  const projectProviderQuery = useQuery({
    ...getApiV1ProjectsByNameMeasurementSetupOptions({
      client: heyClient,
      path: { name: projectName ?? '' },
    }),
    enabled: usesProjectProviderReadiness && Boolean(projectName),
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    retry: false,
  })
  const projectProviderReady = projectProviderQuery.data?.answerVisibilityProviderReady
  const providerReadinessFailed = usesProjectProviderReadiness && (
    projectProviderQuery.isError
    || (projectProviderQuery.isSuccess && typeof projectProviderReady !== 'boolean')
  )
  const cdpStatusQuery = useQuery({
    ...getApiV1CdpStatusOptions({ client: heyClient }),
    enabled: !usesProjectProviderReadiness && (isAdmin || (selectionCanUseCdp && !selectedApiProviderReady)),
    staleTime: 60_000,
    retry: false,
  })
  // A registered CDP adapter remains a runnable provider when Chrome is
  // temporarily disconnected. `browserVersion` is absent only when no adapter
  // was registered, matching the project-page readiness contract.
  const cdpConfigured = !selectionCanUseCdp
    ? false
    : cdpStatusQuery.isSuccess
      ? typeof cdpStatusQuery.data.browserVersion === 'string'
      : cdpStatusQuery.isError ? false : undefined
  const providerReadiness = usesProjectProviderReadiness
    ? projectProviderQuery.isSuccess && projectProviderQuery.isFetchedAfterMount && !projectProviderQuery.isFetching
      ? projectProviderReady
      : undefined
    : resolveAiVisibilityProviderReadiness({
      projectProviders,
      configuredApiProviders,
      cdpConfigured,
    })
  const openRouterModelsNeeded = openRouterConnected && projectProviders.length === 0 && providerReadiness === false
  const providerNeedsConnection = providerReadiness === false && !openRouterModelsNeeded
  const runnableProviderCount = runnableApiProviders.length + (cdpConfigured === true ? 1 : 0)
  // The saved connections behind the listed engines: every route of a routed
  // family (OpenRouter models, answer-service profiles) shares its connection.
  const engineRouteFamilies = setupRouteFamilies(settings.providerStatuses)
  const connectionNames = [...new Set([
    ...runnableApiProviders.map(provider => providerConnectionName(normalizeProviderName(provider.name), engineRouteFamilies)),
    ...(runnableApiProviders.length === 0 && cdpConfigured === true ? [CDP_PROVIDER_NAME] : []),
  ])]
  const connectionStatusOf = (name: string) => settings.providerStatuses.find(provider => normalizeProviderName(provider.name) === name)
  // An administrator's settings read carries each connection's revision and stored last test.
  const connectionTests = useProviderConnectionTests(connectionNames.map(name => {
    const status = connectionStatusOf(name)
    return {
      name,
      ...(status?.revision !== undefined ? { revision: status.revision } : {}),
      ...(status?.lastTest !== undefined ? { lastTest: status.lastTest } : {}),
    }
  }))
  const connectionLabel = (name: string): string => {
    if (name === CDP_PROVIDER_NAME) return 'ChatGPT in Chrome'
    const status = connectionStatusOf(name)
    return status?.displayName ?? status?.name ?? name
  }
  // A test of an API connection reaches the provider on the operator's account; Chrome's does not.
  const connectionTestNoticeId = useId()
  const connectionTestNotice = connectionNames.includes(CDP_PROVIDER_NAME)
    ? null
    : PROVIDER_CONNECTION_TEST_COPY.sends(connectionNames.map(name => ({ label: connectionLabel(name), usesAccount: connectionUsesProviderAccount(name) && connectionStatusOf(name)?.kind !== 'answer-service' })))
  // Connected only after a passing test of every listed connection; saved settings alone prove nothing.
  const connectionStatus = providerConnectionStatus(connectionTests.results)

  // Null is closed by the operator; undefined leaves the choice to `startingProvider`.
  const [chosenProvider, setChosenProvider] = useState<string | null | undefined>(undefined)
  const restoreProviderFocus = useRef(false)
  // The open connection's own button, which stays on screen after its form closes.
  const openToggle = useRef<HTMLButtonElement | null>(null)
  const providerFocusRef = useCallback<RefCallback<HTMLButtonElement>>((node) => {
    if (!node) return
    openToggle.current = node
    if (!restoreProviderFocus.current) return
    restoreProviderFocus.current = false
    node.focus()
  }, [])
  const [providerDirty, setProviderDirty] = useState(false)
  const [providerBusy, setProviderBusy] = useState(false)
  const [enginesError, setEnginesError] = useState<string | null>(null)
  const providerGuard = useUnsavedChanges(providerDirty, providerBusy)
  const connections = settings.providerStatuses.filter(provider => normalizeProviderName(provider.name) !== CDP_PROVIDER_NAME)
  const findConnection = (name: string) => connections.find(provider => normalizeProviderName(provider.name) === providerConnectionName(normalizeProviderName(name), engineRouteFamilies))
  const usesConnection = (provider: ProviderStatusVm) => isConnected(provider) && (isOpenRouterConnection(provider) || isAnswerService(provider)
    ? connectionRoutes(provider, projectProviders).length > 0
    : projectProviders.length === 0 || projectProviders.includes(normalizeProviderName(provider.name)))
  // Open what only needs finishing: an account saved without a choice of
  // engines, else an engine the project already asks for. A person who starts
  // from nothing gets the first engine setup lists.
  const startingProvider = isAdmin && providerReadiness === false
    ? projectProviders.length === 0
      ? connections.find(provider => isConnected(provider) && (isOpenRouterConnection(provider) || isAnswerService(provider))) ?? setupEngineOrder(connections)[0]
      : projectProviders.map(findConnection).find(provider => provider !== undefined)
    : undefined
  const openProvider = chosenProvider === undefined
    ? startingProvider
    : connections.find(provider => provider.name === chosenProvider)
  const choosingChrome = chosenProvider === CDP_PROVIDER_NAME
  // OpenRouter's models come from the administrator settings read the project
  // Answer engines section uses.
  const openRouterPickerOpen = isAdmin && openProvider !== undefined && isOpenRouterConnection(openProvider) && isConnected(openProvider)
  const openRouterSettingsQuery = useQuery({
    queryKey: ['settings'],
    queryFn: fetchSettings,
    staleTime: 60_000,
    enabled: openRouterPickerOpen,
  })
  const openRouterCatalog = (openRouterSettingsQuery.data?.providerCatalog ?? []).find(provider => provider.name === 'openrouter')
  const directConnections = connections.filter(provider => !isOpenRouterConnection(provider) && !isAnswerService(provider))
  const directEngines = directConnections.filter(isConnected).map(provider => normalizeProviderName(provider.name))
  /** Engines an empty project list keeps settings for although nobody has connected them: a list written down now must name them, or their settings go. */
  const waitingEngines = (from: ApiProject | null) => {
    const kept = from && from.providers.length === 0 ? savedEngineSettings(from) : []
    return directConnections.filter(provider => !isConnected(provider) && kept.includes(normalizeProviderName(provider.name)))
  }
  // The settings read lists no browser, so Chrome is asked for on its own. An
  // unanswered read is not a "no": the save stops rather than drop Chrome.
  const readChromeInUse = async (): Promise<boolean> => {
    try {
      const status = await queryClient.fetchQuery({ ...getApiV1CdpStatusOptions({ client: heyClient }), staleTime: 0, retry: false })
      return typeof status.browserVersion === 'string'
    } catch (error) {
      if (error instanceof ApiError && error.statusCode === 501) return false
      throw error
    }
  }

  // The project's engines, saved through the same project update the Answer
  // engines section uses. The returned project drives provider readiness here.
  const saveEngines = async (next: Pick<ApiProject, 'providers' | 'providerModels'> & { expectedConfigRevision?: number }) => {
    const name = engineProject?.name
    if (!name) throw new Error('Create a project before choosing models.')
    if (!next.expectedConfigRevision) throw new Error('Reload setup to review the current engines.')
    const saved = await updateProject(name, next)
    setEngineProject(saved)
    await refresh()
  }
  /** Adds and removes engines, keeping every other one the project runs and its model. */
  const changeEngines = async (change: { add: readonly string[]; remove?: readonly string[] }) => {
    if (!engineProject) throw new Error('Create a project before choosing engines.')
    // An agent or another tab may have changed the list since it was read here.
    const latest = await fetchProject(engineProject.name)
    const current = latest.providers.map(normalizeProviderName)
    const running = [...directEngines, ...waitingEngines(latest).map(provider => normalizeProviderName(provider.name))]
    if (current.length === 0 && await readChromeInUse()) running.push(CDP_PROVIDER_NAME)
    const providers = withEngines({ projectProviders: current, directEngines: running, ...change })
    // A list drops the settings of what it leaves out. Only the engines removed here may lose theirs.
    const dropped = current.length === 0 ? savedEngineSettings(latest).filter(name => !providers.includes(name)) : []
    if (dropped.length > 0) throw new Error(`Saving would remove preferences for ${dropped.join(', ')}. Review the engines in Project settings.`)
    await saveEngines({
      expectedConfigRevision: latest.configRevision,
      providers,
      providerModels: Object.fromEntries(Object.entries(latest.providerModels).filter(([name]) => providers.includes(name))),
    })
  }
  const choose = (name: string | null | undefined) => {
    setProviderDirty(false)
    setEnginesError(null)
    setChosenProvider(name)
  }
  /** Closes the open connection. Focus inside its form, or lost with it, goes to the button that opened it. */
  const closeOpen = () => {
    const toggle = openToggle.current
    const focused = document.activeElement
    if (toggle && (focused === null || focused === document.body || toggle.closest('[role="group"]')?.contains(focused))) toggle.focus()
    choose(null)
  }
  /** Opens one connection with focus on its button, also when it is already open. */
  const openWithFocus = (name: string | null) => {
    if (name !== null && name === openProvider?.name && openToggle.current?.isConnected) {
      openToggle.current.focus()
      return
    }
    restoreProviderFocus.current = true
    choose(name)
  }

  return {
    isAdmin,
    /** The project's engines as last saved here, else as read. */
    engineProject,
    setEngineProject,
    saveEngines,
    /** Saves an engine choice and closes its connection. Nothing else opens meanwhile, and a key typed there is kept. */
    chooseEngines: async (change: { add: readonly string[]; remove?: readonly string[] }) => {
      setProviderBusy(true)
      try {
        await changeEngines(change)
        if (!providerDirty) closeOpen()
      } finally {
        setProviderBusy(false)
      }
    },
    enginesError,
    /** Names of the engines that keep their settings in the project's list until someone connects them. */
    waitingEngineNames: waitingEngines(engineProject).map(provider => provider.displayName ?? provider.name),
    /** A shared account (OpenRouter, an answer service) is connected, so a project can be ready without a direct engine. */
    sharedAccountConnected: connections.some(provider => isConnected(provider) && (isOpenRouterConnection(provider) || isAnswerService(provider))),
    openRouterConnected,
    openRouterCatalog,
    openRouterCatalogPending: openRouterSettingsQuery.isPending,
    retryOpenRouterCatalog: () => { void openRouterSettingsQuery.refetch() },
    projectProviders,
    /** Ready API engines this project may use. */
    runnableApiProviders,
    /** Ready engines that can also write text, such as query suggestions. */
    textProviders: runnableApiProviders.filter(provider => !('kind' in provider) || provider.kind !== 'answer-service'),
    runnableProviderCount,
    cdpConfigured,
    /** Chrome is set up on this install, but this project keeps its own list without it. */
    chromeUnused: !selectionCanUseCdp && typeof cdpStatusQuery.data?.browserVersion === 'string',
    usesProjectProviderReadiness,
    /** True once an engine this project may use is ready; undefined while that is being checked. */
    providerReadiness,
    providerReadinessFailed,
    projectReadinessFetching: projectProviderQuery.isFetching,
    refreshProjectReadiness: () => { void projectProviderQuery.refetch() },
    openRouterModelsNeeded,
    providerNeedsConnection,
    connectionNames,
    connectionTests,
    connectionLabel,
    connectionTestNotice,
    connectionTestNoticeId,
    connectionStatus,
    /** The model a listed engine runs: the project's own choice first. */
    projectModel: (providerName: string) => engineProject?.providerModels[providerName] ?? project?.providerModels[providerName],
    connections,
    usesConnection,
    openProvider,
    choosingChrome,
    /** Something is open that carries its own action. */
    providerFormVisible: isAdmin && (openProvider !== undefined || choosingChrome),
    setProviderDirty,
    setProviderBusy,
    providerGuard,
    providerFocusRef,
    /** Engines behind a shared account can still change before the first check. */
    canChangeEngines: isAdmin && runnableApiProviders.some(provider => providerConnectionName(normalizeProviderName(provider.name), engineRouteFamilies) !== normalizeProviderName(provider.name)),
    refreshConnections: () => {
      void refresh()
      // The engines may have been changed elsewhere, such as by an agent.
      if (engineProject) void fetchProject(engineProject.name).then(setEngineProject, () => {})
      if (isAdmin || selectionCanUseCdp) void cdpStatusQuery.refetch()
      if (openRouterPickerOpen) void openRouterSettingsQuery.refetch()
    },
    /** Opens one connection, or closes the open one, after asking about unsaved edits. Until an engine is connected one form stays open: it is the step. */
    toggleProvider: (name: string) => {
      const open = choosingChrome ? CDP_PROVIDER_NAME : openProvider?.name
      if (name === open && providerReadiness !== true) return
      providerGuard.request(() => {
        if (name === open) { closeOpen(); return }
        restoreProviderFocus.current = true
        choose(name)
      })
    },
    closeProvider: () => providerGuard.request(closeOpen),
    /** Closes the form without asking; callers ask first through `providerGuard`. */
    closeProviderForm: () => choose(undefined),
    /**
     * A key was saved. The engines chosen with it, or the engine itself when
     * the project keeps an explicit list, join the project; a failure there
     * leaves the connection open with the reason.
     */
    providerSaved: async (provider: ProviderStatusVm, routes: readonly string[] = []) => {
      setProviderDirty(false)
      setEnginesError(null)
      setChosenProvider(provider.name)
      const shared = isOpenRouterConnection(provider) || isAnswerService(provider)
      const add = shared ? routes : projectProviders.length > 0 ? [normalizeProviderName(provider.name)] : []
      await refresh()
      if (add.some(name => !projectProviders.includes(name))) {
        try {
          await changeEngines({ add })
        } catch (error) {
          setEnginesError(describeError(error))
          return
        }
      }
      // An account without a choice of engines stays open for it.
      if (!shared || routes.length > 0 || connectionRoutes(provider, projectProviders).length > 0) closeOpen()
    },
    /** A saved connection got a new key. Engine choices not saved yet stay on screen. */
    keyChanged: async (keepOpen: boolean) => {
      setProviderDirty(false)
      await refresh()
      if (!keepOpen) closeOpen()
    },
    /** Opens the first connection still to make, with focus on it. */
    startConnecting: () => openWithFocus((openProvider ?? connections.find(provider => !isConnected(provider)))?.name ?? null),
    /** Reopens the saved connection a failed check used, with focus on it. */
    repairConnection: () => {
      const failed = runnableApiProviders.at(0)?.name
      openWithFocus((failed ? findConnection(failed)?.name : undefined) ?? connections.at(0)?.name ?? null)
    },
  }
}

/**
 * Why the first check cannot start yet, as far as the instance and its engines
 * go: the system reason telemetry reports, and the sentence the launch shows.
 */
export function firstCheckReadiness(health: HealthSnapshot, settings: SettingsVm, engines: Pick<AiEngineSetup, 'providerReadiness' | 'providerReadinessFailed'>): {
  systemBlockReason: OnboardingBlockReason | undefined
  blockedReason: string | undefined
} {
  const systemBlockReason = onboardingSystemBlockReason({
    apiReady: health.apiStatus.state === 'ok',
    databaseConfigured: health.apiStatus.databaseConfigured,
    workerReady: health.workerStatus.state === 'ok',
    // A pending CDP read is not yet a confirmed provider failure. The explicit
    // readiness message below keeps launch disabled until it settles.
    providerReady: engines.providerReadiness !== false,
  })
  const blockedReason = systemBlockReason && systemBlockReason !== 'no_provider'
    ? getLaunchBlockedReason(health, settings)
    : engines.providerReadinessFailed
      ? 'Provider connections could not be checked. Try again.'
      : engines.providerReadiness === undefined
        ? 'Checking provider connections before launch.'
        : systemBlockReason === 'no_provider'
          ? 'Launch is blocked until a provider allowed by this project is configured.'
          : undefined
  return { systemBlockReason, blockedReason }
}
