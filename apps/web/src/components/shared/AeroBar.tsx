import { trackUiAction } from '../../lib/ui-telemetry.js'
import type { AgentViewContext, AgentConversationList, AgentConversation, AeroPreviewStarterId } from '@canonry/canonry-contracts'
import { AgentProviderIds, OPENROUTER_MODEL_PATTERN } from '@canonry/canonry-contracts'
import { useAeroView } from '../../contexts/aero-view-context.js'
import { canUseResearchWorkspace } from '../../lib/project-scope.js'
import { aeroViewFromLocation } from '../../lib/aero-view.js'
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useChatScroll } from '../../lib/use-chat-scroll.js'
import {
  Sparkles,
  X,
  Plus,
  History,
  ArrowUp,
  ArrowDown,
  Maximize2,
  Minimize2,
  Check,
  ChevronDown,
  ChevronRight,
  Loader2,
  AlertTriangle,
  Wrench,
  Copy,
  Square,
  ArrowUpRight,
} from 'lucide-react'
import * as Dialog from '@radix-ui/react-dialog'
import { Link, useBlocker, useLocation } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ApiError, getViewerResearchConfig, heyClient, isDashboardManagedSweeps, listAgentConversations, createAgentConversation, resumeAgentConversation, deleteAgentConversation, aeroAllowedFor, isAeroPreview } from '../../api.js'
import {
  getApiV1ProjectsByNameAgentProvidersOptions,
  getApiV1ProjectsOptions,
  getApiV1ProjectsByNameVisibilityReportOptions,
  getApiV1ProjectsByNameQueryTrackingOptions,
  getApiV1ProjectsByNameMeasurementPlanOptions,
} from '@canonry/canonry-api-client/react-query'
import { asyncHandler } from '../../lib/async-handler.js'
import { useAccount } from '../../contexts/account-context.js'
import { Button } from '../ui/button.js'
import { MANAGED_SWEEPS_COPY } from '../project/ManagedSweepStatus.js'
import { ChatGptConnectPrompt, ChatGptPlanLine, ChatGptTurnErrorAction, parseChatGptTurnError, useChatGptPlan } from './ChatGptPlan.js'
import { useAnchoredMenu } from './use-anchored-menu.js'
import { carryVisibilitySearch, visibilityReportFirstPageQuery } from '../../lib/measurement-view-url.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { shellQuote, describeError } from '@canonry/canonry-contracts'
import { playAeroPreview } from '../../lib/aero-preview.js'
import { prefersReducedMotion } from '../../lib/reduced-motion.js'
import {
  extractAssistantText,
  fetchAeroPreview,
  fetchAeroTranscript,
  promptAero,
  type AeroAssistantMessage,
  type AeroEvent,
  type AeroMessage,
  type AeroToolResultMessage,
  type AgentProviderId,
  type AgentProviderOption, resetAeroTranscript } from '../../api-aero.js'
import { formatSweepInstant } from '../../lib/format-helpers.js'

/**
 * A single tool invocation within an assistant turn. Hydrated from two
 * sources: live `tool_execution_*` events for the in-flight turn, and
 * reconstructed from persisted `toolCall` blocks + following `toolResult`
 * messages when we render transcript history.
 */
interface ToolTrail {
  id: string
  name: string
  args: unknown
  label?: string
  startedAt?: number
  durationMs?: number
  endedAt?: number
  isError?: boolean
  interrupted?: boolean
  result?: unknown
}

interface AeroBarProps {
  projectName: string
  /** The project as people know it (its display name); defaults to `projectName`. */
  projectLabel?: string
  context?: AgentViewContext
  /**
   * Scripted preview for the public demo: the bar plays the demo server's
   * prebuilt answers to the starters and calls no live Aero endpoint.
   */
  preview?: boolean
}

const STARTER_PROMPTS: Array<{ id: AeroPreviewStarterId; label: string; prompt: string }> = [
  { id: 'status', label: 'Status', prompt: 'Give me a quick status: the latest check, which engines answered, and anything that needs attention.' },
  { id: 'changes', label: 'What changed', prompt: 'Compare the latest complete check with the one before it. Lead with mentions, then citations. Keep branded and non-brand queries separate if the project splits them, and say which changes are bigger than normal run-to-run noise.' },
  { id: 'gaps', label: 'Biggest gaps', prompt: 'Which tracked queries does no engine mention us on, and who gets named instead? Group them by topic or market.' },
  { id: 'insights', label: 'Top insights', prompt: 'Walk me through the 3 most severe active insights and what to do about each.' },
]

/** Opens the help beside a bar that has no provider to answer with yet. */
const AERO_INTRO = 'Aero is the built-in analyst for answer engine optimization (AEO).'

const PREVIEW_SITE_URL = 'https://canonry.ai'
const PREVIEW_FREE_TEXT_NOTICE = 'This demo plays sample answers only. Pick a starting point, or type / to choose one.'
const PREVIEW_STOPPED_NOTICE = 'Stopped. The sample answer so far is kept.'

/** One fetch per project and page view: the demo's answers never change while it runs. */
function aeroPreviewQuery(projectName: string) {
  return {
    queryKey: ['aero-preview', projectName] as const,
    queryFn: () => fetchAeroPreview(projectName),
    staleTime: Infinity,
    gcTime: Infinity,
  }
}

/**
 * Pre-baked prompts and actions the composer palette surfaces when the user
 * types `/`. `prompt` is what gets sent to Aero; `action` (when set) runs a
 * client-side handler instead of dispatching a prompt — used for `/new`
 * to preserve the current conversation and open another. Each entry
 * sets exactly one of `prompt` or `action`.
 */
type SlashCommand =
  | { command: string; label: string; prompt: string; action?: undefined }
  | { command: string; label: string; action: 'new'; prompt?: undefined }

const SLASH_COMMANDS: Array<SlashCommand> = [
  {
    command: '/status',
    label: 'Status',
    prompt: 'Give me a quick status: the latest check, which engines answered, and anything that needs attention.',
  },
  {
    command: '/changes',
    label: 'What changed',
    prompt: 'Compare the latest complete check with the one before it. Lead with mentions, then citations. Keep branded and non-brand queries separate if the project splits them, and say which changes are bigger than normal run-to-run noise.',
  },
  {
    command: '/gaps',
    label: 'Biggest gaps',
    prompt: 'Which tracked queries does no engine mention us on, and who gets named instead? Group them by topic or market.',
  },
  {
    command: '/insights',
    label: 'Top insights',
    prompt: 'Walk me through the 3 most severe active insights and what to do about each.',
  },
  {
    command: '/last-run',
    label: 'Last run',
    prompt: 'Summarize the latest run for this project: which engines answered, what moved in mentions and citations, and anything that failed.',
  },
  {
    command: '/run-sweep',
    label: 'Review a project-wide check',
    prompt: '/run-sweep',
  },
  {
    command: '/queries',
    label: 'Queries',
    prompt: 'List the tracked queries for this project and flag any that are obvious duplicates or underperformers.',
  },
  {
    command: '/competitors',
    label: 'Competitors',
    prompt: 'Which competitors do engines name most often on queries where we are not named, and on which engines?',
  },
  {
    command: '/new',
    label: 'New conversation (save current)',
    action: 'new',
  },
]

const PROVIDER_PREF_KEY = (project: string) => `canonry:aero:provider:${project}`
const MODEL_PREF_KEY = (project: string, provider: AgentProviderId) => `canonry:aero:model:${project}:${provider}`
// Where the OpenRouter model choice lived before every provider had one.
const LEGACY_OPENROUTER_MODEL_PREF_KEY = (project: string) => `canonry:aero:openrouter-model:${project}`

function readModelPreferences(project: string): Partial<Record<AgentProviderId, string>> {
  const prefs: Partial<Record<AgentProviderId, string>> = {}
  for (const id of Object.values(AgentProviderIds)) {
    const stored = readPreference(MODEL_PREF_KEY(project, id))
      ?? (id === AgentProviderIds.openrouter ? readPreference(LEGACY_OPENROUTER_MODEL_PREF_KEY(project)) : null)
    if (stored) prefs[id] = stored
  }
  return prefs
}

function readPreference(key: string): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

function writePreference(key: string, value: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // The current-session choice still works when storage is unavailable.
  }
}

function removePreference(key: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(key)
  } catch {
    // Best-effort cleanup for private or restricted browser contexts.
  }
}

const DOCK_WIDTH = { least: 400, most: 480 }
const MIN_REPORT_WIDTH = 720
const REPORT_GUTTERS = 2 * 24
/** The report's column in a 1400px window beside the side menu, where the `wide:` styles start. */
const WIDE_REPORT_COLUMN = 1400 - 248

/** How wide Aero stands beside a report in this much room, or null when it has to open over the report. */
export function aeroDockWidth(available: number): number | null {
  if (available < DOCK_WIDTH.least + MIN_REPORT_WIDTH + REPORT_GUTTERS) return null
  return Math.min(DOCK_WIDTH.most, Math.max(DOCK_WIDTH.least, available - WIDE_REPORT_COLUMN))
}

/** Read the usable column instead of assuming a fixed viewport breakpoint.
 * The standalone sidebar is padding, while the demo sidebar is a flex item. */
function useAeroLayout(open: boolean) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [dock, setDock] = useState<{ shell: HTMLElement; width: number; narrow: boolean } | null>(null)
  useLayoutEffect(() => {
    const main = trigger.current?.closest<HTMLElement>('.main-area')
    const shell = main?.closest<HTMLElement>('.app-shell')
    if (!main || !shell) return
    const fitDemo = () => {
      const panel = shell.querySelector<HTMLElement>(':scope > .aero-dock')
      if (panel) panel.style.height = `calc(100dvh - ${Math.max(0, shell.getBoundingClientRect().top)}px)`
    }
    const demo = shell.classList.contains('app-shell-demo')
    const measure = () => {
      if (demo) fitDemo()
      const available = main.clientWidth - parseFloat(getComputedStyle(main).paddingLeft || '0')
        + (shell.querySelector<HTMLElement>(':scope > .aero-dock')?.offsetWidth ?? 0)
      const width = aeroDockWidth(available)
      const narrow = width !== null && available - width < WIDE_REPORT_COLUMN
      setDock(current => width === null ? null
        : current?.shell === shell && current.width === width && current.narrow === narrow ? current : { shell, width, narrow })
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(main)
    if (demo && open) window.addEventListener('scroll', fitDemo, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      observer?.disconnect()
      window.removeEventListener('scroll', fitDemo)
      window.removeEventListener('resize', measure)
    }
  }, [open])
  return { trigger, dock }
}

/** Mobile browsers can shrink and pan the visual viewport independently of
 * the layout viewport when the keyboard opens. Keep the composer in view. */
function useAeroViewport(modal: boolean) {
  const dialog = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!modal || !viewport) return
    const resize = () => {
      if (!dialog.current) return
      dialog.current.style.top = `${viewport.offsetTop}px`
      dialog.current.style.height = `${viewport.height}px`
    }
    resize()
    viewport.addEventListener('resize', resize)
    viewport.addEventListener('scroll', resize)
    return () => {
      viewport.removeEventListener('resize', resize)
      viewport.removeEventListener('scroll', resize)
    }
  }, [modal])
  return dialog
}

function Transcript({ children }: { children: ReactNode }) {
  const { ref, isAtEnd, scrollToEnd } = useChatScroll<HTMLDivElement>([children])
  const [showLatest, setShowLatest] = useState(false)
  return (
    <div className="relative min-h-0 flex-1">
      <div ref={ref} className="h-full overflow-y-auto overscroll-contain px-4 py-3 text-copy-14 text-primary" onScroll={() => setShowLatest(!isAtEnd())}>
        <div>{children}</div>
      </div>
      {showLatest && (
        <Button className="absolute bottom-2 left-1/2 -translate-x-1/2" size="sm" variant="secondary" onClick={() => { scrollToEnd(); setShowLatest(false) }}>
          <ArrowDown className="size-4" aria-hidden="true" /> Latest
        </Button>
      )}
    </div>
  )
}

