import {
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type Ref,
  type RefObject,
} from 'react'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { Check, ChevronsUpDown, Search } from 'lucide-react'

import type { DashboardVm } from '../../view-models.js'

export interface ProjectScroll {
  top: number
  name: string | null
}

export type ProjectSearch = { open: (opener?: HTMLButtonElement) => void }

const PRESERVED_PROJECT_SUBPAGES = new Set([
  'opportunities',
  'agent-readiness',
  'search-console',
  'activity',
  'traffic',
  'competitors',
  'queries',
  'seo-data',
  'conversions',
  'local',
  'journeys',
  'backlinks',
  'history',
  'settings',
])

/** Build a 1-2 character uppercase monogram for a project's neutral `.badge`. */
export function projectInitials(label: string): string {
  return label
    .trim()
    .split(/\s+/, 2)
    .map(part => Array.from(part)[0] ?? '')
    .join('')
    .toUpperCase()
}

/** Neutral 24px initials badge shared by the project switcher and Search panel. */
export function ProjectInitialsBadge({ label }: { label: string }) {
  return (
    <span
      aria-hidden="true"
      className="badge grid size-6 shrink-0 place-items-center rounded-[6px] bg-(--picked) text-[11px] leading-none font-semibold text-primary"
    >
      {projectInitials(label)}
    </span>
  )
}

/**
 * Resolve the target URL when switching projects: preserve menu sub-pages and
 * Project settings, fall back to AI Visibility from property/workspace/other
 * routes, and drop search params so scopes never carry across projects.
 */
export function projectSwitchHref(pathname: string, targetProjectName: string): string {
  const base = `/projects/${encodeURIComponent(targetProjectName)}`
  const match = /^\/projects\/[^/]+\/([^/]+)\/?$/.exec(pathname)
  if (!match) return base
  const rawSubPage = match[1]
  const subPage = rawSubPage === 'technical-aeo' ? 'agent-readiness' : rawSubPage
  return PRESERVED_PROJECT_SUBPAGES.has(subPage) ? `${base}/${subPage}` : base
}

