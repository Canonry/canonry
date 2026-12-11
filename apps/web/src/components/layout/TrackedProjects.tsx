import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, ChevronDown, ChevronRight, Search, X } from 'lucide-react'

import type { DashboardVm } from '../../view-models.js'
import { Button } from '../ui/button.js'

export interface ProjectScroll {
  top: number
  name: string | null
}

export function TrackedProjects({ projects, currentProjectName, collapsed, onToggle, scrollPosition }: {
  projects: DashboardVm['projects']
  currentProjectName: string | null
  collapsed: boolean
  onToggle: () => void
  scrollPosition: RefObject<ProjectScroll | null>
}) {
  const panelId = useId()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const matches = query ? projects.filter(({ project }) =>
    [project.displayName, project.name, project.canonicalDomain].some(value => value?.toLowerCase().includes(query)),
  ) : projects

  // Keep the unfiltered position across disclosure and dialog remounts. Scroll
  // only this list, never the page or the surrounding short-screen navigation.
  useLayoutEffect(() => {
    const region = list.current
    if (!region || collapsed || !region.clientHeight) return
    const saved = scrollPosition.current
    region.scrollTop = query ? 0 : saved?.top ?? 0
    if (query || saved?.name === currentProjectName) return
    const current = region.querySelector<HTMLElement>('[aria-current]')
    if (!current) return
    const top = current.offsetTop
    const bottom = top + current.offsetHeight
    if (top < region.scrollTop) region.scrollTop = top
    else if (bottom > region.scrollTop + region.clientHeight) region.scrollTop = bottom - region.clientHeight
  }, [collapsed, currentProjectName, query, scrollPosition])

  const Chevron = collapsed ? ChevronRight : ChevronDown
  return (
    <nav aria-label="Tracked projects" className="tracked-projects">
      <Button type="button" variant="ghost" size="sm" className="w-full shrink-0 justify-between px-2"
        aria-expanded={!collapsed} aria-controls={panelId} onClick={onToggle}>
        Tracked projects
        <Chevron className="size-4" aria-hidden="true" />
      </Button>
      <div id={panelId} hidden={collapsed} className="tracked-panel">
        <div className="tracked-search">
          <Search className="size-3.5 shrink-0" aria-hidden="true" />
          <input ref={input} type="search" aria-label="Search projects" placeholder="Search projects"
            autoComplete="off" value={search} onChange={event => setSearch(event.target.value)} />
          {search && (
            <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0"
              aria-label="Clear search" onClick={() => { setSearch(''); input.current?.focus() }}>
              <X className="size-4" aria-hidden="true" />
            </Button>
          )}
        </div>
        <div className="tracked-results" ref={list} onScroll={event => {
          if (!query && !collapsed && event.currentTarget.clientHeight) scrollPosition.current = { top: event.currentTarget.scrollTop, name: currentProjectName }
        }}>
          {matches.length === 0 && <p role="status" className="px-2 py-3 text-copy-13 text-secondary">No matching projects</p>}
          {matches.map(({ project, visibilitySummary, queryCounts }) => {
            const selected = currentProjectName === project.name
            const label = project.displayName || project.name
            const status = queryCounts.total > queryCounts.citationNotMeasured
              ? `${visibilitySummary.label} · ${visibilitySummary.value}`
              : undefined
            return (
              <Link key={project.id} to="/projects/$projectName" params={{ projectName: project.name }}
                className="sidebar-project" aria-current={selected ? 'page' : undefined}
                title={`${label} · ${project.canonicalDomain}`} aria-description={status}>
                <span className={status ? `sidebar-dot sidebar-dot-${visibilitySummary.tone}` : 'sidebar-dot'} title={status} aria-hidden="true" />
                <span className="min-w-0 flex-1 wrap-anywhere lg:truncate">{label}</span>
                {selected && <Check className="size-4 shrink-0" aria-hidden="true" />}
              </Link>
            )
          })}
        </div>
      </div>
    </nav>
  )
}