const VIEW_NAMES = {
  project: 'Project-wide',
  visibility: 'AI Visibility',
  property: 'Property',
  queries: 'Queries',
  'site-health': 'Agent Readiness',
  seo: 'Rankings',
}
const CLASS_NAMES = { all: 'All queries', 'non-brand': 'Non-brand', branded: 'Branded', unknown: 'Unclassified' }

/** Observe labels the page already loaded. Never fetch another report to
 * annotate chat, or borrow a label from a different selection. */
function ComposerScope({ projectName, projectLabel, context }: { projectName: string; projectLabel: string; context: AgentViewContext }) {
  const input = { client: heyClient, path: { name: projectName } }
  const selection = context.selection
  const report = useQuery({
    ...getApiV1ProjectsByNameVisibilityReportOptions({ ...input, query: selection ? visibilityReportFirstPageQuery({
      ...selection, measurementScope: selection.scope, measurementScopeKey: selection.scopeKey, measurementRunId: selection.runId,
    }) : undefined }),
    enabled: false,
  })
  const tracking = useQuery({ ...getApiV1ProjectsByNameQueryTrackingOptions(input), enabled: false })
  const plan = useQuery({ ...getApiV1ProjectsByNameMeasurementPlanOptions(input), enabled: false }).data?.active?.plan
  const workspace = context.view === 'queries' ? tracking.data : undefined
  const options = context.view === 'property' && plan?.schemaVersion === 2 ? plan.targets
    : selection?.scope === 'property' ? workspace?.targets : selection?.scope === 'group' ? workspace?.groups : workspace?.markets
  const measured = context.view === 'visibility' ? report.data?.selection : undefined
  const scope = measured?.scope.kind === selection?.scope && measured?.scope.id === selection?.scopeKey
    ? measured?.scope.label : options?.find(entry => entry.stableKey === selection?.scopeKey)?.label
  const market = measured?.market?.id === selection?.marketKey ? measured?.market?.label : undefined
  return <AeroScope context={context} projectLabel={projectLabel} scope={scope} market={market} />
}

/** Saved messages contain the keys that went to Aero. Display those keys on
 * past turns even if today's plan renamed the selected Property or market. */
