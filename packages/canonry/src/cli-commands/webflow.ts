import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, requireProject, requireStringOption, stringOption } from '../cli-command-helpers.js'
import { usageError } from '../cli-error.js'
import { readStdinLine } from '../cli-input.js'

const tokenSources = '--token-stdin or --token-env <VAR>'
const connectUsage = 'canonry webflow connect <project> --site-id <id> (--token-stdin | --token-env <VAR>) [--format json]'
const statusUsage = 'canonry webflow status <project> [--format json]'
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
    usage: 'canonry webflow <connect|status|disconnect|pages|page|collections|items|item|assets|inventory|seo-page|sync|seo-context|changes> <project>',
    redactParseErrors: true,
    run: async () => {
      throw usageError('Choose a Webflow subcommand. Run canonry webflow --help for available commands.')
    },
  },
]
