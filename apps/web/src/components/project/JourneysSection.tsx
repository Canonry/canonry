import { Fragment, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useRouterState, useSearch } from '@tanstack/react-router'
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react'
import {
  AgentJourneyAttributions, AgentTrustLevels, JourneyEventFilters, JourneyKeyBases,
  JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY, JOURNEY_VISIT_IDLE_MINUTES, RatioUnits, UserRoles, formatDayDuration, formatPercent, pathWithoutQuery,
  type AgentJourney, type AgentJourneyContext, type AgentJourneyEvent, type AgentJourneysQuery, type AgentTrustReason, type JourneyDetailResponse,
  type JourneyEntryClass, type JourneyEventFilter, type JourneyPartialSources, type JourneyVisitDto, type JourneysQuery,
  type JourneysResponse, type StoredAgentTrust,
} from '@canonry/canonry-contracts'
import type { JourneySummaryResponse } from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameJourneysByVisitorKeyOptions,
  getApiV1ProjectsByNameJourneysOptions,
  getApiV1ProjectsByNameJourneysSummaryOptions,
  getApiV1ProjectsByNameTrafficAgentJourneysByJourneyIdOptions,
  getApiV1ProjectsByNameTrafficAgentJourneysOptions,
} from '@canonry/canonry-api-client/react-query'
import { heyClient, isEmbed } from '../../api.js'
import { useKeepInWindow } from '../../hooks/use-keep-in-window.js'
import { TRAFFIC_SOURCE_NAMES as SOURCE_LABELS } from '../server-traffic/TrafficSourceTable.js'
import { Button } from '../ui/button.js'
import { ActionMenu, type ActionMenuItem } from '../shared/ActionMenu.js'
import { Fold } from '../shared/Fold.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { useAccount } from '../../contexts/account-context.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatSweepDay, formatSweepInstant, formatTimestamp } from '../../lib/format-helpers.js'
import { trackUiAction, trackUiFilterChange } from '../../lib/ui-telemetry.js'
import { useServerTrafficStatus } from '../../queries/server-traffic.js'
import { LIKELY_FAKE_HELP, TRUST_LABELS, trustReasonLabel } from '../../lib/agent-trust-copy.js'
import { cn } from '../../lib/utils.js'
import { PageHead } from './page-head.js'

/**
 * Project Journeys: AI-referred visitors and the agent requests made on a
 * person's behalf. Every number and grouping comes from the API; the page only
 * lays out stored values. Selection lives in the URL so a view can be shared.
 */
type JourneysSearch = {
  journeyView?: string
  journeyDays?: string
  journeyVisitor?: string
  journeyEngine?: string
  journeyReturned?: string
  /** `ua`: list the visitors matched by browser only, each of which can be many people. */
  journeyMatching?: string
  journeyOffset?: string
  agentHours?: string
}

type JourneyView = 'visitors' | 'agents'
const JOURNEY_VIEWS = [{ value: 'visitors', label: 'Visitors' }, { value: 'agents', label: 'Agent requests' }] as const
/** Menu presets, each with the number its URL parameter carries: days for visitors, hours for agent requests. */
const VISITOR_PERIODS = { '7d': '7', '30d': '30', '90d': '90', '180d': '180' } as const
const AGENT_PERIODS = { '1h': '1', '24h': '24', '7d': '168', '30d': '720' } as const
type VisitorPeriod = keyof typeof VISITOR_PERIODS
type AgentPeriod = keyof typeof AGENT_PERIODS
const VISITOR_PRESETS = Object.keys(VISITOR_PERIODS) as VisitorPeriod[]
const AGENT_PRESETS = Object.keys(AGENT_PERIODS) as AgentPeriod[]
const VISITOR_PAGE_SIZE = 20
const VISIT_PAGE_SIZE = 12
const AGENT_PAGE_SIZE = 20
const REQUEST_PAGE_SIZE = 50
const MAX_RETURN_STEPS = 3
const FOCUS_RING = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)'
const LINK_CLASS = `rounded-sm text-copy-14 font-medium text-link underline-offset-4 hover:underline ${FOCUS_RING}`
const HEAD_ROW = 'border-b border-(--line-control) text-left text-copy-14 text-secondary'
const HEAD_CELL = 'h-11 pr-4 font-normal'
const NESTED_HEAD_CELL = 'h-9 pr-4 font-normal'
const PAGER_BUTTON = 'h-10 rounded-lg px-4 text-copy-15-strong'

const ENTRY_LABELS: Record<JourneyEntryClass, string> = {
  ai: 'AI referral', search: 'Search', social: 'Social', paid: 'Paid', referral: 'Referral', direct: 'Direct',
}
const ATTRIBUTION_LABELS: Record<AgentJourneyEvent['attribution'], string> = {
  [AgentJourneyAttributions.matched]: 'Matched',
  [AgentJourneyAttributions.unmatched]: 'No URL match',
  [AgentJourneyAttributions.ambiguous]: 'Ambiguous URL match',
  [AgentJourneyAttributions['unknown-host']]: 'Host not recorded',
  [AgentJourneyAttributions.redacted]: 'URL redacted',
  [AgentJourneyAttributions['not-configured']]: 'No Property plan',
}
const TRUST_TONES: Record<StoredAgentTrust, string> = {
  [AgentTrustLevels.verified]: 'text-positive',
  [AgentTrustLevels.likely_real]: 'text-primary',
  [AgentTrustLevels.unknown]: 'text-secondary',
}

const STORED_TRUST_LEVELS = Object.values(AgentTrustLevels).filter((level): level is StoredAgentTrust => level !== AgentTrustLevels.likely_fake)

