import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { Plus, X } from 'lucide-react'
import { PROJECT_NOTE_MAX_BODY_LENGTH } from '@canonry/canonry-contracts'
import type { ProjectNoteDto } from '@canonry/canonry-api-client'

import { isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import {
  useCreateProjectNote,
  useDeleteProjectNote,
  useProjectNotes,
  useUpdateProjectNote,
  type CreateProjectNoteVariables,
} from '../../hooks/use-project-notes.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { addToast } from '../../lib/toast-store.js'
import { DataTableSearch, ShowMoreRows } from '../shared/DataTableControls.js'
import { Field, Fields, Saves, Tick } from '../shared/SettingRows.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'

const INITIAL_VISIBLE_NOTES = 10
const UNDO_TOAST_DURATION_MS = 10_000

export interface TeamNotesProps {
  projectName: string
  /** Optional inclusive YYYY-MM-DD lower bound on `occurredOn`. */
  since?: string
  /** Optional inclusive YYYY-MM-DD upper bound on `occurredOn`. */
  until?: string
  /** Force read-only client-visible view (also active automatically in embed mode). */
  clientVisibleOnly?: boolean
  /** Show the built-in `"Add a note"` trigger button (default true when writable). */
  showAddButton?: boolean
  /** Optional callback after a note is created via the built-in Sheet. */
  onNoteCreated?: () => void
}

export interface AddTeamNoteSheetProps {
  projectName: string
  open: boolean
  onOpenChange: (open: boolean) => void
  onCreated?: () => void
}

export function todayCalendarDate(): string {
  const now = new Date()
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function formatNoteDate(occurredOn: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(occurredOn.trim())
  if (!match) return occurredOn
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const localNoon = new Date(year, month - 1, day, 12, 0, 0)
  if (Number.isNaN(localNoon.getTime())) return occurredOn
  return formatSweepDay(localNoon.toISOString())
}

function validateNoteFields(occurredOn: string, body: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(occurredOn.trim())) {
    return 'Choose a valid date.'
  }
  const trimmed = body.trim()
  if (trimmed.length === 0) {
    return 'Write a short note before saving.'
  }
  if (trimmed.length > PROJECT_NOTE_MAX_BODY_LENGTH) {
    return `Notes can be at most ${PROJECT_NOTE_MAX_BODY_LENGTH} characters.`
  }
  return null
}

/**
 * Side Sheet for adding a team note (`Date`, `Note` 1..500 chars, `"Show in client view"`).
 */
export function AddTeamNoteSheet({ projectName, open, onOpenChange, onCreated }: AddTeamNoteSheetProps) {
  const { canWrite } = useAccount()
  const canEdit = canWrite && !isEmbed() && !isPublicDemo()
  const createNote = useCreateProjectNote(projectName)

  const [occurredOn, setOccurredOn] = useState(todayCalendarDate)
  const [body, setBody] = useState('')
  const [clientVisible, setClientVisible] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dateInputId = useId()
  const bodyInputId = useId()

  useEffect(() => {
    if (open) {
      setOccurredOn(todayCalendarDate())
      setBody('')
      setClientVisible(false)
      setError(null)
    }
  }, [open])

  if (!canEdit) return null

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const validation = validateNoteFields(occurredOn, body)
    if (validation) {
      setError(validation)
      return
    }
    setError(null)
    try {
      await createNote.mutateAsync({
        occurredOn: occurredOn.trim(),
        body: body.trim(),
        clientVisible,
      })
      addToast({ title: 'Note added', tone: 'positive' })
      onOpenChange(false)
      onCreated?.()
    } catch (err) {
      setError(extractErrorMessage(err))
    }
  }

  const trimmedLength = body.trim().length

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent aria-label="Add a note">
        <SheetHeader>
          <SheetTitle>Add a note</SheetTitle>
          <SheetDescription>
            A note marks a date on your charts, so a change reads next to the work behind it.
          </SheetDescription>
        </SheetHeader>

        <form onSubmit={asyncHandler(handleSubmit)} className="mt-6 flex flex-1 flex-col gap-6 overflow-y-auto pr-1">
          <Fields one>
            <Field label="Date" htmlFor={dateInputId}>
              <input
                id={dateInputId}
                type="date"
                value={occurredOn}
                onChange={event => {
                  setOccurredOn(event.target.value)
                  if (error) setError(null)
                }}
                required
              />
            </Field>

            <Field
              label="Note"
              htmlFor={bodyInputId}
              size="wide"
              help={`${trimmedLength}/${PROJECT_NOTE_MAX_BODY_LENGTH} characters`}
            >
              <textarea
                id={bodyInputId}
                rows={4}
                maxLength={PROJECT_NOTE_MAX_BODY_LENGTH}
                placeholder="What changed on the site, or in the work"
                value={body}
                onChange={event => {
                  setBody(event.target.value)
                  if (error) setError(null)
                }}
              />
            </Field>
          </Fields>

          <Tick
            label="Show in client view"
            checked={clientVisible}
            onChange={setClientVisible}
          />

          <Saves
            primaryLabel={createNote.isPending ? 'Adding…' : 'Add note'}
            primaryType="submit"
            saving={createNote.isPending}
            disabled={trimmedLength === 0 || trimmedLength > PROJECT_NOTE_MAX_BODY_LENGTH}
            onCancel={() => onOpenChange(false)}
            status={error}
            statusTone="negative"
            className="mt-auto pt-2"
          />
        </form>
      </SheetContent>
    </Sheet>
  )
}

