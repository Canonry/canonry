import { useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref, type RefObject } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, ChevronDown, ChevronRight, ChevronsUpDown, Search, X } from 'lucide-react'

import type { DashboardVm } from '../../view-models.js'
import { ProjectMark } from '../shared/ProjectMark.js'
import { Button } from '../ui/button.js'

export interface ProjectScroll {
  top: number
  name: string | null
}

export type ProjectSearch = { open: (opener?: HTMLButtonElement) => void }

export function TrackedProjects({ projects, currentProjectName, compactIndex, searchRef, collapsed: preference, onToggle, scrollPosition }: {
  projects: DashboardVm['projects']
  currentProjectName: string | null
  compactIndex?: number
  searchRef?: Ref<ProjectSearch>
  collapsed: boolean
  onToggle: () => void
  scrollPosition: RefObject<ProjectScroll | null>
}) {
  const panelId = useId()
  const input = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [choosing, setChoosing] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const current = compactIndex !== undefined ? projects[compactIndex]?.project : undefined
  const collapsed = current ? !choosing : preference
  useImperativeHandle(searchRef, () => ({
    open(button) {
      opener.current = button ?? trigger.current
      if (choosing) input.current?.focus()
      else setChoosing(true)
    },
  }), [choosing])
  useLayoutEffect(() => {
    if (current && choosing) input.current?.focus()
  }, [choosing, current?.name])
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
    <nav aria-label="Tracked projects" className="tracked-projects" data-project-picker-open={current && choosing ? '' : undefined} onKeyDown={event => {
      if (event.key === 'Escape' && current && choosing) {
        event.preventDefault()
        event.stopPropagation()
        setChoosing(false)
        const source = opener.current
        if (source?.isConnected) source.focus()
        else trigger.current?.focus()
      }
    }}>
      {current && <span className="mb-2.5 px-2.5 text-label-12 text-secondary">Project</span>}
      <Button ref={trigger} type="button" variant={current ? 'secondary' : 'ghost'} size="sm"
        className={current ? 'h-10 w-full shrink-0 justify-start gap-1.5 px-1.5 text-label-13-strong' : 'w-full shrink-0 justify-between px-2'}
        aria-label={current ? `Switch project, current project ${current.displayName || current.name}` : undefined}
        aria-expanded={!collapsed} aria-controls={panelId} onClick={current ? () => {
          opener.current = trigger.current
          setChoosing(!choosing)
        } : onToggle}>
        {current && compactIndex !== undefined ? <>
          <ProjectMark compact label={current.displayName || current.name} index={compactIndex} />
          <span className="flex-1 truncate text-left">{current.displayName || current.name}</span>
          <ChevronsUpDown className="size-4 shrink-0 text-secondary" aria-hidden="true" />
        </> : <>Tracked projects<Chevron className="size-4" aria-hidden="true" /></>}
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
            const selected = (current?.name ?? currentProjectName) === project.name
            const label = project.displayName || project.name
            const status = queryCounts.total > queryCounts.citationNotMeasured
              ? `${visibilitySummary.label} · ${visibilitySummary.value}`
              : undefined
            return (
              <Link key={project.id} to="/projects/$projectName" params={{ projectName: project.name }}
                className="sidebar-project" aria-current={selected ? (currentProjectName ? 'page' : 'true') : undefined}
                onClick={() => { if (current) { setChoosing(false); trigger.current?.focus() } }}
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
