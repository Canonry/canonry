import { useId, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { getApiV1ProjectsByNameHistorySummaryOptions } from '@canonry/canonry-api-client/react-query'

import { getEmbedConfig, heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { useAccount } from '../../contexts/account-context.js'
import { effectiveEmbedProjectTabs, isEmbedProjectTabAllowed } from '../../embed.js'
import {
  AuditHistoryPanel,
  formatHistoryWindowPreset,
  HISTORY_WINDOW_PRESETS,
  sinceForHistoryWindow,
  type HistoryWindow,
} from '../shared/AuditHistoryPanel.js'
import { CountTabs } from '../shared/CountTabs.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { AddTeamNoteSheet, TeamNotes } from './TeamNotes.js'

type ProjectHistoryTab = 'made' | 'auto' | 'notes'

function initialHistoryTab(explicit?: ProjectHistoryTab): ProjectHistoryTab {
  if (explicit) return explicit
  if (typeof window === 'undefined') return 'made'
  const report = new URLSearchParams(window.location.search).get('report')
  if (report === 'notes' || report === 'auto' || report === 'made') return report
  return 'made'
}

function sinceCalendarDateForWindow(window: HistoryWindow): string | undefined {
  if (window === 'all') return undefined
  const days = Number.parseInt(window, 10)
  const boundary = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
  const year = boundary.getFullYear()
  const month = String(boundary.getMonth() + 1).padStart(2, '0')
  const day = String(boundary.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function ProjectHistorySection({
  projectName,
  initialView,
}: {
  projectName: string
  initialView?: ProjectHistoryTab
}) {
  const tabsId = useId()
  const { canWrite } = useAccount()
  const embedded = isEmbed()
  const canAddNote = canWrite && !embedded && !isPublicDemo()

  const [view, setView] = usePageChoice<ProjectHistoryTab>('historyList', initialHistoryTab(initialView), ['made', 'auto', 'notes'])
  const [windowState, setWindowState] = usePageChoice<HistoryWindow>('historyPeriod', '90d', HISTORY_WINDOW_PRESETS)
  const [addNoteOpen, setAddNoteOpen] = useState(false)

  const embedNotesAllowed = useMemo(() => {
    if (!embedded) return false
    return isEmbedProjectTabAllowed('overview', effectiveEmbedProjectTabs(getEmbedConfig()))
  }, [embedded])

  const sinceIso = useMemo(() => sinceForHistoryWindow(windowState), [windowState])
  const sinceDate = useMemo(() => sinceCalendarDateForWindow(windowState), [windowState])
  const timeZone = useMemo(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
    [],
  )

  const summaryQuery = useQuery({
    ...getApiV1ProjectsByNameHistorySummaryOptions({
      client: heyClient,
      path: { name: projectName },
      query: { since: sinceIso, tz: timeZone },
    }),
    enabled: !embedded,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  })

  if (embedded) {
    if (!embedNotesAllowed) {
      return (
        <section className="mt-4 border-t border-(--line-control) py-8" aria-label="Team notes">
          <p className="text-copy-15-strong text-primary">Team notes unavailable</p>
          <p className="mt-1 text-copy-14 text-secondary">
            Team notes are not enabled in this embedded view.
          </p>
        </section>
      )
    }

    return (
      <div className="mt-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-heading-18 text-primary">Team notes</h2>
          <PeriodMenu
            presets={HISTORY_WINDOW_PRESETS}
            value={windowState}
            onChange={setWindowState}
            formatPreset={formatHistoryWindowPreset}
            label="Notes period"
          />
        </div>
        <TeamNotes
          key={`${projectName}:embed`}
          projectName={projectName}
          since={sinceDate}
          clientVisibleOnly
          showAddButton={false}
        />
      </div>
    )
  }

  const tabs: ReadonlyArray<{ key: ProjectHistoryTab; label: string; count?: number }> = [
    { key: 'made', label: 'Made by someone', count: summaryQuery.data?.person },
    { key: 'auto', label: 'Automatic', count: summaryQuery.data?.automatic },
    { key: 'notes', label: 'Team notes', count: summaryQuery.data?.notes },
  ]

  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <CountTabs id={tabsId} menuOnPhone label="Project history views" tabs={tabs} value={view} onChange={setView} />

        <div className="flex flex-wrap items-center gap-3">
          <PeriodMenu
            presets={HISTORY_WINDOW_PRESETS}
            value={windowState}
            onChange={setWindowState}
            formatPreset={formatHistoryWindowPreset}
            label="History period"
          />
          {canAddNote ? (
            <button
              type="button"
              onClick={() => setAddNoteOpen(true)}
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>Add a note</span>
            </button>
          ) : null}
        </div>
      </div>

      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${view}`} tabIndex={0}>
        {view === 'made' ? (
          <AuditHistoryPanel
            key={`${projectName}:person`}
            projectName={projectName}
            actorClass="person"
            window={windowState}
            showPeriodControl={false}
            totalCount={summaryQuery.data?.person}
          />
        ) : view === 'auto' ? (
          <AuditHistoryPanel
            key={`${projectName}:automatic`}
            projectName={projectName}
            actorClass="automatic"
            window={windowState}
            showPeriodControl={false}
            totalCount={summaryQuery.data?.automatic}
            automaticDays={summaryQuery.data?.automaticDays}
          />
        ) : (
          <TeamNotes
            key={`${projectName}:notes`}
            projectName={projectName}
            since={sinceDate}
            showAddButton={false}
          />
        )}
      </div>

      {canAddNote ? (
        <AddTeamNoteSheet
          projectName={projectName}
          open={addNoteOpen}
          onOpenChange={setAddNoteOpen}
          onCreated={() => setView('notes')}
        />
      ) : null}
    </div>
  )
}