interface DeletedNoteUndoState {
  payload: CreateProjectNoteVariables
}

/**
 * Hairline list of project team notes with inline edit, delete + Undo toast,
 * and an `"Add a note"` side Sheet for writers outside embed mode.
 */
export function TeamNotes({
  projectName,
  since,
  until,
  clientVisibleOnly = false,
  showAddButton = true,
  onNoteCreated,
}: TeamNotesProps) {
  const { canWrite } = useAccount()
  const embedded = isEmbed()
  const readOnlyClientView = clientVisibleOnly || embedded
  const canEdit = canWrite && !embedded && !isPublicDemo() && !clientVisibleOnly

  const notesQuery = useProjectNotes(projectName, {
    since,
    until,
    clientVisible: readOnlyClientView ? true : undefined,
  })
  const createNote = useCreateProjectNote(projectName)
  const updateNote = useUpdateProjectNote(projectName)
  const deleteNote = useDeleteProjectNote(projectName)

  const [addOpen, setAddOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_NOTES)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDate, setEditDate] = useState('')
  const [editBody, setEditBody] = useState('')
  const [editClientVisible, setEditClientVisible] = useState(false)
  const [editError, setEditError] = useState<string | null>(null)

  const [actionError, setActionError] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [deletedUndo, setDeletedUndo] = useState<DeletedNoteUndoState | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const editRowId = useId()

  useEffect(() => () => {
    if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current)
  }, [])

  const notes = useMemo(() => {
    const list = notesQuery.data?.notes ?? []
    return [...list].sort((a, b) => (
      b.occurredOn.localeCompare(a.occurredOn)
      || b.createdAt.localeCompare(a.createdAt)
    ))
  }, [notesQuery.data?.notes])

  const normalizedSearch = search.trim().toLowerCase()
  const filteredNotes = useMemo(() => {
    if (!normalizedSearch) return notes
    return notes.filter(note => (
      note.body.toLowerCase().includes(normalizedSearch)
      || note.authorName.toLowerCase().includes(normalizedSearch)
      || formatNoteDate(note.occurredOn).toLowerCase().includes(normalizedSearch)
      || note.occurredOn.includes(normalizedSearch)
    ))
  }, [notes, normalizedSearch])

  const visibleNotes = filteredNotes.slice(0, visibleLimit)

  function startEdit(note: ProjectNoteDto) {
    setEditingId(note.id)
    setEditDate(note.occurredOn)
    setEditBody(note.body)
    setEditClientVisible(note.clientVisible)
    setEditError(null)
    setActionError(null)
  }

  function cancelEdit() {
    setEditingId(null)
    setEditError(null)
  }

  async function handleSaveEdit(event: FormEvent<HTMLFormElement>, noteId: string) {
    event.preventDefault()
    const validation = validateNoteFields(editDate, editBody)
    if (validation) {
      setEditError(validation)
      return
    }
    setEditError(null)
    try {
      await updateNote.mutateAsync({
        noteId,
        occurredOn: editDate.trim(),
        body: editBody.trim(),
        clientVisible: editClientVisible,
      })
      setEditingId(null)
      addToast({ title: 'Note saved', tone: 'positive' })
    } catch (err) {
      setEditError(extractErrorMessage(err))
    }
  }

  async function handleDelete(note: ProjectNoteDto) {
    if (deletingId || deleteNote.isPending) return
    setActionError(null)
    setDeletingId(note.id)
    const restorePayload: CreateProjectNoteVariables = {
      occurredOn: note.occurredOn,
      body: note.body,
      clientVisible: note.clientVisible,
    }
    try {
      await deleteNote.mutateAsync(note.id)
      if (editingId === note.id) setEditingId(null)
      if (undoTimerRef.current !== null) clearTimeout(undoTimerRef.current)
      setDeletedUndo({ payload: restorePayload })
      undoTimerRef.current = setTimeout(() => {
        setDeletedUndo(null)
        undoTimerRef.current = null
      }, UNDO_TOAST_DURATION_MS)
    } catch (err) {
      setActionError(extractErrorMessage(err))
    } finally {
      setDeletingId(null)
    }
  }

  async function handleUndoDelete() {
    if (!deletedUndo || createNote.isPending) return
    const payload = deletedUndo.payload
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setActionError(null)
    try {
      await createNote.mutateAsync(payload)
      setDeletedUndo(null)
      addToast({ title: 'Note restored', tone: 'positive' })
    } catch (err) {
      setActionError(extractErrorMessage(err))
    }
  }

  function dismissUndoToast() {
    if (undoTimerRef.current !== null) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    setDeletedUndo(null)
  }

  const showSearch = notes.length > INITIAL_VISIBLE_NOTES || normalizedSearch.length > 0

  return (
    <section className="mt-5" aria-label="Team notes">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-copy-14 text-secondary">
          {readOnlyClientView
            ? 'Notes shared by your team alongside report dates.'
            : 'Shown on your AI Visibility and Agent Readiness charts at their date.'}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          {showSearch ? (
            <DataTableSearch
              label="Find a note"
              value={search}
              onChange={value => {
                setSearch(value)
                setVisibleLimit(INITIAL_VISIBLE_NOTES)
              }}
              placeholder="Find a note"
            />
          ) : null}
          {canEdit && showAddButton ? (
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>Add a note</span>
            </button>
          ) : null}
        </div>
      </div>

      {actionError ? (
        <p role="alert" className="mb-3 text-copy-14 text-negative">
          {actionError}
        </p>
      ) : null}

      {notesQuery.isLoading ? (
        <p className="py-8 text-copy-14 text-secondary" role="status">
          Loading team notes…
        </p>
      ) : notesQuery.isError ? (
        <div role="alert" className="border-t border-(--line-control) py-8">
          <p className="text-copy-15-strong text-primary">Team notes unavailable</p>
          <p className="mt-1 text-copy-14 text-secondary">{extractErrorMessage(notesQuery.error)}</p>
          <button
            type="button"
            disabled={notesQuery.isFetching}
            onClick={() => void notesQuery.refetch()}
            className="mt-4 inline-flex h-10 items-center justify-center rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:opacity-50"
          >
            Try again
          </button>
        </div>
      ) : filteredNotes.length === 0 ? (
        <div className="border-t border-(--line-control) py-10">
          <p className="text-copy-15-strong text-primary">
            {normalizedSearch ? 'No matches' : 'No team notes yet'}
          </p>
          <p className="mt-1 max-w-[640px] text-copy-14 text-secondary">
            {normalizedSearch
              ? 'No team notes match your search.'
              : readOnlyClientView
                ? 'Notes marked as visible to your client view show here.'
                : 'Add a note to record launches, site updates, or campaign changes alongside report dates.'}
          </p>
          {!normalizedSearch && canEdit && showAddButton ? (
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="mt-4 inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
            >
              <Plus className="size-4" aria-hidden="true" />
              <span>Add a note</span>
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <ul className="border-t border-(--line-control)" aria-label="Team notes list">
            {visibleNotes.map(note => {
              const isEditing = canEdit && editingId === note.id
              const isDeleting = deletingId === note.id

              return (
                <li key={note.id} className="border-b border-(--line-row)">
                  {isEditing ? (
                    <form
                      onSubmit={asyncHandler(event => handleSaveEdit(event, note.id))}
                      data-opened=""
                      className="grid max-w-[920px] gap-5 py-5"
                    >
                      <Fields>
                        <Field label="Date" htmlFor={`${editRowId}-date`}>
                          <input
                            id={`${editRowId}-date`}
                            type="date"
                            value={editDate}
                            onChange={event => {
                              setEditDate(event.target.value)
                              if (editError) setEditError(null)
                            }}
                            required
                          />
                        </Field>
                        <Field
                          label="Note"
                          htmlFor={`${editRowId}-body`}
                          size="wide"
                          help={`${editBody.trim().length}/${PROJECT_NOTE_MAX_BODY_LENGTH} characters`}
                        >
                          <textarea
                            id={`${editRowId}-body`}
                            rows={3}
                            maxLength={PROJECT_NOTE_MAX_BODY_LENGTH}
                            value={editBody}
                            onChange={event => {
                              setEditBody(event.target.value)
                              if (editError) setEditError(null)
                            }}
                          />
                        </Field>
                      </Fields>

                      <Tick
                        label="Show in client view"
                        checked={editClientVisible}
                        onChange={setEditClientVisible}
                      />

                      <Saves
                        primaryLabel={updateNote.isPending ? 'Saving…' : 'Save'}
                        primaryType="submit"
                        saving={updateNote.isPending}
                        disabled={editBody.trim().length === 0 || editBody.trim().length > PROJECT_NOTE_MAX_BODY_LENGTH}
                        onCancel={cancelEdit}
                        status={editError}
                        statusTone="negative"
                      />
                    </form>
                  ) : (
                    <div className="flex min-h-16 flex-wrap items-start justify-between gap-x-6 gap-y-3 py-4">
                      <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:flex-row sm:items-baseline sm:gap-6">
                        <time
                          dateTime={note.occurredOn}
                          className="w-[130px] shrink-0 text-copy-14 tabular-nums text-secondary"
                        >
                          {formatNoteDate(note.occurredOn)}
                        </time>
                        <div className="min-w-0 flex-1">
                          <p className="whitespace-pre-wrap break-words text-copy-15 text-primary">
                            {note.body}
                          </p>
                          {(note.authorName || (note.clientVisible && !embedded)) ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-copy-13 text-secondary">
                              {note.authorName ? <span>{note.authorName}</span> : null}
                              {note.clientVisible && !embedded ? (
                                <span className="inline-flex items-center rounded-md border border-(--line-control) px-2 py-0.5 text-copy-13 text-secondary">
                                  Visible to client
                                </span>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {canEdit ? (
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => startEdit(note)}
                            className="inline-flex h-9 items-center rounded-lg px-3 text-copy-14 text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            disabled={isDeleting || deleteNote.isPending}
                            onClick={asyncHandler(() => handleDelete(note))}
                            className="inline-flex h-9 items-center rounded-lg px-3 text-copy-14 text-negative transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11"
                          >
                            {isDeleting ? 'Deleting…' : 'Delete'}
                          </button>
                        </div>
                      ) : null}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>

          <ShowMoreRows
            visibleCount={visibleNotes.length}
            totalCount={filteredNotes.length}
            itemLabel="notes"
            initialLimit={INITIAL_VISIBLE_NOTES}
            onShowMore={() => setVisibleLimit(current => Math.min(filteredNotes.length, current + 100))}
            onShowFewer={() => setVisibleLimit(INITIAL_VISIBLE_NOTES)}
          />
        </>
      )}

      {canEdit && showAddButton ? (
        <AddTeamNoteSheet
          projectName={projectName}
          open={addOpen}
          onOpenChange={setAddOpen}
          onCreated={onNoteCreated}
        />
      ) : null}

      {deletedUndo ? (
        <div className="toast-viewport" aria-label="Note actions">
          <section role="status" aria-live="polite" data-state="open" className="toast-card toast-card-neutral">
            <div className="toast-copy">
              <p className="toast-title">Note deleted</p>
              <button
                type="button"
                className="toast-action"
                disabled={createNote.isPending}
                onClick={asyncHandler(handleUndoDelete)}
              >
                {createNote.isPending ? 'Restoring…' : 'Undo'}
              </button>
            </div>
            <button
              type="button"
              onClick={dismissUndoToast}
              className="toast-dismiss"
              aria-label="Dismiss"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </section>
        </div>
      ) : null}
    </section>
  )
}
