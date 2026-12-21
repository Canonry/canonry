import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { ArrowRight, ChevronDown, ExternalLink, Search, X } from 'lucide-react'
import { markReleaseRead, observeReleaseNotes } from '../../lib/installed-update.js'
import { availableReleaseNotes, filterReleaseNotes, type ReleaseAudience, type ReleaseNotes } from '../../lib/release-notes.js'
import type { UpdateAvailable } from '../../view-models.js'
import { Button } from '../ui/button.js'
import { BrandIcon } from './FooterLinks.js'

const GITHUB_RELEASES_URL = 'https://github.com/Canonry/canonry/releases'

export function AvailableUpdateBadge({ update, onDismiss }: { update: UpdateAvailable; onDismiss: () => void }) {
  return (
    <span data-dashboard-release-control="" className="brand-update-bubble" role="status">
      <a href={update.url} target="_blank" rel="noopener noreferrer" className="brand-update-bubble-link"
        title={`Open release: ${update.upgradeCommand}`} aria-label={`New version v${update.latest} available. Open release page`}>
        <span className="brand-update-bubble-from">v{update.current}</span>
        <ArrowRight className="brand-update-bubble-arrow size-3" aria-hidden="true" />
        <span className="brand-update-bubble-to">v{update.latest}</span>
      </a>
      <button type="button" className="brand-update-bubble-dismiss" onClick={onDismiss}
        aria-label={`Dismiss update notification for v${update.latest}`}>
        <X className="size-3" aria-hidden="true" />
      </button>
    </span>
  )
}

function browserStorage(): Storage | undefined {
  try { return window.localStorage } catch { return undefined }
}

export interface WhatsNewDialogProps extends ReleaseAudience {
  open: boolean
  onOpenChange: (open: boolean) => void
  build: { version: string }
  storageKey?: string
}

interface WhatsNewBodyProps {
  allReleases: ReleaseNotes[]
  openedReleases: ReleaseNotes[]
  unreadVersions: ReadonlySet<string>
  whatsNewOnly: boolean
  showResourceLinks: boolean
  searchQuery: string
  onSearchQueryChange: (next: string) => void
  showAll: boolean
  onShowAllChange: (next: boolean) => void
}

