import { useEffect, useState, type ReactNode } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Activity,
  Bot,
  ChartSpline,
  ChevronDown,
  CircleDollarSign,
  Earth,
  Gauge,
  History,
  Link2,
  ListChecks,
  MapPin,
  MousePointerClick,
  Route,
  Server,
  Settings2,
  Target,
  Users,
} from 'lucide-react'
import { UserRoles } from '@canonry/canonry-contracts'
import { getEmbedConfig, isPublicDemo } from '../../api.js'
import type { AccountState } from '../../contexts/account-context.js'
import { effectiveEmbedProjectTabs, embedQueryLimit, isEmbedProjectTabAllowed } from '../../embed.js'
import { carryVisibilitySearch } from '../../lib/measurement-view-url.js'
import { menuOf, readMenuOrder, subscribeMenuOrder } from '../../lib/menu-order.js'
import type { ProjectPageTab } from '../../pages/ProjectPage.js'

export type ProjectTabItem = { key: ProjectPageTab; label: string; href: string }

/**
 * The project sections in tab-row order. The row keeps the sections an
 * operator returns to, AI Visibility first and Queries last; the rest open
 * from More, and a narrow panel moves the row's later sections into More too.
 * `key` is a wire value for embed allowlists and saved URLs. Journeys reads
 * private visitor evidence, so view-only accounts never get it, and it is
 * absent from the embed allowlist, so embeds drop it too.
 */
export function projectSectionTabs(projectTabBase: string, { journeys }: { journeys: boolean }): { primary: ProjectTabItem[]; overflow: ProjectTabItem[] } {
  return {
    primary: [
      { key: 'overview', label: 'AI Visibility', href: projectTabBase },
      { key: 'seo-data', label: 'SEO', href: `${projectTabBase}/seo-data` },
      { key: 'search-console', label: 'Search engines', href: `${projectTabBase}/search-console` },
      // `agent-readiness` is the route and embed token; the retired `/technical-aeo`
      // route redirects here, and embeds that still list `technical-aeo` keep the tab.
      { key: 'agent-readiness', label: 'Agent Readiness', href: `${projectTabBase}/agent-readiness` },
      { key: 'activity', label: 'Activity', href: `${projectTabBase}/activity` },
      ...(journeys ? [{ key: 'journeys' as const, label: 'Journeys', href: `${projectTabBase}/journeys` }] : []),
      { key: 'traffic', label: 'Server traffic', href: `${projectTabBase}/traffic` },
      { key: 'competitors', label: 'Competitors', href: `${projectTabBase}/competitors` },
      { key: 'queries', label: 'Queries', href: `${projectTabBase}/queries` },
    ],
    overflow: [
      { key: 'opportunities', label: 'Opportunities', href: `${projectTabBase}/opportunities` },
      { key: 'conversions', label: 'Conversions', href: `${projectTabBase}/conversions` },
      { key: 'local', label: 'Local presence', href: `${projectTabBase}/local` },
      { key: 'backlinks', label: 'Backlinks', href: `${projectTabBase}/backlinks` },
      { key: 'history', label: 'Change history', href: `${projectTabBase}/history` },
    ],
  }
}

// Both the workspace shortcuts and the current project use the same access
// checks. Only the embedded tab row can include the client query editor.
export function projectNavigation(name: string, { account, canWrite }: Pick<AccountState, 'account' | 'canWrite'>) {
  const base = `/projects/${encodeURIComponent(name)}`
  const embed = getEmbedConfig()
  const allow = effectiveEmbedProjectTabs(embed)
  const queryLimit = embedQueryLimit(embed)
  const sections = projectSectionTabs(base, { journeys: account?.role !== UserRoles.viewer })
  const items = sections.primary.filter(item => isEmbedProjectTabAllowed(item.key, allow))
  if (queryLimit !== undefined) items.push({ key: 'client-queries', label: 'Queries', href: `${base}/client-queries` })
  const overflowItems = sections.overflow.filter(item => isEmbedProjectTabAllowed(item.key, allow))
  const canViewProjectSettings = (canWrite || !!embed || isPublicDemo()) && isEmbedProjectTabAllowed('settings', allow)
  const settings = canViewProjectSettings
    ? { key: 'settings' as const, label: embed ? 'Settings' : 'Project settings', href: `${base}/settings` }
    : null
  if (settings && !embed) overflowItems.push(settings)
  return { items, overflowItems, settingsItem: embed ? settings : null, canViewProjectSettings, queryLimit }
}