function AeroScope({ context, projectLabel, scope, market }: { context: AgentViewContext; projectLabel?: string; scope?: string; market?: string }) {
  if (context.unavailableReason) return <p className="text-copy-13 text-caution">{context.unavailableReason}</p>
  const { selection, page, seoTrend } = context
  const summary = [
    projectLabel,
    selection ? scope ?? selection.scopeKey ?? 'Whole site' : VIEW_NAMES[context.view],
    market ?? selection?.marketKey ?? context.seoMarketKey ?? context.seoRegionKey,
    selection && CLASS_NAMES[selection.queryClass],
  ].filter(Boolean).join(' · ')
  const fields = {
    View: selection ? VIEW_NAMES[context.view] : undefined,
    Engine: selection?.provider && providerDisplayName(selection.provider),
    Model: selection?.model,
    'Provider location': selection?.location === 'none' ? 'No location' : selection?.location,
    From: selection?.from,
    To: selection?.to,
    Revision: selection?.revision,
    Check: selection?.runId,
    Scan: page?.runId,
    Page: page?.nodeKey,
    Profile: context.seoProfileId,
    Refresh: context.seoRunId,
    Region: context.seoRegionKey,
    Market: context.seoMarketKey,
    Metric: seoTrend?.metric,
    Keyword: seoTrend?.keyword,
    Period: seoTrend && `${seoTrend.days} days`,
  }
  const rows = Object.entries(fields).filter(([, value]) => value != null)
  if (rows.length === 0) return <p className="text-copy-13 text-secondary">{summary}</p>
  return (
    <details className="text-copy-13 text-secondary">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-sm hover:text-primary">
        <span className="line-clamp-2">{summary}</span>
        <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
      </summary>
      <dl className="mt-2 grid max-h-[20dvh] grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 overflow-auto">
        {rows.map(([field, value]) => (
          <div key={field} className="contents">
            <dt>{field}</dt><dd className="text-primary">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  )
}

export function AeroBar({ projectName, projectLabel = projectName, context, preview = isAeroPreview() }: AeroBarProps) {
  const managedSweeps = isDashboardManagedSweeps()
  const { canWrite, isAdmin, account } = useAccount()
  const queryClient = useQueryClient()
  // A signed-in viewer on an install that opened Aero to viewers. The server
  // gives them their own read-only conversation; the bar drops everything that
  // belongs to the operator: provider choice, history, sweeps and CLI copy.
  const viewerMode = account?.role === 'viewer'
  // A viewer's own ChatGPT plan, when the install funds viewer Aero that way.
  // Null everywhere else, and then nothing below changes.
  const chatgpt = useChatGptPlan(viewerMode && !preview)
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const { trigger, dock } = useAeroLayout(open)
  const modal = open && expanded
  const [messages, setMessages] = useState<AeroMessage[]>([])
  // Undefined is still loading. Null is the server's confirmed empty
  // conversation and must travel on the prompt for the stale-tab check.
  const [conversationId, setConversationId] = useState<string | null | undefined>(undefined)
  const awaitingConversation = !viewerMode && !preview && conversationId === undefined
  const [transcriptError, setTranscriptError] = useState<string | null>(null)
  const [transcriptAttempt, setTranscriptAttempt] = useState(0)
  const historyRequest = useRef(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [history, setHistory] = useState<AgentConversationList | null>(null)
  const [changingConversation, setChangingConversation] = useState(false)
  const [serverBusy, setServerBusy] = useState(false)
  const [deleteId, setDeleteId] = useState<string | null>(null)
  const conversationOperation = useRef(false)
  const [draft, setDraft] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [turnEnded, setTurnEnded] = useState(false)
  // Live trail for the in-flight turn. Persisted until the next user send so
  // users can see what tools were run while Aero was composing. Past-turn
  // trails are reconstructed from the transcript instead.
  const [liveTrail, setLiveTrail] = useState<ToolTrail[]>([])
  const [streamingText, setStreamingText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const chatgptError = parseChatGptTurnError(error)
  const chatgptRefresh = chatgpt?.refresh
  useEffect(() => {
    // A turn refused for the plan changes what this viewer can do next, so
    // re-read their plan: the bar then offers the connect step.
    if (chatgptError?.kind === 'connect' || chatgptError?.kind === 'reconnect') chatgptRefresh?.()
  }, [chatgptError?.kind, chatgptRefresh])
  const [retry, setRetry] = useState<{ prompt: string; context?: AgentViewContext; conversationId?: string | null } | null>(null)
  const retryMatches = preview || viewerMode || retry?.conversationId === conversationId
  useEffect(() => {
    if (!retry || retryMatches) return
    setRetry(null)
    setError(null)
    setLiveTrail([])
    setNotice('The active conversation changed. Review your prompt before sending again.')
  }, [retry, retryMatches])
  const mounted = useRef(true)
  const [preferredProviderOverride, setProviderOverride] = useState<AgentProviderId | null>(() => {
    const stored = readPreference(PROVIDER_PREF_KEY(projectName))
    return (stored as AgentProviderId | null) ?? null
  })
  // A saved provider preference cannot steer a managed session. The picker is
  // hidden in managed mode, so an override the operator can neither see nor
  // clear would otherwise repin the session's provider on every prompt, and
  // the server persists that pin. Keep it stored for operator deployments.
  const providerOverride = managedSweeps || viewerMode || preview ? null : preferredProviderOverride
  const [modelPreferences, setModelPreferences] = useState(() => readModelPreferences(projectName))
  // The provider and model a turn that names neither runs on (the conversation's
  // own model, or a pin), from the transcript. Shown when nothing is picked.
  const [nextTurn, setNextTurn] = useState<{ provider: string; modelId: string } | null>(null)
  const lastPersistedAt = useRef<string | null>(null)
  const awaitingPersistence = useRef<{ conversationId: string | null; previous: string | null; rejected?: boolean } | null>(null)
  const partialRef = useRef<AeroAssistantMessage | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  // Grow the composer with its text, up to a cap, so the start of a long or
  // multi-line message stays in view instead of scrolling out of a one-row box.
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.style.height = 'auto'
    const cap = expanded ? COMPOSER_MAX_HEIGHT_EXPANDED_PX : COMPOSER_MAX_HEIGHT_PX
    if (textarea.scrollHeight > 0) textarea.style.height = `${Math.min(textarea.scrollHeight, cap)}px`
  }, [draft, expanded, open, modal])
  const [paletteIndex, setPaletteIndex] = useState(0)

  // Palette opens when the draft starts with `/` and has no whitespace yet —
  // as soon as the user types a space, they've committed to a free-form
  // prompt. We match command strings by prefix so `/st` narrows to `/status`.
  const paletteMatches = useMemo(() => {
    const trimmed = draft.trimStart()
    if (!trimmed.startsWith('/')) return []
    if (/\s/.test(trimmed)) return []
    const q = trimmed.toLowerCase()
    return SLASH_COMMANDS.filter(
      (cmd) => (!(managedSweeps || viewerMode || !canWrite) || cmd.command !== '/run-sweep')
        && (!viewerMode || cmd.action !== 'new')
        // The preview has a script for the four starters and nothing else.
        && (!preview || STARTER_PROMPTS.some((starter) => starter.prompt === cmd.prompt))
        && (cmd.command.startsWith(q) || cmd.label.toLowerCase().includes(q.slice(1))),
    )
  }, [draft, managedSweeps, viewerMode, preview, canWrite])

  // Keep the selected index in range as matches narrow. Reset to 0 whenever
  // the palette toggles, so the top option is always the "enter to pick"
  // target.
  useEffect(() => {
    setPaletteIndex((prev) => (paletteMatches.length === 0 ? 0 : Math.min(prev, paletteMatches.length - 1)))
  }, [paletteMatches.length])

  const providersQuery = useQuery({
    ...getApiV1ProjectsByNameAgentProvidersOptions({
      client: heyClient,
      path: { name: projectName },
    }),
    // Which model answers is operator knowledge, and the route refuses a
    // viewer, so a viewer's bar never asks. The demo has no such route.
    enabled: open && !viewerMode && !preview,
    staleTime: 60_000,
  })

  // Active provider = user override if it's still configured, else the one the
  // next turn runs on (the conversation's, or a pin), else the server-detected
  // default. Reset stale overrides when the key goes away.
  const activeProvider: AgentProviderOption | null = useMemo(() => {
    const list = providersQuery.data?.providers ?? []
    if (providerOverride) {
      const hit = list.find((p) => p.id === providerOverride && p.configured)
      if (hit) return hit
    }
    const current = nextTurn ? list.find((p) => p.id === nextTurn.provider && p.configured) : undefined
    if (current) return current
    const defaultId = providersQuery.data?.defaultProvider
    return defaultId ? (list.find((p) => p.id === defaultId) ?? null) : null
  }, [providerOverride, providersQuery.data, nextTurn])
  // A viewer's bar is ready without a provider check: the server answers with
  // the install's configured model or reports why it cannot. The preview
  // answers from its script.
  const ready = viewerMode || preview || activeProvider?.configured === true
  const preferredModel = activeProvider ? modelPreferences[activeProvider.id] ?? '' : ''
  // With no provider pick, a turn that names no model keeps the conversation's
  // model, so that is the model to show until the operator picks one.
  const conversationModel = !providerOverride && activeProvider && nextTurn?.provider === activeProvider.id ? nextTurn.modelId : undefined
  // A picked model is sent, the default included, so the server answers with
  // the model the bar shows. Picking the default must move a conversation off
  // another model. With no pick nothing is sent and the conversation keeps
  // the model it has.
  const modelOverride = !managedSweeps && !viewerMode && !preview && activeProvider && preferredModel.trim()
    ? preferredModel.trim()
    : undefined
  const turnProvider = (modelOverride ? activeProvider?.id : undefined) ?? providerOverride ?? undefined
  const pickModel = useCallback(
    (provider: AgentProviderId, value: string) => {
      const modelId = value.trim()
      setModelPreferences((prefs) => ({ ...prefs, [provider]: value }))
      if (modelId) writePreference(MODEL_PREF_KEY(projectName, provider), modelId)
      else removePreference(MODEL_PREF_KEY(projectName, provider))
      if (provider === AgentProviderIds.openrouter) removePreference(LEGACY_OPENROUTER_MODEL_PREF_KEY(projectName))
    },
    [projectName],
  )

  // The preview's scripts, fetched once the bar first opens.
  useQuery({ ...aeroPreviewQuery(projectName), enabled: preview && open })

  useEffect(() => {
    if (!providersQuery.data || !providerOverride) return
    const hit = providersQuery.data.providers.find(
      (p) => p.id === providerOverride && p.configured,
    )
    if (!hit) {
      setProviderOverride(null)
      removePreference(PROVIDER_PREF_KEY(projectName))
    }
  }, [providersQuery.data, providerOverride, projectName])

  const pickProvider = useCallback(
    (id: AgentProviderId | null) => {
      setProviderOverride(id)
      if (id) writePreference(PROVIDER_PREF_KEY(projectName), id)
      else removePreference(PROVIDER_PREF_KEY(projectName))
    },
    [projectName],
  )

  const panelId = useId()
  const dialog = useAeroViewport(modal)
  const historyButton = useRef<HTMLButtonElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [reviewSweep, setReviewSweep] = useState(false)

  // Docking can reflow hundreds of lines above a selected page. Keep the
  // evidence the operator was reading in place without moving their focus.
  const reportAnchor = useRef<{ node: HTMLElement; top: number } | null>(null)
  const rememberReportPosition = () => {
    if (!dock || !window.scrollY) return
    const node = dock.shell.querySelector<HTMLElement>('main [data-aero-anchor]')
    if (!node) return
    const top = node.getBoundingClientRect().top
    if (top >= 0 && top < window.innerHeight) reportAnchor.current = { node, top }
  }
  useLayoutEffect(() => {
    const saved = reportAnchor.current
    reportAnchor.current = null
    if (saved?.node.isConnected) window.scrollBy(0, saved.node.getBoundingClientRect().top - saved.top)
  }, [open, expanded])

  const toggleExpanded = () => {
    rememberReportPosition()
    setExpanded(!expanded)
  }
  const leaveHistory = () => {
    setDeleteId(null)
    setHistoryOpen(false)
    historyButton.current?.focus()
  }
  const closePanel = () => {
    rememberReportPosition()
    setOpen(false)
    setExpanded(false)
    setReviewSweep(false)
    setHistoryOpen(false)
    setDeleteId(null)
  }
  const dismiss = () => {
    if (deleteId) setDeleteId(null)
    else if (historyOpen) leaveHistory()
    else if (reviewSweep) setReviewSweep(false)
    else if (paletteMatches.length > 0 && !streaming) setDraft('')
    else if (expanded) toggleExpanded()
    else closePanel()
  }

  // Consume Back only in a full-screen conversation. The report URL and
  // its current filters stay intact when returning to it.
  useBlocker({
    disabled: !modal,
    enableBeforeUnload: false,
    shouldBlockFn: ({ action }) => {
      if (action !== 'BACK') return false
      dismiss()
      return true
    },
  })
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    if (open && !modal) (textareaRef.current ?? closeButton.current)?.focus({ preventScroll: true })
    if (!open && wasOpen.current) trigger.current?.focus({ preventScroll: true })
    wasOpen.current = open
  }, [open, modal, trigger])

  const errorClearedFor = useRef<string | null>(null)
  useEffect(() => { if (!open) errorClearedFor.current = null }, [open])

  // Load transcript when opened / when the project changes, and poll while
  // open so proactive turns (from RunCoordinator wake-ups) surface without a
  // page refresh or a user prompt.
  useEffect(() => {
    if (!open || !ready || preview || chatgpt?.needsConnect) return
    let cancelled = false
    // Clear a stale error when the bar opens or the project changes, never when
    // a turn ends: this effect re-runs on `streaming`, and the error the turn
    // just reported must stay visible.
    if (errorClearedFor.current !== projectName) {
      errorClearedFor.current = projectName
      setError(null)
    }

    let loading = false
    const load = () => {
      if (cancelled || loading || streaming || conversationOperation.current) return
      loading = true
      fetchAeroTranscript(projectName)
        .then((t) => {
          if (cancelled || conversationOperation.current) return
          setTranscriptError(null)
          setServerBusy(t.isStreaming ?? false)
          setNextTurn(t.nextTurn ?? null)
          if (t.isStreaming) return
          const pending = awaitingPersistence.current
          const activeId = t.conversationId ?? null
          // Only the same conversation can have a stale save time. Deleting
          // it clears both the ID and the timestamp, even after a failed turn.
          if (pending && pending.conversationId === activeId && !pending.rejected && (!t.updatedAt || t.updatedAt === pending.previous)) return
          if (pending && pending.conversationId !== activeId) {
            setLiveTrail([])
            if (pending.rejected) {
              setError(null)
              setNotice('The active conversation changed. Review your prompt before sending again.')
            }
          }
          setConversationId(activeId)
          setMessages(t.messages)
          lastPersistedAt.current = t.updatedAt
          awaitingPersistence.current = null
        })
        .catch((err: unknown) => {
          if (!cancelled) setTranscriptError(describeError(err))
        })
        .finally(() => { loading = false })
    }

    load()
    const POLL_MS = 15_000
    const interval = window.setInterval(load, POLL_MS)
    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [open, projectName, streaming, ready, changingConversation, preview, chatgpt?.needsConnect, transcriptAttempt])

  // Cancel any in-flight stream when the component unmounts or project changes.
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      abortRef.current?.abort()
    }
  }, [projectName])

  async function send(promptText: string, previousTurn?: NonNullable<typeof retry>) {
    const turnContext = previousTurn ? previousTurn.context : context
    const trimmed = promptText.trim()
    if (!trimmed || awaitingConversation || historyOpen || streaming || abortRef.current || changingConversation || conversationOperation.current || serverBusy || !ready) return
    if (preview) {
      await playPreview(trimmed)
      return
    }
    if (/^\/run-sweep(?:\s|$)/i.test(trimmed)) {
      setRetry(null)
      if (managedSweeps) setError(MANAGED_SWEEPS_COPY)
      else if (!canWrite) setError('Only an operator can start a project check.')
      else {
        setError(null)
        setNotice(null)
        setReviewSweep(true)
        setDraft('')
      }
      return
    }
    setError(null)
    setNotice(null)
    setReviewSweep(false)
    setRetry({ prompt: trimmed, context: turnContext, conversationId })
    if (!previousTurn) setDraft('')
    setStreaming(true)
    setTurnEnded(false)
    setStreamingText('')
    partialRef.current = null
    // Wipe the live trail on a new prompt — any prior turn's trail is now
    // part of the persisted transcript and will be reconstructed from there.
    setLiveTrail([])

    awaitingPersistence.current = { conversationId: conversationId ?? null, previous: lastPersistedAt.current }
    const optimistic: AeroMessage = { role: 'user', content: trimmed, timestamp: Date.now(), aeroContext: turnContext }
    setMessages((prev) => [...prev, optimistic])

    const ctrl = new AbortController()
    abortRef.current = ctrl

    try {
      await promptAero({
        project: projectName,
        prompt: trimmed,
        conversationId,
        provider: turnProvider,
        modelId: modelOverride,
        // Ignore historical "all" preferences. The dashboard's check shortcut
        // links to the existing review flow and never dispatches a write.
        scope: 'read-only',
        context: turnContext,
        signal: ctrl.signal,
        onEvent: handleEvent,
      })
      // Final transcript reload ensures we're in sync with the server
      // (covers edge cases like events landing after the last message_end).
      const latest = await fetchAeroTranscript(projectName)
      if (mounted.current && !latest.isStreaming) {
        setConversationId(latest.conversationId ?? null)
        setNextTurn(latest.nextTurn ?? null)
        setMessages(latest.messages)
        lastPersistedAt.current = latest.updatedAt
        awaitingPersistence.current = null
      }
    } catch (err: unknown) {
      if (!mounted.current) return
      // A viewer's conversation carries no save time to wait for, so let the
      // next poll bring the bar back in line with the server.
      if (viewerMode) awaitingPersistence.current = null
      else if (err instanceof ApiError && err.code === 'VALIDATION_ERROR' && awaitingPersistence.current) {
        // Validation can reject a stale conversation before the turn starts.
        // Keep the draft editable and require a fresh ID before sending again.
        awaitingPersistence.current.rejected = true
        setConversationId(undefined)
        setDraft(current => current || trimmed)
        setRetry(null)
      }
      const partial = partialRef.current
      if (partial && extractAssistantText(partial).trim()) setMessages(previous => [...previous, partial])
      if (ctrl.signal.aborted) setNotice('Stopped. Partial response preserved. An action already dispatched may still finish.')
      else setError(describeError(err))
    } finally {
      if (mounted.current) {
        setStreaming(false)
        setStreamingText('')
        setLiveTrail(trails => trails.map(trail => trail.endedAt === undefined ? { ...trail, interrupted: true } : trail))
      }
      // Timing metadata is joined by toolCallId, never rendered a second time.
      abortRef.current = null
    }
  }

  /**
   * The preview's `send`: play the starter's script through `handleEvent`.
   * Free text has no script, so it is never sent anywhere.
   */
  async function playPreview(typed: string) {
    // A command typed in full (`/status`, or one Tab-completed) names its starter too.
    const prompt = SLASH_COMMANDS.find((cmd) => cmd.command === typed.toLowerCase())?.prompt ?? typed
    const starterId = STARTER_PROMPTS.find((starter) => starter.prompt === prompt)?.id
    if (!starterId) {
      setError(null)
      setRetry(null)
      setNotice(PREVIEW_FREE_TEXT_NOTICE)
      return
    }
    setError(null)
    setNotice(null)
    setRetry({ prompt })
    setDraft('')
    setStreaming(true)
    setTurnEnded(false)
    setStreamingText('')
    partialRef.current = null
    setLiveTrail([])
    setMessages((prev) => [...prev, { role: 'user', content: prompt, timestamp: Date.now() }])

    const ctrl = new AbortController()
    abortRef.current = ctrl
    try {
      const scripts = await queryClient.ensureQueryData(aeroPreviewQuery(projectName))
      if (ctrl.signal.aborted) throw new DOMException('Preview stopped', 'AbortError')
      const starter = scripts.starters.find((candidate) => candidate.id === starterId)
      if (!starter) throw new Error('This demo has no sample answer for that starting point.')
      await playAeroPreview({ starter, signal: ctrl.signal, onEvent: handleEvent, reducedMotion: prefersReducedMotion() })
    } catch (err: unknown) {
      if (!mounted.current) return
      // `handleEvent` sets this while the answer types, which narrowing cannot see.
      const partial = partialRef.current as AeroAssistantMessage | null
      if (partial && extractAssistantText(partial).trim()) setMessages(previous => [...previous, partial])
      // Nothing was dispatched, so unlike a live turn there is nothing left to finish.
      if (ctrl.signal.aborted) setNotice(PREVIEW_STOPPED_NOTICE)
      else setError(describeError(err))
    } finally {
      if (mounted.current) {
        setStreaming(false)
        setStreamingText('')
        setLiveTrail(trails => trails.map(trail => trail.endedAt === undefined ? { ...trail, interrupted: true } : trail))
      }
      abortRef.current = null
    }
  }

  function handleEvent(event: AeroEvent) {
    if (!mounted.current) return
    switch (event.type) {
      case 'message_update':
        if (event.message.role === 'assistant') partialRef.current = event.message
        setStreamingText(extractAssistantText(event.message))
        break
      case 'message_end':
        if (event.message.role !== 'user') {
          const message = event.message
          setMessages(previous => [...previous, message])
        }
        if (event.message.role === 'assistant') {
          partialRef.current = null
          setStreamingText('')
          if (event.message.errorMessage) setError(event.message.errorMessage)
        }
        break
      case 'aero_turn_status':
        setTurnEnded(true)
        if (event.status?.reason === 'tool-limit') setNotice('Tool-call limit reached. Partial response preserved.')
        else if (event.status?.reason === 'time-limit') setNotice('Time limit reached. Partial response preserved.')
        else if (event.status?.reason === 'completed') setRetry(null)
        // A request that threw sends no error event (its failure message is filtered), only this status.
        else if (event.status?.reason === 'error') setError((current) => current ?? 'Aero could not finish this answer. Retry to ask again.')
        break
      case 'agent_end':
        setTurnEnded(true)
        break
      case 'tool_execution_start':
        setLiveTrail((prev) => [
          ...prev,
          { id: event.toolCallId, name: event.toolName, label: event.label, args: event.args, startedAt: Date.now() },
        ])
        break
      case 'tool_execution_end':
        setLiveTrail((prev) =>
          prev.map((t) =>
            t.id === event.toolCallId
              ? { ...t, endedAt: Date.now(), isError: event.isError, result: event.result }
              : t,
          ),
        )
        break
      case 'error':
        setTurnEnded(true)
        setError(event.message)
        break
    }
  }

  async function changeConversation(action: () => Promise<AgentConversation | void>, keepHistory = false) {
    if (streaming || serverBusy || conversationOperation.current) return
    conversationOperation.current = true
    setChangingConversation(true)
    setError(null)
    try {
      // A conversation's stored provider records what answered it, not what
      // answers next. Saving it as the dashboard's own choice made every later
      // prompt name it explicitly, which outranks the server's `agent.provider`
      // pin for good. An unpinned server keeps the reopened conversation on its
      // stored provider anyway when the prompt names none.
      await action()
      const latest = await fetchAeroTranscript(projectName)
      if (!mounted.current) return
      awaitingPersistence.current = null
      lastPersistedAt.current = latest.updatedAt
      setConversationId(latest.conversationId ?? null)
      setNextTurn(latest.nextTurn ?? null)
      setMessages(latest.messages)
      setLiveTrail([])
      setStreamingText('')
      setNotice(null)
      setReviewSweep(false)
      setRetry(null)
      setDeleteId(null)
      setHistoryOpen(keepHistory)
      setHistory(keepHistory ? await listAgentConversations(projectName) : null)
      textareaRef.current?.focus()
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err))
    } finally {
      conversationOperation.current = false
      if (mounted.current) setChangingConversation(false)
    }
  }

  async function handleNewConversation() {
    // The preview keeps its conversation only in this page, so clear it here.
    if (preview) {
      if (streaming) return
      setMessages([])
      setLiveTrail([])
      setStreamingText('')
      setError(null)
      setNotice(null)
      setRetry(null)
      textareaRef.current?.focus()
      return
    }
    // A viewer's conversation is not saved, so starting fresh clears it.
    await changeConversation(() => viewerMode
      ? resetAeroTranscript(projectName)
      : createAgentConversation(projectName, crypto.randomUUID()))
  }

  async function loadHistory(append = false) {
    if (conversationOperation.current || historyRequest.current) return
    historyRequest.current = true
    setHistoryLoading(true)
    setHistoryOpen(true)
    setError(null)
    try {
      const next = await listAgentConversations(projectName, { offset: append ? history?.nextOffset ?? 0 : 0 })
      if (mounted.current) setHistory(previous => append && previous ? { ...next, conversations: [...previous.conversations, ...next.conversations] } : next)
    } catch (err: unknown) {
      if (mounted.current) setError(describeError(err))
    } finally {
      historyRequest.current = false
      if (mounted.current) setHistoryLoading(false)
    }
  }

  const conversationIsEmpty = messages.length === 0
  const unkeyedDefault = activeProvider && !activeProvider.configured ? activeProvider : null
  const checksProviders = !(viewerMode || preview)
  const providerProblem = checksProviders && !ready
  const aeroConnections = providerProblem && new Intl.ListFormat('en', { style: 'long', type: 'disjunction' })
    .format((providersQuery.data?.providers ?? []).map(provider => provider.label))
  const setupHelp = aeroConnections
    ? `${AERO_INTRO} Connect ${aeroConnections} to ask about these results. Other answer engines run AI Visibility checks only.`
    : `${AERO_INTRO} Connect a provider Aero supports to ask about these results.`
  const busy = streaming || serverBusy || changingConversation
  const disabled = historyOpen || busy || awaitingConversation || Boolean(context?.unavailableReason)
  const title = chatgpt?.needsConnect ? 'Connect ChatGPT to use Aero' : `Ask Aero about ${projectLabel}…`
  const starter = context?.view === 'site-health'
    ? 'Which issues should I fix first in this scan?'
    : context?.view === 'seo'
      ? 'What changed in these saved SEO results?'
      : 'Which queries lost citations but kept a mention?'

  function submit(cmd?: SlashCommand) {
    if (disabled) return
    if (cmd?.action === 'new') {
      setDraft('')
      void handleNewConversation()
    } else {
      void send(cmd?.prompt ?? draft)
    }
  }

  const panel = open && (
    <div data-aero-panel className="aero-panel">
      <div className="flex min-h-[60px] shrink-0 items-center justify-between gap-2 border-b border-default px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Sparkles className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <h2 className="text-heading-16 text-primary">Aero</h2>
          <span className="truncate text-label-13 text-secondary" title={projectLabel}>{projectLabel}</span>
        </div>
        <div className="flex shrink-0 items-center">
          <Button variant="ghost" size="icon" className="max-sm:hidden" onClick={toggleExpanded} aria-label={expanded ? 'Collapse' : 'Expand'} title={expanded ? 'Collapse' : 'Expand'}>
            {expanded ? <Minimize2 className="size-4" aria-hidden="true" /> : <Maximize2 className="size-4" aria-hidden="true" />}
          </Button>
          <Button ref={closeButton} variant="ghost" size="icon" onClick={closePanel} aria-label="Close Aero" title="Close Aero">
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
      {providerProblem ? (
        <div role="status" className="flex flex-col items-start gap-3 overflow-auto p-5 text-copy-14 text-secondary">
          {providersQuery.isPending ? 'Checking provider availability…' : providersQuery.isError ? (
            <>
              <p>Aero could not check provider availability.</p>
              <Button variant="outline" size="sm" disabled={providersQuery.isFetching} onClick={() => { void providersQuery.refetch() }}>Try again</Button>
            </>
          ) : unkeyedDefault ? (
            <>
              <p className="text-heading-16 text-primary">Aero is set to {unkeyedDefault.label.replace(/\s+\(.+\)$/, '')}, which has no API key.</p>
              <p>Set {envVarHint(unkeyedDefault.id)} on the server, or providers.{unkeyedDefault.id}.apiKey in its config.yaml.</p>
            </>
          ) : (
            <>
              <p className="text-heading-16 text-primary">Connect a provider</p>
              <p>{setupHelp}</p>
              {canWrite && isAdmin ? (
                <Button asChild size="sm"><Link to="/settings" onClick={closePanel}>Set up Aero</Link></Button>
              ) : <p>Ask an administrator to set up Aero.</p>}
            </>
          )}
        </div>
      ) : chatgpt?.needsConnect ? <ChatGptConnectPrompt plan={chatgpt} /> : (
        <>
          <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-default px-3 py-2">
            <Button variant="ghost" size="sm" disabled={busy || awaitingConversation || historyLoading} onClick={asyncHandler(handleNewConversation)} title={viewerMode || preview ? 'Clear this conversation and start fresh.' : 'Save this conversation and start fresh. Shared project notes are kept.'}>
              <Plus className="size-4" aria-hidden="true" /> New conversation
            </Button>
            {!viewerMode && !preview && (
              <Button ref={historyButton} variant={historyOpen ? 'secondary' : 'ghost'} size="sm" aria-expanded={historyOpen} aria-controls="aero-history" disabled={busy || awaitingConversation} onClick={() => { if (historyOpen) leaveHistory(); else void loadHistory() }}>
                <History className="size-4" aria-hidden="true" /> History
              </Button>
            )}
          </div>
          {historyOpen ? (
            <div id="aero-history" className="min-h-0 flex-1 overflow-y-auto px-4 py-3 text-copy-14 text-primary" aria-label="Conversation history">
              <h3 className="mb-2 text-heading-14 text-heading">Conversations in {projectLabel}</h3>
              {!history ? <p className="text-copy-14 text-secondary">{historyLoading ? 'Loading history…' : 'History could not be loaded. Close and reopen History to retry.'}</p> : history.conversations.length === 0 ? <p className="text-copy-14 text-secondary">No saved conversations yet. Your conversations will appear here.</p> : (
                <ul className="divide-y divide-default">
                  {history.conversations.map(conversation => (
                    <li key={conversation.id} className="py-2">
                      <div className="flex items-center gap-2">
                        <button className="min-w-0 flex-1 rounded-md px-2 py-1 text-left hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-positive-500" disabled={streaming || serverBusy || changingConversation} onClick={() => { if (conversation.active) leaveHistory(); else void changeConversation(() => resumeAgentConversation(projectName, conversation.id)) }}>
                          <span className="block truncate text-label-14 text-heading">{conversation.title}</span>
                          <span className="text-label-12 text-secondary">{conversation.active ? 'Current · ' : ''}{formatSweepInstant(conversation.updatedAt)}</span>
                        </button>
                        <Button variant="ghost" size="sm" disabled={streaming || serverBusy || changingConversation} aria-label={`Delete conversation: ${conversation.title}`} onClick={() => setDeleteId(conversation.id)}>Delete</Button>
                      </div>
                      {deleteId === conversation.id && (
                        <div role="group" aria-label="Confirm conversation deletion" className="mt-2 rounded-md border border-default p-3 text-label-14 text-secondary">
                          <p>Delete this conversation permanently? Shared project notes will be kept.</p>
                          <div className="mt-2 flex gap-2">
                            <Button variant="destructive" size="sm" disabled={changingConversation} onClick={() => { void changeConversation(async () => { await deleteAgentConversation(projectName, conversation.id) }, true) }}>Delete conversation</Button>
                            <Button variant="ghost" size="sm" disabled={changingConversation} onClick={() => setDeleteId(null)}>Cancel</Button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {history?.nextOffset != null && <Button variant="ghost" size="sm" disabled={historyLoading} onClick={() => { void loadHistory(true) }}>{historyLoading ? 'Loading…' : 'Load more'}</Button>}
            </div>
          ) : <Transcript>
            {transcriptError ? (
              <div className="space-y-2" role="alert">
                <p>{transcriptError}</p>
                <Button size="sm" variant="outline" onClick={() => {
                  setTranscriptError(null)
                  setTranscriptAttempt(value => value + 1)
                }}>Reload conversation</Button>
              </div>
            ) : awaitingConversation && !serverBusy ? <p role="status">Loading conversation…</p> : null}
            {conversationIsEmpty && !streaming && !serverBusy && !awaitingConversation && (
              <div className="flex flex-col gap-3 py-2">
                <p className="text-copy-14 text-secondary">
                  {preview
                    ? <>See how Aero answers about <span className="text-strong">{projectLabel}</span>. Choose a starting point.</>
                    : <>Ask about <span className="text-strong">{projectLabel}</span> or choose a starting point.</>}
                </p>
                {!preview && <Button variant="outline" className="h-auto justify-start whitespace-normal py-3 text-left" onClick={() => { setDraft(`${starter} Include the dates, counts, comparison limits and a link to the saved evidence.`); textareaRef.current?.focus() }}>{starter}</Button>}
                <StarterButtons onPick={(prompt) => {
                  if (preview) void send(prompt)
                  else { setDraft(prompt); textareaRef.current?.focus() }
                }} />
              </div>
            )}
            {renderTranscript(messages, projectName, turnProvider ?? null, liveTrail, streaming && !turnEnded, Boolean(streamingText.trim()), !viewerMode && !preview, modelOverride)}
            {streaming && streamingText.trim() && (
              <div className="mt-3">
                <div className="mb-0.5 text-label-12 normal-case text-positive-400">Aero</div>
                <AeroMarkdown content={streamingText} />
              </div>
            )}
            {/* The preview answers nothing typed, so its starters stay in reach
                after each answer instead of only in an empty conversation. */}
            {preview && !conversationIsEmpty && !streaming && (
              <div className="mt-4 flex flex-col gap-2 border-t border-subtle pt-3">
                <p className="text-copy-13 text-secondary">Try another starting point.</p>
                <StarterButtons onPick={(prompt) => { void send(prompt) }} />
              </div>
            )}
          </Transcript>}

            {(error || notice) && (
              <div role={error ? 'alert' : 'status'} className="mx-3 my-2 flex max-h-[20dvh] flex-wrap items-center gap-2 overflow-auto material-base px-3 py-2 text-copy-14 text-secondary">
                <span className="flex-1">{chatgptError?.text ?? error ?? notice}</span>
                {chatgptError ? <ChatGptTurnErrorAction kind={chatgptError.kind} plan={chatgpt} /> : null}
                {retry && retryMatches && !historyOpen && !streaming && (!chatgptError || chatgptError.kind === 'unavailable' || chatgptError.kind === 'failed') && (
                  <Button variant="outline" size="sm" disabled={busy || awaitingConversation} onClick={() => { void send(retry.prompt, retry) }}>Retry</Button>
                )}
              </div>
            )}

          {preview && (
            <p className="border-t border-subtle px-4 py-2 text-copy-13 text-secondary">
              Sample answers on demo data.{' '}
              <a
                href={PREVIEW_SITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-positive-400 underline decoration-positive-700 hover:decoration-positive-400"
              >
                Aero answers from your own Canonry data.
                <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </p>
          )}

          {reviewSweep && !historyOpen && (
            <div className="mx-4 my-2 max-h-[25dvh] space-y-2 overflow-y-auto border-t border-default pt-3 text-copy-14 text-secondary">
              <p className="text-label-14-strong text-primary">Entire project · {projectLabel}</p>
              <p>Choose Run AI Visibility check to review the engines and scope. Provider charges apply.</p>
              <div className="flex flex-wrap gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link to="/projects/$projectName" params={{ projectName }} search={carryVisibilitySearch} onClick={closePanel}>Open AI Visibility</Link>
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setReviewSweep(false)}>Cancel</Button>
              </div>
            </div>
          )}
          <div className="shrink-0 border-t border-default bg-bg px-4 py-3">
            {!historyOpen && !preview && context && (
              <div className="mb-2">
                <ComposerScope projectName={projectName} projectLabel={projectLabel} context={context} />
              </div>
            )}
            <div className="relative">
              {!disabled && paletteMatches.length > 0 && (
                <SlashPalette
                  title={preview ? 'Starting points' : 'Commands'}
                  matches={paletteMatches}
                  selectedIndex={paletteIndex}
                  onHover={setPaletteIndex}
                  onPick={(cmd) => { textareaRef.current?.focus(); submit(cmd) }}
                />
              )}
              <form
                className="flex items-end gap-2 rounded-lg border border-strong bg-surface p-2 focus-within:ring-2 focus-within:ring-mono-400"
                onSubmit={(e) => {
                  e.preventDefault()
                  submit(paletteMatches[paletteIndex])
                }}
              >
                <textarea
                  ref={textareaRef}
                  value={draft}
                  onChange={(e) => { setReviewSweep(false); setDraft(e.target.value) }}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return
                    if (!disabled && paletteMatches.length > 0) {
                      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault()
                        const delta = e.key === 'ArrowDown' ? 1 : -1
                        setPaletteIndex((i) => (i + delta + paletteMatches.length) % paletteMatches.length)
                        return
                      }
                      if (e.key === 'Tab') {
                        e.preventDefault()
                        setDraft(`${paletteMatches[paletteIndex].command} `)
                        return
                      }
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      submit(paletteMatches[paletteIndex])
                    }
                  }}
                  disabled={historyOpen || changingConversation}
                  placeholder={historyOpen ? 'Open a conversation to continue…' : preview ? 'Type / for a starting point' : 'Ask Aero, or / for commands…'}
                  aria-label="Message Aero"
                  rows={expanded ? 3 : 1}
                  className="min-w-0 flex-1 resize-none overflow-y-auto bg-transparent px-1 py-1.5 text-copy-14 text-primary placeholder:text-secondary focus:outline-none disabled:opacity-60"
                />
                {streaming ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => abortRef.current?.abort()} aria-label="Stop Aero">
                    <Square className="h-3.5 w-3.5" aria-hidden="true" /> Stop
                  </Button>
                ) : (
                  <Button type="submit" size="sm" disabled={!draft.trim() || disabled} aria-label="Send">
                    <ArrowUp className="size-4" aria-hidden="true" />
                  </Button>
                )}
              </form>
            </div>
            {!preview && (
              <div className="mt-2 flex min-h-6 items-center justify-between gap-2">
                <span className="shrink-0 text-label-13 text-secondary">{serverBusy ? 'Aero is working…' : 'Read-only'}</span>
                {!managedSweeps && !viewerMode && (
                  <ProviderPicker
                    providers={providersQuery.data?.providers ?? []}
                    active={activeProvider}
                    override={providerOverride}
                    onPick={pickProvider}
                    modelId={preferredModel}
                    fallbackModel={conversationModel}
                    onModelChange={value => { if (activeProvider) pickModel(activeProvider.id, value) }}
                    disabled={busy}
                  />
                )}
              </div>
            )}
          </div>
          {chatgpt ? <ChatGptPlanLine plan={chatgpt} disabled={busy} /> : null}
        </>
      )}
    </div>
  )

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        size="sm"
        variant="secondary"
        data-aero-trigger
        className="max-sm:gap-1 max-sm:px-2"
        aria-label={title}
        title={title}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          if (open) closePanel()
          else { rememberReportPosition(); setOpen(true); trackUiAction('aero.open') }
        }}
      >
        <Sparkles className="size-4" aria-hidden="true" />
        <span>Ask Aero</span>
      </Button>
      {open && dock && !expanded ? createPortal(
        // `data-narrow` turns the `wide:` styles of the report off: its window is wide, its column is not.
        <aside id={panelId} aria-label={title} className="aero-dock sheet beside" data-narrow={dock.narrow || undefined} style={{ width: dock.width }} onKeyDown={event => {
          if (event.key === 'Escape' && !event.defaultPrevented) dismiss()
        }}>
          {panel}
        </aside>, dock.shell,
      ) : null}
      {open && !dock && !expanded ? createPortal(
        // In the page's body: the top bar blurs what is behind it, so a fixed panel inside it hangs from
        // the bar and not from the window. Under the demo's banner the message box fell off the screen.
        <aside
          id={panelId}
          aria-label={title}
          className="sheet beside fixed inset-y-0 right-0 z-50 h-dvh max-sm:!w-full"
          onKeyDown={event => {
            if (event.key === 'Escape' && !event.defaultPrevented) dismiss()
          }}
        >
          {panel}
        </aside>, document.body,
      ) : null}
      {modal && (
        <Dialog.Root open onOpenChange={value => { if (!value) closePanel() }}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-bg" />
            <Dialog.Content
              id={panelId}
              ref={dialog}
              className="fixed inset-x-0 top-0 z-50 h-dvh overflow-hidden bg-bg"
              aria-describedby={undefined}
              onOpenAutoFocus={event => { event.preventDefault(); closeButton.current?.focus() }}
              onCloseAutoFocus={event => event.preventDefault()}
              onEscapeKeyDown={event => { event.preventDefault(); dismiss() }}
            >
              <Dialog.Title className="sr-only">{title}</Dialog.Title>
              {panel}
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </>
  )
}

