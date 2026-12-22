import { useEffect, useId, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { Bell, CalendarClock, Check, Copy, Database, LineChart, MapPin, Radar, Search, Terminal } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import {
  ONBOARDING_FLOW_VERSION,
  SITE_AUDIT_ONBOARDING_PAGE_LIMIT,
  shellQuote,
  type OnboardingNextAction,
  type OnboardingSurface,
} from '@canonry/canonry-contracts'

import { isEmbed, isLoopbackHostname, isManagedDashboard, isPublicDemo, shouldShowDashboardLocalAgentSetup } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { useOnboardingTelemetry } from '../../hooks/use-onboarding-telemetry.js'
import { LOCAL_MCP_COMMAND, LOCAL_PLUGIN_COMMANDS } from '../../lib/agent-setup-request.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { claimOnboardingFinishStart } from '../../lib/onboarding-telemetry.js'
import { trackUiAction } from '../../lib/ui-telemetry.js'
import { Button } from '../ui/button.js'
import { SegmentedRadioGroup, type SegmentedRadioOption } from './SegmentedRadioGroup.js'

/**
 * Where onboarding leaves off.
 *
 * The wizard used to end on a single "Open project dashboard" button, which
 * drops an operator into a ten-tab project with no idea which of them is worth
 * anything yet. Everything here is reachable from the project already; the
 * value is naming the handful that pay off first, once, at the moment the
 * operator is still in a setting-things-up frame of mind.
 *
 * Deliberately a divided list and not a grid of cards: DESIGN.md rules out
 * nesting cards and grids of identical cards, and a list of label/value/action
 * rows is what scans fastest anyway.
 */
export interface NextStep {
  id: string
  icon: LucideIcon
  label: string
  /** One line, in customer language, under 90 characters. */
  detail: string
  action: string
  /** A typed route, the way every other navigation in this app is written. */
  to?: string
  search?: Record<string, string>
  hash?: string
  href?: string
  /** The finish-step telemetry label for the action this row opens. */
  nextAction: OnboardingNextAction
  /** True when the destination requires project write access (Settings). */
  requiresWrite?: boolean
}

export interface NextStepsOptions {
  /** Schedule kind to preselect in Settings when the operator arrives from one finished track. */
  scheduleKind?: 'answer-visibility' | 'site-audit'
  /** Hide project-settings write destinations for view-only accounts. */
  canWrite?: boolean
  /** Hide Scheduled checks when every primary schedule kind is managed and read-only for this account. */
  canSchedule?: boolean
  /** Whether a check or scan already has a schedule; the row then changes it. */
  hasSchedule?: boolean
  /** Whether local CLI and plugin setup copy is allowed on this deployment. */
  showLocalAgentSetup?: boolean
  /** Whether this account administers the install; only an administrator can connect Search Console. */
  isAdmin?: boolean
  /** Whether this account can add the SEO data provider itself; the row then offers Set up and names one. */
  canSetUpSeo?: boolean
  /** Whether the inline local agent panel is shown on the Your agent row. */
  inlineLocalAgent?: boolean
}

/** What a local agent can do now for each setup track; null leaves that track's rows out. */
export interface LocalAgentWorkflows {
  /** Read a finished Agent Readiness audit scan, find out why it scored no page, or run the first one. */
  audit: 'inspect' | 'diagnose' | 'run' | null
  /** Read a finished AI Visibility check, or get the first one done. */
  visibility: 'summarize' | 'review-gaps' | 'suggest-queries' | 'first-check' | null
}

export interface LocalAgentWorkflow {
  id: 'audit' | 'cli' | 'visibility'
  tag: string
  label: string
  value: string
  mono: boolean
}

type AgentPanelTab = 'workflow' | 'plugins' | 'mcp'

const AGENT_PANEL_TABS: readonly SegmentedRadioOption<AgentPanelTab>[] = [
  { value: 'workflow', label: 'Local workflow' },
  { value: 'plugins', label: 'Plugins' },
  { value: 'mcp', label: 'MCP & hosted' },
]

/**
 * Inline local workflows and plugin commands render only when there is a workflow
 * to offer, the deployment permits local agent setup, the dashboard is on a loopback
 * host, and the page is neither embedded nor a public demo.
 */
export function inlineLocalAgentAllowed(
  hasWorkflow: boolean,
  showLocalAgentSetup: boolean,
  isLoopback: boolean,
  embed: boolean,
  demo: boolean,
): boolean {
  return hasWorkflow && showLocalAgentSetup && isLoopback && !embed && !demo
}

/** Write actions need an account that can write, on a page that is neither embedded nor a public demo. */
export function canWriteFromNextSteps(canWrite: boolean, embed: boolean, demo: boolean): boolean {
  return canWrite && !embed && !demo
}

/**
 * SEO data sources live in the server's own config, so only an administrator of
 * a self-hosted install can add one. Everyone else gets Open and
 * vendor-neutral copy: their page shows the data, or who to ask for it.
 */
export function canSetUpSeoInSetup(
  canWrite: boolean,
  isAdmin: boolean,
  showLocalAgentSetup: boolean,
  managedDashboard: boolean,
): boolean {
  return canWrite && isAdmin && showLocalAgentSetup && !managedDashboard
}

function auditRows(kind: LocalAgentWorkflows['audit'], project: string): LocalAgentWorkflow[] {
  switch (kind) {
    case 'inspect':
      return [
        { id: 'audit', tag: 'Fix audit', label: 'Fix audit prompt', mono: false, value: `Use cnry to inspect ${project} Agent Readiness issues and propose the top fixes.` },
        { id: 'cli', tag: 'CLI', label: 'Agent Readiness CLI command', mono: true, value: `cnry agent-readiness issues ${project} --format json` },
      ]
    // The setup read carries the scan's own reason, such as a blocked server or a redirect to another host.
    case 'diagnose':
      return [
        { id: 'audit', tag: 'Fix scan', label: 'Fix scan prompt', mono: false, value: `Use cnry to find out why the last Agent Readiness audit scan of ${project} scored no pages and propose a fix.` },
        { id: 'cli', tag: 'CLI', label: 'Project setup CLI command', mono: true, value: `cnry project setup ${project} --format json` },
      ]
    // The page cap is the one the tracker's own first scan uses.
    case 'run':
      return [
        { id: 'audit', tag: 'Run audit', label: 'Run audit prompt', mono: false, value: `Use cnry to run a ${SITE_AUDIT_ONBOARDING_PAGE_LIMIT}-page Agent Readiness audit scan of ${project} and propose the top fixes.` },
        { id: 'cli', tag: 'CLI', label: 'Agent Readiness CLI command', mono: true, value: `cnry agent-readiness run ${project} --max-pages ${SITE_AUDIT_ONBOARDING_PAGE_LIMIT} --wait` },
      ]
    case null:
      return []
  }
}

function visibilityPrompt(kind: NonNullable<LocalAgentWorkflows['visibility']>, project: string): string {
  switch (kind) {
    case 'summarize':
      return `Use cnry to summarize ${project} AI Visibility stats and recent runs.`
    case 'review-gaps':
      return `Use cnry to review ${project} AI Visibility gaps and propose what to improve next.`
    // The agent picks these queries and the check spends the operator's engine accounts, so both wait for a yes.
    case 'suggest-queries':
      return `Use cnry to suggest queries for ${project}, then run an AI Visibility check once I approve, or say what blocks it.`
    case 'first-check':
      return `Use cnry to run my first AI Visibility check for ${project}, or say what blocks it.`
  }
}

/**
 * Concise local workflows scoped to one project. Project names are shell-quoted
 * so commands and prompts stay copy-ready for names with spaces.
 */
export function buildLocalAgentWorkflows(projectName: string, { audit, visibility }: LocalAgentWorkflows): LocalAgentWorkflow[] {
  const project = shellQuote(projectName)
  return [
    ...auditRows(audit, project),
    ...(visibility === null ? [] : [{
      id: 'visibility' as const,
      tag: 'Visibility',
      label: 'AI Visibility prompt',
      value: visibilityPrompt(visibility, project),
      mono: false,
    }]),
  ]
}

export function buildNextSteps(options: NextStepsOptions = {}): NextStep[] {
  const {
    scheduleKind,
    canWrite = true,
    canSchedule = true,
    hasSchedule = false,
    isAdmin = true,
    showLocalAgentSetup = true,
    canSetUpSeo = false,
    inlineLocalAgent = false,
  } = options
  const agentDetail = !showLocalAgentSetup
    ? 'Connect ChatGPT or Claude Desktop to this instance.'
    : inlineLocalAgent
      ? 'Use local agent workflows on this project, or add Claude Code, Codex, and MCP plugins.'
      : 'Read this project from Claude Code, Codex, or any MCP client.'
  const allSteps: NextStep[] = [
    {
      id: 'agent',
      icon: Terminal,
      label: 'Your agent',
      detail: agentDetail,
      action: 'Set up',
      to: '/agent-setup',
      nextAction: 'copy_agent_command',
    },
    {
      id: 'server-traffic',
      icon: Radar,
      label: 'Server traffic',
      detail: 'See AI crawlers and fetches from Cloudflare, Vercel, Cloud Run, WordPress, or logs.',
      action: canWrite ? 'Connect' : 'Open',
      to: '/projects/$projectName/traffic',
      nextAction: 'connect_server_traffic',
    },
    {
      id: 'seo-data',
      icon: Database,
      label: 'SEO data',
      detail: canSetUpSeo
        ? 'Add an SEO data provider like DataForSEO for search demand and rankings.'
        : 'See search demand, ranked searches, and market rankings.',
      action: canSetUpSeo ? 'Set up' : 'Open',
      to: '/projects/$projectName/seo-data',
      nextAction: 'connect_seo_data',
    },
    {
      id: 'search-console',
      icon: Search,
      label: 'Search Console',
      detail: 'Compare answer engines with the queries you already rank for.',
      action: canWrite && isAdmin ? 'Connect' : 'Open',
      to: '/projects/$projectName/search-console',
      nextAction: 'connect_search_console',
    },
    {
      id: 'analytics',
      icon: LineChart,
      label: 'Google Analytics',
      detail: 'See the traffic answer engines actually send you.',
      action: canWrite ? 'Connect' : 'Open',
      to: '/projects/$projectName/activity',
      nextAction: 'connect_analytics',
    },
    {
      id: 'schedule',
      icon: CalendarClock,
      label: 'Scheduled checks',
      detail: hasSchedule ? 'Change when checks and scans repeat, or pause them.' : 'Re-measure on a schedule instead of by hand.',
      action: hasSchedule ? 'Change' : 'Set up',
      to: '/projects/$projectName/settings',
      ...(scheduleKind === undefined ? {} : { search: { scheduleKind } }),
      hash: 'scheduled-runs',
      nextAction: 'set_schedule',
      requiresWrite: true,
    },
    {
      id: 'notifications',
      icon: Bell,
      label: 'Notifications',
      detail: 'Send a webhook when a check finishes or mentions and citations change.',
      action: 'Set up',
      to: '/projects/$projectName/settings',
      hash: 'notifications',
      nextAction: 'add_notification',
      requiresWrite: true,
    },
    {
      id: 'local',
      icon: MapPin,
      label: 'Local presence',
      detail: 'Track the Google Business Profile behind local answers.',
      action: 'Open',
      to: '/projects/$projectName/local',
      nextAction: 'connect_business_profile',
    },
  ]
  return allSteps.filter(step => {
    if (!canWrite && step.requiresWrite) return false
    if (!canSchedule && step.id === 'schedule') return false
    return true
  })
}

export function NextSteps({
  projectName,
  onboardingSurface,
  scheduleKind,
  canWrite = true,
  canSchedule = true,
  hasSchedule = false,
  inlineAgent,
}: {
  projectName: string
  onboardingSurface?: OnboardingSurface
  scheduleKind?: 'answer-visibility' | 'site-audit'
  canWrite?: boolean
  canSchedule?: boolean
  hasSchedule?: boolean
  /**
   * What a local agent can do on this project now. It expands Your agent inline
   * on local installs; with nothing to offer, the row links to Agent setup.
   */
  inlineAgent?: LocalAgentWorkflows
}) {
  const { isAdmin } = useAccount()
  const showLocalAgentSetup = shouldShowDashboardLocalAgentSetup()
  const managedDashboard = isManagedDashboard()
  const embed = isEmbed()
  const demo = isPublicDemo()
  const isLoopback = typeof window !== 'undefined' && isLoopbackHostname(window.location.hostname)
  const effectiveCanWrite = canWriteFromNextSteps(canWrite, embed, demo)
  const workflows = inlineAgent ? buildLocalAgentWorkflows(projectName, inlineAgent) : []
  const showInlineAgent = inlineLocalAgentAllowed(workflows.length > 0, showLocalAgentSetup, isLoopback, embed, demo)
  const canSetUpSeo = canSetUpSeoInSetup(effectiveCanWrite, isAdmin, showLocalAgentSetup, managedDashboard)
  const steps = buildNextSteps({
    scheduleKind,
    canWrite: effectiveCanWrite,
    canSchedule,
    hasSchedule,
    isAdmin,
    showLocalAgentSetup,
    canSetUpSeo,
    inlineLocalAgent: showInlineAgent,
  })
  const { onboardingSessionId, emit } = useOnboardingTelemetry(onboardingSurface ?? 'platform')

  useEffect(() => {
    if (onboardingSurface === undefined) return
    if (!claimOnboardingFinishStart(onboardingSurface, projectName)) return
    emit({
      flowVersion: ONBOARDING_FLOW_VERSION,
      onboardingSessionId,
      event: 'onboarding.started',
      step: 'finish',
      resumed: false,
    }, `onboarding.started:finish:${projectName}`)
  }, [emit, onboardingSessionId, onboardingSurface, projectName])

  const reportAction = (id: string, nextAction: OnboardingNextAction) => {
    if (onboardingSurface === undefined) return
    emit({
      flowVersion: ONBOARDING_FLOW_VERSION,
      onboardingSessionId,
      event: 'onboarding.step_completed',
      step: 'finish',
      method: 'manual',
      nextAction,
    }, `onboarding.step_completed:finish:${id}:${projectName}`)
  }

  return (
    <section aria-labelledby="next-steps-heading" className="mt-6 border-t border-default pt-5">
      <h2 id="next-steps-heading" className="text-heading-14 text-heading">What else this project can do</h2>
      <ul className="mt-3 divide-y divide-default">
        {steps.map(step => {
          if (step.id === 'agent' && showInlineAgent) {
            return (
              <InlineLocalAgentRow
                key={`${step.id}:${projectName}`}
                step={step}
                workflows={workflows}
                onAgentAction={() => reportAction(step.id, step.nextAction)}
              />
            )
          }
          const { id, icon: Icon, label, detail, action, to, search, hash, href, nextAction } = step
          return (
            <li key={id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-3 sm:grid-cols-[auto_9rem_minmax(0,1fr)_auto] sm:gap-x-4">
              <Icon className="size-4 shrink-0 text-muted" aria-hidden="true" />
              <span className="text-label-14-strong text-heading">{label}</span>
              <span className="col-start-2 row-start-2 text-label-14 text-secondary sm:col-start-3 sm:row-start-1">{detail}</span>
              {to ? (
                <Link
                  to={to}
                  params={{ projectName }}
                  {...(search === undefined ? {} : { search })}
                  {...(hash === undefined ? {} : { hash })}
                  onClick={() => reportAction(id, nextAction)}
                  className="col-start-3 row-start-1 justify-self-end text-label-14-strong text-link underline-offset-4 hover:underline sm:col-start-4"
                >
                  {action}{' '}
                  <span className="sr-only">{label}</span>
                </Link>
              ) : (
                <a
                  href={href}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => reportAction(id, nextAction)}
                  className="col-start-3 row-start-1 justify-self-end text-label-14-strong text-link underline-offset-4 hover:underline sm:col-start-4"
                >
                  {action}{' '}
                  <span className="sr-only">{label}</span>
                </a>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function InlineLocalAgentRow({
  step,
  workflows,
  onAgentAction,
}: {
  step: NextStep
  workflows: LocalAgentWorkflow[]
  onAgentAction: () => void
}) {
  const Icon = step.icon
  const panelId = useId()
  const fallbackId = useId()
  const [expanded, setExpanded] = useState(true)
  const [tab, setTab] = useState<AgentPanelTab>('workflow')
  const [lastCopy, setLastCopy] = useState<{ label: string; value: string; failed: boolean } | null>(null)
  // A track that finishes swaps its prompt while the page is open. A copy belongs to the text, never
  // to the row, so its Copied mark or its text to select by hand goes when that text does.
  if (lastCopy && tab === 'workflow' && !workflows.some(workflow => workflow.value === lastCopy.value)) setLastCopy(null)
  const copied = lastCopy && !lastCopy.failed ? lastCopy : null
  const fallback = lastCopy?.failed ? lastCopy : null

  const handleTabChange = (next: AgentPanelTab) => {
    setTab(next)
    setLastCopy(null)
  }

  const copyValue = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      trackUiAction('agent_setup.copy')
      onAgentAction()
      setLastCopy({ label, value, failed: false })
    } catch {
      setLastCopy({ label, value, failed: true })
    }
  }

  return (
    <li className="py-3">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:grid-cols-[auto_9rem_minmax(0,1fr)_auto] sm:gap-x-4">
        <Icon className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span className="text-label-14-strong text-heading">{step.label}</span>
        <span className="col-start-2 row-start-2 text-label-14 text-secondary sm:col-start-3 sm:row-start-1">{step.detail}</span>
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={expanded ? panelId : undefined}
          aria-label={`${expanded ? 'Hide' : step.action} ${step.label}`}
          onClick={() => setExpanded(open => !open)}
          className="col-start-3 row-start-1 cursor-pointer justify-self-end rounded-sm text-label-14-strong text-link underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 sm:col-start-4 pointer-coarse:min-h-11"
        >
          {expanded ? 'Hide' : step.action}
        </button>
      </div>

      {expanded ? (
        <div id={panelId} className="mt-3 space-y-2.5 sm:ml-7">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedRadioGroup
              label="Agent connection path"
              options={AGENT_PANEL_TABS}
              value={tab}
              onChange={handleTabChange}
            />
            <Link
              to="/agent-setup"
              onClick={onAgentAction}
              className="text-label-13-strong text-link underline-offset-4 hover:underline"
            >
              Full Agent setup
            </Link>
          </div>

          {tab === 'workflow' ? (
            <div className="space-y-2">
              <p className="text-copy-13 text-secondary">
                Paste into Claude Code, Codex, or Cursor where <code className="font-mono text-heading">cnry</code> is set up for this dashboard.
              </p>
              <div className="material-base divide-y divide-default overflow-hidden">
                {workflows.map(workflow => {
                  const isCopied = copied?.value === workflow.value
                  return (
                    <div key={workflow.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="flex min-w-0 flex-col gap-x-2.5 gap-y-0.5 sm:flex-row sm:items-baseline">
                        <span className="w-16 shrink-0 text-label-12-strong text-secondary">{workflow.tag}</span>
                        <span className={`min-w-0 break-words ${workflow.mono ? 'text-copy-13-mono' : 'text-copy-13'} text-heading`}>{workflow.value}</span>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-label={`${isCopied ? 'Copied' : 'Copy'} ${workflow.label}`}
                        className="shrink-0 pointer-coarse:min-h-11"
                        onClick={asyncHandler(() => copyValue(workflow.label, workflow.value))}
                      >
                        {isCopied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                        {isCopied ? 'Copied' : 'Copy'}
                      </Button>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : tab === 'plugins' ? (
            <div className="space-y-2">
              <p className="text-copy-13 text-secondary">Adds typed MCP tools and Canonry skills. Reload your client after installing.</p>
              {LOCAL_PLUGIN_COMMANDS.map(({ client, command }) => {
                const isCopied = copied?.value === command
                return (
                  <div key={client} className="material-base flex items-start justify-between gap-3 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="mb-0.5 text-label-12 text-secondary">{client}</p>
                      <pre className="m-0 overflow-x-auto text-copy-13-mono text-heading"><code>{command}</code></pre>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`${isCopied ? 'Copied' : 'Copy'} ${client} commands`}
                      className="shrink-0 pointer-coarse:min-h-11"
                      onClick={asyncHandler(() => copyValue(`${client} commands`, command))}
                    >
                      {isCopied ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                      {isCopied ? 'Copied' : 'Copy'}
                    </Button>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="material-base flex items-center justify-between gap-3 px-3 py-2.5">
                <span className="min-w-0 truncate text-copy-13 text-heading">
                  <span className="mr-2 text-secondary">Stdio MCP:</span>
                  <code className="font-mono">{LOCAL_MCP_COMMAND}</code>
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={`${copied?.value === LOCAL_MCP_COMMAND ? 'Copied' : 'Copy'} MCP command`}
                  className="shrink-0 pointer-coarse:min-h-11"
                  onClick={asyncHandler(() => copyValue('MCP command', LOCAL_MCP_COMMAND))}
                >
                  {copied?.value === LOCAL_MCP_COMMAND ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
                  {copied?.value === LOCAL_MCP_COMMAND ? 'Copied' : 'Copy'}
                </Button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-label-13">
                <span className="text-secondary">ChatGPT, Claude Desktop, or remote OAuth connectors</span>
                <Link
                  to="/agent-setup"
                  onClick={onAgentAction}
                  className="text-label-13-strong text-link underline-offset-4 hover:underline"
                >
                  Open Agent setup
                </Link>
              </div>
            </div>
          )}

          {/* Stays in the page: screen readers announce a change to a status, not a status that arrives with its text. */}
          <p role="status" className="sr-only">{copied ? `Copied ${copied.label}.` : null}</p>

          {fallback ? (
            <div className="space-y-1.5">
              <p role="alert" className="text-label-13 text-secondary">Copy unavailable. Select the text below.</p>
              <label htmlFor={fallbackId} className="sr-only">{fallback.label} text</label>
              <textarea
                id={fallbackId}
                readOnly
                rows={fallback.value.includes('\n') ? 2 : 1}
                value={fallback.value}
                className="w-full rounded-md border border-default bg-bg p-2.5 text-copy-13-mono text-heading"
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}
