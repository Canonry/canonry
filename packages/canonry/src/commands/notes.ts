import type { CreateProjectNoteBody, ProjectNote, UpdateProjectNoteBody } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat } from '../cli-error.js'
import { emitJsonl } from '../cli-output.js'

export interface NotesListOptions {
  since?: string
  until?: string
  clientVisible?: 'true' | 'false'
}

function audienceLabel(note: ProjectNote): string {
  return note.clientVisible ? 'shown in client view' : 'team only'
}

/** `canonry notes list <project>`: collection, newest date first, so jsonl streams one record per note. */
export async function listNotes(project: string, options: NotesListOptions, format?: string): Promise<void> {
  const data = await createApiClient().listProjectNotes(project, options)
  if (format === 'json') {
    console.log(JSON.stringify(data, null, 2))
    return
  }
  if (format === 'jsonl') {
    emitJsonl(data.notes.map(note => ({ project, ...note })))
    return
  }
  if (data.notes.length === 0) {
    const filtered = options.since !== undefined || options.until !== undefined || options.clientVisible !== undefined
    console.log(filtered ? `No team notes match in "${project}".` : `No team notes for "${project}". Add one with: canonry notes add ${project} "<text>"`)
    return
  }
  console.log(`Team notes for "${project}" (${data.notes.length}):\n`)
  for (const note of data.notes) {
    console.log(`  ${note.occurredOn}  ${note.body}`)
    console.log(`    ${audienceLabel(note)} · ${note.authorName} · ${note.id}`)
  }
}

export async function addNote(project: string, body: CreateProjectNoteBody, format?: string): Promise<void> {
  const note = await createApiClient().createProjectNote(project, body)
  if (isMachineFormat(format)) {
    console.log(JSON.stringify(note, null, 2))
    return
  }
  console.log(`Added a note on ${note.occurredOn} to "${project}" (${audienceLabel(note)}): ${note.id}`)
}

export async function editNote(project: string, id: string, patch: UpdateProjectNoteBody, format?: string): Promise<void> {
  const note = await createApiClient().updateProjectNote(project, id, patch)
  if (isMachineFormat(format)) {
    console.log(JSON.stringify(note, null, 2))
    return
  }
  console.log(`Saved the note on ${note.occurredOn} in "${project}" (${audienceLabel(note)}): ${note.id}`)
}

export async function deleteNote(project: string, id: string, format?: string): Promise<void> {
  await createApiClient().deleteProjectNote(project, id)
  if (isMachineFormat(format)) {
    console.log(JSON.stringify({ id, deleted: true }, null, 2))
    return
  }
  console.log(`Deleted note ${id} from "${project}".`)
}