/** Why a typed Aero model ID cannot be used, or null when it can. */
function modelIdProblem(provider: AgentProviderId, id: string): string | null {
  if (/\s/.test(id)) return 'Model IDs have no spaces.'
  if (provider === AgentProviderIds.openrouter && !OPENROUTER_MODEL_PATTERN.test(id)) return 'Use publisher/model, for example openai/gpt-6-luna.'
  return null
}

type MenuPosition = { top?: number; bottom?: number; right: number; maxHeight: number }

/**
 * Composer menu for Aero's provider and model. It lists the providers that have
 * a key, then the active provider's short model list, a typed "Other model"
 * and a link to set up another provider. The choices live in AeroBar state +
 * localStorage per project, so they survive refreshes; the default model is
 * stored as no choice, so a conversation follows future defaults.
 *
 * Keep the menu in the active dialog so the focus trap includes its items.
 */
function ProviderPicker({
  providers,
  active,
  override,
  onPick,
  modelId,
  fallbackModel,
  onModelChange,
  disabled,
}: {
  providers: AgentProviderOption[]
  active: AgentProviderOption | null
  override: AgentProviderId | null
  onPick: (id: AgentProviderId | null) => void
  modelId: string
  /** The model shown when none is picked: the conversation's, else the provider default. */
  fallbackModel?: string
  onModelChange: (modelId: string) => void
  disabled?: boolean
}) {
  const [otherOpen, setOtherOpen] = useState(false)
  const [otherDraft, setOtherDraft] = useState('')
  const [otherError, setOtherError] = useState<string | null>(null)
  const otherInputRef = useRef<HTMLInputElement | null>(null)
  const menuId = useId()
  const providerHeadingId = useId()
  const modelHeadingId = useId()
  const { open, setOpen, position, triggerRef, menuRef, close, moveFocus } = useAnchoredMenu<MenuPosition>({
    // Open toward the larger space, scrolling inside it.
    place: (rect) => {
      const margin = 8
      const below = window.innerHeight - rect.bottom - margin
      const above = rect.top - margin
      const right = Math.max(margin, window.innerWidth - rect.right)
      return below >= above
        ? { top: rect.bottom + 4, right, maxHeight: below - 4 }
        : { bottom: window.innerHeight - rect.top + 4, right, maxHeight: above - 4 }
    },
    // Arrow keys start at the chosen model, not the provider list above it.
    initialFocus: (items) => items.find(item => item.getAttribute('aria-checked') === 'true' && item.closest('[data-menu-group="model"]')),
    onClose: () => {
      setOtherOpen(false)
      setOtherError(null)
    },
  })

  useEffect(() => {
    if (otherOpen) otherInputRef.current?.focus()
  }, [otherOpen])

  if (providers.length === 0) return null

  const configured = providers.filter(provider => provider.configured)
  const canConnectMore = configured.length < providers.length
  const choices = active?.configured ? active.models ?? [] : []
  const selectedModel = modelId.trim() || fallbackModel || active?.defaultModel || ''
  const selectedName = choices.find(model => model.id === selectedModel)?.displayName ?? selectedModel
  const customSelected = Boolean(active?.configured && selectedModel && !choices.some(model => model.id === selectedModel))
  const providerName = active ? active.label.replace(/\s+\(.+\)$/, '') : 'No provider'

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (event.key === 'Tab') {
      // Inside the Other model form Tab moves between its field and button;
      // anywhere else it leaves the menu, as a menu should.
      const inForm = target.closest('[data-other-model-form]')
      const isInput = target.tagName === 'INPUT'
      if (inForm && ((isInput && !event.shiftKey) || (!isInput && event.shiftKey))) return
      event.preventDefault()
      close(true)
      return
    }
    moveFocus(event)
  }

  const submitOther = () => {
    if (!active) return
    const id = otherDraft.trim()
    if (!id) {
      setOtherError('Enter a model ID.')
      return
    }
    const problem = modelIdProblem(active.id, id)
    if (problem) {
      setOtherError(problem)
      return
    }
    onModelChange(id)
    close(true)
  }

  const itemClass = 'flex min-h-10 w-full items-center gap-2 px-3 py-2 text-left text-label-14 text-heading transition outline-none hover:bg-bg-elevated focus-visible:bg-bg-elevated focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mono-400 disabled:opacity-60'
  const check = (on: boolean) => (
    <span className="flex h-4 w-4 shrink-0 items-center justify-center">
      {on ? <Check className="h-3.5 w-3.5 text-positive-400" aria-hidden="true" /> : null}
    </span>
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          setOpen(true)
        }}
        disabled={disabled}
        className="flex min-h-8 min-w-0 items-center gap-1 rounded-md px-2 py-1 text-button-14 text-secondary transition hover:bg-surface-inset hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 disabled:opacity-50"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={active ? `${active.label} · ${selectedModel}` : 'Pick a provider'}
      >
        <span className="sr-only">Aero model: </span>
        <span className="min-w-0 truncate text-button-14 text-strong">
          {active ? <><span className="hidden sm:inline">{providerName} · </span>{selectedName}</> : providerName}
        </span>
        <ChevronDown className="h-3 w-3 shrink-0" aria-hidden="true" />
      </button>
      {open && position && createPortal(
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Aero model"
          onKeyDown={onMenuKeyDown}
          style={{ position: 'fixed', top: position.top, bottom: position.bottom, right: position.right, maxHeight: position.maxHeight }}
          className="z-50 w-72 max-w-[calc(100vw-1rem)] overflow-y-auto material-menu py-1"
        >
          <div role="group" aria-labelledby={providerHeadingId}>
            <div id={providerHeadingId} className="px-3 pb-1 pt-2 text-label-14-strong text-secondary">Provider</div>
            {configured.map((provider) => {
              const isActive = active?.id === provider.id
              return (
                <button
                  key={provider.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isActive}
                  tabIndex={-1}
                  onClick={() => {
                    if (!isActive) onPick(provider.id)
                    close(true)
                  }}
                  className={itemClass}
                >
                  {check(isActive)}
                  <span className="min-w-0 flex-1 truncate">{provider.label.replace(/\s+\(.+\)$/, '')}</span>
                </button>
              )
            })}
            {override && (
              <button type="button" role="menuitem" tabIndex={-1} onClick={() => { onPick(null); close(true) }} className={`${itemClass} text-secondary`}>
                {check(false)}
                <span className="min-w-0 flex-1 truncate">Use default provider</span>
              </button>
            )}
            {canConnectMore && (
              <Link to="/settings" role="menuitem" tabIndex={-1} onClick={() => close(false)} className={`${itemClass} text-secondary`}>
                {check(false)}
                <span className="min-w-0 flex-1 truncate">Connect another provider</span>
              </Link>
            )}
          </div>
          {active?.configured && (
            <div role="group" aria-labelledby={modelHeadingId} data-menu-group="model" className="mt-1 border-t border-default">
              <div id={modelHeadingId} className="px-3 pb-1 pt-2 text-label-14-strong text-secondary">Model</div>
              {choices.map((model) => {
                const isSelected = model.id === selectedModel
                const isDefault = model.id === active.defaultModel
                return (
                  <button
                    key={model.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isSelected}
                    tabIndex={-1}
                    onClick={() => {
                      onModelChange(model.id)
                      close(true)
                    }}
                    className={itemClass}
                    title={model.id}
                  >
                    {check(isSelected)}
                    <span className="min-w-0 flex-1 truncate">{model.displayName}</span>
                    {isDefault && <span className="shrink-0 text-label-14 text-secondary">Default</span>}
                  </button>
                )
              })}
              {customSelected && (
                <button type="button" role="menuitemradio" aria-checked tabIndex={-1} onClick={() => close(true)} className={itemClass} title={selectedModel}>
                  {check(true)}
                  <span className="min-w-0 flex-1 truncate text-label-13-mono">{selectedModel}</span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                aria-expanded={otherOpen}
                tabIndex={-1}
                onClick={() => {
                  setOtherDraft(customSelected ? selectedModel : '')
                  setOtherError(null)
                  setOtherOpen(value => !value)
                }}
                className={`${itemClass} text-secondary`}
              >
                {check(false)}
                <span className="min-w-0 flex-1 truncate">Other model…</span>
              </button>
              {otherOpen && (
                <form
                  data-other-model-form
                  className="px-3 pb-2 pt-1"
                  onSubmit={(event) => {
                    event.preventDefault()
                    submitOther()
                  }}
                >
                  <div className="flex gap-2">
                    <input
                      ref={otherInputRef}
                      className="setup-input min-w-0 flex-1"
                      aria-label="Other model ID"
                      aria-invalid={otherError ? true : undefined}
                      aria-describedby={otherError ? `${menuId}-other-error` : undefined}
                      value={otherDraft}
                      placeholder={active.id === AgentProviderIds.openrouter ? 'publisher/model' : 'Model ID'}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => {
                        setOtherDraft(event.target.value)
                        setOtherError(null)
                      }}
                    />
                    <Button type="submit" variant="secondary" size="sm" className="h-auto self-stretch md:h-auto">Use</Button>
                  </div>
                  {otherError && <p id={`${menuId}-other-error`} role="alert" className="mt-1.5 text-copy-14 text-negative-400">{otherError}</p>}
                </form>
              )}
              <p className="px-3 pb-2 pt-1 text-copy-14 text-secondary">Applies to Aero only.</p>
            </div>
          )}
        </div>,
        triggerRef.current?.closest('[role="dialog"]') ?? document.body,
      )}
    </>
  )
}

