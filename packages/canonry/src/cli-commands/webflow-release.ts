import { webflowPublishItemRequestSchema, webflowResourceIdSchema, webflowUnpublishItemRequestSchema } from '@canonry/canonry-contracts'
import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getString, requirePositional, requireProject, stringOption } from '../cli-command-helpers.js'
import { parseCliInput, usageError } from '../cli-error.js'
import { printWebflowResponse } from '../commands/webflow.js'

const options = { locale: stringOption(), host: stringOption() }
const scopeHelp = '[--locale <id>] [--host <host>]'
const publishUsage = 'canonry webflow publish-item <project> <item-id> --expected-updated <iso> ' + scopeHelp
const unpublishUsage = 'canonry webflow unpublish-item <project> <item-id> ' + scopeHelp

function releaseInput(input: CliCommandInput, command: string, usage: string) {
  if (input.positionals.length > 2) throw usageError('Expected a project and a Webflow CMS item ID.')
  return {
    project: requireProject(input, command, usage),
    itemId: parseCliInput(webflowResourceIdSchema, requirePositional(input, 1, {
      command, usage, message: 'Webflow CMS item ID is required',
    }), 'Webflow item ID'),
    localeId: getString(input.values, 'locale'),
    host: getString(input.values, 'host'),
  }
}

export const WEBFLOW_RELEASE_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['webflow', 'publish-item'],
    usage: publishUsage,
    help: 'Release one reviewed CMS item and check the live item and public URL.',
    access: 'write',
    redactParseErrors: true,
    options: { ...options, 'expected-updated': stringOption() },
    run: input => {
      const { project, itemId, ...scope } = releaseInput(input, 'webflow.publish-item', publishUsage)
      const body = parseCliInput(webflowPublishItemRequestSchema, {
        ...scope, expectedUpdated: getString(input.values, 'expected-updated'),
      }, 'Webflow item publication options')
      return printWebflowResponse(client => client.publishWebflowItem(project, itemId, body))
    },
  },
  {
    path: ['webflow', 'unpublish-item'],
    usage: unpublishUsage,
    help: 'Remove one CMS item from the live site and retain its staged version.',
    access: 'write',
    redactParseErrors: true,
    options,
    run: input => {
      const { project, itemId, ...scope } = releaseInput(input, 'webflow.unpublish-item', unpublishUsage)
      const body = parseCliInput(webflowUnpublishItemRequestSchema, scope, 'Webflow item unpublication options')
      return printWebflowResponse(client => client.unpublishWebflowItem(project, itemId, body))
    },
  },
]