function WhatsNewBody({
  allReleases,
  openedReleases,
  unreadVersions,
  whatsNewOnly,
  showResourceLinks,
  searchQuery,
  onSearchQueryChange,
  showAll,
  onShowAllChange,
}: WhatsNewBodyProps) {
  const trimmedQuery = searchQuery.trim()
  const isSearching = trimmedQuery.length > 0
  const hasEarlierReleases = allReleases.length > openedReleases.length
  const earlierCount = Math.max(0, allReleases.length - openedReleases.length)
  const baseReleases = isSearching || showAll ? allReleases : openedReleases
  const visibleReleases = isSearching
    ? filterReleaseNotes(baseReleases, trimmedQuery, { includeVersion: !whatsNewOnly })
    : baseReleases
  const showHeaderVersion = !whatsNewOnly && !isSearching && !showAll && visibleReleases.length === 1
  const showChangelogLink = !whatsNewOnly && showResourceLinks

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 border-b border-subtle px-4 py-3">
        <Dialog.Title className="text-heading-16 text-primary">What’s new</Dialog.Title>
        {showHeaderVersion && (
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-label-12-mono text-secondary">
            v{visibleReleases[0]!.version}
          </span>
        )}
        <Dialog.Close asChild>
          <Button type="button" variant="ghost" size="icon" className="-my-1 -mr-1 ml-auto size-7" aria-label="Close release notes">
            <X className="size-4" aria-hidden="true" />
          </Button>
        </Dialog.Close>
      </div>

      {allReleases.length > 1 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-subtle px-4 py-2">
          <label className="relative flex min-w-0 flex-1 items-center">
            <Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted" aria-hidden="true" />
            <input
              type="search"
              value={searchQuery}
              onChange={event => onSearchQueryChange(event.target.value)}
              placeholder="Search updates…"
              aria-label="Search release notes"
              className="h-8 w-full rounded-md border border-default bg-bg pl-8 pr-7 text-copy-13 text-primary placeholder:text-muted focus-visible:border-mono-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => onSearchQueryChange('')}
                aria-label="Clear search"
                className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            )}
          </label>
          {hasEarlierReleases && (
            <div role="group" aria-label="Release notes scope" className="inline-flex shrink-0 rounded-md border border-default bg-surface p-0.5">
              <button
                type="button"
                aria-pressed={!showAll && !isSearching}
                onClick={() => { onShowAllChange(false); onSearchQueryChange('') }}
                className={`cursor-pointer rounded-sm px-2 py-1 text-label-12 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 ${
                  !showAll && !isSearching ? 'bg-bg text-primary' : 'text-secondary hover:text-primary'
                }`}
              >
                {unreadVersions.size ? 'New' : 'Latest'}
              </button>
              <button
                type="button"
                aria-pressed={showAll && !isSearching}
                onClick={() => { onShowAllChange(true); onSearchQueryChange('') }}
                className={`cursor-pointer rounded-sm px-2 py-1 text-label-12 tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 ${
                  showAll && !isSearching ? 'bg-bg text-primary' : 'text-secondary hover:text-primary'
                }`}
              >
                All ({allReleases.length})
              </button>
            </div>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {visibleReleases.length === 0 ? (
          <div className="space-y-2 py-4 text-center">
            <p className="text-copy-13 text-secondary">
              {isSearching ? `No updates match “${trimmedQuery}”.` : 'No release notes available.'}
            </p>
            {isSearching && (
              <Button type="button" variant="secondary" size="sm" onClick={() => onSearchQueryChange('')}>
                Reset search
              </Button>
            )}
          </div>
        ) : (
          <div className="divide-y divide-subtle">
            {visibleReleases.map(release => {
              const showReleaseVersion = !whatsNewOnly && !showHeaderVersion
              const isUnreadInSession = Boolean(showAll && unreadVersions.has(release.version))
              return (
                <section key={release.version} className="space-y-3 py-3 first:pt-0 last:pb-0">
                  {(showReleaseVersion || isUnreadInSession) && (
                    <div className="flex items-center gap-2">
                      {showReleaseVersion && (
                        <span className="rounded bg-bg-elevated px-1.5 py-0.5 text-label-12-mono text-secondary">
                          v{release.version}
                        </span>
                      )}
                      {isUnreadInSession && (
                        <span className="text-label-12 text-caution">New</span>
                      )}
                    </div>
                  )}
                  <div className="divide-y divide-subtle">
                    {release.highlights.map(highlight => (
                      <div key={highlight.text} className="py-2.5 first:pt-0 last:pb-0">
                        {highlight.title && <h3 className="mb-1 text-label-13-strong text-primary">{highlight.title}</h3>}
                        <p className="text-copy-13 text-secondary">{highlight.text}</p>
                        {highlight.bullets && highlight.bullets.length > 0 && (
                          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-copy-13 text-secondary">
                            {highlight.bullets.map(bullet => (
                              <li key={bullet}>{bullet}</li>
                            ))}
                          </ul>
                        )}
                        {highlight.command && (
                          <code className="mt-2 block overflow-x-auto whitespace-nowrap rounded border border-subtle bg-bg-elevated px-2.5 py-1.5 text-label-12-mono text-primary">
                            {highlight.command}
                          </code>
                        )}
                        {highlight.action && (
                          <Button asChild size="sm" className="mt-2.5">
                            <a href={highlight.action.href} target="_blank" rel="noopener noreferrer">
                              <BrandIcon name={highlight.action.icon} />{highlight.action.label}
                            </a>
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                </section>
              )
            })}
          </div>
        )}

        {!isSearching && !showAll && earlierCount > 0 && (
          <div className="mt-3 border-t border-subtle pt-3">
            <button
              type="button"
              onClick={() => onShowAllChange(true)}
              className="cursor-pointer rounded-sm text-label-12 text-secondary transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
            >
              Show {earlierCount} earlier {earlierCount === 1 ? 'release' : 'releases'}
            </button>
          </div>
        )}
      </div>

      {showChangelogLink && (
        <div className="flex shrink-0 items-center justify-between border-t border-subtle px-4 py-2.5">
          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-sm text-label-12 text-secondary transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
          >
            Full changelog on GitHub
            <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
          </a>
        </div>
      )}
    </>
  )
}

export function WhatsNewDialog({
  open,
  onOpenChange,
  build,
  storageKey,
  showResourceLinks,
  whatsNewOnly,
  canWrite,
  showFeedback,
}: WhatsNewDialogProps) {
  const [searchQuery, setSearchQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const { version } = build

  const allReleases = useMemo(
    () => availableReleaseNotes(version, { showResourceLinks, whatsNewOnly, canWrite, showFeedback }),
    [version, showResourceLinks, whatsNewOnly, canWrite, showFeedback],
  )

  const [opened, setOpened] = useState<{ releases: ReleaseNotes[]; unreadVersions: ReadonlySet<string> } | null>(null)

  useEffect(() => {
    if (!open) {
      setOpened(null)
      setSearchQuery('')
      setShowAll(false)
      return
    }
    const reader: ReleaseAudience = { showResourceLinks, whatsNewOnly, canWrite, showFeedback }
    const storage = browserStorage()
    const observed = storageKey
      ? observeReleaseNotes(storage, storageKey, version, reader)
      : { releases: allReleases.slice(0, 1), unread: false }
    const initialReleases = observed.releases.length > 0 ? observed.releases : allReleases.slice(0, 1)
    setOpened({
      releases: initialReleases,
      unreadVersions: new Set(observed.unread ? initialReleases.map(release => release.version) : []),
    })
    if (storage && storageKey) {
      for (const release of observed.releases) {
        markReleaseRead(storage, storageKey, release.version)
      }
    }
  }, [open, version, storageKey, showResourceLinks, whatsNewOnly, canWrite, showFeedback, allReleases])

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay-scrim/80" />
        <Dialog.Content
          ref={contentRef}
          tabIndex={-1}
          aria-describedby={undefined}
          onOpenAutoFocus={event => {
            event.preventDefault()
            contentRef.current?.focus()
          }}
          className="material-modal fixed left-1/2 top-1/2 z-50 flex max-h-[min(560px,80dvh)] w-[calc(100%-2rem)] max-w-[460px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden focus:outline-none"
        >
          <WhatsNewBody
            allReleases={allReleases}
            openedReleases={opened?.releases ?? allReleases.slice(0, 1)}
            unreadVersions={opened?.unreadVersions ?? new Set()}
            whatsNewOnly={whatsNewOnly}
            showResourceLinks={showResourceLinks}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            showAll={showAll}
            onShowAllChange={setShowAll}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function ReleaseNotesBadge({ build, storageKey, showResourceLinks, whatsNewOnly, canWrite, showFeedback, availableUpdate }: {
  build: { version: string }
  storageKey: string
  availableUpdate?: ReactNode
} & ReleaseAudience) {
  const [notes, setNotes] = useState<ReturnType<typeof observeReleaseNotes>>({ releases: [], unread: false })
  const [opened, setOpened] = useState<{ releases: ReleaseNotes[]; unreadVersions: ReadonlySet<string> } | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [showAll, setShowAll] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  const { version } = build

  const allReleases = useMemo(
    () => availableReleaseNotes(version, { showResourceLinks, whatsNewOnly, canWrite, showFeedback }),
    [version, showResourceLinks, whatsNewOnly, canWrite, showFeedback],
  )

  useEffect(() => {
    const reader: ReleaseAudience = { showResourceLinks, whatsNewOnly, canWrite, showFeedback }
    const refresh = () => setNotes(observeReleaseNotes(browserStorage(), storageKey, version, reader))
    function sync(event: StorageEvent) {
      if (event.key === null || event.key === storageKey || event.key.startsWith(storageKey + ':')) refresh()
    }
    refresh()
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [version, storageKey, showResourceLinks, whatsNewOnly, canWrite, showFeedback])

  if (!opened && availableUpdate) return <>{availableUpdate}</>
  if (!notes.releases.length) return null

  function changeOpen(open: boolean) {
    if (!open) {
      setOpened(null)
      setSearchQuery('')
      setShowAll(false)
      return
    }
    const reader: ReleaseAudience = { showResourceLinks, whatsNewOnly, canWrite, showFeedback }
    // Keep what the user opened on screen when reads arrive from another tab.
    setOpened({
      releases: notes.releases,
      unreadVersions: new Set(notes.unread ? notes.releases.map(release => release.version) : []),
    })
    setSearchQuery('')
    setShowAll(false)
    const storage = browserStorage()
    let persisted = true
    if (storage) {
      for (const release of notes.releases) {
        if (!markReleaseRead(storage, storageKey, release.version)) persisted = false
      }
    }
    setNotes(observeReleaseNotes(persisted ? storage : undefined, storageKey, version, reader))
  }

  return (
    <Dialog.Root open={opened !== null} onOpenChange={changeOpen} modal={false}>
      <div data-dashboard-release-control="" className="lg:relative">
        <Dialog.Trigger asChild>
          <Button type="button" variant="ghost" size="sm" className="gap-1.5 px-2 data-[state=open]:bg-bg-elevated"
            aria-label={notes.unread ? 'What’s new, unread release notes' : 'What’s new'}>
            <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full bg-caution-fill ${notes.unread ? '' : 'invisible'}`} />
            What’s new
            <ChevronDown aria-hidden="true" className="size-3 shrink-0" />
          </Button>
        </Dialog.Trigger>
        <Dialog.Content
          ref={contentRef}
          tabIndex={-1}
          aria-describedby={undefined}
          onOpenAutoFocus={event => {
            event.preventDefault()
            contentRef.current?.focus()
          }}
          className="material-menu absolute right-3 top-full z-50 mt-1.5 flex max-h-[min(500px,70dvh)] w-[min(380px,calc(100vw-24px))] flex-col overflow-hidden focus:outline-none lg:right-0"
        >
          <WhatsNewBody
            allReleases={allReleases}
            openedReleases={opened?.releases ?? []}
            unreadVersions={opened?.unreadVersions ?? new Set()}
            whatsNewOnly={whatsNewOnly}
            showResourceLinks={showResourceLinks}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            showAll={showAll}
            onShowAllChange={setShowAll}
          />
        </Dialog.Content>
      </div>
    </Dialog.Root>
  )
}