/** Tallest the composer grows before it scrolls: about 6 lines compact, 12 expanded. */
const COMPOSER_MAX_HEIGHT_PX = 144
const COMPOSER_MAX_HEIGHT_EXPANDED_PX = 288

/** The list's tallest size, in px, when the panel has room (Tailwind `max-h-72`). */
const PALETTE_MAX_LIST_PX = 288
/** Gap between the palette and the panel's top edge, in px. */
const PALETTE_TOP_GAP_PX = 8

/**
 * Command palette that hangs above the composer when the user types `/`.
 * Keyboard-driven: arrow keys move, Enter picks (handled in the textarea
 * keydown handler so submit semantics stay co-located). Hovering with the
 * mouse previews a different selection but doesn't commit — Enter or click
 * are the only commit paths.
 */
function SlashPalette({
  title,
  matches,
  selectedIndex,
  onHover,
  onPick,
}: {
  title: string
  matches: SlashCommand[]
  selectedIndex: number
  onHover: (index: number) => void
  onPick: (cmd: SlashCommand) => void
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const headerRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)
  const [listMaxHeight, setListMaxHeight] = useState(PALETTE_MAX_LIST_PX)

  // The palette hangs above the composer inside the panel, and the compact
  // panel clips its contents. Fit the list to the room between the composer
  // and the panel's top edge so no command is cut off; the list scrolls.
  useLayoutEffect(() => {
    const container = containerRef.current
    const panel = container?.closest('[data-aero-panel]')
    const anchor = container?.parentElement
    if (!container || !panel || !anchor) return
    const room = anchor.getBoundingClientRect().top - panel.getBoundingClientRect().top
      - PALETTE_TOP_GAP_PX * 2 - (headerRef.current?.getBoundingClientRect().height ?? 0)
    // No layout (a test DOM, or a panel not yet painted) reports zero room;
    // keep the default rather than collapse the list.
    setListMaxHeight(room > 0 ? Math.min(PALETTE_MAX_LIST_PX, Math.floor(room)) : PALETTE_MAX_LIST_PX)
  }, [matches.length])

  // Keep the highlighted command visible while arrowing through a scrolled list.
  useEffect(() => {
    const active = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')
    active?.scrollIntoView?.({ block: 'nearest' })
  }, [selectedIndex])

  return (
    <div ref={containerRef} className="absolute inset-x-3 bottom-full mb-2 overflow-hidden material-menu">
      <div ref={headerRef} className="border-b border-default px-3 py-1.5 text-label-12 normal-case text-muted">
        {title}
      </div>
      <ul ref={listRef} role="listbox" className="overflow-y-auto py-1" style={{ maxHeight: listMaxHeight }}>
        {matches.map((cmd, i) => {
          const active = i === selectedIndex
          return (
            <li key={cmd.command}>
              <button
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => onHover(i)}
                onClick={() => onPick(cmd)}
                className={`flex w-full items-center gap-3 px-3 py-2 text-left text-button-14 transition ${
                  active ? 'bg-bg-elevated text-heading' : 'text-neutral hover:bg-bg-elevated/60'
                }`}
              >
                <span className="text-button-14">{cmd.label}</span>
                <span className="ml-auto text-label-12-mono text-secondary">{cmd.command}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The four analysis starters, shown as buttons. */
function StarterButtons({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {STARTER_PROMPTS.map((s) => (
        <Button
          key={s.label}
          type="button"
          onClick={() => onPick(s.prompt)}
          size="sm"
          variant="secondary"
        >
          {s.label}
        </Button>
      ))}
    </div>
  )
}

function envVarHint(id: AgentProviderId): string {
  switch (id) {
    case AgentProviderIds.claude:
      return 'ANTHROPIC_API_KEY'
    case AgentProviderIds.openai:
      return 'OPENAI_API_KEY'
    case AgentProviderIds.gemini:
      return 'GEMINI_API_KEY'
    case AgentProviderIds.zai:
      return 'ZAI_API_KEY'
    case AgentProviderIds.openrouter:
      return 'OPENROUTER_API_KEY'
  }
}

function messageKey(message: AeroMessage, fallbackIndex: number): string {
  const ts = message.timestamp ?? 0
  return `${message.role}:${ts}:${fallbackIndex}`
}

/**
 * Walk the transcript once, pairing each assistant message's tool calls with
 * the toolResult messages that follow it. Tool calls collect into one working
 * group per run: the calls of consecutive assistant messages with no assistant
 * text between them. Assistant text renders above its own calls and closes the
 * group, so later calls start a new one. User messages, system wake-ups
 * included, close it too. System wake-ups are hidden: they're an internal
 * follow-up plumbing detail.
 *
 * `projectName` + `providerOverride` let user bubbles render a
 * "copy as CLI" affordance reproducing the turn via `canonry agent ask` —
 * including the current tool-scope so a pasted command cannot quietly
 * escalate from read-only to write-capable.
 *
 * `answerStreaming` is true while the answer's text is arriving: the run
 * before it is then over, not between steps.
 */
function renderTranscript(
  messages: AeroMessage[],
  projectName: string,
  providerOverride: AgentProviderId | null,
  liveTrail: ToolTrail[],
  streaming: boolean,
  answerStreaming: boolean,
  cliCopy = true,
  modelOverride?: string,
): ReactNode[] {
  const nodes: ReactNode[] = []
  let group: ToolTrail[] = []
  const lastMessage = messages.at(-1)
  const answerComplete = lastMessage?.role === 'assistant' && lastMessage.stopReason === 'stop'
  const awaitingResponse = streaming && !answerStreaming && !answerComplete
  // Only the turn after the last user message can still be running. A call
  // from an earlier turn that never got a result was cut off, so it reads as
  // interrupted even while a later turn streams.
  let currentTurnStart = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      currentTurnStart = i + 1
      break
    }
  }
  // Only the run still open when the transcript ends can be waiting on its
  // next step; every other run was closed by text or a new turn.
  const closeGroup = (trailing = false) => {
    if (group.length === 0) return
    nodes.push(
      <ToolRunGroup
        key={`tools:${group[0].id}`}
        trails={group}
        betweenSteps={trailing && awaitingResponse}
      />,
    )
    group = []
  }
  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]
    const key = messageKey(msg, i)

    if (msg.role === 'user') {
      closeGroup()
      const text = typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content)
      if (text.startsWith('[system]')) continue
      nodes.push(
        <UserMessageRow
          key={key}
          text={text}
          projectName={projectName}
          providerOverride={providerOverride}
          modelOverride={modelOverride}
          context={msg.aeroContext}
          cliCopy={cliCopy}
        />,
      )
      continue
    }

    if (msg.role === 'assistant') {
      // Pair toolCall blocks in this message with the toolResult messages
      // that immediately follow. Advance `i` past any results we consume so
      // the outer loop doesn't revisit them.
      const results = new Map<string, AeroToolResultMessage>()
      let cursor = i + 1
      while (cursor < messages.length && messages[cursor].role === 'toolResult') {
        const r = messages[cursor] as AeroToolResultMessage
        results.set(r.toolCallId, r)
        cursor++
      }
      const turnStreaming = streaming && i >= currentTurnStart
      const trails = extractTrails(msg, results).map(trail => {
        const live = liveTrail.find(item => item.id === trail.id)
        // A live start event can carry no label (the tool's toolkit was not
        // loaded yet) while its saved result has one: keep the defined label,
        // so the live run groups and names its steps as the saved one will.
        const merged = { ...trail, ...live, label: trail.label ?? live?.label }
        return { ...merged, interrupted: merged.endedAt === undefined && (!turnStreaming || merged.interrupted) }
      })
      const text = extractAssistantText(msg)
      if (text.trim()) {
        closeGroup()
        nodes.push(
          <div key={key} className="mt-3">
            <div className="mb-0.5 text-label-12 normal-case text-positive-400">Aero</div>
            <AeroMarkdown content={text} />
          </div>,
        )
      }
      group.push(...trails)
      i = cursor - 1
      continue
    }

    // Standalone toolResult messages (no preceding assistant in this window)
    // are dropped silently — pi's envelope always pairs them.
  }
  if (group.length === 0 && awaitingResponse) nodes.push(<ThinkingIndicator key="thinking" />)
  closeGroup(true)
  return nodes
}

