import { useId, useState, type ReactNode } from 'react'
import { Check } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { ProviderNames, describeError, isOpenRouterRoute, openRouterRouteModel } from '@canonry/canonry-contracts'

import { getPublicBase, shouldShowDashboardLocalAgentSetup } from '../../api.js'
import { CDP_PROVIDER_NAME, normalizeProviderName } from '../../lib/ai-visibility-provider-readiness.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { engineAgentPrompt } from '../../lib/engine-agent-prompt.js'
import { asksAiApps, connectionRoutes, isAnswerService, isConnected, isOpenRouterConnection, setupEngineGroup, type SetupEngineGroup } from '../../lib/setup-engines.js'
import type { ProviderStatusVm } from '../../view-models.js'
import { ProjectEngineSettingsSection } from '../project/ProjectEngineSettingsSection.js'
import { ProviderConfigForm } from '../settings/ProviderConfigForm.js'
import { PROVIDER_CONNECTION_TEST_COPY, ProviderConnectionTestLine } from '../settings/ProviderConnectionTest.js'
import { CopyPrompt } from '../shared/CopyPrompt.js'
import { DisclosureRow } from '../shared/DisclosureRow.js'
import { EngineMark } from '../shared/EngineMark.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { OpenRouterModelPicker } from '../shared/OpenRouterModelPicker.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { Button } from '../ui/button.js'
import type { AiEngineSetup } from './use-ai-engine-setup.js'

/** Compact for a mouse on a desktop; 44px tall for touch and narrow screens. */
export const SETUP_TOUCH_TARGET = 'pointer-coarse:min-h-11 max-md:min-h-11'

/**
 * What each direct engine is, as its adapter (`packages/provider-*`) and
 * `docs/providers/` describe it. An answer service describes itself.
 */
const ENGINE_GUIDANCE: Readonly<Partial<Record<string, string>>> = {
  [ProviderNames.gemini]: "Google's Gemini models, answering with Google Search.",
  [ProviderNames.openai]: "OpenAI's GPT models, answering with web search.",
  [ProviderNames.claude]: "Anthropic's Claude models, answering with web search.",
  [ProviderNames.perplexity]: 'Perplexity, answering with web search.',
  [ProviderNames.muse]: "Meta's Muse models, answering with web search. Needs a Meta Model API key.",
  [ProviderNames.local]: 'A model you run on an OpenAI-compatible server, without web search.',
}

const CHROME_LABEL = 'ChatGPT in Chrome'

const connectionLabel = (provider: ProviderStatusVm): string => normalizeProviderName(provider.name) === ProviderNames.local
  ? 'Your own model'
  : provider.displayName ?? provider.name

/**
 * The "AI engines" section of setup: which engines are connected and proven,
 * and the choices that connect one. An administrator connects and
 * tests engines here; any other writer sees readiness only.
 */