const NOT_MEASURABLE_HELP = 'This project’s traffic source logs no IP address, so one person can’t be told from another. AI-referred visits are still counted.'
const BROWSER_GROUP_NOTE = 'Each row is everyone on one browser version, so its visits are not one person’s'
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`
const visitName = (visit: Pick<JourneyVisitDto, 'entryName' | 'entryClass'>) => visit.entryName ?? ENTRY_LABELS[visit.entryClass]
/** How a visit arrived, said once: "Google, paid search" reads "Google · Paid" and an unnamed paid search "Search · Paid", never "Paid, paid". */
const visitChannel = (visit: Pick<JourneyVisitDto, 'entryName' | 'entryClass' | 'paid'>) => {
  if (!visit.entryName) return visit.paid && visit.entryClass !== 'paid' ? 'Paid' : null
  const channel = visit.paid && visit.entryClass !== 'paid' ? `${ENTRY_LABELS[visit.entryClass]}, paid` : ENTRY_LABELS[visit.entryClass]
  return channel === visitName(visit) ? null : channel
}
const timeOnly = (iso: string) => formatSweepInstant(iso, iso)
/** The method to print before a path: every method but GET. */
const shownMethod = (method: string | null) => (method && method.toUpperCase() !== 'GET' ? method.toUpperCase() : null)

function useJourneysSearch() {
  const search = useSearch({ strict: false }) as JourneysSearch
  const navigate = useNavigate()
  const pathname = useRouterState({ select: state => state.location.pathname })
  const update = (patch: Partial<JourneysSearch>) => {
    void navigate({ to: pathname, search: (previous: Record<string, unknown>) => ({ ...previous, ...patch }), replace: true })
  }
  return { search, update }
}

export function JourneysSection({ projectName, projectDomain }: { projectName: string; projectDomain?: string }) {
  const { account } = useAccount()
  const { search, update } = useJourneysSearch()
  const readable = !isEmbed() && account?.role !== UserRoles.viewer
  const logs = useServerTrafficStatus(readable ? projectName : null)
  if (isEmbed() || account?.role === UserRoles.viewer) {
    return <p className="py-6 text-copy-15 text-secondary">Journeys are unavailable for view-only accounts and embedded reports.</p>
  }
  // Without logs nobody was counted, so there is no 0 to show. An archived source still has its visitors.
  if (logs.data?.sources.length === 0) {
    return (
      <section aria-labelledby="journeys-heading" className="grid place-items-center gap-3 py-16 text-center">
        <h2 id="journeys-heading" className="text-heading-18 text-primary">Server logs are not connected</h2>
        <p className="max-w-[480px] text-copy-15 text-secondary">Connect the site’s host to see who arrives from an AI answer, who comes back, and which pages AI agents open</p>
        <Button asChild className="mt-2 h-10 rounded-lg px-4 text-copy-15-strong">
          <Link to="/projects/$projectName/traffic" params={{ projectName }}>Connect server logs</Link>
        </Button>
      </section>
    )
  }
  const view: JourneyView = search.journeyView === 'agents' ? 'agents' : 'visitors'
  const viewChoice = (
    <SegmentedRadioGroup<JourneyView> label="Journey view" options={JOURNEY_VIEWS} value={view}
      onChange={next => { if (next !== view) { trackUiFilterChange('other'); update({ journeyView: next === 'visitors' ? undefined : next }) } }} />
  )
  return (
    <section aria-labelledby="journeys-heading" className="min-w-0">
      <h2 id="journeys-heading" className="sr-only">Journeys</h2>
      {view === 'visitors'
        ? <VisitorJourneys key={`visitors:${projectName}`} projectName={projectName} projectDomain={projectDomain} viewChoice={viewChoice} />
        : <AgentRequests key={`agents:${projectName}`} projectName={projectName} projectDomain={projectDomain} viewChoice={viewChoice} />}
    </section>
  )
}

/** The view choice and the view's filters on the left, its period on the right. */
function Toolbar({ children, period }: { children: ReactNode; period: ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-center gap-3">
      {children}
      <span className="flex-1" />
      {period}
    </div>
  )
}

/** A list filter whose first choice, the empty value, is everything. Its button names the current choice. */
function FilterMenu({ label, value, options, onChange }: { label: string; value: string; options: ReadonlyArray<{ value: string; label: string }>; onChange: (value: string) => void }) {
  const items: ActionMenuItem[] = options.map(option => ({
    key: option.value || 'all', label: option.label, selected: option.value === value,
    onSelect: () => { if (option.value !== value) onChange(option.value) },
  }))
  return <ActionMenu menuLabel={label} label={options.find(option => option.value === value)?.label ?? value} items={items} />
}

/** A project can hold hundreds of Properties, so this filter has a search field over its choices. */
function PropertyMenu({ properties, value, onChange }: { properties: AgentJourneyContext['properties']; value: string; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useKeepInWindow(panel, open)
  const root = useRef<HTMLDivElement>(null)
  const close = () => { setOpen(false); setSearch('') }
  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) close()
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])
  const matches = properties.filter(property => property.label.toLowerCase().includes(search.trim().toLowerCase()))
  return (
    // Focus that goes nowhere stays in the menu: Safari does not focus a clicked button, so closing then would lose the click.
    <div ref={root} className="relative inline-flex"
      onBlur={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) close() }}
      onKeyDown={event => { if (open && event.key === 'Escape') { event.preventDefault(); close(); trigger.current?.focus() } }}>
      <button ref={trigger} type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => { if (open) close(); else setOpen(true) }}
        className={`inline-flex h-10 max-w-[260px] items-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-bg px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) pointer-coarse:min-h-11 ${FOCUS_RING}`}>
        <span className="truncate">{properties.find(property => property.key === value)?.label ?? (value || 'All properties')}</span>
        <ChevronDown className="ml-0.5 size-3.5 shrink-0 text-secondary" aria-hidden="true" />
      </button>
      {open && (
        <div ref={panel} role="dialog" aria-label="Property" className="absolute left-0 top-[calc(100%+8px)] z-50 w-72 max-w-[calc(100vw-2rem)] rounded-xl border border-(--line-control) bg-bg p-1.5 shadow-xl">
          <input aria-label="Find a property" type="search" autoFocus value={search} onChange={event => setSearch(event.target.value)} placeholder="Find a property"
            className="mb-1.5 h-10 w-full rounded-lg border border-(--line-control) bg-bg px-3 text-copy-15 text-primary placeholder:text-secondary focus:border-(--you) focus:outline-none focus:ring-1 focus:ring-(--you)" />
          <div className="max-h-72 overflow-y-auto" role="group" aria-label="Properties">
            {[{ key: '', label: 'All properties' }, ...matches].map(property => (
              <button key={property.key} type="button" aria-pressed={value === property.key}
                className="block min-h-10 w-full rounded-lg px-3 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:bg-(--picked) focus-visible:outline-none aria-pressed:bg-(--picked) pointer-coarse:min-h-11"
                onClick={() => { close(); trigger.current?.focus(); if (property.key !== value) onChange(property.key) }}>{property.label}</button>
            ))}
            {matches.length === 0 && <p className="px-3 py-2 text-copy-14 text-secondary">No matches</p>}
          </div>
        </div>
      )}
    </div>
  )
}

function ReadFailure({ what, error, retry }: { what: string; error: unknown; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 py-6">
      <p className="text-copy-15 text-negative">Could not load {what}. {extractErrorMessage(error)}</p>
      <Button size="sm" variant="outline" onClick={retry}>Retry</Button>
    </div>
  )
}

function Loading({ children, rows = 0 }: { children: string; rows?: number }) {
  return (
    <div role="status" className="grid gap-3">
      <span className={rows ? 'sr-only' : 'text-copy-14 text-secondary'}>{children}</span>
      {Array.from({ length: rows }, (_, row) => <span key={row} aria-hidden="true" className="h-11 animate-pulse rounded-lg bg-(--card)" />)}
    </div>
  )
}

/** Why a view has nothing to list, and the one step that helps. */
function EmptyView({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid place-items-center gap-3 py-16 text-center">
      <h3 className="text-heading-18 text-primary">{title}</h3>
      <p className="max-w-[480px] text-copy-15 text-secondary">{children}</p>
      {action}
    </div>
  )
}

function Caution({ children }: { children: ReactNode }) {
  return <p className="flex items-center gap-2 text-copy-14 text-primary"><AlertTriangle className="size-3.5 shrink-0 text-caution" aria-hidden="true" />{children}</p>
}

/** The button at the end of a row that opens and closes it. */
function RowToggle({ open, label, controls, onToggle }: { open: boolean; label: string; controls?: string; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={open} aria-controls={open ? controls : undefined} aria-label={label} onClick={onToggle}
      className={`ml-auto grid size-8 place-items-center rounded-lg text-secondary hover:text-primary pointer-coarse:size-11 ${FOCUS_RING}`}>
      <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', open && 'rotate-90')} />
    </button>
  )
}

/** A click anywhere on a row opens it, except on a control of its own. */
const rowClick = (toggle: () => void) => (event: MouseEvent<HTMLTableRowElement>) => {
  if (!(event.target as HTMLElement).closest('button, a')) toggle()
}
/** An open row and its detail read as one: the rule moves under the detail. */
const rowClass = (open: boolean) => cn('group h-15 cursor-pointer border-b text-copy-15 text-primary', open ? 'border-transparent' : 'border-(--line-row)')
const ROW_NAME = 'font-medium text-primary underline-offset-4 decoration-(--ds-gray-900) group-hover:underline'

/** One labelled figure in the numbers strip. The help sentence opens from its label. */
function Figure({ label, help, note, children }: { label: string; help?: string; note?: ReactNode; children: ReactNode }) {
  return (
    <div className="min-w-[140px]">
      <dt className="flex min-h-6 items-center gap-1 text-copy-15 font-medium text-secondary">{label}{help && <InfoTooltip placement="bottom" text={help} />}</dt>
      <dd className="mt-1.5 flex min-h-10 items-baseline text-heading-32 tabular-nums text-primary min-[1400px]:min-h-12 min-[1400px]:text-heading-40">{children}</dd>
      {note ? <dd className="mt-1 text-copy-14 text-secondary">{note}</dd> : null}
    </div>
  )
}
/** Words where a figure would stand, at the size of text rather than of a number. */
const FIGURE_WORDS = 'self-center text-copy-15 tracking-normal text-secondary'
const FIGURES = 'flex flex-wrap items-start gap-x-10 gap-y-6 border-b border-(--line-row) pb-7 min-[1400px]:gap-x-14'

function PartialSourceNotes({ projectName, partialSources }: { projectName: string; partialSources: JourneyPartialSources }) {
  if (partialSources.length === 0) return null
  return (
    <ul className="mt-5 space-y-1">
      {partialSources.map(source => (
        <li key={source.sourceId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-copy-14">
          <AlertTriangle className="size-3.5 shrink-0 text-caution" aria-hidden="true" />
          <span className="text-primary">Later visits are not recorded for {SOURCE_LABELS[source.sourceType] ?? source.sourceType}</span>
          <InfoTooltip placement="bottom" text={source.reason} />
          <Link to="/traffic/$projectName/$sourceId" params={{ projectName, sourceId: source.sourceId }} className={LINK_CLASS}>Review source</Link>
        </li>
      ))}
    </ul>
  )
}

function VisitorJourneys({ projectName, projectDomain, viewChoice }: { projectName: string; projectDomain?: string; viewChoice: ReactNode }) {
  const { search, update } = useJourneysSearch()
  const period = VISITOR_PRESETS.find(preset => VISITOR_PERIODS[preset] === search.journeyDays) ?? '30d'
  const engine = search.journeyEngine ?? ''
  const returned = search.journeyReturned === 'true' || search.journeyReturned === 'false' ? search.journeyReturned : ''
  const matching = search.journeyMatching === JourneyKeyBases.ua ? JourneyKeyBases.ua : ''
  const offset = Math.max(0, Number.parseInt(search.journeyOffset ?? '0', 10) || 0)
  const [windowEnd, setWindowEnd] = useState(() => new Date().toISOString())
  const window = { since: new Date(Date.parse(windowEnd) - Number(VISITOR_PERIODS[period]) * 86_400_000).toISOString(), until: windowEnd }
  const summaryQuery = useQuery({ ...getApiV1ProjectsByNameJourneysSummaryOptions({ client: heyClient, path: { name: projectName }, query: window }), staleTime: 30_000 })
  const listQuery: JourneysQuery = { ...window, engine: engine || undefined, returned: returned || undefined, keyBasis: matching || JourneyKeyBases['ip-ua'], limit: VISITOR_PAGE_SIZE, offset }
  const query = useQuery({ ...getApiV1ProjectsByNameJourneysOptions({ client: heyClient, path: { name: projectName }, query: listQuery }), staleTime: 30_000 })
  const data = query.data
  const openKey = search.journeyVisitor ?? null
  // A failed refresh over an empty list is a failure to show, not an empty period.
  const nobody = !query.isError && data?.visitors.length === 0 && !engine && !returned && !matching
  const onFilter = (patch: Partial<JourneysSearch>) => { trackUiFilterChange('other'); update({ ...patch, journeyOffset: undefined, journeyVisitor: undefined }) }

  return (
    <div>
      <PageHead line={[projectDomain, data && `First AI visits ${formatSweepDay(data.windowStart)} to ${formatSweepDay(data.windowEnd)}`]} />
      <Toolbar period={(
        <PeriodMenu<VisitorPeriod> label="First AI visit within" presets={VISITOR_PRESETS} value={period} onChange={value => {
          if (value === period) return
          setWindowEnd(new Date().toISOString()); update({ journeyDays: value === '30d' ? undefined : VISITOR_PERIODS[value], journeyOffset: undefined, journeyVisitor: undefined })
        }} />
      )}>{viewChoice}</Toolbar>
      {summaryQuery.isPending ? <Loading rows={2}>Loading visitor summary…</Loading>
        : summaryQuery.isError ? <ReadFailure what="the visitor summary" error={summaryQuery.error} retry={() => { void summaryQuery.refetch() }} />
          : <VisitorSummary summary={summaryQuery.data} />}
      {data && <PartialSourceNotes projectName={projectName} partialSources={data.partialSources} />}

      <div className="mt-10">
        {nobody && summaryQuery.data?.aiVisitors === null ? (
          <EmptyView title="Visitors can’t be measured here" action={(
            <Button className="mt-2 h-10 rounded-lg px-4 text-copy-15-strong" variant="outline" onClick={() => onFilter({ journeyMatching: JourneyKeyBases.ua })}>Show browser groups</Button>
          )}>{NOT_MEASURABLE_HELP}</EmptyView>
        ) : nobody ? (
          <EmptyView title="No AI-referred visitors in this period" action={(
            <Button asChild variant="outline" className="mt-2 h-10 rounded-lg px-4 text-copy-15-strong"><Link to="/projects/$projectName/traffic" params={{ projectName }}>Review traffic sources</Link></Button>
          )}>Visitors appear after a connected traffic source records an AI referral. Try a longer period.</EmptyView>
        ) : (
          <section aria-label="AI-referred visitors" className="min-w-0">
            <VisitorListHeader data={data} engines={summaryQuery.data?.byEngine.map(item => item.engine) ?? []} engine={engine} returned={returned} matching={matching} onFilter={onFilter} />
            {query.isPending ? <Loading rows={5}>Loading visitors…</Loading>
              : query.isError ? <ReadFailure what="visitors" error={query.error} retry={() => { void query.refetch() }} />
                : data ? (
                  <VisitorTable projectName={projectName} data={data} groups={matching === JourneyKeyBases.ua} openKey={openKey}
                    onToggle={key => { if (key) trackUiAction('journeys.visitor_open'); update({ journeyVisitor: key ?? undefined }) }}
                    onPage={next => update({ journeyOffset: next === 0 ? undefined : String(next), journeyVisitor: undefined })} />
                ) : null}
          </section>
        )}
      </div>

      <Fold summary="About this data" className="mt-10">
        <div className="max-w-[640px] space-y-3">
          {summaryQuery.data && <SummaryBreakdown summary={summaryQuery.data} />}
          {data && <CoverageNotes data={data} />}
        </div>
      </Fold>
    </div>
  )
}

function VisitorSummary({ summary }: { summary: JourneySummaryResponse }) {
  const visits = <Figure label="AI-referred visits">{summary.aiVisits.toLocaleString()}</Figure>
  if (summary.aiVisitors === null || summary.returningVisitors === null || summary.returnedVia === null) {
    return (
      <dl className={FIGURES}>
        {visits}
        <Figure label="Visitors and returns" help={NOT_MEASURABLE_HELP}><span className={FIGURE_WORDS}>Not measurable</span></Figure>
      </dl>
    )
  }
  const channels = (Object.entries(summary.returnedVia) as Array<[JourneyEntryClass, number]>).filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1])
  const returnRate = summary.returnRate === null ? null : formatPercent(summary.returnRate, RatioUnits.fraction)
  const uncounted = summary.keyBasis.ua > 0
    ? `${plural(summary.keyBasis.ua, 'more visitor')} matched by browser only ${summary.keyBasis.ua === 1 ? 'is' : 'are'} not counted: one browser version can be many people.`
    : undefined
  return (
    <dl className={FIGURES}>
      {visits}
      <Figure label="AI-referred visitors" help={uncounted}>{summary.aiVisitors.toLocaleString()}</Figure>
      <Figure label="Came back" note={summary.aiVisitors > 0 && `${returnRate ? `${returnRate} of` : 'Of'} ${plural(summary.aiVisitors, 'visitor')}`}>{summary.returningVisitors.toLocaleString()}</Figure>
      <Figure label="Median time to return">
        {summary.medianDaysToReturn === null ? <span className={FIGURE_WORDS}>Not available</span> : formatDayDuration(summary.medianDaysToReturn)}
      </Figure>
      <Figure label="Return visits by channel">
        {channels.length === 0 ? <span className={FIGURE_WORDS}>None yet</span> : (
          <span className="flex max-w-[300px] flex-wrap gap-x-4 self-center text-copy-15 tracking-normal text-primary">
            {channels.map(([channel, count]) => <span key={channel}>{ENTRY_LABELS[channel]} <span className="tabular-nums text-secondary">{count.toLocaleString()}</span></span>)}
          </span>
        )}
      </Figure>
    </dl>
  )
}

/**
 * Later visits as the API sent them, from the first AI visit on, with back to
 * back visits through the same channel said once ("Google ×2").
 * `returnChannels` counts every later visit, including any not listed.
 */
function ReturnSummary({ visitor }: { visitor: JourneysResponse['visitors'][number] }) {
  const aiIndex = visitor.visits.findIndex(visit => visit.entryClass === 'ai')
  const later = aiIndex === -1 ? [] : visitor.visits.slice(aiIndex + 1)
  if (later.length === 0) return <span className="text-secondary">{visitor.returned ? 'Came back' : 'No return yet'}</span>
  const groups: Array<{ label: string; visits: number }> = []
  for (const visit of later) {
    const label = `${visitName(visit)}${visit.paid ? ' (paid)' : ''}`
    const previous = groups.at(-1)
    if (previous?.label === label) previous.visits++
    else groups.push({ label, visits: 1 })
  }
  const shown = groups.slice(0, MAX_RETURN_STEPS)
  const more = visitor.returnChannels.length - shown.reduce((sum, group) => sum + group.visits, 0)
  return (
    <span>
      {shown.map(group => (group.visits > 1 ? `${group.label} ×${group.visits}` : group.label)).join(', ')}
      {more > 0 && <span className="text-secondary"> +{more.toLocaleString()} more</span>}
    </span>
  )
}

/** The list's name, size and filters. They stay in place while a filtered list loads. */
function VisitorListHeader({ data, engines, engine, returned, matching, onFilter }: {
  data: JourneysResponse | undefined
  engines: string[]
  engine: string
  returned: string
  matching: string
  onFilter: (patch: Partial<JourneysSearch>) => void
}) {
  const groups = matching === JourneyKeyBases.ua
  // A linked engine the summary no longer lists still shows as the choice it is.
  const engineOptions = engine && !engines.includes(engine) ? [engine, ...engines] : engines
  return (
    <div className="mb-3 flex flex-wrap items-center gap-3">
      <h3 className="text-heading-18 text-primary">{groups ? 'Browser groups' : 'Visitors'}</h3>
      <p role="status" className="text-copy-14 tabular-nums text-secondary">
        {data && `${(data.totalVisitors === 0 ? 0 : data.offset + 1).toLocaleString()} to ${(data.offset + data.visitors.length).toLocaleString()} of ${plural(data.totalVisitors, groups ? 'browser group' : 'visitor')}`}
      </p>
      <span className="flex-1" />
      {(engine || returned || matching) && <button type="button" className={LINK_CLASS} onClick={() => onFilter({ journeyEngine: undefined, journeyReturned: undefined, journeyMatching: undefined })}>Clear filters</button>}
      <FilterMenu label="First AI engine" value={engine} onChange={value => onFilter({ journeyEngine: value || undefined })}
        options={[{ value: '', label: 'All engines' }, ...engineOptions.map(name => ({ value: name, label: name }))]} />
      <FilterMenu label="Came back" value={returned} onChange={value => onFilter({ journeyReturned: value || undefined })}
        options={[{ value: '', label: 'All visitors' }, { value: 'true', label: 'Came back' }, { value: 'false', label: 'No return yet' }]} />
      <FilterMenu label="Matched by" value={matching} onChange={value => onFilter({ journeyMatching: value || undefined })}
        options={[{ value: '', label: 'Network and browser' }, { value: JourneyKeyBases.ua, label: 'Browser only (groups)' }]} />
    </div>
  )
}

function VisitorTable({ projectName, data, groups, openKey, onToggle, onPage }: {
  projectName: string
  data: JourneysResponse
  /** Rows are browser versions, not visitors. */
  groups: boolean
  openKey: string | null
  onToggle: (key: string | null) => void
  onPage: (offset: number) => void
}) {
  const openOffPage = openKey !== null && !data.visitors.some(visitor => visitor.visitorKey === openKey)
  return (
    <>
      {groups && <Caution>{BROWSER_GROUP_NOTE}</Caution>}
      {openKey && openOffPage && (
        <div className="mb-6 border-y border-(--line-row) py-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-copy-14 text-secondary">This visitor is not on this page of the list</p>
            <Button size="sm" variant="outline" onClick={() => onToggle(null)}>Close</Button>
          </div>
          <VisitorDetail projectName={projectName} visitorKey={openKey} partialSources={data.partialSources} />
        </div>
      )}
      {data.visitors.length === 0 ? <p className="border-t border-(--line-control) py-10 text-copy-15 text-secondary">No visitors match these filters</p> : (
        <div className="stack-table overflow-x-auto">
          <table className="w-full table-fixed border-collapse" aria-label="AI-referred visitors">
            <thead>
              <tr className={HEAD_ROW}>
                <th scope="col" className={`w-[200px] ${HEAD_CELL}`}>First AI visit</th>
                <th scope="col" className={HEAD_CELL}>Landing page</th>
                <th scope="col" className={`w-[260px] ${HEAD_CELL}`}>Came back through</th>
                <th scope="col" className={`w-[80px] text-right ${HEAD_CELL}`}>Visits</th>
                <th scope="col" className={`w-[110px] text-right ${HEAD_CELL}`}>Last seen</th>
                <th scope="col" className="h-11 w-11"><span className="sr-only">Visits</span></th>
              </tr>
            </thead>
            <tbody>
              {data.visitors.map(visitor => {
                const open = visitor.visitorKey === openKey
                const aiVisit = visitor.visits.find(visit => visit.entryClass === 'ai')
                const panelId = `journey-visitor-${visitor.visitorKey}`
                const toggle = () => onToggle(open ? null : visitor.visitorKey)
                return (
                  <Fragment key={visitor.visitorKey}>
                    <tr className={rowClass(open)} onClick={rowClick(toggle)}>
                      <td className="pr-4">
                        <span className={ROW_NAME}>{visitor.firstAiEngine}</span>{' '}
                        <time dateTime={visitor.firstAiAt} className="text-copy-14 text-secondary">{formatSweepDay(visitor.firstAiAt)}</time>
                      </td>
                      <td data-label="Landing page" className="pr-4">
                        {aiVisit ? <span data-quote="" className="block truncate" title={aiVisit.landingPath}>{pathWithoutQuery(aiVisit.landingPath)}</span> : <span className="text-secondary">Not kept</span>}
                      </td>
                      <td data-label="Came back through" className="py-2 pr-4"><ReturnSummary visitor={visitor} /></td>
                      <td data-label="Visits" className="pr-4 text-right tabular-nums">{visitor.visitCount.toLocaleString()}</td>
                      <td data-label="Last seen" className="pr-4 text-right text-secondary"><time dateTime={visitor.lastSeenAt}>{formatSweepDay(visitor.lastSeenAt)}</time></td>
                      <td className="w-11">
                        <RowToggle open={open} controls={panelId} onToggle={toggle} label={`${visitor.firstAiEngine} visitor, first AI visit ${formatSweepInstant(visitor.firstAiAt)}`} />
                      </td>
                    </tr>
                    {open && (
                      <tr id={panelId} className="border-b border-(--line-row)">
                        <td colSpan={6} className="pb-6 pt-1 sm:pl-4">
                          <VisitorDetail projectName={projectName} visitorKey={visitor.visitorKey} partialSources={data.partialSources} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {(data.totalVisitors > data.limit || data.offset > 0) && (
        <div className="flex justify-end gap-2 pt-5">
          <Button variant="outline" className={PAGER_BUTTON} disabled={data.offset === 0} onClick={() => onPage(Math.max(0, data.offset - data.limit))}>Previous</Button>
          <Button variant="outline" className={PAGER_BUTTON} disabled={data.offset + data.limit >= data.totalVisitors} onClick={() => onPage(data.offset + data.limit)}>Next visitors</Button>
        </div>
      )}
    </>
  )
}

function VisitorDetail({ projectName, visitorKey, partialSources }: { projectName: string; visitorKey: string; partialSources: JourneyPartialSources }) {
  const [offset, setOffset] = useState(0)
  const [events, setEvents] = useState<JourneyEventFilter>(JourneyEventFilters.pages)
  const [openVisitId, setOpenVisitId] = useState<string | null>(null)
  const query = useQuery({
    ...getApiV1ProjectsByNameJourneysByVisitorKeyOptions({ client: heyClient, path: { name: projectName, visitorKey }, query: { limit: VISIT_PAGE_SIZE, offset, events } }),
    staleTime: 30_000,
    placeholderData: previous => previous,
  })
  if (query.isPending) return <Loading>Loading visits…</Loading>
  if (query.isError) return <ReadFailure what="this visitor's visits" error={query.error} retry={() => { void query.refetch() }} />
  const detail = query.data
  const { visitor } = detail
  const loadedAll = detail.offset + detail.visits.length >= detail.totalVisits
  const lastVisit = detail.visits.at(-1)
  const partialSource = loadedAll && lastVisit ? partialSources.find(source => source.sourceId === lastVisit.sourceId) : undefined
  return (
    <div className="space-y-4" role="region" aria-label="Visits by this visitor">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-copy-14 text-secondary">
        <span className="text-primary">{visitor.device}</span>
        <span aria-hidden="true">·</span>
        <span>{plural(detail.totalVisits, 'visit')}</span>
        <span aria-hidden="true">·</span>
        <span className="inline-flex items-center gap-1">
          {visitor.keyBasis === JourneyKeyBases.ua ? 'Matched by browser only' : 'Matched by network and browser'}
          <InfoTooltip placement="bottom" text={visitor.keyBasis === JourneyKeyBases.ua
            ? 'May combine people who use the same browser version.'
            : 'May combine people on one network, or split one person whose address changed.'} />
        </span>
      </p>
      {visitor.cappedDays > 0 && (
        <Caution>
          <span>Some requests are missing on {plural(visitor.cappedDays, 'day')}</span>
          <InfoTooltip placement="bottom" text={`At most ${JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY.toLocaleString()} requests per visitor are kept each day.`} />
        </Caution>
      )}

      <VisitTimeline visits={detail.visits} openId={openVisitId} events={detail.events} loading={query.isFetching}
        onToggle={id => { if (id) trackUiAction('journeys.visit_open'); setOpenVisitId(id) }}
        onToggleEvents={() => setEvents(events === JourneyEventFilters.pages ? JourneyEventFilters.all : JourneyEventFilters.pages)} />
      {partialSource && <p className="text-copy-14 text-secondary">Later visits are not recorded by {SOURCE_LABELS[partialSource.sourceType] ?? partialSource.sourceType}</p>}
      {(detail.totalVisits > detail.limit || detail.offset > 0) && (
        <div className="flex justify-end gap-2">
          <Button variant="outline" size="sm" disabled={detail.offset === 0 || query.isFetching} onClick={() => { setOffset(Math.max(0, detail.offset - detail.limit)); setOpenVisitId(null) }}>Earlier visits</Button>
          <Button variant="outline" size="sm" disabled={loadedAll || query.isFetching} onClick={() => { setOffset(detail.offset + detail.limit); setOpenVisitId(null) }}>Later visits</Button>
        </div>
      )}

      <Fold summary="Technical details">
        <dl className="max-w-[640px] space-y-2 [&_dd]:text-primary">
          <div><dt>Visitor key</dt><dd className="break-all text-label-13-mono">{visitor.visitorKey}</dd></div>
          <div><dt>Last recorded request</dt><dd><time dateTime={visitor.lastSeenAt}>{formatTimestamp(visitor.lastSeenAt)}</time></dd></div>
          <div><dt>User agent</dt><dd className="break-all text-label-13-mono">{visitor.userAgent ?? 'Not recorded'}</dd></div>
        </dl>
      </Fold>
    </div>
  )
}

/**
 * Visits top to bottom in time order. Each row says when, how the visit
 * arrived, where it landed and how many pages it saw; opening a visit lists
 * its pages. Requests are printed as recorded; the page never names what one
 * did.
 */
function VisitTimeline({ visits, openId, events, loading, onToggle, onToggleEvents }: {
  visits: JourneyDetailResponse['visits']
  openId: string | null
  events: JourneyEventFilter
  loading: boolean
  onToggle: (id: string | null) => void
  onToggleEvents: () => void
}) {
  return (
    <div className="stack-table overflow-x-auto">
      <table className="w-full table-fixed border-collapse" aria-label="Visits in time order">
        <thead>
          <tr className={HEAD_ROW}>
            <th scope="col" className={`w-[180px] ${NESTED_HEAD_CELL}`}>When</th>
            <th scope="col" className={`w-[220px] ${NESTED_HEAD_CELL}`}>Came from</th>
            <th scope="col" className={NESTED_HEAD_CELL}>Landing page</th>
            <th scope="col" className={`w-[80px] text-right ${NESTED_HEAD_CELL}`}>Pages</th>
            <th scope="col" className="h-9 w-11"><span className="sr-only">Pages opened</span></th>
          </tr>
        </thead>
        <tbody>
          {visits.map(visit => {
            const open = visit.id === openId
            const channel = visitChannel(visit)
            const toggle = () => onToggle(open ? null : visit.id)
            return (
              <Fragment key={visit.id}>
                <tr className={cn('group h-11 cursor-pointer border-b text-copy-14 text-primary', open ? 'border-transparent' : 'border-(--line-row)')} onClick={rowClick(toggle)}>
                  <td className="pr-4"><time dateTime={visit.startedAt} className={ROW_NAME}>{formatSweepInstant(visit.startedAt)}</time></td>
                  <td data-label="Came from" className="pr-4">
                    <span className={visit.entryClass === 'ai' ? 'font-medium' : undefined}>{visitName(visit)}</span>
                    {channel && <span className="text-secondary"> · {channel}</span>}
                  </td>
                  <td data-label="Landing page" className="pr-4"><span data-quote="" className="block truncate" title={visit.landingPath}>{pathWithoutQuery(visit.landingPath)}</span></td>
                  <td data-label="Pages" className="pr-4 text-right tabular-nums">{visit.pageCount.toLocaleString()}</td>
                  <td className="w-11"><RowToggle open={open} onToggle={toggle} label={`${visitName(visit)} visit, ${formatSweepInstant(visit.startedAt)}`} /></td>
                </tr>
                {open && (
                  <tr className="border-b border-(--line-row)">
                    <td colSpan={5} className="pb-4 pt-1 sm:pl-4">
                      <VisitPages visit={visit} events={events} loading={loading} onToggleEvents={onToggleEvents} />
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function VisitPages({ visit, events, loading, onToggleEvents }: {
  visit: JourneyDetailResponse['visits'][number]
  events: JourneyEventFilter
  loading: boolean
  onToggleEvents: () => void
}) {
  return (
    <div className="space-y-2">
      {visit.events.length === 0 ? <p className="text-copy-14 text-secondary">{events === JourneyEventFilters.pages ? 'No pages recorded for this visit' : 'No requests recorded for this visit'}</p> : (
        <ol aria-label={`${visitName(visit)} visit requests`} className="space-y-1">
          {visit.events.map((event, index) => (
            <li key={`${event.ts}:${index}`} className="flex items-baseline gap-3">
              <time dateTime={event.ts} className="w-20 shrink-0 text-copy-14 tabular-nums text-secondary">{timeOnly(event.ts)}</time>
              <span className="min-w-0 break-all text-copy-14 text-primary">
                {shownMethod(event.method) && <span className="text-secondary">{shownMethod(event.method)} </span>}{event.path}
              </span>
              {event.status !== null && event.status >= 400 && <span className="text-copy-14 tabular-nums text-caution">{event.status}</span>}
            </li>
          ))}
        </ol>
      )}
      <button type="button" disabled={loading} onClick={onToggleEvents} className={`disabled:opacity-50 ${LINK_CLASS}`}>
        {events === JourneyEventFilters.pages ? `Show all ${plural(visit.requestCount, 'request')}` : 'Show fewer requests'}
      </button>
    </div>
  )
}

function SummaryBreakdown({ summary }: { summary: JourneySummaryResponse }) {
  return (
    <div className="space-y-3">
      <p>{plural(summary.aiVisits, 'AI-referred visit')} started in this period, including visits from earlier visitors.</p>
      {summary.byEngine.length > 0 && (
        <table className="w-full max-w-md border-collapse text-copy-14" aria-label="Visitors by first AI engine">
          <thead><tr className={HEAD_ROW}><th scope="col" className={NESTED_HEAD_CELL}>First AI engine</th><th scope="col" className={`text-right ${NESTED_HEAD_CELL}`}>Visitors</th><th scope="col" className="h-9 text-right font-normal">Came back</th></tr></thead>
          <tbody className="text-primary">{summary.byEngine.map(item => <tr key={item.engine} className="h-10 border-b border-(--line-row)"><td className="pr-4">{item.engine}</td><td className="pr-4 text-right tabular-nums">{item.visitors.toLocaleString()}</td><td className="text-right tabular-nums">{item.returningVisitors.toLocaleString()}</td></tr>)}</tbody>
        </table>
      )}
      <p>Matching: {plural(summary.keyBasis.ipUa, 'visitor')} by network and browser, {plural(summary.keyBasis.ua, 'visitor')} by browser only. Visitor figures count only the first: one browser version can be many people.</p>
    </div>
  )
}

function CoverageNotes({ data }: { data: JourneysResponse }) {
  return (
    <div className="space-y-3">
      <p>Visitors are picked by their first AI visit, from {formatSweepInstant(data.windowStart)} to {formatSweepInstant(data.windowEnd)}. Their later visits show even after that.</p>
      <p>A new visit starts after {JOURNEY_VISIT_IDLE_MINUTES} minutes without requests. Requests count for {data.lookbackDays} days after an AI visit and are kept {data.retentionDays} days, up to {JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY.toLocaleString()} per visitor per UTC day.</p>
      <p>Visitors are inferred from server requests, not identified people, and a request does not prove a booking, sale or sign-up.</p>
      {data.partialSources.map(source => <p key={source.sourceId}><span className="font-medium text-primary">{SOURCE_LABELS[source.sourceType] ?? source.sourceType}:</span> {source.reason}</p>)}
    </div>
  )
}

/** Stored agent requests only. The API owns grouping, attribution, counts and coverage. */
function AgentRequests({ projectName, projectDomain, viewChoice }: { projectName: string; projectDomain?: string; viewChoice: ReactNode }) {
  const { search, update } = useJourneysSearch()
  const period = AGENT_PRESETS.find(preset => AGENT_PERIODS[preset] === search.agentHours) ?? '24h'
  const [windowEnd, setWindowEnd] = useState(() => new Date().toISOString())
  const [sourceId, setSourceId] = useState('')
  const [agent, setAgent] = useState<{ id: string; label: string } | null>(null)
  const [trust, setTrust] = useState<StoredAgentTrust | ''>('')
  const [targetKey, setTargetKey] = useState('')
  const [offset, setOffset] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [filterOptions, setFilterOptions] = useState<{ properties: AgentJourneyContext['properties']; sources: AgentJourneyContext['coverage']['sources'] }>({ properties: [], sources: [] })
  const selection: AgentJourneysQuery = {
    since: new Date(Date.parse(windowEnd) - Number(AGENT_PERIODS[period]) * 3_600_000).toISOString(),
    until: windowEnd,
    sourceId: sourceId || undefined,
    agentId: agent?.id,
    trust: trust || undefined,
    targetKey: targetKey || undefined,
  }
  const query = useQuery({
    ...getApiV1ProjectsByNameTrafficAgentJourneysOptions({ client: heyClient, path: { name: projectName }, query: { ...selection, limit: AGENT_PAGE_SIZE, offset } }),
    staleTime: 30_000,
  })
  const data = query.data
  // Keep full-project options during reads and errors, so changing one filter
  // cannot remove another filter's selected option while its request is pending.
  useEffect(() => {
    if (data) setFilterOptions({ properties: data.properties, sources: data.coverage.sources })
  }, [data])
  const properties = data?.properties ?? filterOptions.properties
  const sources = data?.coverage.sources ?? filterOptions.sources
  const resetPage = () => { setOffset(0); setSelectedId(null) }
  const filtered = Boolean(sourceId || trust || targetKey || agent)
  const filter = (change: () => void) => { trackUiFilterChange('other'); change(); resetPage() }

  return (
    <div>
      <PageHead line={[projectDomain, 'Requests AI assistants made for a person']} />
      <Toolbar period={(
        <PeriodMenu<AgentPeriod> label="Agent request time period" presets={AGENT_PRESETS} value={period} onChange={value => {
          if (value === period) return
          setWindowEnd(new Date().toISOString()); resetPage(); update({ agentHours: value === '24h' ? undefined : AGENT_PERIODS[value] })
        }} />
      )}>
        {viewChoice}
        {(sources.length > 1 || sourceId) && (
          <FilterMenu label="Source" value={sourceId} onChange={value => filter(() => setSourceId(value))}
            options={[{ value: '', label: 'All sources' }, ...sources.map(source => ({ value: source.sourceId, label: source.label }))]} />
        )}
        <FilterMenu label="Trust" value={trust} onChange={value => filter(() => setTrust(value as StoredAgentTrust | ''))}
          options={[{ value: '', label: 'All trust levels' }, ...STORED_TRUST_LEVELS.map(level => ({ value: level, label: TRUST_LABELS[level] }))]} />
        {(properties.length > 0 || targetKey) && <PropertyMenu properties={properties} value={targetKey} onChange={value => filter(() => setTargetKey(value))} />}
        {agent && <span className="text-copy-14 text-secondary">Only <span className="text-primary">{agent.label}</span></span>}
        {filtered && <button type="button" className={LINK_CLASS} onClick={() => filter(() => { setSourceId(''); setTrust(''); setTargetKey(''); setAgent(null) })}>Clear filters</button>}
      </Toolbar>

      {query.isPending ? <Loading rows={6}>Loading agent requests…</Loading>
        : query.isError ? <ReadFailure what="agent requests" error={query.error} retry={() => { void query.refetch() }} />
          : data ? (
            <>
              <AgentSummary context={data} />
              {data.journeys.length === 0 ? (
                <EmptyView title="No agent requests in this period">{filtered ? 'Try a longer period or clear filters' : 'Try a longer period'}</EmptyView>
              ) : (
                <section aria-label="Agent visits" className="mt-10 min-w-0">
                  <div className="mb-3 flex min-h-10 flex-wrap items-center gap-3">
                    <h3 className="text-heading-18 text-primary">Visits</h3>
                    <p role="status" className="text-copy-14 tabular-nums text-secondary">{(data.offset + 1).toLocaleString()} to {(data.offset + data.journeys.length).toLocaleString()} of {plural(data.totalJourneys, 'visit')}</p>
                  </div>
                  <div className="stack-table overflow-x-auto">
                    <table className="w-full table-fixed border-collapse" aria-label="Agent visits">
                      <thead>
                        <tr className={HEAD_ROW}>
                          <th scope="col" className={`w-[220px] ${HEAD_CELL}`}>Agent</th>
                          <th scope="col" className={`w-[140px] ${HEAD_CELL}`}>Trust</th>
                          <th scope="col" className={HEAD_CELL}>First page</th>
                          <th scope="col" className={`w-[170px] ${HEAD_CELL}`}>Started</th>
                          <th scope="col" className={`w-[100px] text-right ${HEAD_CELL}`}>Requests</th>
                          <th scope="col" className="h-11 w-11"><span className="sr-only">Details</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.journeys.map(journey => {
                          const expanded = selectedId === journey.id
                          const toggle = () => { if (!expanded) trackUiAction('journeys.agent_open'); setSelectedId(expanded ? null : journey.id) }
                          return (
                            <Fragment key={journey.id}>
                              <tr className={rowClass(expanded)} onClick={rowClick(toggle)}>
                                <td className="pr-4"><span className={ROW_NAME}>{journey.product}</span></td>
                                <td data-label="Trust" className="pr-4">
                                  {journey.trustLevels.map(level => <span key={level} className={`block ${TRUST_TONES[level]}`}>{TRUST_LABELS[level]}</span>)}
                                </td>
                                <td data-label="First page" className="pr-4"><span data-quote="" className="block truncate" title={`${journey.firstHost ?? ''}${journey.firstPath}`}>{journey.firstPath}</span></td>
                                <td data-label="Started" className="pr-4 text-secondary"><time dateTime={journey.startedAt}>{formatSweepInstant(journey.startedAt)}</time></td>
                                <td data-label="Requests" className="pr-4 text-right tabular-nums">{journey.requestCount.toLocaleString()}{journey.errorCount > 0 && <span className="block text-copy-14 text-caution">{plural(journey.errorCount, 'error')}</span>}</td>
                                <td className="w-11"><RowToggle open={expanded} controls={`agent-sequence-${journey.id}`} onToggle={toggle} label={`${journey.product} visit starting ${formatSweepInstant(journey.startedAt)}`} /></td>
                              </tr>
                              {expanded && (
                                <tr className="border-b border-(--line-row)">
                                  <td colSpan={6} className="pb-6 pt-1 sm:pl-4">
                                    <AgentSequence projectName={projectName} journey={journey} selection={{ ...selection, since: data.windowStart, until: data.windowEnd }} onSelectAgent={() => filter(() => setAgent({ id: journey.agentId, label: journey.product }))} />
                                  </td>
                                </tr>
                              )}
                            </Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              )}
              {(data.totalJourneys > data.limit || data.offset > 0) && <div className="flex justify-end gap-2 pt-5">
                <Button variant="outline" className={PAGER_BUTTON} disabled={data.offset === 0 || query.isFetching} onClick={() => { setOffset(Math.max(0, data.offset - data.limit)); setSelectedId(null) }}>Previous</Button>
                <Button variant="outline" className={PAGER_BUTTON} disabled={data.offset + data.limit >= data.totalJourneys || query.isFetching} onClick={() => { setOffset(data.offset + data.limit); setSelectedId(null) }}>Next agent visits</Button>
              </div>}
              <Fold summary="About this data" className="mt-10"><AgentCoverage context={data} /></Fold>
            </>
          ) : null}
    </div>
  )
}

function AgentSummary({ context }: { context: AgentJourneyContext & { totalJourneys: number; observedRequests: number } }) {
  const fake = context.coverage.likelyFakeRequests
  return (
    <div className="space-y-4">
      <dl className={FIGURES}>
        <Figure label="Agent visits" help="Requests an AI assistant made for a person, grouped when they come close together.">{context.totalJourneys.toLocaleString()}</Figure>
        <Figure label="Requests">{context.observedRequests.toLocaleString()}</Figure>
        {fake !== null && fake > 0 && <Figure label="Fake, not shown" help={LIKELY_FAKE_HELP}>{fake.toLocaleString()}</Figure>}
      </dl>
      {!context.coverage.recordingEnabled && <Caution>Recording is off on this instance</Caution>}
      {context.coverage.cappedSourceDays.length > 0 && <Caution>Some requests are missing: a source reached its daily limit</Caution>}
    </div>
  )
}

function AgentSequence({ projectName, journey, selection, onSelectAgent }: { projectName: string; journey: AgentJourney; selection: AgentJourneysQuery; onSelectAgent: () => void }) {
  const [offset, setOffset] = useState(0)
  const query = useQuery({
    ...getApiV1ProjectsByNameTrafficAgentJourneysByJourneyIdOptions({ client: heyClient, path: { name: projectName, journeyId: journey.id }, query: { ...selection, limit: REQUEST_PAGE_SIZE, offset } }),
    staleTime: 30_000,
  })
  return (
    <div id={`agent-sequence-${journey.id}`} role="region" aria-label={`${journey.product} requests`} className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {query.data && query.data.events.length > 0 ? <TrustReasons operator={journey.operator} events={query.data.events} /> : <span />}
        <Button size="sm" variant="outline" onClick={onSelectAgent}>Only {journey.product}</Button>
      </div>
      {query.isPending ? <Loading>Loading requests…</Loading>
        : query.isError ? <ReadFailure what="these requests" error={query.error} retry={() => { void query.refetch() }} />
          : (
            <>
              {query.data.events.length === 0 ? <p className="text-copy-14 text-secondary">No recorded requests on this page</p> : (
                <div className="stack-table overflow-x-auto">
                  <table className="w-full table-fixed border-collapse" aria-label={`${journey.product} recorded requests`}>
                    <thead>
                      <tr className={HEAD_ROW}>
                        <th scope="col" className={`w-[130px] ${NESTED_HEAD_CELL}`}>Time</th>
                        <th scope="col" className={NESTED_HEAD_CELL}>Request</th>
                        {query.data.scope.mode === 'advanced' && <th scope="col" className={`w-[200px] ${NESTED_HEAD_CELL}`}>Property</th>}
                        <th scope="col" className={`w-[120px] text-right ${NESTED_HEAD_CELL}`}>Latency</th>
                        <th scope="col" className="h-9 w-[110px] text-right font-normal">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {query.data.events.map(event => (
                        <tr key={event.id} className="h-10 border-b border-(--line-row) text-copy-14 text-primary">
                          <td className="py-2 pr-4 align-top tabular-nums text-secondary"><time dateTime={event.ts}>{new Date(event.ts).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time></td>
                          <td data-label="Request" className="break-all py-2 pr-4 align-top">{shownMethod(event.method) && <span className="text-secondary">{shownMethod(event.method)} </span>}<span className="text-secondary">{event.host ?? ''}</span>{event.path}</td>
                          {query.data.scope.mode === 'advanced' && <td data-label="Property" className="py-2 pr-4 align-top">{event.targetKey ? query.data.properties.find(property => property.key === event.targetKey)?.label ?? event.targetKey : ATTRIBUTION_LABELS[event.attribution]}</td>}
                          <td data-label="Latency" className="py-2 pr-4 text-right align-top tabular-nums text-secondary">{event.latencyMs === null ? 'Not recorded' : `${event.latencyMs} ms`}</td>
                          <td data-label="Status" className={cn('py-2 text-right align-top tabular-nums', event.status !== null && event.status >= 400 ? 'text-caution' : 'text-secondary')}>{event.status ?? 'Not recorded'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {(query.data.totalEvents > query.data.limit || query.data.offset > 0) && (
                <div className="flex justify-end gap-2">
                  <Button variant="outline" size="sm" disabled={query.data.offset === 0 || query.isFetching} onClick={() => setOffset(Math.max(0, query.data!.offset - query.data!.limit))}>Earlier requests</Button>
                  <Button variant="outline" size="sm" disabled={query.data.offset + query.data.limit >= query.data.totalEvents || query.isFetching} onClick={() => setOffset(query.data!.offset + query.data!.limit)}>Later requests</Button>
                </div>
              )}
            </>
          )}
    </div>
  )
}

/** The trust level and its reasons for the requests on this page, as the API stored them. */
function TrustReasons({ operator, events }: { operator: string; events: AgentJourneyEvent[] }) {
  const groups = new Map<StoredAgentTrust, Set<AgentTrustReason>>()
  for (const event of events) {
    const reasons = groups.get(event.trust) ?? new Set<AgentTrustReason>()
    for (const reason of event.trustReasons) reasons.add(reason)
    groups.set(event.trust, reasons)
  }
  return (
    <ul className="space-y-1 text-copy-14">
      {[...groups].map(([level, reasons]) => (
        <li key={level}><span className={TRUST_TONES[level]}>{TRUST_LABELS[level]}</span><span className="text-secondary">: {[...reasons].map(reason => trustReasonLabel(reason, operator)).join(' · ')}</span></li>
      ))}
    </ul>
  )
}

function AgentCoverage({ context }: { context: AgentJourneyContext }) {
  return (
    <div className="max-w-[640px] space-y-3">
      <p>{formatSweepInstant(context.windowStart)} to {formatSweepInstant(context.windowEnd)}. Agent visits are limited to this period.</p>
      <p>Requests are kept {context.coverage.retentionDays} days, up to {context.coverage.dailyEventLimit.toLocaleString()} per source per day. An agent visit ends after {context.coverage.idleMinutes} minutes without requests, and one network address can combine different tasks.</p>
      {context.scope.planRevision !== null && <p>Property attribution uses URL matches in plan revision {context.scope.planRevision}.</p>}
      <p>These requests do not show the person’s task, market, tracked query, query class or model.</p>
      <ul className="list-disc space-y-1 pl-5">{context.coverage.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul>
      {context.coverage.cappedSourceDays.map(cap => <p key={`${cap.sourceId}:${cap.day}`}>Daily limit reached: {context.coverage.sources.find(source => source.sourceId === cap.sourceId)?.label ?? cap.sourceId}, {cap.day} (UTC).</p>)}
      {context.coverage.sources.map(source => <div key={source.sourceId}><p className="font-medium text-primary">{source.label}</p><ul className="list-disc space-y-1 pl-5">{source.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}</ul></div>)}
    </div>
  )
}