/**
 * User-side message bubble with a hover-revealed "Copy as CLI" action. The
 * emitted command is a one-shot `canonry agent ask` equivalent of the turn —
 * useful for snapshotting a prompt to paste into a terminal or share. The
 * pinned provider is included so the CLI reproduces the same routing the
 * dashboard is using; if nothing is pinned we leave it to auto-detect.
 */
function UserMessageRow({
  text,
  projectName,
  providerOverride,
  modelOverride,
  context,
  cliCopy = true,
}: {
  text: string
  projectName: string
  providerOverride: AgentProviderId | null
  modelOverride?: string
  context?: AgentViewContext
  /** False for a viewer: the command needs an operator's key to run. */
  cliCopy?: boolean
}) {
  const [copied, setCopied] = useState(false)

  const cliCommand = useMemo(
    () => buildAgentAskCommand(projectName, text, providerOverride, context, modelOverride),
    [projectName, text, providerOverride, context, modelOverride],
  )

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(cliCommand)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // Clipboard write blocked (usually because the tab isn't focused, or a
      // browser permissions policy). Swallow — UI stays responsive and the
      // user can always retry.
    }
  }

  return (
    <div className="group relative mt-3 rounded-md bg-bg-elevated/60 px-3 py-2 text-strong">
      <div className="flex items-center justify-between gap-2">
        <div className="text-label-12 normal-case text-muted">You</div>
        {cliCopy && <button
          type="button"
          onClick={asyncHandler(handleCopy)}
          className="inline-flex items-center gap-1 rounded border border-mono-800/70 bg-bg/60 px-1.5 py-0.5 text-button-14 text-secondary opacity-0 transition hover:border-strong hover:text-heading group-hover:opacity-100 focus:opacity-100 pointer-coarse:opacity-100"
          aria-label="Copy as CLI command"
          title={cliCommand}
        >
          {copied ? (
            <>
              <Check className="h-2.5 w-2.5 text-positive-400" aria-hidden="true" />
              Copied
            </>
          ) : (
            <>
              <Copy className="h-2.5 w-2.5" aria-hidden="true" />
              Copy as CLI
            </>
          )}
        </button>}
      </div>
      {context && <div className="mb-1.5"><AeroScope context={context} /></div>}
      <div className="whitespace-pre-wrap">{text}</div>
    </div>
  )
}

