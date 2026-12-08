import {
  webflowChangesQuerySchema, webflowSeoContextQuerySchema, webflowSyncRequestSchema,
} from '@canonry/canonry-contracts'
import type { CliCommandInput, CliCommandSpec, CliValues } from '../cli-dispatch.js'
import { getBoolean, getString, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'
import { parseCliInput, usageError } from '../cli-error.js'
import { printWebflowResponse } from '../commands/webflow.js'

const pagingOptions = { cursor: stringOption(), limit: stringOption() }
const syncUsage = 'canonry webflow sync <project> [--locale <id>] [--host <host>] [--resume <cursor>] [--full]'
const contextUsage = 'canonry webflow seo-context <project> [--snapshot <id>] [--url <url>] [--locale <id>] [--host <host>] [--collection <id>] [--from <date>] [--to <date>] [--include <sections>] [--cursor <cursor>] [--limit <n>]'
const changesUsage = 'canonry webflow changes <project> --since <snapshot-id> [--snapshot <id>] [--cursor <cursor>] [--limit <n>]'

function paging(values: CliValues) {
  const limit = getString(values, 'limit')
  return { cursor: getString(values, 'cursor'), limit: limit === undefined ? undefined : Number(limit) }
}

function snapshotProject(input: CliCommandInput, command: string, usage: string) {
  if (input.positionals.length > 1) throw usageError('Only the project name is accepted as a positional argument.')
  return requireProject(input, command, usage)
}

export const WEBFLOW_SNAPSHOT_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['webflow', 'sync'],
    usage: syncUsage,
    help: 'Collect a bounded snapshot of public evidence. Use the returned resume cursor to continue a paused collection.',
    access: 'write',
    redactParseErrors: true,
    options: { locale: stringOption(), host: stringOption(), resume: stringOption(), full: { type: 'boolean' } },
    run: input => {
      const project = snapshotProject(input, 'webflow.sync', syncUsage)
      const values = input.values
      const body = parseCliInput(webflowSyncRequestSchema, {
        localeId: getString(values, 'locale'), host: getString(values, 'host'),
        resume: getString(values, 'resume'), full: getBoolean(values, 'full') || undefined,
      }, 'Webflow sync options')
      return printWebflowResponse(client => client.syncWebflow(project, body))
    },
  },
  {
    path: ['webflow', 'seo-context'],
    usage: contextUsage,
    help: 'Read a saved snapshot without provider calls. Use a comma-separated include list to select evidence from the snapshot.',
    access: 'stored',
    redactParseErrors: true,
    options: {
      ...pagingOptions, snapshot: stringOption(), url: stringOption(), locale: stringOption(), host: stringOption(),
      collection: stringOption(), from: stringOption(), to: stringOption(), include: stringOption(),
    },
    run: input => {
      const project = snapshotProject(input, 'webflow.seo-context', contextUsage)
      const values = input.values
      const query = parseCliInput(webflowSeoContextQuerySchema, {
        ...paging(values), snapshot: getString(values, 'snapshot'), url: getString(values, 'url'),
        localeId: getString(values, 'locale'), host: getString(values, 'host'), collection: getString(values, 'collection'),
        from: getString(values, 'from'), to: getString(values, 'to'),
        include: getString(values, 'include')?.split(',').map(section => section.trim()),
      }, 'Webflow snapshot filters')
      return printWebflowResponse(client => client.getWebflowSeoContext(project, query))
    },
  },
  {
    path: ['webflow', 'changes'],
    usage: changesUsage,
    help: 'Compare saved observations by stable identity. A partial snapshot cannot establish a removal.',
    access: 'stored',
    redactParseErrors: true,
    options: { ...pagingOptions, since: stringOption(), snapshot: stringOption() },
    run: input => {
      const command = 'webflow.changes'
      const project = snapshotProject(input, command, changesUsage)
      const values = input.values
      const since = requireStringOption(input, 'since', { command, usage: changesUsage, message: '--since is required' })
      const query = parseCliInput(webflowChangesQuerySchema, {
        ...paging(values), since, snapshot: getString(values, 'snapshot'),
      }, 'Webflow snapshot comparison filters')
      return printWebflowResponse(client => client.getWebflowChanges(project, query))
    },
  },
]
