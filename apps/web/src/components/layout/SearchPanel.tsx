import { useEffect, useMemo, useRef, useState, type ComponentType, type RefObject } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import {
  Activity,
  Bot,
  ChartSpline,
  CircleDollarSign,
  Earth,
  Gauge,
  History,
  Link2,
  ListChecks,
  MapPin,
  MessageSquareText,
  MousePointerClick,
  Route,
  Search,
  Server,
  Settings2,
  Users,
} from 'lucide-react'
import {
  getApiV1ProjectsByNameQueriesOptions,
  getApiV1ProjectsOptions,
} from '@canonry/canonry-api-client/react-query'
import type { QueryDto } from '@canonry/canonry-contracts'

import { heyClient, isEmbed, type ApiProject } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { projectSections } from '../../router/sections.js'
import type { ProjectPageTab } from '../../pages/ProjectPage.js'
import type { DashboardVm } from '../../view-models.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'
import { projectNavigation, type ProjectTabItem } from './ProjectSidebarLinks.js'
import { ProjectInitialsBadge } from './TrackedProjects.js'

const SEARCH_PAGE_ORDER: readonly ProjectPageTab[] = [
  'overview',
  'search-console',
  'queries',
  'activity',
  'settings',
  'agent-readiness',
  'seo-data',
  'competitors' as ProjectPageTab,
  'traffic',
  'journeys',
  'conversions',
  'local',
  'backlinks',
  'history',
]

const PAGE_ICONS: Partial<Record<ProjectPageTab, ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>>> = {
  overview: ChartSpline,
  'search-console': Earth,
  'seo-data': Gauge,
  activity: Activity,
  'agent-readiness': Bot,
  journeys: Route,
  traffic: Server,
  queries: ListChecks,
  conversions: CircleDollarSign,
  local: MapPin,
  backlinks: Link2,
  history: History,
  settings: Settings2,
}

const MAX_PROJECTS_EMPTY = 5
const MAX_PROJECTS_MATCH = 6
const MAX_PAGES_EMPTY = 5
const MAX_PAGES_MATCH = 6
const MAX_QUERY_HITS = 8
const MIN_QUERY_CHARS = 3

type ProjectEntry = {
  id: string
  name: string
  displayName: string | null
  canonicalDomain: string
}

function normalizeProjectList(
  projects?: DashboardVm['projects'] | readonly ApiProject[],
): ProjectEntry[] {
  if (!projects) return []
  return projects.map(entry => {
    const p = 'project' in entry ? entry.project : entry
    return {
      id: p.id,
      name: p.name,
      displayName: p.displayName ?? null,
      canonicalDomain: p.canonicalDomain,
    }
  })
}

export interface SearchPanelProps {
  open?: boolean
  onOpenChange?: (open: boolean) => void
  projects?: DashboardVm['projects'] | readonly ApiProject[]
  currentProjectName?: string | null
  activeProject?: { name: string; displayName?: string | null } | null
  returnFocusTo?: RefObject<HTMLElement | null>
}

