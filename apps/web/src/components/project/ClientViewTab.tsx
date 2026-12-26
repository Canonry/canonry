import { useState } from 'react'
import { Link, useRouter } from '@tanstack/react-router'

import { useProjectNotes } from '../../hooks/use-project-notes.js'
import { Saves, SettingRow, SettingSection } from '../shared/SettingRows.js'

export interface ClientViewTabProps {
  projectName: string
  openRowId?: string | null
  onOpenRowChange?: (rowId: string | null) => void
}

const OUTLINE_LINK_CLASS =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)'

/**
 * Read-only Client view configuration summary and client-visible Team notes count (PSET-6).
 */
export function ClientViewTab({ projectName, openRowId, onOpenRowChange }: ClientViewTabProps) {
  const [localOpen, setLocalOpen] = useState<string | null>(null)
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  const notesQuery = useProjectNotes(projectName)

  const currentOpen = openRowId !== undefined ? openRowId : localOpen
  const toggleRow = (id: string, nextOpen: boolean) => {
    const target = nextOpen ? id : null
    if (openRowId === undefined) setLocalOpen(target)
    onOpenRowChange?.(target)
  }

  const clientVisibleCount = (notesQuery.data?.notes ?? []).filter(note => note.clientVisible).length
  const notesSummary = notesQuery.isPending
    ? { quiet: 'Loading…' }
    : notesQuery.isError
      ? { quiet: 'Unavailable' }
      : clientVisibleCount === 0
        ? { quiet: 'None shown' }
        : { value: `${clientVisibleCount} ${clientVisibleCount === 1 ? 'note' : 'notes'} shown` }

  return (
    <SettingSection id="client-view-settings">
      <SettingRow
        id="v-pages"
        name="Pages your client sees"
        quiet="Set in Canonry Embed"
        open={currentOpen === 'v-pages'}
        onToggle={next => toggleRow('v-pages', next)}
      >
        <p>
          Which pages appear in the embedded dashboard (AI Visibility, Agent Readiness, and Queries) is set in Canonry Embed.
        </p>
      </SettingRow>

      <SettingRow
        id="v-queries"
        name="Who changes queries"
        quiet="Set in Canonry Embed"
        open={currentOpen === 'v-queries'}
        onToggle={next => toggleRow('v-queries', next)}
      >
        <p>
          Whether your client can add and remove queries and the maximum query limit are set in Canonry Embed.
        </p>
      </SettingRow>

      <SettingRow
        id="v-notes"
        name="Team notes"
        value={notesSummary.value}
        quiet={notesSummary.quiet}
        open={currentOpen === 'v-notes'}
        onToggle={next => toggleRow('v-notes', next)}
      >
        <p>Each note says whether your client sees it. Change that on the note, in Change history.</p>
        <Saves
          cancel={false}
          primary={hasRouter ? (
            <Link
              to="/projects/$projectName/history"
              params={{ projectName }}
              search={((previous: Record<string, unknown>) => ({ ...previous, report: 'notes' })) as never}
              className={OUTLINE_LINK_CLASS}
            >
              Open team notes
            </Link>
          ) : (
            <a
              href={`/projects/${encodeURIComponent(projectName)}/history?report=notes`}
              className={OUTLINE_LINK_CLASS}
            >
              Open team notes
            </a>
          )}
        />
      </SettingRow>

      <SettingRow
        id="v-look"
        name="Color and logo"
        quiet="Set in Canonry Embed"
        open={currentOpen === 'v-look'}
        onToggle={next => toggleRow('v-look', next)}
      >
        <p>
          This view takes the color, logo and font of the site it sits in. They are set in Canonry Embed.
        </p>
      </SettingRow>
    </SettingSection>
  )
}
