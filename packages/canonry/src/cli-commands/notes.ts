import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, requirePositional, requireProject, stringOption, unknownSubcommand } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const LIST_USAGE = 'canonry notes list <project> [--since <YYYY-MM-DD>] [--until <YYYY-MM-DD>] [--client-visible|--internal] [--format json|jsonl]'
const ADD_USAGE = 'canonry notes add <project> <text> [--date <YYYY-MM-DD>] [--client-visible] [--format json]'
const EDIT_USAGE = 'canonry notes edit <project> <note-id> (--text <text> | --date <YYYY-MM-DD> | --client-visible | --internal)... [--format json]'
const DELETE_USAGE = 'canonry notes delete <project> <note-id> [--format json]'
const ROOT_USAGE = 'canonry notes <list|add|edit|delete> <project> [args]'

const AUDIENCE_OPTIONS = { 'client-visible': { type: 'boolean' as const }, internal: { type: 'boolean' as const } }

/** `--client-visible` is true, `--internal` is false, neither leaves it out. */
function parseAudience(input: CliCommandInput, command: string, usage: string): boolean | undefined {
  const clientVisible = getBoolean(input.values, 'client-visible')
  const internal = getBoolean(input.values, 'internal')
  if (clientVisible && internal) {
    throw usageError(`Error: pass --client-visible or --internal, not both\nUsage: ${usage}`, {
      message: 'pass --client-visible or --internal, not both',
      details: { command, usage },
    })
  }
  return clientVisible ? true : internal ? false : undefined
}

function refuseExtraArguments(input: CliCommandInput, expected: number, command: string, usage: string): void {
  if (input.positionals.length <= expected) return
  throw usageError(`Error: too many arguments; quote the text of a note\nUsage: ${usage}`, {
    message: 'too many arguments; quote the text of a note',
    details: { command, usage },
  })
}

/** Today where the command runs, as the dashboard's form starts with. */
function localToday(): string {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export const NOTES_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['notes', 'list'],
    usage: LIST_USAGE,
    help: 'Team notes, newest date first. Each marks a day on the charts and says whether the client sees it. Dates are inclusive.',
    options: { since: stringOption(), until: stringOption(), ...AUDIENCE_OPTIONS },
    run: async (input) => {
      const { listNotes } = await import('../commands/notes.js')
      const project = requireProject(input, 'notes.list', LIST_USAGE)
      const since = getString(input.values, 'since')
      const until = getString(input.values, 'until')
      const clientVisible = parseAudience(input, 'notes.list', LIST_USAGE)
      await listNotes(project, {
        ...(since !== undefined ? { since } : {}),
        ...(until !== undefined ? { until } : {}),
        ...(clientVisible !== undefined ? { clientVisible: clientVisible ? 'true' : 'false' } : {}),
      }, input.format)
    },
  },
  {
    path: ['notes', 'add'],
    usage: ADD_USAGE,
    help: 'Add a note of up to 500 characters, on today unless --date says otherwise. Only the team sees it unless you pass --client-visible.',
    options: { date: stringOption(), 'client-visible': { type: 'boolean' } },
    run: async (input) => {
      const { addNote } = await import('../commands/notes.js')
      const project = requireProject(input, 'notes.add', ADD_USAGE)
      const body = requirePositional(input, 1, { command: 'notes.add', usage: ADD_USAGE, message: 'note text is required' })
      refuseExtraArguments(input, 2, 'notes.add', ADD_USAGE)
      await addNote(project, {
        occurredOn: getString(input.values, 'date') ?? localToday(),
        body,
        clientVisible: getBoolean(input.values, 'client-visible'),
      }, input.format)
    },
  },
  {
    path: ['notes', 'edit'],
    usage: EDIT_USAGE,
    help: 'Change a note\'s text, date or who sees it. What you leave out stays. <note-id> comes from `notes list`.',
    options: { text: stringOption(), date: stringOption(), ...AUDIENCE_OPTIONS },
    run: async (input) => {
      const { editNote } = await import('../commands/notes.js')
      const project = requireProject(input, 'notes.edit', EDIT_USAGE)
      const id = requirePositional(input, 1, { command: 'notes.edit', usage: EDIT_USAGE, message: 'note ID is required' })
      refuseExtraArguments(input, 2, 'notes.edit', EDIT_USAGE)
      const body = getString(input.values, 'text')
      const occurredOn = getString(input.values, 'date')
      const clientVisible = parseAudience(input, 'notes.edit', EDIT_USAGE)
      if (body === undefined && occurredOn === undefined && clientVisible === undefined) {
        throw usageError(`Error: pass at least one of --text, --date, --client-visible or --internal\nUsage: ${EDIT_USAGE}`, {
          message: 'pass at least one of --text, --date, --client-visible or --internal',
          details: { command: 'notes.edit', usage: EDIT_USAGE },
        })
      }
      await editNote(project, id, {
        ...(occurredOn !== undefined ? { occurredOn } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(clientVisible !== undefined ? { clientVisible } : {}),
      }, input.format)
    },
  },
  {
    path: ['notes', 'delete'],
    usage: DELETE_USAGE,
    help: 'Delete one note. Change history keeps what it said.',
    run: async (input) => {
      const { deleteNote } = await import('../commands/notes.js')
      const project = requireProject(input, 'notes.delete', DELETE_USAGE)
      const id = requirePositional(input, 1, { command: 'notes.delete', usage: DELETE_USAGE, message: 'note ID is required' })
      refuseExtraArguments(input, 2, 'notes.delete', DELETE_USAGE)
      await deleteNote(project, id, input.format)
    },
  },
  {
    path: ['notes'],
    usage: ROOT_USAGE,
    run: async (input) => {
      unknownSubcommand(input.positionals[0], { command: 'notes', usage: ROOT_USAGE, available: ['list', 'add', 'edit', 'delete'] })
    },
  },
]