/**
 * Build the shell-safe `canonry agent ask` command that reproduces a turn.
 * Single-quoted for predictable shell behavior — any embedded single quotes
 * are escaped via the standard `'\''` POSIX trick.
 *
 * Include the dashboard's read-only scope explicitly on every paste.
 */
function buildAgentAskCommand(
  projectName: string,
  prompt: string,
  providerOverride: AgentProviderId | null,
  context?: AgentViewContext,
  modelOverride?: string,
): string {
  const parts = ['canonry', 'agent', 'ask', shellQuote(projectName), shellQuote(prompt)]
  if (providerOverride) parts.push('--provider', providerOverride)
  if (modelOverride) parts.push('--model', shellQuote(modelOverride))
  parts.push('--scope', 'read-only')
  if (context) parts.push('--context', shellQuote(JSON.stringify(context)))
  return parts.join(' ')
}

function extractTrails(
  assistant: AeroAssistantMessage,
  results: Map<string, AeroToolResultMessage>,
): ToolTrail[] {
  const trails: ToolTrail[] = []
  for (const block of assistant.content) {
    if (block.type !== 'toolCall') continue
    const toolCall = block as { type: 'toolCall'; id: string; name: string; arguments: Record<string, unknown> }
    const result = results.get(toolCall.id)
    trails.push({
      id: toolCall.id,
      name: toolCall.name,
      args: toolCall.arguments,
      label: result?.aeroToolLabel,
      durationMs: result?.aeroDurationMs,
      endedAt: result?.timestamp,
      isError: result?.isError,
      result: result?.content,
    })
  }
  return trails
}

/**
 * Toolkit discovery and loading. They prepare the real steps, so a run's
 * header neither counts them nor names them as its current step.
 */
const SETUP_TOOL_NAMES = new Set(['aero_list_toolkits', 'aero_load_toolkit'])

/** A tool label's leading verb, as the running header says it. */
const PROGRESSIVE_VERBS = new Map([
  ['Read', 'Reading'],
  ['List', 'Listing'],
  ['Get', 'Getting'],
  ['Load', 'Loading'],
  ['Find', 'Finding'],
  ['Check', 'Checking'],
  ['Compare', 'Comparing'],
  ['Inspect', 'Inspecting'],
  ['Preview', 'Previewing'],
  ['Search', 'Searching'],
  ['Show', 'Showing'],
  ['Run', 'Running'],
])

function trailIsRunning(trail: ToolTrail): boolean {
  return trail.endedAt === undefined && !trail.interrupted
}

function trailLabel(trail: ToolTrail): string {
  return trail.label ?? trail.name.replace(/^(?:canonry|aero)_/, '').replace(/_/g, ' ')
}

function trailDurationMs(trail: ToolTrail): number | null {
  const durationMs = trail.durationMs ?? (trail.endedAt != null && trail.startedAt != null ? trail.endedAt - trail.startedAt : null)
  return durationMs == null || durationMs < 0 ? null : durationMs
}

/** Summed known durations, or null when no call reported one. */
function totalDurationMs(trails: ToolTrail[]): number | null {
  let total: number | null = null
  for (const trail of trails) {
    const durationMs = trailDurationMs(trail)
    if (durationMs != null) total = (total ?? 0) + durationMs
  }
  return total
}

function formatDurationMs(durationMs: number): string {
  return durationMs < 1000 ? `${durationMs}ms` : `${(durationMs / 1000).toFixed(1)}s`
}

/** Whole seconds, for a clock that ticks once a second. */
function formatElapsedMs(elapsedMs: number): string {
  const seconds = Math.floor(Math.max(0, elapsedMs) / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`
}

function progressiveVerb(word = ''): string | undefined {
  return PROGRESSIVE_VERBS.get(word.charAt(0).toUpperCase() + word.slice(1))
}

/**
 * "Read sentiment evidence" becomes "Reading sentiment evidence…". A second
 * verb after "or" or "and" needs its own -ing form too, so a pair the map
 * cannot finish reads "Working…", as does an unknown leading verb.
 */
function progressiveLabel(label: string): string {
  const [first, ...rest] = label.trim().split(/\s+/)
  const verb = progressiveVerb(first)
  if (!verb) return 'Working…'
  if (rest[0] === 'or' || rest[0] === 'and') {
    const second = progressiveVerb(rest[1])
    if (!second) return 'Working…'
    return `${[verb, rest[0], second.toLowerCase(), ...rest.slice(2)].join(' ')}…`
  }
  return `${[verb, ...rest].join(' ')}…`
}

/** The current time, refreshed every second while `active`. */
function useTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const tick = () => setNow(Date.now())
    // Catch up at once: the clock stood still while inactive.
    const first = window.setTimeout(tick, 0)
    const timer = window.setInterval(tick, 1000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(timer)
    }
  }, [active])
  return now
}

/**
 * One run of tool calls, collapsed to a single header row while it runs and
 * after. Running, the header names the current step; done, it counts the real
 * steps and sums their time. Failures and interruptions stay visible as pills.
 * Expanded, calls with the same label merge into one row, and toolkit setup
 * folds into one muted row. Keyed by the run's first call id, so the open or
 * closed state survives the re-renders of a streaming turn.
 */
function ToolRunGroup({ trails, betweenSteps }: { trails: ToolTrail[]; betweenSteps: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  const steps = trails.filter((trail) => !SETUP_TOOL_NAMES.has(trail.name))
  const setup = trails.filter((trail) => SETUP_TOOL_NAMES.has(trail.name))
  const runningSteps = steps.filter(trailIsRunning)
  const current: ToolTrail | undefined = runningSteps.length > 0 ? runningSteps[runningSteps.length - 1] : undefined
  const setupRunning = setup.some(trailIsRunning)
  const running = current !== undefined || setupRunning || betweenSteps
  // The header's count, failures and time describe the same calls: the real
  // steps, or the setup alone when a run had nothing else. A failed setup
  // call shows in the setup row, not as a failed step.
  const counted = steps.length > 0 ? steps : setup
  const failedCount = counted.filter((trail) => !trailIsRunning(trail) && trail.isError === true).length
  const interrupted = trails.some((trail) => trail.interrupted)
  const startTimes = trails.flatMap((trail) => (trail.startedAt === undefined ? [] : [trail.startedAt]))
  const startedAt = startTimes.length > 0 ? Math.min(...startTimes) : undefined
  const now = useTicker(running)
  const totalMs = totalDurationMs(counted)

  const title = running
    ? current
      ? progressiveLabel(trailLabel(current))
      : setupRunning
        ? 'Loading tools…'
        : steps.length > 0 ? 'Reviewing results…' : 'Preparing next step…'
    : steps.length > 0
      ? countLabel(steps.length, 'step', 'steps')
      : countLabel(setup.length, 'setup step', 'setup steps')

  // Same-label calls share a row, in the order each label first ran.
  const byLabel = new Map<string, ToolTrail[]>()
  for (const step of steps) {
    const label = trailLabel(step)
    const rows = byLabel.get(label)
    if (rows) rows.push(step)
    else byLabel.set(label, [step])
  }

  return (
    <div className="mt-3 material-base">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left"
        aria-expanded={expanded}
        aria-controls={panelId}
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {running ? (
            <Loader2 className="h-3 w-3 animate-spin text-positive-400 motion-reduce:animate-none" aria-hidden="true" />
          ) : failedCount > 0 ? (
            <AlertTriangle className="h-3 w-3 text-negative-400" aria-hidden="true" />
          ) : interrupted ? (
            <Square className="h-3 w-3 text-muted" aria-hidden="true" />
          ) : (
            <Check className="h-3 w-3 text-muted" aria-hidden="true" />
          )}
        </span>
        <span role={running ? 'status' : undefined} className="min-w-0 truncate text-label-14-strong text-heading">{title}</span>
        {failedCount > 0 && (
          <span className="shrink-0 rounded-md border border-negative-800/50 bg-negative-950/20 px-1.5 py-0.5 text-label-12 text-negative-400">
            {failedCount} failed
          </span>
        )}
        {interrupted && (
          <span className="shrink-0 rounded-md border border-mono-800/70 px-1.5 py-0.5 text-label-12 text-muted">interrupted</span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2 text-label-12 text-muted">
          {running ? (
            <>
              {current && <span>step {steps.indexOf(current) + 1}</span>}
              {/* Ticks every second: kept out of the button's name so a screen reader does not reread it. */}
              {startedAt !== undefined && <span className="tabular-nums" aria-hidden="true">{formatElapsedMs(now - startedAt)}</span>}
            </>
          ) : (
            totalMs != null && <span className="tabular-nums">{formatDurationMs(totalMs)}</span>
          )}
          <ChevronRight className={`h-3 w-3 transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
        </span>
      </button>
      {expanded && (
        <div id={panelId} className="space-y-1.5 border-t border-default px-2.5 py-2">
          {[...byLabel].map(([label, calls]) => (
            <TrailFold key={`label:${label}`} trails={calls} title={label} />
          ))}
          {setup.length > 0 && (
            <TrailFold key="setup" trails={setup} title={`+ ${countLabel(setup.length, 'setup step', 'setup steps')}`} muted />
          )}
        </div>
      )}
    </div>
  )
}

