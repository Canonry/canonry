import type { CliCommandSpec } from '../cli-dispatch.js'
import { getString, parseIntegerOption, requirePositional, requireProject, stringOption, unknownSubcommand } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'

const LIST_USAGE = 'canonry topics list <project> [--format json|jsonl]'
const CREATE_USAGE = 'canonry topics create <project> <name> [--description <text>] [--format json]'
const RENAME_USAGE = 'canonry topics rename <project> <topic> <new-name> [--format json]'
const UPDATE_USAGE = 'canonry topics update <project> <topic> (--name <name> | --description <text> | --sort-order <n>)... [--format json]'
const DELETE_USAGE = 'canonry topics delete <project> <topic> [--format json]'
const ASSIGN_USAGE = 'canonry topics assign <project> <topic> <query...> [--format json]'
const UNASSIGN_USAGE = 'canonry topics unassign <project> <query...> [--format json]'
const ROOT_USAGE = 'canonry topics <list|create|rename|update|delete|assign|unassign> <project> [args]'

export const TOPICS_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['topics', 'list'],
    usage: LIST_USAGE,
    help: 'Each topic with the tracked queries in it now, then the Unassigned queries. JSONL streams one record per topic, then one for Unassigned.',
    run: async (input) => {
      const { listTopics } = await import('../commands/topics.js')
      await listTopics(requireProject(input, 'topics.list', LIST_USAGE), input.format)
    },
  },
  {
    path: ['topics', 'create'],
    usage: CREATE_USAGE,
    help: 'Topics are manual and start empty; add queries with `topics assign`. Names are unique per project (case and spacing ignored); "Unassigned" is reserved. Simple projects only.',
    options: { description: stringOption() },
    run: async (input) => {
      const { createTopic } = await import('../commands/topics.js')
      const project = requireProject(input, 'topics.create', CREATE_USAGE)
      const name = requirePositional(input, 1, { command: 'topics.create', usage: CREATE_USAGE, message: 'topic name is required' })
      await createTopic(project, name, getString(input.values, 'description'), input.format)
    },
  },
  {
    path: ['topics', 'rename'],
    usage: RENAME_USAGE,
    help: '<topic> is the topic\'s name or id. Its queries and their history are untouched.',
    run: async (input) => {
      const { updateTopic } = await import('../commands/topics.js')
      const project = requireProject(input, 'topics.rename', RENAME_USAGE)
      const topic = requirePositional(input, 1, { command: 'topics.rename', usage: RENAME_USAGE, message: 'topic is required' })
      const name = requirePositional(input, 2, { command: 'topics.rename', usage: RENAME_USAGE, message: 'new name is required' })
      await updateTopic(project, topic, { name }, input.format)
    },
  },
  {
    path: ['topics', 'update'],
    usage: UPDATE_USAGE,
    help: 'Change a topic\'s name, description (an empty value clears it) or position. <topic> is its name or id.',
    options: { name: stringOption(), description: stringOption(), 'sort-order': stringOption() },
    run: async (input) => {
      const { updateTopic } = await import('../commands/topics.js')
      const project = requireProject(input, 'topics.update', UPDATE_USAGE)
      const topic = requirePositional(input, 1, { command: 'topics.update', usage: UPDATE_USAGE, message: 'topic is required' })
      const name = getString(input.values, 'name')
      const description = getString(input.values, 'description')
      const sortOrder = parseIntegerOption(input, 'sort-order', { command: 'topics.update', usage: UPDATE_USAGE, message: '--sort-order must be an integer' })
      if (name === undefined && description === undefined && sortOrder === undefined) {
        throw usageError(`Error: pass at least one of --name, --description or --sort-order\nUsage: ${UPDATE_USAGE}`, {
          message: 'pass at least one of --name, --description or --sort-order',
          details: { command: 'topics.update', usage: UPDATE_USAGE },
        })
      }
      await updateTopic(project, topic, {
        ...(name !== undefined ? { name } : {}),
        ...(description !== undefined ? { description } : {}),
        ...(sortOrder !== undefined ? { sortOrder } : {}),
      }, input.format)
    },
  },
  {
    path: ['topics', 'delete'],
    usage: DELETE_USAGE,
    help: 'Its queries return to Unassigned. No query, answer or history is deleted.',
    run: async (input) => {
      const { deleteTopic } = await import('../commands/topics.js')
      const project = requireProject(input, 'topics.delete', DELETE_USAGE)
      const topic = requirePositional(input, 1, { command: 'topics.delete', usage: DELETE_USAGE, message: 'topic is required' })
      await deleteTopic(project, topic, input.format)
    },
  },
  {
    path: ['topics', 'assign'],
    usage: ASSIGN_USAGE,
    help: 'Put tracked queries (matched by text, case ignored) into a topic. A query in another topic moves: a query belongs to at most one.',
    run: async (input) => {
      const { assignTopic } = await import('../commands/topics.js')
      const project = requireProject(input, 'topics.assign', ASSIGN_USAGE)
      const topic = requirePositional(input, 1, { command: 'topics.assign', usage: ASSIGN_USAGE, message: 'topic is required' })
      const queries = input.positionals.slice(2)
      if (queries.length === 0) {
        throw usageError(`Error: at least one query is required\nUsage: ${ASSIGN_USAGE}`, {
          message: 'at least one query is required',
          details: { command: 'topics.assign', usage: ASSIGN_USAGE },
        })
      }
      await assignTopic(project, topic, queries, input.format)
    },
  },
  {
    path: ['topics', 'unassign'],
    usage: UNASSIGN_USAGE,
    help: 'Return tracked queries to Unassigned.',
    run: async (input) => {
      const { assignTopic } = await import('../commands/topics.js')
      const project = requireProject(input, 'topics.unassign', UNASSIGN_USAGE)
      const queries = input.positionals.slice(1)
      if (queries.length === 0) {
        throw usageError(`Error: at least one query is required\nUsage: ${UNASSIGN_USAGE}`, {
          message: 'at least one query is required',
          details: { command: 'topics.unassign', usage: UNASSIGN_USAGE },
        })
      }
      await assignTopic(project, null, queries, input.format)
    },
  },
  {
    path: ['topics'],
    usage: ROOT_USAGE,
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'topics',
        usage: ROOT_USAGE,
        available: ['list', 'create', 'rename', 'update', 'delete', 'assign', 'unassign'],
      })
    },
  },
]
