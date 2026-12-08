import { OperationAccesses, parseWebflowFieldOverride, webflowOnboardOptionsSchema } from '@canonry/canonry-contracts'
import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'
import { readStdinLine } from '../cli-input.js'

const tokenSources = '--token-stdin or --token-env <VAR>'
const connectUsage = 'canonry webflow connect <project> --site-id <id> (--token-stdin | --token-env <VAR>) [--format json]'
const statusUsage = 'canonry webflow status <project> [--format json]'
const onboardUsage = 'canonry webflow onboard <project> [--collection <id|slug>] [--map <field>=<slug> ...] [--structured-data] [--apply] [--format json]'
const disconnectUsage = 'canonry webflow disconnect <project> [--format json]'

function webflowProject(input: CliCommandInput, command: string, usage: string): string {
  if (input.positionals.length > 1) {
    throw usageError(`Only the project name is accepted as a positional argument. For a Webflow token, use ${tokenSources}.`)
  }
  return requireProject(input, command, usage)
}

async function readToken(input: CliCommandInput): Promise<string> {
  const fromStdin = getBoolean(input.values, 'token-stdin')
  const variable = getString(input.values, 'token-env')
  if (fromStdin === (variable !== undefined)) {
    throw usageError(`Choose exactly one Webflow token source. Use ${tokenSources}.`)
  }
  if (fromStdin && process.stdin.isTTY) {
    throw usageError('Pipe the Webflow token to --token-stdin or use --token-env <VAR>.')
  }
  const token = fromStdin
    ? await readStdinLine('Webflow token')
    : variable && /^[a-z_]\w*$/i.test(variable) && Object.hasOwn(process.env, variable)
      ? process.env[variable]
      : undefined
  if (!token?.trim()) throw usageError(`A Webflow token is required. Use ${tokenSources}.`)
  return token.trim()
}

export const WEBFLOW_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['webflow', 'connect'],
    usage: connectUsage,
    redactParseErrors: true,
    options: { 'site-id': stringOption(), 'token-stdin': { type: 'boolean' }, 'token-env': stringOption() },
    run: async input => {
      const command = 'webflow.connect'
      const project = webflowProject(input, command, connectUsage)
      const siteId = requireStringOption(input, 'site-id', { command, usage: connectUsage, message: '--site-id is required' })
      const token = await readToken(input)
      const { webflowConnect } = await import('../commands/webflow.js')
      await webflowConnect(project, siteId, token, input.format)
    },
  },
  {
    path: ['webflow', 'status'],
    usage: statusUsage,
    redactParseErrors: true,
    run: async input => {
      const project = webflowProject(input, 'webflow.status', statusUsage)
      const { webflowStatus } = await import('../commands/webflow.js')
      await webflowStatus(project, input.format)
    },
  },
  {
    path: ['webflow', 'onboard'],
    usage: onboardUsage,
    redactParseErrors: true,
    help: 'Preview CMS field mappings and show the fields Canonry would add. Pass --apply to create the listed Canonry fields and save the mapping.',
    options: {
      collection: stringOption(), map: multiStringOption(), 'structured-data': { type: 'boolean' }, apply: { type: 'boolean' },
    },
    accessFor: ({ values }) => getBoolean(values, 'apply') ? OperationAccesses.write : OperationAccesses.live,
    run: async input => {
      const project = webflowProject(input, 'webflow.onboard', onboardUsage)
      const options = webflowOnboardOptionsSchema.safeParse({
        collection: getString(input.values, 'collection'),
        map: getStringArray(input.values, 'map')?.map(parseWebflowFieldOverride),
        structuredData: getBoolean(input.values, 'structured-data') || undefined,
      })
      if (!options.success) throw usageError('Use a collection ID or slug and repeat --map <field>=<slug> for each explicit field mapping.')
      const { webflowOnboard } = await import('../commands/webflow.js')
      await webflowOnboard(project, options.data, getBoolean(input.values, 'apply'), input.format)
    },
  },
  {
    path: ['webflow', 'disconnect'],
    usage: disconnectUsage,
    redactParseErrors: true,
    run: async input => {
      const project = webflowProject(input, 'webflow.disconnect', disconnectUsage)
      const { webflowDisconnect } = await import('../commands/webflow.js')
      await webflowDisconnect(project, input.format)
    },
  },
  {
    path: ['webflow'],
    usage: 'canonry webflow <connect|status|onboard|disconnect|publish-item|unpublish-item|pages|page|collections|items|item|create-item|update-item|preview|schema-check|assets|upload-asset|inventory|seo-page|sync|seo-context|changes|set-meta> <project>',
    redactParseErrors: true,
    run: async () => {
      throw usageError('Choose a Webflow subcommand. Run canonry webflow --help for available commands.')
    },
  },
]