/**
 * A row standing for several calls: same-label steps ("×4" with their summed
 * time) or the muted toolkit setup. Expanding lists each call's own card.
 *
 * A label that ran once shows its call's card with no fold header. The card
 * sits where it will sit inside the fold, so when a second call joins it the
 * card stays mounted, open and focused. Focusing or clicking that card opens
 * the fold it turns into, so the user keeps the detail they were reading.
 */
function TrailFold({ trails, title, muted = false }: { trails: ToolTrail[]; title: string; muted?: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const panelId = useId()
  const single = !muted && trails.length === 1
  const running = trails.some(trailIsRunning)
  const failedCount = trails.filter((trail) => !trailIsRunning(trail) && trail.isError === true).length
  const interrupted = trails.some((trail) => trail.interrupted)
  const totalMs = totalDurationMs(trails)
  const keepOpen = single ? () => setExpanded(true) : undefined

  return (
    <div
      className={single ? undefined : muted ? 'rounded-md' : 'material-base'}
      onFocus={keepOpen}
      onClick={keepOpen}
    >
      {!single && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left"
          aria-expanded={expanded}
          aria-controls={panelId}
        >
          {!muted && (
            <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
              {running ? (
                <Loader2 className="h-3 w-3 animate-spin text-positive-400 motion-reduce:animate-none" aria-hidden="true" />
              ) : failedCount > 0 ? (
                <AlertTriangle className="h-3 w-3 text-negative-400" aria-hidden="true" />
              ) : (
                <Wrench className="h-3 w-3 text-muted" aria-hidden="true" />
              )}
            </span>
          )}
          <span className={muted ? 'text-label-12 text-muted' : 'text-label-14-strong text-heading'}>{title}</span>
          {!muted && <span className="text-label-12 text-muted">×{trails.length}</span>}
          <span className="ml-auto flex items-center gap-2 text-label-12 text-muted">
            {running ? (
              <span className="text-positive-400">running…</span>
            ) : (
              <>
                {failedCount > 0 ? (
                  <span className="text-negative-400">{failedCount} failed</span>
                ) : (
                  <span>{interrupted ? 'interrupted' : 'done'}</span>
                )}
                {totalMs != null && <span className="tabular-nums">{formatDurationMs(totalMs)}</span>}
              </>
            )}
            <ChevronRight className={`h-3 w-3 transition-transform ${expanded ? 'rotate-90' : ''}`} aria-hidden="true" />
          </span>
        </button>
      )}
      {(single || expanded) && (
        <div id={panelId} className={single ? undefined : 'space-y-1.5 px-2.5 pb-2'}>
          {trails.map((trail) => (
            <ToolTrailRow key={trail.id} trail={trail} />
          ))}
        </div>
      )}
    </div>
  )
}

/**
 * Collapsible card for a single tool invocation. Shows name + duration +
 * status glyph in the header; expanding reveals the args payload and a
 * truncated result preview. Args use zinc; errors pick up a rose accent so
 * failed tool calls don't masquerade as successful.
 */
function ToolTrailRow({ trail }: { trail: ToolTrail }) {
  const [expanded, setExpanded] = useState(false)
  const running = trailIsRunning(trail)
  const failed = !running && trail.isError === true
  const durationMs = trailDurationMs(trail)
  const durationLabel = durationMs == null ? null : formatDurationMs(durationMs)

  const borderClass = failed
    ? 'border-negative-800/50'
    : running
      ? 'border-positive-800/50'
      : 'border-mono-800/70'
  const bgClass = failed ? 'bg-negative-950/20' : running ? 'bg-positive-950/20' : 'bg-surface-hover'

  return (
    <div className={`rounded-md border ${borderClass} ${bgClass}`}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left"
        aria-expanded={expanded}
      >
        <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">
          {running ? (
            <Loader2 className="h-3 w-3 animate-spin text-positive-400" aria-hidden="true" />
          ) : failed ? (
            <AlertTriangle className="h-3 w-3 text-negative-400" aria-hidden="true" />
          ) : (
            <Wrench className="h-3 w-3 text-muted" aria-hidden="true" />
          )}
        </span>
        <span className="text-label-14-strong text-heading">{trailLabel(trail)}</span>
        <span className="ml-auto flex items-center gap-2 text-label-12 text-muted">
          {running ? (
            <span className="text-positive-400">running…</span>
          ) : (
            <>
              <span>{trail.interrupted ? 'interrupted' : failed ? 'failed' : 'done'}</span>
              {durationLabel && <span>{durationLabel}</span>}
            </>
          )}
          <ChevronRight
            className={`h-3 w-3 transition-transform ${expanded ? 'rotate-90' : ''}`}
            aria-hidden="true"
          />
        </span>
      </button>
      {expanded && (
        <div className="border-t border-default px-2.5 py-2 text-label-12 text-secondary">
          <div className="mb-2 text-label-12 text-secondary">{trail.name}</div>
          <div className="mb-1 text-label-12 text-secondary">Inputs</div>
          <pre className="mb-2 overflow-x-auto whitespace-pre-wrap break-all text-copy-13 text-neutral">
            {formatJsonPreview(trail.args)}
          </pre>
          {!running && trail.result !== undefined && (
            <>
              <div className="mb-1 text-label-12 normal-case text-faint">
                {failed ? 'Error' : 'Result'}
              </div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-all text-copy-13 text-neutral">
                {formatJsonPreview(trail.result)}
              </pre>
            </>
          )}
        </div>
      )}
    </div>
  )
}

function formatJsonPreview(value: unknown): string {
  try {
    const json = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    // Cap previews so a single tool call can't blow out the transcript.
    if (json.length > 2000) return `${json.slice(0, 2000)}\n… (${json.length - 2000} more chars)`
    return json
  } catch {
    return String(value)
  }
}

/**
 * Markdown renderer scoped to Aero responses — react-markdown with
 * Tailwind-styled element overrides so headings/tables/lists match the
 * dashboard's zinc palette instead of browser defaults.
 */
function AeroMarkdown({ content }: { content: string }) {
  return (
    <div className="text-heading">
      <ReactMarkdown
        // GFM, or the table overrides below are dead code: CommonMark has no
        // table node, so a piped table renders as one run-on paragraph.
        remarkPlugins={[remarkGfm]}
        components={{
          h1: (props) => <h1 {...props} className="mt-3 mb-2 text-heading-16 text-primary" />,
          h2: (props) => <h2 {...props} className="mt-3 mb-2 text-heading-14 text-primary" />,
          h3: (props) => <h3 {...props} className="mt-3 mb-1.5 text-heading-14 text-heading" />,
          h4: (props) => <h4 {...props} className="mt-2 mb-1 text-heading-14 normal-case text-neutral" />,
          p: (props) => <p {...props} className="mb-2 text-copy-14" />,
          ul: (props) => <ul {...props} className="mb-2 ml-4 list-disc space-y-1" />,
          ol: (props) => <ol {...props} className="mb-2 ml-4 list-decimal space-y-1" />,
          li: (props) => <li {...props} className="marker:text-mono-600" />,
          strong: (props) => <strong {...props} className="text-primary" />,
          em: (props) => <em {...props} className="text-strong" />,
          code: ({ children, ...props }) => (
            <code
              {...props}
              className="rounded bg-mono-800/70 px-1 py-0.5 text-label-12-mono text-positive-200"
            >
              {children}
            </code>
          ),
          pre: (props) => (
            <pre
              {...props}
              className="mb-2 overflow-x-auto material-base p-3 text-copy-13-mono text-strong"
            />
          ),
          a: (props) => (
            <a
              {...props}
              className="text-positive-400 underline decoration-positive-700 hover:decoration-positive-400"
              target="_blank"
              rel="noopener noreferrer"
            />
          ),
          table: (props) => (
            <div className="mb-2 overflow-x-auto">
              <table {...props} className="w-full border-collapse wrap-normal text-label-13" />
            </div>
          ),
          thead: (props) => <thead {...props} className="border-b border-base" />,
          th: (props) => <th {...props} className="px-1.5 py-1 text-left text-label-13-strong text-neutral" />,
          tr: (props) => <tr {...props} className="border-b border-mono-900" />,
          td: (props) => <td {...props} className="px-1.5 py-1 text-strong" />,
          blockquote: (props) => (
            <blockquote
              {...props}
              className="mb-2 border-l-2 border-strong pl-3 italic text-secondary"
            />
          ),
          hr: () => <hr className="my-3 border-base" />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}

/** Before the first step; the tool group owns progress once calls arrive. */
function ThinkingIndicator() {
  return (
    <div role="status" className="mt-3 flex items-center gap-2 py-1.5 text-label-14 text-secondary">
      <Loader2 className="h-3 w-3 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      Thinking…
    </div>
  )
}

/**
 * Host component: reads the router location and renders the AeroBar only
 * when we're on a project-scoped route. Keeps the bar hidden on overview /
 * settings / setup pages where there's no project context to ask about.
 *
 * The `/projects/$projectName` route carries the project's name. Aero's
 * server routes (and the whole agent-first API surface) key off the name,
 * so we use the URL segment directly. A UUID is still accepted in the slot
 * too — a harmless fallback for legacy links that resolves id → name via
 * the cached project list before rendering.
 */
export function AeroBarHost({ fallbackProjectName }: { fallbackProjectName?: string | null } = {}) {
  // Aero is an administrator tool unless the install sets
  // `agent.allowViewers`. The routes enforce that, so this is not the security
  // boundary; it is about not offering an analyst a command bar that could only
  // refuse them. An install with no accounts reports full access, which keeps
  // the single-operator case exactly as it was.
  const { isAdmin, account } = useAccount()
  const location = useLocation()
  const match = /^\/projects\/([^/]+)/.exec(location.pathname)
  const urlSegment = match ? decodeURIComponent(match[1]) : null
  const preview = isAeroPreview()
  const allowed = preview || aeroAllowedFor({ isAdmin, account })

  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    enabled: allowed,
    staleTime: 60_000,
  })

  const canResearch = canUseResearchWorkspace(account?.role, account?.role === 'viewer' ? getViewerResearchConfig() : null)
  const fallback = aeroViewFromLocation(location.pathname, location.search, canResearch)
  const projects = projectsQuery.data ?? []
  const targetSegment = urlSegment ?? fallbackProjectName ?? null
  const resolved = targetSegment
    ? (projects.find((p) => p.id === targetSegment) ?? projects.find((p) => p.name === targetSegment))
    : projects[0]

  const viewContext = useAeroView(resolved?.name ?? targetSegment ?? '', fallback)

  // A signed-in viewer gets the bar only where the install opted in; the
  // server serves them their own lane and refuses them otherwise. The public
  // demo's read-only visitor gets the scripted preview, which calls no agent
  // route at all.
  if (!allowed || !resolved) return null
  return <AeroBar key={resolved.name} projectName={resolved.name} projectLabel={resolved.displayName || resolved.name} context={viewContext} preview={preview} />
}