export function AiEnginesSection({ engines, headingLevel, separated = false }: {
  engines: AiEngineSetup
  /** h2 on a setup page; h3 inside the tracker's row, whose title is the h2. */
  headingLevel: 'h2' | 'h3'
  /** A rule below the section, when the next step shares its surface. */
  separated?: boolean
}) {
  const Heading = headingLevel
  const headingClassName = headingLevel === 'h3' ? 'text-heading-16 text-heading' : 'text-heading-20 text-heading'
  const rule = separated ? ' border-b border-default pb-6 mb-6' : ''
  const {
    providerReadiness,
    providerReadinessFailed,
    connectionStatus,
  } = engines

  if (!engines.isAdmin) {
    return (
      <section aria-labelledby="setup-provider-heading" className={`space-y-2${rule}`}>
        <div className="flex flex-wrap items-center gap-3">
          <Heading id="setup-provider-heading" className={headingClassName}>AI engines</Heading>
          {providerReadinessFailed ? null : (
            <span role="status" className="flex items-center gap-2">
              <ToneBadge tone={providerReadiness === true ? connectionStatus.tone : 'neutral'}>
                {providerReadiness === true ? connectionStatus.label : providerReadiness === false ? 'Not connected' : 'Checking'}
              </ToneBadge>
              <InfoTooltip text={providerReadiness === true
                ? 'Connection settings are saved. An administrator can test the connection, and a successful check also confirms access.'
                : providerReadiness === false
                  ? 'Ask an administrator to connect an AI engine for this project. You can save queries now.'
                  : 'Checking for a connected AI engine. An administrator manages provider settings. You can save queries now.'} />
            </span>
          )}
        </div>
        {providerReadinessFailed ? (
          <p role="alert" className="text-copy-14 text-negative">Provider connections could not be checked. Try again.</p>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={SETUP_TOUCH_TARGET}
          disabled={engines.projectReadinessFetching}
          onClick={engines.refreshProjectReadiness}
        >
          {providerReadinessFailed ? 'Retry provider check' : 'Refresh connections'}
        </Button>
      </section>
    )
  }

  return <EngineChoices engines={engines} Heading={Heading} headingClassName={headingClassName} rule={rule} />
}

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400'

/**
 * Every way to get AI answers, grouped by what one key brings: accounts that
 * reach many engines first, then engines direct from their maker, then the
 * rest. One opens at a time, in place.
 */
function EngineChoices({ engines, Heading, headingClassName, rule }: { engines: AiEngineSetup; Heading: 'h2' | 'h3'; headingClassName: string; rule: string }) {
  const { openProvider, choosingChrome, connections, providerReadiness } = engines
  const inGroup = (group: SetupEngineGroup) => connections.filter(provider => setupEngineGroup(provider) === group)
  const accounts = inGroup('accounts')
  const makers = inGroup('makers')
  const others = inGroup('other')
  const chromeInUse = engines.cdpConfigured === true
  // Chrome runs on the computer that runs Canonry, so a hosted dashboard offers it only once it is there.
  const offerChrome = chromeInUse || shouldShowDashboardLocalAgentSetup()
  const tile = (provider: ProviderStatusVm) => (
    <EngineTile key={provider.name} label={connectionLabel(provider)} mark={connectionLabel(provider)} inUse={engines.usesConnection(provider)} open={openProvider === provider} focusRef={openProvider === provider ? engines.providerFocusRef : undefined} onToggle={() => engines.toggleProvider(provider.name)} />
  )
  const panelFor = (group: readonly ProviderStatusVm[]) => openProvider && group.includes(openProvider)
    ? <div className="mt-3 rounded-md border border-default p-4"><ConnectionPanel key={openProvider.name} engines={engines} provider={openProvider} /></div>
    : null
  return (
    <section aria-labelledby="setup-provider-heading" className={`space-y-6${rule}`}>
      <div>
        <Heading id="setup-provider-heading" className={headingClassName}>Where should Canonry check?</Heading>
        <p className="mt-1 text-copy-14 text-secondary">Connect one to start. You can add more at any time.</p>
      </div>
      {connections.length === 0 ? (
        <div className="space-y-2">
          <p className="max-w-prose text-copy-14 text-secondary">AI engines could not be listed here. Open Settings to connect one, then check again.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" asChild><Link to="/settings" target="_blank" rel="noopener noreferrer">Open provider settings</Link></Button>
            <RefreshConnections engines={engines} />
          </div>
        </div>
      ) : null}
      {accounts.length > 0 ? (
        <EngineGroup title="One key, many engines">
          <ul className="divide-y divide-default rounded-md border border-default">
            {accounts.map(provider => <AccountRow key={provider.name} engines={engines} provider={provider} open={openProvider === provider} />)}
          </ul>
        </EngineGroup>
      ) : null}
      {makers.length > 0 ? (
        <EngineGroup title="Straight from the maker" detail="One key each">
          <div className="flex flex-wrap gap-2">{makers.map(tile)}</div>
          {panelFor(makers)}
        </EngineGroup>
      ) : null}
      {others.length > 0 || offerChrome ? (
        <EngineGroup title="Other ways">
          <div className="flex flex-wrap gap-2">
            {offerChrome ? <EngineTile label={CHROME_LABEL} mark={CHROME_LABEL} inUse={chromeInUse} open={choosingChrome} focusRef={choosingChrome ? engines.providerFocusRef : undefined} onToggle={() => engines.toggleProvider(CDP_PROVIDER_NAME)} /> : null}
            {others.map(tile)}
          </div>
          {choosingChrome ? engines.chromeUnused ? (
            <div className="mt-3 rounded-md border border-default p-4"><UseHere engines={engines} label={CHROME_LABEL} name={CDP_PROVIDER_NAME} /></div>
          ) : (
            <div className="mt-3 space-y-3 rounded-md border border-default p-4">
              <p className="max-w-prose text-copy-14 text-secondary">Asks ChatGPT in a Chrome window on the computer that runs Canonry. No API key needed. Turn it on in Settings, then come back.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" asChild><Link to="/settings" target="_blank" rel="noopener noreferrer">Open provider settings</Link></Button>
                <RefreshConnections engines={engines} />
              </div>
            </div>
          ) : panelFor(others)}
        </EngineGroup>
      ) : null}
      <EngineStatus engines={engines} />
      {providerReadiness !== true && connections.length > 0 && shouldShowDashboardLocalAgentSetup() && engines.engineProject ? (
        <DisclosureRow summary="Set up with your AI agent">
          <div className="space-y-2">
            <CopyPrompt
              compact
              title="Connect an engine with your agent"
              detail="It walks you through it. You enter the key yourself, never in the chat."
              prompt={engineAgentPrompt({
                projectName: engines.engineProject.name,
                instanceUrl: `${window.location.origin}${getPublicBase()}`.replace(/\/$/, ''),
                engines: connections.map(provider => normalizeProviderName(provider.name)),
              })}
            />
            <RefreshConnections engines={engines} />
          </div>
        </DisclosureRow>
      ) : null}
    </section>
  )
}

function RefreshConnections({ engines }: { engines: AiEngineSetup }) {
  return <Button type="button" variant="ghost" size="sm" className={SETUP_TOUCH_TARGET} onClick={engines.refreshConnections}>Refresh connections</Button>
}

function EngineGroup({ title, detail, children }: { title: string; detail?: string; children: ReactNode }) {
  const id = useId()
  return (
    <div role="group" aria-labelledby={id}>
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <p id={id} className="text-label-14-strong text-heading">{title}</p>
        {detail ? <p className="text-label-13 text-secondary">{detail}</p> : null}
      </div>
      {children}
    </div>
  )
}

function EngineTile({ label, mark, inUse, open, focusRef, onToggle }: { label: string; mark: string; inUse: boolean; open: boolean; focusRef?: React.Ref<HTMLButtonElement>; onToggle: () => void }) {
  return (
    <button
      ref={focusRef}
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={`inline-flex h-10 items-center gap-2 rounded-md border px-3 text-label-14 text-heading transition-colors hover:bg-surface-hover ${SETUP_TOUCH_TARGET} ${FOCUS_RING} ${open ? 'border-mono-400 bg-surface-hover' : 'border-default'}`}
    >
      <EngineMark name={mark} />
      <span>{label}{inUse ? <span className="sr-only">, connected</span> : null}</span>
      {inUse ? <Check className="size-4 shrink-0 text-positive" aria-hidden="true" /> : null}
    </button>
  )
}

/** An account whose one key reaches several engines: its name, the engines it brings, and its connection in place. */
function AccountRow({ engines, provider, open }: { engines: AiEngineSetup; provider: ProviderStatusVm; open: boolean }) {
  const label = connectionLabel(provider)
  const inUse = engines.usesConnection(provider)
  // Before it is used, every engine it brings; after, the ones this project checks.
  const reaches = isOpenRouterConnection(provider)
    ? ['ChatGPT', 'Gemini', 'Claude']
    : (provider.profiles ?? []).filter(profile => !inUse || engines.projectProviders.includes(profile.route)).map(profile => profile.displayName)
  return (
    <li className={open ? 'bg-surface-subtle px-4 py-3' : 'px-4 py-3'}>
      <div className="flex items-center gap-3">
        <EngineMark name={label} className="size-5" />
        <div className="min-w-0 grow">
          <p className="flex items-center gap-1.5 text-label-14 text-heading">{label}{inUse ? <><Check className="size-4 shrink-0 text-positive" aria-hidden="true" /><span className="sr-only">, connected</span></> : null}</p>
          <p className="text-copy-13 text-secondary">{isOpenRouterConnection(provider) ? 'Models from OpenAI, Google, Anthropic and more' : 'The answers people see in the apps'}</p>
        </div>
        {open ? null : <span className="hidden shrink-0 items-center gap-2 text-secondary sm:flex">{reaches.map(name => <EngineMark key={name} name={name} />)}</span>}
        <Button ref={open ? engines.providerFocusRef : undefined} type="button" variant={open ? 'ghost' : 'outline'} size="sm" className={`shrink-0 ${SETUP_TOUCH_TARGET}`} aria-expanded={open} onClick={() => engines.toggleProvider(provider.name)}>
          {open ? 'Close' : isConnected(provider) ? inUse ? 'Change' : 'Choose engines' : 'Connect'}
          {' '}
          <span className="sr-only">{label}</span>
        </Button>
      </div>
      {open ? <div className="mt-3"><ConnectionPanel engines={engines} provider={provider} /></div> : null}
    </li>
  )
}

/** The open connection: its key, and for a shared account the engines to check through it. */
function ConnectionPanel({ engines, provider }: { engines: AiEngineSetup; provider: ProviderStatusVm }) {
  const label = connectionLabel(provider)
  const name = normalizeProviderName(provider.name)
  const connected = isConnected(provider)
  const service = isAnswerService(provider)
  const shared = service || isOpenRouterConnection(provider)
  const savedRoutes = connectionRoutes(provider, engines.projectProviders)
  // Every AI app is picked at first. A service's own answer modes are not: each
  // is a separate, separately billed way to ask the same question.
  const [routes, setRoutes] = useState<readonly string[]>(() => savedRoutes.length > 0 || !asksAiApps(provider) ? savedRoutes : (provider.profiles ?? []).map(profile => profile.route))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const changed = routes.length !== savedRoutes.length || routes.some(route => !savedRoutes.includes(route))

  async function save(change: { add: readonly string[]; remove?: readonly string[] }) {
    setSaving(true)
    setError(null)
    try {
      await engines.chooseEngines(change)
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
    }
  }

  const form = (
    <ProviderConfigForm
      compact
      configured={connected}
      providerName={provider.name}
      displayName={provider.displayName}
      kind={provider.kind}
      keyUrl={provider.keyUrl}
      modelHint={provider.modelHint}
      defaultModel={provider.defaultModel}
      saveLabel="Connect"
      onDirtyChange={engines.setProviderDirty}
      onBusyChange={engines.setProviderBusy}
      onCancel={engines.closeProvider}
      // Only a first connection brings its ticked engines along: a new key for a saved one changes no engine.
      onSaved={() => connected
        ? engines.keyChanged(shared && (changed || savedRoutes.length === 0))
        : engines.providerSaved(provider, service ? routes : [])}
    />
  )
  const problem = error ?? engines.enginesError
  const alert = problem ? <p role="alert" className="text-copy-14 text-negative">{problem}</p> : null

  if (!shared) {
    // Connected for another project: this one keeps its own list, so it asks before joining it.
    if (connected && !engines.usesConnection(provider)) {
      return <UseHere engines={engines} label={label} name={name} />
    }
    return (
      <div className="space-y-3">
        {ENGINE_GUIDANCE[name] ? (
          <p className="max-w-prose text-copy-14 text-secondary">
            {ENGINE_GUIDANCE[name]}
            {name === ProviderNames.gemini ? <>{' '}Free usage depends on the model and your account.{' '}<a href="https://ai.google.dev/gemini-api/docs/pricing" target="_blank" rel="noopener noreferrer" className="text-link hover:underline">Pricing and limits</a></> : null}
          </p>
        ) : null}
        {form}
        {alert}
      </div>
    )
  }

  const choices = service ? (
    <ProfileChoices label={label} provider={provider} routes={routes} disabled={saving} onChange={setRoutes} />
  ) : connected ? <OpenRouterModels engines={engines} /> : (
    <p className="text-copy-14 text-secondary">You choose the models next.</p>
  )
  return (
    <div className="space-y-4">
      {connected ? null : form}
      {choices}
      {alert}
      {connected && service ? (
        <Button type="button" size="sm" disabled={saving || !changed || (routes.length === 0 && engines.projectProviders.length <= savedRoutes.length)} onClick={asyncHandler(() => save({ add: routes, remove: savedRoutes }))}>
          {saving ? 'Saving…' : 'Save engines'}
        </Button>
      ) : null}
      {connected ? <DisclosureRow summary="Change key">{form}</DisclosureRow> : null}
    </div>
  )
}

/** An engine connected on this install that the project's own list leaves out. */
function UseHere({ engines, label, name }: { engines: AiEngineSetup; label: string; name: string }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  async function add() {
    setSaving(true)
    setError(null)
    try {
      await engines.chooseEngines({ add: [name] })
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div className="space-y-3">
      <p className="max-w-prose text-copy-14 text-secondary">{label} is connected, but this project does not use it yet.</p>
      {error ? <p role="alert" className="text-copy-14 text-negative">{error}</p> : null}
      <Button type="button" size="sm" disabled={saving} onClick={asyncHandler(add)}>{saving ? 'Saving…' : `Use ${label} here`}</Button>
    </div>
  )
}

function ProfileChoices({ label, provider, routes, disabled, onChange }: { label: string; provider: ProviderStatusVm; routes: readonly string[]; disabled: boolean; onChange: (routes: readonly string[]) => void }) {
  return (
    <fieldset disabled={disabled}>
      <legend className="mb-2 text-label-14 text-secondary">Check with this key</legend>
      <div className="flex flex-wrap gap-2">
        {(provider.profiles ?? []).map(profile => (
          <label key={profile.route} title={profile.description} className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-default px-3 text-label-14 text-heading hover:bg-surface-hover ${SETUP_TOUCH_TARGET}`}>
            <input type="checkbox" checked={routes.includes(profile.route)} onChange={event => onChange(event.target.checked ? [...routes, profile.route] : routes.filter(route => route !== profile.route))} />
            {asksAiApps(provider) ? <EngineMark name={profile.displayName} className="size-4" /> : null}
            {profile.displayName}
          </label>
        ))}
      </div>
      <p className="mt-2 text-copy-13 text-secondary">{label} bills you for each answer: one for each query and choice.</p>
    </fieldset>
  )
}

function OpenRouterModels({ engines }: { engines: AiEngineSetup }) {
  if (engines.openRouterCatalog) {
    return <OpenRouterModelPicker inline catalog={engines.openRouterCatalog} selected={engines.projectProviders} onAdd={routes => engines.chooseEngines({ add: routes })} />
  }
  if (engines.openRouterCatalogPending) return <p role="status" className="text-copy-14 text-secondary">Loading OpenRouter models…</p>
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-copy-14 text-negative">Couldn't load OpenRouter's model list.</p>
      <Button type="button" variant="outline" size="sm" onClick={engines.retryOpenRouterCatalog}>Retry</Button>
    </div>
  )
}

/** What the project's checks run on now, and how far those connections are proven. */
function EngineStatus({ engines }: { engines: AiEngineSetup }) {
  const { providerReadiness, connectionStatus, connectionNames, connectionTests, runnableApiProviders } = engines
  if (providerReadiness === undefined) return <p role="status" className="text-copy-14 text-secondary">Checking connected AI engines…</p>
  if (providerReadiness === false) return null
  return (
    <div className="space-y-2 border-t border-default pt-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <ToneBadge tone={connectionStatus.tone}>{connectionStatus.label}</ToneBadge>
        <ul aria-label="Saved AI engines" className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-label-14">
          {runnableApiProviders.map(provider => {
            const routed = isOpenRouterRoute(provider.name)
            const [engine, account] = (provider.displayName ?? provider.name).split(' via ')
            return (
              <li key={provider.name} className="flex min-w-0 gap-1.5" title={routed ? openRouterRouteModel(provider.name) : undefined}>
                <span className="truncate text-heading">{engine}</span>
                <span className="shrink-0 text-secondary">{account ?? engines.projectModel(provider.name) ?? provider.model ?? ''}</span>
              </li>
            )
          })}
          {runnableApiProviders.length === 0 ? <li className="text-heading">{CHROME_LABEL}</li> : null}
        </ul>
        {runnableApiProviders.length === 0 ? <InfoTooltip text="ChatGPT in Chrome runs AI Visibility checks. Query Research needs an API provider." /> : null}
        {/* A test uses the saved connection, so it waits while one is being edited. */}
        {providerReadiness === true && connectionNames.length > 0 && !engines.providerFormVisible ? (
          <Button type="button" variant="outline" size="sm" className={`ml-auto ${SETUP_TOUCH_TARGET}`} disabled={connectionTests.testing} aria-describedby={engines.connectionTestNotice ? engines.connectionTestNoticeId : undefined} onClick={connectionTests.test}>
            {connectionTests.testing
              ? PROVIDER_CONNECTION_TEST_COPY.testing
              : connectionNames.length > 1 ? PROVIDER_CONNECTION_TEST_COPY.testMany : PROVIDER_CONNECTION_TEST_COPY.testOne}
          </Button>
        ) : null}
      </div>
      {engines.connectionTestNotice && !engines.providerFormVisible ? <p id={engines.connectionTestNoticeId} className="text-copy-13 text-secondary">{engines.connectionTestNotice}</p> : null}
      <div role="status">
        {connectionTests.records.some(record => record !== undefined) ? (
          <ul aria-label={PROVIDER_CONNECTION_TEST_COPY.results} className="space-y-1">
            {connectionNames.map((name, index) => {
              const record = connectionTests.records[index]
              return record ? <li key={name}><ProviderConnectionTestLine record={record} label={engines.connectionLabel(name)} /></li> : null
            })}
          </ul>
        ) : null}
      </div>
    </div>
  )
}

/** Changes the project's engines before its first check, once OpenRouter is connected. */
export function ChangeEngines({ engines }: { engines: AiEngineSetup }) {
  if (!engines.canChangeEngines || !engines.engineProject) return null
  return (
    <details className="mb-4">
      <summary className="cursor-pointer py-2 text-label-14 text-link">Change engines</summary>
      <ProjectEngineSettingsSection project={engines.engineProject} onSave={engines.saveEngines} />
    </details>
  )
}