export const sectionIcons: Partial<Record<ProjectPageTab, typeof ChartSpline>> = {
  overview: ChartSpline,
  opportunities: Target,
  'search-console': Earth,
  'seo-data': Gauge,
  activity: Activity,
  'agent-readiness': Bot,
  journeys: Route,
  traffic: Server,
  competitors: Users,
  queries: ListChecks,
  conversions: CircleDollarSign,
  settings: Settings2,
  local: MapPin,
  backlinks: Link2,
  history: History,
}

// A market by itself is a valid query scope. The optional market
// intersection on a property report is not a query administration filter.
export function sectionSearch(key: ProjectPageTab, previous: Record<string, unknown>) {
  const search = carryVisibilitySearch(previous)
  return key === 'queries' ? { ...search, measurementMarketKey: undefined } : search
}

export function SidebarMore({ label, active, children }: { label: string; active: boolean; children: ReactNode }) {
  return (
    <details className="group" open={active} onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return
      event.stopPropagation()
      event.currentTarget.open = false
      event.currentTarget.querySelector('summary')?.focus()
    }}>
      <summary className="sidebar-link cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <ChevronDown className="sidebar-icon -rotate-90 group-open:rotate-0" aria-hidden="true" />{label}
      </summary>
      <div className="sidebar-group ml-2 border-l border-default pl-1">{children}</div>
    </details>
  )
}

export function ProjectSidebarLinks({ items, overflowItems, activeTab }: {
  items: ProjectTabItem[]
  overflowItems: ProjectTabItem[]
  activeTab?: ProjectPageTab
}) {
  const [savedOrder, setSavedOrder] = useState(() => readMenuOrder())
  useEffect(() => subscribeMenuOrder(() => setSavedOrder(readMenuOrder())), [])

  const sections = [...items, ...overflowItems]
  const byKey = new Map(sections.map(item => [item.key, item]))
  const ordered = menuOf(sections.map(item => item.key), savedOrder)
  const mainItems = ordered.main.map(k => byKey.get(k as ProjectPageTab)).filter((v): v is ProjectTabItem => Boolean(v))
  const moreItems = ordered.more.map(k => byKey.get(k as ProjectPageTab)).filter((v): v is ProjectTabItem => Boolean(v))
  const settingsItem = ordered.settings ? byKey.get(ordered.settings as ProjectPageTab) : undefined

  const link = (item: ProjectTabItem) => {
    const Icon = sectionIcons[item.key] ?? MousePointerClick
    const active = item.key === activeTab
    return <Link key={item.key} to={item.href} search={activeTab ? previous => sectionSearch(item.key, previous) : undefined}
      className={active ? 'sidebar-link sidebar-link-active' : 'sidebar-link'}
      activeOptions={{ exact: true }} aria-current={active ? 'page' : undefined}>
      <Icon className="sidebar-icon" aria-hidden="true" />{item.label}
    </Link>
  }
  return (
    <nav aria-label="Project sections" className="sidebar-group">
      {mainItems.map(link)}
      {moreItems.length > 0 && <SidebarMore label="More reports" active={moreItems.some(item => item.key === activeTab)}>
        {moreItems.map(link)}
      </SidebarMore>}
      {settingsItem && link(settingsItem)}
    </nav>
  )
}