export function TrackedProjects({
  projects,
  currentProjectName,
  compactIndex,
  searchRef,
}: {
  projects: DashboardVm['projects']
  currentProjectName: string | null
  compactIndex?: number
  searchRef?: Ref<ProjectSearch>
  /** Retained for caller compatibility during shell migration; ignored. */
  collapsed?: boolean
  /** Retained for caller compatibility during shell migration; ignored. */
  onToggle?: () => void
  /** Retained for caller compatibility during shell migration; ignored. */
  scrollPosition?: RefObject<ProjectScroll | null>
}) {
  const location = useLocation()
  const navigate = useNavigate()
  const menuId = useId()
  const navRef = useRef<HTMLElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const openerRef = useRef<HTMLButtonElement | null>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')

  const sortedProjects = useMemo(
    () =>
      [...projects].sort((a, b) => {
        const labelA = a.project.displayName || a.project.name
        const labelB = b.project.displayName || b.project.name
        return labelA.localeCompare(labelB, undefined, { sensitivity: 'base' })
      }),
    [projects],
  )

  const activeEntry = useMemo(() => {
    if (currentProjectName) {
      const byName = projects.find(({ project }) => project.name === currentProjectName)
      if (byName) return byName
    }
    if (compactIndex !== undefined && projects[compactIndex]) {
      return projects[compactIndex]
    }
    return sortedProjects[0]
  }, [compactIndex, currentProjectName, projects, sortedProjects])

  const closeMenu = (restoreFocus: boolean) => {
    setOpen(false)
    setSearch('')
    if (restoreFocus) {
      const source = openerRef.current
      if (source?.isConnected) source.focus()
      else triggerRef.current?.focus()
    }
  }

  useImperativeHandle(
    searchRef,
    () => ({
      open(button) {
        openerRef.current = button ?? triggerRef.current
        if (open) inputRef.current?.focus()
        else setOpen(true)
      },
    }),
    [open],
  )

  useLayoutEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(event.target as Node)) {
        setOpen(false)
        setSearch('')
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  if (!activeEntry) return null

  const activeLabel = activeEntry.project.displayName || activeEntry.project.name
  const query = search.trim().toLowerCase()
  const matches = query
    ? sortedProjects.filter(({ project }) =>
        [project.displayName, project.name, project.canonicalDomain].some(value =>
          value?.toLowerCase().includes(query),
        ),
      )
    : sortedProjects

  const getMenuItems = () =>
    Array.from(navRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      closeMenu(true)
      return
    }
    const target = event.target as HTMLElement
    if (!target.matches('[role="menuitem"]')) return
    const items = getMenuItems()
    if (items.length === 0) return
    const index = items.indexOf(target)
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      items[(index + 1) % items.length]?.focus()
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (index === 0) inputRef.current?.focus()
      else items[(index - 1 + items.length) % items.length]?.focus()
    } else if (event.key === 'Home') {
      event.preventDefault()
      items[0]?.focus()
    } else if (event.key === 'End') {
      event.preventDefault()
      items[items.length - 1]?.focus()
    }
  }

  return (
    <nav
      ref={navRef}
      aria-label="Tracked projects"
      className="relative mb-2.5 flex flex-col"
      data-project-picker-open={open ? '' : undefined}
      onKeyDown={onMenuKeyDown}
      onBlur={event => {
        if (open && !navRef.current?.contains(event.relatedTarget as Node | null)) {
          setOpen(false)
          setSearch('')
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="switch flex h-11 w-full items-center gap-3 rounded-lg border border-(--line-control) bg-bg px-2.5 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Switch project, current project ${activeLabel}`}
        title={activeLabel}
        onClick={() => {
          openerRef.current = triggerRef.current
          if (open) closeMenu(false)
          else setOpen(true)
        }}
      >
        <ProjectInitialsBadge label={activeLabel} />
        <span className="min-w-0 flex-1 truncate text-left">{activeLabel}</span>
        <ChevronsUpDown className="ml-auto size-3.5 shrink-0 text-secondary" aria-hidden="true" />
      </button>

      {open && (
        <div
          id={menuId}
          className="pop absolute top-[50px] right-0 left-0 z-40 flex max-h-[520px] flex-col overflow-hidden rounded-xl border border-(--line-control) bg-bg p-1.5 shadow-xl"
        >
          <div className="mb-1 flex h-10 shrink-0 items-center gap-2 rounded-lg border border-(--line-control) bg-bg px-2.5 text-secondary focus-within:border-(--you)">
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <input
              ref={inputRef}
              type="search"
              aria-label="Find a project"
              placeholder="Find a project"
              autoComplete="off"
              value={search}
              onChange={event => setSearch(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter' && matches.length > 0) {
                  event.preventDefault()
                  const first = matches[0]!
                  const to = projectSwitchHref(location.pathname, first.project.name)
                  closeMenu(true)
                  void navigate({ to })
                } else if (event.key === 'ArrowDown') {
                  const firstItem = getMenuItems()[0]
                  if (firstItem) {
                    event.preventDefault()
                    firstItem.focus()
                  }
                }
              }}
              className="h-full min-w-0 flex-1 bg-transparent text-copy-16 text-primary outline-none placeholder:text-secondary"
            />
          </div>

          <div role="menu" aria-label="Projects" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            {matches.length === 0 ? (
              <p role="status" className="px-3 py-3 text-copy-14 text-secondary">
                No project has that name
              </p>
            ) : (
              matches.map(({ project }) => {
                const selected = activeEntry.project.name === project.name
                const label = project.displayName || project.name
                const href = projectSwitchHref(location.pathname, project.name)
                return (
                  <Link
                    key={project.id}
                    to={href}
                    role="menuitem"
                    tabIndex={-1}
                    aria-current={selected ? (currentProjectName ? 'page' : 'true') : undefined}
                    title={`${label} · ${project.canonicalDomain}`}
                    onClick={() => closeMenu(true)}
                    className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:bg-(--picked) focus-visible:outline-none pointer-coarse:min-h-11"
                  >
                    <ProjectInitialsBadge label={label} />
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    {selected && (
                      <Check className="ml-auto size-4 shrink-0 text-primary" aria-hidden="true" />
                    )}
                  </Link>
                )
              })
            )}
          </div>
        </div>
      )}
    </nav>
  )
}
