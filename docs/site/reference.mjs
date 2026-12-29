import { buildCliCatalog } from '../../packages/canonry/src/cli-catalog.ts'
import { REGISTERED_CLI_COMMANDS } from '../../packages/canonry/src/cli-commands.ts'
import { canonryMcpTools, toolOperationAccess } from '../../packages/canonry/src/mcp/tool-registry.ts'
import { buildOpenApiDocument } from '../../packages/api-routes/src/openapi.ts'
import { NOTIFICATION_EVENT_DESCRIPTIONS, notificationEventSchema } from '../../packages/contracts/src/notification.ts'
import { slug } from 'github-slugger'

export const webhookEvents = notificationEventSchema.options
const cli = buildCliCatalog(REGISTERED_CLI_COMMANDS)
export const version = cli.version
const spec = buildOpenApiDocument({ includeCanonryLocal: true, version })
const tools = canonryMcpTools.map(t => ({
  name: t.name, title: t.title, description: t.description, tier: t.tier,
  access: toolOperationAccess(t), requiredScope: t.requiredScope,
  requiresOperator: t.requiresOperator, requiresConnectionProfile: t.requiresConnectionProfile,
  inputSchema: t.inputJsonSchema, operations: t.openApiOperations,
}))

const literal = value => '`' + value + '`'
const fence = (text, language = '') => '\n```' + language + '\n' + text + '\n```\n'
const accessNote = 'Check access before running anything. **Stored** reads saved data. **Live** can contact a provider or use credits. **Write** can change state or start work. Ask for approval before live calls and writes.'
const options = flags => flags.map(flag => literal('--' + flag.name + (flag.type === 'string' ? ' <value>' : '')) + (flag.multiple ? ' (repeatable)' : '')).join(', ')

export function references(add, asset) {
  // The parser adds global options to every spec, even when dispatch would reject them.
  const globalNames = new Set(cli.globalOptions.map(option => option.name))
  for (const group of cli.groups) {
    for (const command of group.commands) command.options = command.options.filter(o => !globalNames.has(o.name))
  }
  asset('cli.json', JSON.stringify(cli))
  asset('openapi.json', JSON.stringify(spec))
  asset('tools.json', JSON.stringify(tools))
  const source = 'packages/canonry/src/cli-commands.ts'
  const groups = new Map()
  for (const group of cli.groups) {
    const { root, summary, section, commands } = group
    const path = '/cli/' + root
    const links = groups.get(section) ?? []
    links.push(`- [cnry ${root}](${path}) — ${summary}`)
    groups.set(section, links)
    const body = commands.map(c => [
      '## cnry ' + c.path.join(' '), fence(c.usage, 'bash'),
      'Access **' + c.access + '**' + (c.supportsDryRun ? ' · Supports `--dry-run`' : ''),
      c.options.length ? '**Options** ' + options(c.options) : '',
    ].filter(Boolean).join('\n\n')).join('\n\n')
    const events = root === 'notify' && [
      '## Webhook events', 'See [Notifications](/handbook#notifications) for when each one is sent and what it carries.',
      webhookEvents.map(event => `- ${literal(event)}: ${NOTIFICATION_EVENT_DESCRIPTIONS[event]}`).join('\n'),
    ].join('\n\n')
    add(path, 'cnry ' + root, source, [summary, accessNote, body, events].filter(Boolean).join('\n\n'), '/cli')
  }
  add('/cli', 'CLI reference', source, [
    'Use `cnry` or `canonry` in a terminal. See the [CLI handbook](/handbook) for workflows or download the [command catalog](/cli.json) as JSON.',
    fence('cnry --help\ncnry --stored-only project list --format json', 'bash'), accessNote,
    '## Global options', options(cli.globalOptions),
    'These are parser options. Use `--dry-run` only where preview support is marked. Use `--fields` on supported printed JSON results. Check `--help` for the command’s output formats. The `--stored-only` guard refuses live calls and writes.',
    ...Array.from(groups, ([name, rows]) => '## ' + name + '\n\n' + rows.join('\n')),
  ].join('\n\n'))

  const apiSource = 'packages/api-routes/src/openapi.ts'
  const operations = Object.entries(spec.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, op]) => ({ ...op, route: method.toUpperCase() + ' ' + path })))
  const apiLinks = []
  for (const [tag, routes] of Object.entries(Object.groupBy(operations, op => op.tags?.[0] || 'Other'))) {
    const path = '/api/' + slug(tag)
    apiLinks.push(`- [${tag}](${path}) (${routes.length})`)
    const body = routes.map(op => [
      '## ' + op.route, op.summary + (op.deprecated ? ' **Deprecated.**' : ''),
      'Access **' + op['x-canonry-access'] + '** · ' + literal(op.operationId),
      op.description, op.parameters?.length && '**Parameters** ' + op.parameters.map(p =>
        literal(p.name) + ' (' + p.in + (p.required ? ', required' : '') + ')').join(', '),
      op.requestBody && '**Request body** ' + fence(JSON.stringify(op.requestBody, null, 2), 'json'),
      '**Responses** ' + Object.entries(op.responses).map(([status, response]) =>
        literal(status) + ' ' + response.description).join(' · '),
    ].filter(Boolean).join('\n\n')).join('\n\n')
    add(path, tag + ' API', apiSource, [accessNote, 'See [OpenAPI](/openapi.json) for parameters and response schemas.', body].join('\n\n'), '/api')
  }
  add('/api', 'REST API', apiSource, [
    'Use the base URL of your own Canonry instance. Send your API key as a bearer token over HTTPS. Keep keys in your environment and give agents the narrowest scope they need. See [API keys](/handbook#api-keys).',
    fence('curl -fsS -H "Authorization: Bearer $CANONRY_API_KEY" \\\n  "$CANONRY_URL/api/v1/projects"', 'bash'),
    'Download the [OpenAPI specification](/openapi.json), including local Aero routes. Check `/api/v1/openapi.json` on your own server for the deployed version. Each operation declares `x-canonry-access`.',
    accessNote, '## Endpoints by feature', apiLinks.sort().join('\n'),
  ].join('\n\n'))

  const toolSource = 'packages/canonry/src/mcp/tool-registry.ts'
  const toolLinks = []
  for (const [tier, entries] of Object.entries(Object.groupBy(tools, t => t.tier))) {
    const path = '/tools/' + slug(tier)
    toolLinks.push(`- [${tier}](${path}) (${entries.length})`)
    const body = entries.map(t => [
      '## ' + t.name, t.description,
      ['Access **' + t.access + '**', t.requiredScope && literal(t.requiredScope), t.requiresOperator && 'Operator only',
        t.requiresConnectionProfile && 'Connection profile required'].filter(Boolean).join(' · '),
      '**Input schema**' + fence(JSON.stringify(t.inputSchema, null, 2), 'json'),
    ].join('\n\n')).join('\n\n')
    add(path, 'MCP tools · ' + tier, toolSource, accessNote + '\n\n' + body, '/tools')
  }
  add('/tools', 'MCP tool reference', toolSource, [
    'Start with [MCP setup](/mcp). Your client, toolkits and permissions determine which registered tools you can call. Download the [tool catalog](/tools.json) for input schemas and access requirements.',
    accessNote, '## Tools by tier', toolLinks.sort().join('\n'),
  ].join('\n\n'))
  return { commands: cli.groups.flatMap(g => g.commands).length, operations: operations.length, tools: tools.length }
}