export function SearchPanel({
  open: controlledOpen,
  onOpenChange,
  projects: providedProjects,
  currentProjectName,
  activeProject,
  returnFocusTo,
}: SearchPanelProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false)
  const open = controlledOpen ?? uncontrolledOpen
  const [searchText, setSearchText] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)
  const navigate = useNavigate()
  const { account, canWrite } = useAccount()

  const setOpen = (next: boolean) => {
    if (next && !open) {
      const active = document.activeElement
      openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null
    }
    if (controlledOpen === undefined) setUncontrolledOpen(next)
    onOpenChange?.(next)
  }

  useEffect(() => {
    if (isEmbed()) return
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen(!open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  useEffect(() => {
    if (!open) return
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    enabled: open && providedProjects === undefined,
    staleTime: 60_000,
  })

  const projects = useMemo(
    () => normalizeProjectList(providedProjects ?? projectsQuery.data),
    [providedProjects, projectsQuery.data],
  )

  const trimmed = searchText.trim()
  const q = trimmed.toLowerCase()

  const projectMatches = useMemo(() => {
    const filtered = q
      ? projects.filter(p =>
          [p.displayName, p.name, p.canonicalDomain].some(value =>
            value?.toLowerCase().includes(q),
          ),
        )
      : projects
    return filtered.slice(0, q ? MAX_PROJECTS_MATCH : MAX_PROJECTS_EMPTY)
  }, [projects, q])

  const targetProject = useMemo(() => {
    if (currentProjectName) {
      const found = projects.find(p => p.name === currentProjectName)
      if (found) return found
    }
    if (activeProject) {
      const found = projects.find(p => p.name === activeProject.name)
      if (found) return found
      return {
        id: activeProject.name,
        name: activeProject.name,
        displayName: activeProject.displayName ?? null,
        canonicalDomain: '',
      }
    }
    return projects[0] ?? null
  }, [activeProject, currentProjectName, projects])

  const pageMatches = useMemo(() => {
    if (!targetProject) return []
    const nav = projectNavigation(targetProject.name, { account, canWrite })
    const allAllowed = [...nav.items, ...nav.overflowItems]
    const byKey = new Map<string, ProjectTabItem>()
    for (const item of allAllowed) {
      if (item.key in projectSections) byKey.set(item.key, item)
    }

    const ordered: ProjectTabItem[] = []
    for (const key of SEARCH_PAGE_ORDER) {
      const found = byKey.get(key)
      if (found) ordered.push(found)
    }
    for (const item of allAllowed) {
      if (item.key in projectSections && !ordered.some(existing => existing.key === item.key)) {
        ordered.push(item)
      }
    }

    const filtered = q
      ? ordered.filter(item => item.label.toLowerCase().includes(q))
      : ordered
    return filtered.slice(0, q ? MAX_PAGES_MATCH : MAX_PAGES_EMPTY)
  }, [account, canWrite, q, targetProject])

  const shouldSearchQueries = open && trimmed.length >= MIN_QUERY_CHARS && projects.length > 0
  const queryLists = useQueries({
    queries: shouldSearchQueries
      ? projects.map(project => ({
          ...getApiV1ProjectsByNameQueriesOptions({
            client: heyClient,
            path: { name: project.name },
          }),
          staleTime: 60_000,
        }))
      : [],
  })

  const queriesLoading = shouldSearchQueries && queryLists.some(result => result.isLoading)

  const queryMatches = useMemo(() => {
    if (!shouldSearchQueries) return []
    const hits: Array<{ id: string; query: string; projectName: string; projectLabel: string }> = []
    for (let i = 0; i < projects.length; i++) {
      const project = projects[i]!
      const data = queryLists[i]?.data as QueryDto[] | undefined
      if (!data) continue
      const projectLabel = project.displayName || project.name
      for (const entry of data) {
        if (entry.query.toLowerCase().includes(q)) {
          hits.push({
            id: entry.id,
            query: entry.query,
            projectName: project.name,
            projectLabel,
          })
          if (hits.length >= MAX_QUERY_HITS) return hits
        }
      }
    }
    return hits
  }, [projects, q, queryLists, shouldSearchQueries])

  const closeAndNavigate = (to: string, search?: Record<string, string>) => {
    setOpen(false)
    void navigate({ to, search })
  }

  const targetProjectLabel = targetProject ? targetProject.displayName || targetProject.name : null
  const noMatches =
    projectMatches.length === 0
    && pageMatches.length === 0
    && (!shouldSearchQueries || (!queriesLoading && queryMatches.length === 0))

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent
        className="sheet p-0"
        onOpenAutoFocus={event => {
          event.preventDefault()
          inputRef.current?.focus()
        }}
        onCloseAutoFocus={event => {
          const target = returnFocusTo?.current ?? openerRef.current
          if (target?.isConnected) {
            event.preventDefault()
            target.focus()
          }
        }}
      >
        <SheetHeader className="border-b border-(--line-row) px-6 py-4 pr-12">
          <SheetTitle className="text-heading-18 text-primary">Search</SheetTitle>
          <SheetDescription className="sr-only">
            Search projects, pages and queries
          </SheetDescription>
        </SheetHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="find wide flex h-12 w-full items-center gap-3 rounded-lg border border-(--line-control) px-3.5 text-secondary focus-within:border-(--you)">
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              placeholder="Projects, pages and queries"
              aria-label="Search projects, pages and queries"
              autoComplete="off"
              value={searchText}
              onChange={event => setSearchText(event.target.value)}
              className="h-full min-w-0 flex-1 bg-transparent text-copy-15 text-primary outline-none placeholder:text-secondary"
            />
          </div>

          <div className="mt-6 space-y-6">
            {projectMatches.length > 0 && (
              <section aria-label="Projects">
                <h3 className="mb-2 text-label-13 font-medium text-secondary">Projects</h3>
                <div className="hits flex flex-col">
                  {projectMatches.map(project => {
                    const label = project.displayName || project.name
                    return (
                      <button
                        key={project.id}
                        type="button"
                        onClick={() =>
                          closeAndNavigate(`/projects/${encodeURIComponent(project.name)}`)
                        }
                        className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-(--you)"
                      >
                        <ProjectInitialsBadge label={label} />
                        <span className="min-w-0 truncate">{label}</span>
                        {project.canonicalDomain && (
                          <span className="quiet ml-auto shrink-0 truncate text-copy-14 font-normal text-secondary">
                            {project.canonicalDomain}
                          </span>
                        )}
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {targetProject && targetProjectLabel && pageMatches.length > 0 && (
              <section aria-label={`In ${targetProjectLabel}`}>
                <h3 className="mb-2 text-label-13 font-medium text-secondary">
                  In {targetProjectLabel}
                </h3>
                <div className="hits flex flex-col">
                  {pageMatches.map(page => {
                    const Icon =
                      PAGE_ICONS[page.key] ??
                      ((page.key as string) === 'competitors' ? Users : MousePointerClick)
                    return (
                      <button
                        key={page.key}
                        type="button"
                        onClick={() => closeAndNavigate(page.href)}
                        className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-(--you)"
                      >
                        <Icon className="size-[18px] shrink-0 text-secondary" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">{page.label}</span>
                      </button>
                    )
                  })}
                </div>
              </section>
            )}

            {shouldSearchQueries && (queriesLoading || queryMatches.length > 0) && (
              <section aria-label="Queries">
                <h3 className="mb-2 text-label-13 font-medium text-secondary">Queries</h3>
                {queriesLoading && queryMatches.length === 0 ? (
                  <p role="status" className="text-copy-14 text-secondary">
                    Searching queries…
                  </p>
                ) : (
                  <div className="hits flex flex-col">
                    {queryMatches.map(hit => (
                      <button
                        key={`${hit.projectName}:${hit.id}`}
                        type="button"
                        onClick={() =>
                          closeAndNavigate(
                            `/projects/${encodeURIComponent(hit.projectName)}/queries`,
                            { trackingQueryId: hit.id },
                          )
                        }
                        className="flex min-h-11 w-full items-center gap-3 rounded-lg px-2.5 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-(--you)"
                      >
                        <MessageSquareText
                          className="size-[18px] shrink-0 text-secondary"
                          aria-hidden="true"
                        />
                        <span data-quote className="min-w-0 flex-1 truncate">
                          {hit.query}
                        </span>
                        <span className="quiet ml-auto shrink-0 truncate text-copy-14 font-normal text-secondary">
                          {hit.projectLabel}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </section>
            )}

            {noMatches && (
              <p role="status" className="text-copy-14 text-secondary">
                No matches
              </p>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  )
}
