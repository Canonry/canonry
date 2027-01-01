/**
 * What an agent is asked to do for each row of Settings and Project settings.
 *
 * A row's id picks its entry, so every row that opens in place gets one without
 * passing anything. `packages/canonry/test/setting-agent-prompts.test.ts` runs
 * every command through the CLI's own parser and looks every tool up in the MCP
 * registry: a prompt can only name what this version ships.
 */
import { ProviderNames } from '@canonry/canonry-contracts'

export interface SettingAgentScope {
  /** The project whose settings are open. Absent in workspace Settings. */
  projectName?: string
  /** This dashboard's address, without a trailing slash. */
  instanceUrl: string
  /** Whether this install offers the command line. A hosted one offers MCP tools only. */
  commandLine: boolean
}

export interface SettingAgentTask {
  /** The request, in the imperative and without the final period. */
  ask: string
  commands: readonly string[]
  /** MCP tools a connected agent can call. Operator-only tools stay out: most connections do not have them. */
  tools: readonly string[]
  /** What to do for this setting in particular, between reading it and checking it. */
  steps?: readonly string[]
  /** A key, password or address that must never enter the conversation. */
  secret?: string
}

export type SettingAgentHelp =
  | { available: true; prompt: string }
  | { available: false; reason: string }

const SIGN_IN = 'I sign in myself: give me the link to open in my browser, and go on when I say it is done.'
const GOOGLE_APP = 'This needs my own Google app. If Canonry says Google sign-in is not configured, stop and send me to Settings, Data sources, Your own Google app first.'
const REFUSED = 'If Canonry refuses a step, stop and tell me what it said.'
const NO_PAID_SEARCH = 'Changing the account or its settings buys nothing. Do not start an update: each one is billed.'

/** A project or id as one shell word. */
function shellWord(value: string): string {
  return /^[\w.:/@-]+$/.test(value) ? value : `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

function engineConnection(name: string): SettingAgentTask {
  if (name === ProviderNames.cdpChatgpt) {
    return {
      ask: 'Connect ChatGPT in Chrome, so Canonry reads ChatGPT answers in a browser window',
      commands: ['cnry cdp status --format json', 'cnry cdp connect --host <host> --port <port>'],
      tools: [],
      steps: ['Chrome must run with remote debugging and its own profile on the computer that runs Canonry. I sign in to ChatGPT there myself.', 'The new address applies after Canonry restarts. Ask me before you restart it.'],
    }
  }
  const engine = shellWord(name)
  return {
    ask: `Set up the AI engine connection "${name}", or change its model and limits if it is already connected`,
    commands: [
      `cnry settings provider-info ${engine} --format json`,
      name === ProviderNames.local
        ? `cnry settings provider ${engine} --base-url <url> --model <model>`
        : `cnry settings provider ${engine} --api-key <key>`,
      `cnry settings provider ${engine} --max-per-minute <n> --max-per-day <n>`,
      `cnry settings provider test ${engine} --format json`,
    ],
    tools: ['canonry_provider_settings_get', 'canonry_provider_settings_update', 'canonry_provider_test'],
    steps: ['This connection serves every project. Tell me which projects use it before you change it.', 'A connection test can send one short request on my account. Ask me before you run it.'],
    secret: 'API key',
  }
}

const REUSE_ACCOUNT = 'If it is not connected, check first whether another website here already has a Google account I can use, and ask me which one. Otherwise start the sign-in.'
const FIRST_SYNC = 'then start its first sync and tell me whether it worked.'

function searchConsole(project: string, ask: string): SettingAgentTask {
  return {
    ask,
    commands: [
      `cnry google status ${project} --format json`,
      `cnry google sign-ins ${project} --type gsc --format json`,
      `cnry google connect ${project} --type gsc --from-project <project>`,
      `cnry google connect ${project} --type gsc`,
      `cnry google properties ${project} --format json`,
      `cnry google set-property ${project} <url>`,
      `cnry google sync ${project} --wait`,
    ],
    tools: ['canonry_google_connections_list', 'canonry_google_sign_ins', 'canonry_google_reuse_sign_in', 'canonry_gsc_connect', 'canonry_gsc_properties', 'canonry_gsc_set_property', 'canonry_gsc_sync'],
    steps: [REUSE_ACCOUNT, SIGN_IN, `List the properties and let me pick one, ${FIRST_SYNC}`, REFUSED],
  }
}

function googleAnalytics(project: string, ask: string): SettingAgentTask {
  return {
    ask,
    commands: [
      `cnry ga status ${project} --format json`,
      `cnry google sign-ins ${project} --type ga4 --format json`,
      `cnry google connect ${project} --type ga4 --from-project <project>`,
      `cnry google connect ${project} --type ga4`,
      `cnry ga properties ${project} --format json`,
      `cnry ga connect ${project} --property-id <id>`,
      `cnry ga sync ${project}`,
    ],
    tools: ['canonry_ga_status', 'canonry_google_sign_ins', 'canonry_google_reuse_sign_in', 'canonry_ga_oauth_start', 'canonry_ga_properties', 'canonry_ga_connect', 'canonry_ga_sync'],
    steps: [REUSE_ACCOUNT, SIGN_IN, `List the properties and let me pick one, ${FIRST_SYNC}`, REFUSED],
  }
}

function bingWebmasterTools(project: string, ask: string): SettingAgentTask {
  return {
    ask,
    commands: [
      `cnry bing status ${project} --format json`,
      `cnry bing connect ${project} --use-saved-key`,
      `cnry bing connect ${project} --sign-in`,
      `cnry bing sites ${project} --format json`,
      `cnry bing set-site ${project} <url>`,
      `cnry bing sync ${project} --wait`,
    ],
    tools: ['canonry_bing_status', 'canonry_bing_connect', 'canonry_bing_sign_in', 'canonry_bing_sites', 'canonry_bing_set_site', 'canonry_bing_sync'],
    steps: ['Use the key saved in Settings if there is one. Otherwise start the sign-in and give me the link to open in my browser.', `If no site is selected, list the sites and let me pick one, ${FIRST_SYNC}`, REFUSED],
    secret: 'API key',
  }
}

function googleForProject(): SettingAgentTask {
  const search = searchConsole('<project>', '')
  const analytics = googleAnalytics('<project>', '')
  return {
    ask: 'Connect Google Search Console and Google Analytics to a project. Ask me which project first',
    commands: ['cnry project list --format json', ...search.commands, ...analytics.commands],
    tools: ['canonry_projects_list', ...new Set([...search.tools, ...analytics.tools])],
    steps: ['Do one after the other.', ...search.steps!],
  }
}

const WORKSPACE_TASKS: Record<string, SettingAgentTask> = {
  's-google': googleForProject(),
  's-google-app': {
    ask: 'Set up my own Google app, for sitemaps, indexing, Business Profile, Ads and Tag Manager',
    commands: ['cnry settings --format json', 'cnry settings google --client-id <id> --client-secret <secret> --target server'],
    tools: [],
    steps: ['Walk me through creating the OAuth client in Google Cloud if I do not have one.', 'Once it is saved, new Google sign-ins use my app instead of connect.canonry.ai. Tell me that before you save it.'],
    secret: 'client secret',
  },
  's-bing': bingWebmasterTools('<project>', 'Connect Bing Webmaster Tools to a project. Ask me which project first'),
  's-bing-key': {
    ask: 'Save the Bing Webmaster Tools API key that every project can use',
    commands: ['cnry settings --format json', 'cnry settings bing --api-key <key>'],
    tools: [],
    secret: 'API key',
  },
  's-seo': {
    ask: 'Set up the accounts SEO data comes from, and what they may spend',
    commands: [
      'cnry settings seo --format json',
      'cnry settings seo account <id> --provider <provider> --label <name> --set <field>=<value>',
      'cnry settings seo limits --per-update <usd> --per-day <usd> --per-month <usd> --per-project-month <usd>',
    ],
    tools: ['canonry_seo_settings_get', 'canonry_seo_settings_update'],
    steps: ['Name the new amount and get my approval before you raise a limit.', 'If Canonry answers that this install manages its own accounts, stop there and tell me.', NO_PAID_SEARCH],
    secret: 'login or API key',
  },
  's-logs': serverLogs('<project>', 'Connect a site’s server logs. Ask me which project first'),
  's-links': {
    ask: 'Get the newest Common Crawl release for the backlink reports',
    commands: ['cnry backlinks doctor --format json', 'cnry backlinks install', 'cnry backlinks releases latest --format json', 'cnry backlinks sync'],
    tools: [],
    steps: ['A release is a large download. Tell me its size on disk and get my approval before you start it.'],
  },
  'k-new': {
    ask: 'Create a Canonry API key for a script or an agent',
    commands: ['cnry key list --format json', 'cnry key create --name <name> --read-only --project <project>'],
    tools: [],
    steps: ['Ask me what will use the key. Suggest read only and one project unless it needs more.', 'Creating it prints the key once. Have me run that command in my own terminal, so the key stays out of this chat.'],
  },
  'y-health': {
    ask: 'Check that Canonry is healthy and explain anything that is not',
    commands: ['cnry doctor --format json'],
    tools: ['canonry_doctor'],
  },
  'y-version': {
    ask: 'Update Canonry to its newest version',
    commands: ['cnry --version', 'npm install -g @canonry/canonry@latest', 'cnry stop', 'cnry start', 'cnry doctor --format json'],
    tools: [],
    steps: ['Find out how this install was set up first. The npm command is for an npm install. A container is updated by its image.', 'Do not stop it while a check is running.'],
  },
  'y-files': {
    ask: 'Have Canonry read its config file again after an edit',
    commands: ['cnry settings reload-providers --format json'],
    tools: ['canonry_providers_reload'],
    steps: ['Do not print the config file: it holds keys.'],
  },
  'y-use': {
    ask: 'Turn anonymous usage statistics on or off',
    commands: ['cnry telemetry status --format json', 'cnry telemetry enable', 'cnry telemetry disable'],
    tools: [],
    steps: ['Run it on the computer that runs Canonry. Ask me which one I want.'],
  },
}

function serverLogs(project: string, ask: string): SettingAgentTask {
  return {
    ask,
    commands: [
      `cnry traffic sources ${project} --format json`,
      `cnry traffic connect cloudflare ${project} --delivery-mode direct-push`,
      `cnry traffic connect vercel ${project} --project-id <id> --team-id <team> --token-file <path>`,
      `cnry traffic connect wordpress ${project} --url <url> --username <user> --app-password-file <path>`,
      `cnry traffic connect cloud-run ${project} --gcp-project <id> --service-account-key <path>`,
      `cnry traffic import ${project} --file <path>`,
    ],
    tools: ['canonry_traffic_sources_list', 'canonry_traffic_status', 'canonry_traffic_connect_cloud_run'],
    steps: ['Find out where the site is hosted, then use only the way that fits it.'],
    secret: 'token or password',
  }
}

function projectTasks(project: string): Record<string, SettingAgentTask> {
  const show = `cnry project show ${project} --format json`
  const update = `cnry project update ${project}`
  const projectTools = ['canonry_project_get', 'canonry_project_update']
  return {
    'p-name': { ask: 'Change the project’s display name', commands: [show, `${update} --display-name <name>`], tools: projectTools },
    'p-site': {
      ask: 'Change the project’s website',
      commands: [show, `${update} --domain <domain>`],
      tools: projectTools,
      steps: ['Tell me what a new address changes for saved results and connections.'],
    },
    'p-owned': {
      ask: 'Add or remove other sites and pages I own, so a link to them counts as a link to me',
      commands: [show, `${update} --add-domain <domain>`, `${update} --remove-domain <domain>`, `${update} --add-owned-url <host/path>`, `${update} --add-site-audit-domain <domain>`],
      tools: projectTools,
    },
    'p-alias': {
      ask: 'Add or remove other names for my brand, so an answer that says one counts as naming me',
      commands: [show, `${update} --add-alias <name>`, `${update} --remove-alias <name>`],
      tools: projectTools,
      steps: ['Suggest names that people really use. Warn me about a name that other companies share.'],
    },
    'p-market': { ask: 'Change the country and language that checks use', commands: [show, `${update} --country <code> --language <code>`], tools: projectTools },
    'p-places': {
      ask: 'Add, remove or pick the default of the places that AI checks ask from',
      commands: [
        `cnry project locations ${project} --format json`,
        `cnry project add-location ${project} --label <label> --city <city> --region <region> --country <code>`,
        `cnry project set-default-location ${project} <label>`,
        `cnry project remove-location ${project} <label>`,
      ],
      tools: ['canonry_project_locations', 'canonry_project_location_add', 'canonry_project_location_default', 'canonry_project_location_remove'],
      steps: ['Each place adds requests to every check. Tell me how many.'],
    },
    'p-file': {
      ask: 'Download every saved answer to a file',
      commands: [`cnry results export ${project} --format csv --output <path>`],
      tools: [],
      steps: ['Ask me for CSV or JSON, and where to save it.'],
    },
    'p-gone': {
      ask: 'Show me what deleting this project would remove, and delete it only if I then confirm its exact name',
      commands: [`cnry project delete ${project} --dry-run --format json`, `cnry project delete ${project}`],
      tools: ['canonry_project_delete_preview', 'canonry_project_delete'],
      steps: ['It cannot be undone. Offer to export the answers first.'],
    },
    'g-all': {
      ask: 'Choose which AI engines this project’s checks ask',
      commands: ['cnry settings --format json', show, `${update} --provider <engine> --provider <engine>`, `${update} --all-providers`],
      tools: ['canonry_settings_get', ...projectTools],
      steps: ['The list replaces the present one, so include the engines that stay.', 'More engines mean more requests in every check. Tell me the difference.'],
    },
    'v-notes': {
      ask: 'List the team notes, then add, edit or delete the ones I name',
      commands: [
        `cnry notes list ${project} --format json`,
        `cnry notes add ${project} <text> --date <YYYY-MM-DD>`,
        `cnry notes edit ${project} <note-id> --text <text>`,
        `cnry notes delete ${project} <note-id>`,
      ],
      tools: ['canonry_notes_list', 'canonry_note_add', 'canonry_note_update', 'canonry_note_delete'],
      steps: ['Keep each note for the team only, unless I say the client should see it. Tell me which notes the client sees now.'],
    },
    'm-tone': {
      ask: 'Turn sentiment on or off, or rate past checks',
      commands: [
        `cnry sentiment settings ${project} --format json`,
        `cnry sentiment configure ${project} --enabled true`,
        `cnry sentiment backfill ${project} --preview --query-class branded --run-id <id>`,
      ],
      tools: ['canonry_sentiment_settings', 'canonry_sentiment_configure', 'canonry_sentiment_backfill_preview', 'canonry_sentiment_backfill'],
      steps: ['Show me where answers are sent and the estimated cost before you turn it on or rate anything.'],
    },
    'm-props': {
      ask: 'Set up Properties, so several hotels, offices or parts of a site are measured with their own queries',
      commands: [
        `cnry measurement-plan advanced ${project} setup --format json`,
        `cnry measurement-plan discover ${project} --sitemap-url <url> --format json`,
        `cnry measurement-plan advanced ${project} draft --format json`,
        `cnry measurement-plan assignments preview ${project} --group <group> --query-id <id>`,
        `cnry measurement-plan advanced ${project} draft-action <file>`,
      ],
      tools: ['canonry_measurement_setup', 'canonry_measurement_discovery', 'canonry_measurement_draft_get', 'canonry_measurement_draft_targets', 'canonry_measurement_draft_groups', 'canonry_measurement_draft_assignments', 'canonry_measurement_draft_action'],
      steps: ['Work in the draft. Show me its Properties, queries and requests per check, and publish only after I approve.'],
    },
    'c-gsc': searchConsole(project, 'Connect Google Search Console, or change its property if it is already connected'),
    'c-ga': googleAnalytics(project, 'Connect Google Analytics, or change its property if it is already connected'),
    'c-bing': bingWebmasterTools(project, 'Connect Bing Webmaster Tools, or change its site if it is already connected'),
    'c-gbp': {
      ask: 'Connect Google Business Profile, or choose which locations it reads',
      commands: [`cnry gbp connect ${project}`, `cnry gbp locations discover ${project} --no-select-new`, `cnry gbp locations ${project} --format json`, `cnry gbp locations select ${project} --location <location>`],
      tools: ['canonry_google_connections_list', 'canonry_gbp_locations_discover', 'canonry_gbp_locations', 'canonry_gbp_location_select'],
      steps: [GOOGLE_APP, 'I sign in to Google myself. If you can start the sign-in, give me its link. Otherwise have me press Connect at the address below.', 'List the locations and let me pick. Leaving out a location deletes its saved reviews.'],
    },
    'c-ads': {
      ask: 'Connect Google Ads, or change its customer account',
      commands: [`cnry google-ads status ${project} --format json`, `cnry google-ads customers ${project} --format json`, `cnry google-ads select ${project} --customer <id>`],
      tools: ['canonry_google_ads_status', 'canonry_google_ads_customers', 'canonry_google_ads_select'],
      steps: ['An agent cannot start this sign-in. If it is not connected, have me press Connect at the address below, then go on.', 'List the customer accounts and let me pick one.'],
      secret: 'developer token',
    },
    'c-gtm': {
      ask: 'Connect Google Tag Manager, or change its container',
      commands: [`cnry gtm status ${project} --format json`, `cnry gtm accounts ${project} --format json`, `cnry gtm containers ${project} --account <id> --format json`, `cnry gtm select ${project} --account <id> --container <id>`],
      tools: ['canonry_gtm_status', 'canonry_gtm_accounts', 'canonry_gtm_containers', 'canonry_gtm_select'],
      steps: ['An agent cannot start this sign-in. If it is not connected, have me press Connect at the address below, then go on.', 'List the accounts and containers and let me pick one.'],
    },
    'c-logs': serverLogs(project, 'Connect the site’s server logs, or check the source that is connected'),
    'c-seo': {
      ask: 'Set up SEO data for this project, or change the account it comes from',
      commands: [`cnry seo context ${project} --format json`, `cnry seo profile list ${project} --format json`, `cnry seo profile set ${project} <profile-id> --connection <id>`, `cnry seo profile set ${project} <profile-id> --file <path>`],
      tools: ['canonry_seo_context', 'canonry_seo_profiles', 'canonry_seo_profile_set'],
      steps: ['Ask me for the country and language if there is no profile yet.', NO_PAID_SEARCH],
    },
    'w-new': {
      ask: 'Send alerts from this project to a webhook, such as Slack or Discord',
      commands: ['cnry notify events --format json', `cnry notify list ${project} --format json`, `cnry notify add ${project} --webhook <url> --events <list>`, `cnry notify test ${project} <id>`],
      tools: ['canonry_notification_events', 'canonry_notifications_list', 'canonry_notification_update', 'canonry_notification_test'],
      steps: ['Help me pick the events that matter. Ask before you send a test.'],
      secret: 'webhook address',
    },
    'w-stars': { ask: 'Change how many stars count as a bad review', commands: [show, `${update} --negative-review-max-stars <1-4>`], tools: projectTools },
  }
}

/** Rows with one entry per item: an engine, a source, a schedule, a webhook. */
function itemTask(rowId: string, project: string | undefined): SettingAgentTask | undefined {
  const item = rowId.slice(2)
  const id = shellWord(item)
  if (project === undefined) {
    if (rowId.startsWith('e-')) return engineConnection(item)
    if (rowId.startsWith('k-')) {
      return {
        ask: `Tell me what the Canonry API key with id ${item} can do, and revoke it only if I confirm`,
        commands: ['cnry key list --format json', `cnry key revoke ${id}`],
        tools: [],
        steps: ['Whatever uses the key stops working, and that cannot be undone. If it is the key you use yourself, stop and say so.'],
      }
    }
    return undefined
  }
  if (rowId.startsWith('g-')) {
    return {
      ask: `Turn the AI engine "${item}" on or off for this project, or change its model`,
      commands: ['cnry settings --format json', `cnry project show ${project} --format json`, `cnry project update ${project} --provider ${id} --provider <engine>`, `cnry project update ${project} --provider-model <engine>=<model>`],
      tools: ['canonry_settings_get', 'canonry_project_get', 'canonry_project_update'],
      steps: ['The engine list replaces the present one, so include the engines that stay.', 'Results from another model are not directly comparable with earlier ones. Tell me before you change it.'],
    }
  }
  if (rowId.startsWith('t-')) {
    return {
      ask: `Set, pause or remove the "${item}" schedule`,
      commands: [
        `cnry schedule list ${project} --format json`,
        `cnry schedule preview ${project} --cron <cron> --timezone <timezone> --format json`,
        `cnry schedule set ${project} --kind ${id} --cron <cron> --timezone <timezone>`,
        `cnry schedule disable ${project} --kind ${id}`,
        `cnry schedule remove ${project} --kind ${id}`,
        ...(item === 'site-audit' ? [`cnry project update ${project} --site-audit-max-pages <pages>`] : []),
      ],
      tools: ['canonry_schedules_list', 'canonry_schedule_preview', 'canonry_schedule_set', 'canonry_schedule_delete'],
      steps: ['Ask me how often and in which time zone. Show me the next dates before you save.', 'Setting a schedule replaces the present one. Keep its engines and checks unless I say otherwise.'],
    }
  }
  if (rowId.startsWith('c-logs-')) return serverLogs(project, `Check the server log source with id ${rowId.slice(7)}, or connect another one`)
  if (rowId.startsWith('c-wa-') || rowId === 'c-amp') {
    const provider = shellWord(rowId === 'c-amp' ? 'amplitude' : rowId.slice(5))
    return {
      ask: `Connect ${provider} as a web analytics source, or change its settings`,
      commands: ['cnry web-analytics providers --format json', `cnry web-analytics status ${project} --format json`, `cnry web-analytics connect ${project} --provider ${provider} --credentials-file <path>`],
      tools: ['canonry_web_analytics_providers', 'canonry_web_analytics_status'],
      steps: ['Tell me which credentials it needs. I enter them or write the credentials file myself: do not read that file back into this chat.'],
      secret: 'API key and secret',
    }
  }
  if (rowId.startsWith('w-')) {
    return {
      ask: `Change which alerts go to the webhook with id ${item}, pause it, or test it`,
      commands: [`cnry notify list ${project} --format json`, `cnry notify update ${project} ${id} --events <list>`, `cnry notify update ${project} ${id} --disable`, `cnry notify test ${project} ${id}`],
      tools: ['canonry_notification_events', 'canonry_notifications_list', 'canonry_notification_update', 'canonry_notification_test'],
      steps: ['A test sends a real message. Ask me before you send one.'],
    }
  }
  return undefined
}

/** Settings that nothing outside the dashboard can change today. Said on the row, instead of a prompt that fails. */
const DASHBOARD_ONLY: Record<string, string> = {
  'v-pages': 'Your agent can’t change this yet. It is set in Canonry Embed.',
  'v-queries': 'Your agent can’t change this yet. It is set in Canonry Embed.',
  'v-look': 'Your agent can’t change this yet. It is set in Canonry Embed.',
}
/** The same for Settings of the whole install. */
const WORKSPACE_ONLY: Record<string, string> = {
  'y-password': 'Set the password yourself, so it never enters a chat.',
}
const HOSTED_ONLY_HERE = 'Your agent can’t change this on a hosted Canonry yet. Change it here.'

/** Rows that need no prompt: each of these is itself a way to connect an agent, or a list of links. */
export const ROWS_WITHOUT_AGENT_HELP: ReadonlySet<string> = new Set(['a-code', 'a-codex', 'a-chat', 'a-other', 'y-help'])

export function settingAgentTask(rowId: string, projectName?: string): SettingAgentTask | undefined {
  const project = projectName === undefined ? undefined : shellWord(projectName)
  const fixed = project === undefined ? WORKSPACE_TASKS : projectTasks(project)
  return Object.hasOwn(fixed, rowId) ? fixed[rowId] : itemTask(rowId, project)
}

/** Every row id with a fixed entry, for the check that its commands and tools exist. */
export function settingAgentRowIds(projectName?: string): string[] {
  return Object.keys(projectName === undefined ? WORKSPACE_TASKS : projectTasks(projectName))
}

const PROJECT_TAB_BY_PREFIX: Record<string, string> = { p: 'project', g: 'checks', m: 'checks', c: 'connections', t: 'alerts', w: 'alerts', v: 'client' }
const WORKSPACE_TAB_BY_PREFIX: Record<string, string> = { e: 'engines', s: 'sources', k: 'agents', y: 'system' }

function rowUrl(rowId: string, { projectName, instanceUrl }: SettingAgentScope): string {
  const page = projectName === undefined ? '/settings' : `/projects/${encodeURIComponent(projectName)}/settings`
  const tab = (projectName === undefined ? WORKSPACE_TAB_BY_PREFIX : PROJECT_TAB_BY_PREFIX)[rowId.charAt(0)]
  return `${instanceUrl}${page}?${new URLSearchParams({ ...(tab ? { report: tab } : {}), open: rowId }).toString()}`
}

/** The prompt for one row, why there is none, or null for a row that needs neither. */
export function settingAgentHelp(rowId: string, scope: SettingAgentScope): SettingAgentHelp | null {
  const byHand = scope.projectName === undefined ? WORKSPACE_ONLY : DASHBOARD_ONLY
  if (Object.hasOwn(byHand, rowId)) return { available: false, reason: byHand[rowId]! }
  const task = settingAgentTask(rowId, scope.projectName)
  if (!task) return null
  if (!scope.commandLine && task.tools.length === 0) return { available: false, reason: HOSTED_ONLY_HERE }

  const steps = [
    'Read the present setting first and tell me what it is.',
    ...(task.steps ?? []),
    'Ask me for what you need, show me the exact change and wait for my approval before you make it.',
    'Read the setting again afterwards and tell me the result.',
  ]
  const tools = task.tools.length > 0 ? `Canonry tools: ${task.tools.join(', ')}` : ''
  const commands = scope.commandLine
    ? `${tools ? 'Or, without connected tools, in a terminal' : 'In a terminal'} (values in <> are for you to fill in, and --help lists every option):\n${task.commands.join('\n')}`
    : ''
  const secret = task.secret
    ? `Never ask me to paste the ${task.secret} in this chat. Have me enter it at the address below${scope.commandLine ? ', or run the command that takes it in my own terminal' : ''}.\n\n`
    : ''
  return {
    available: true,
    prompt: `${task.ask}${scope.projectName === undefined ? '' : `, in the Canonry project "${scope.projectName}"`}.

Canonry runs at ${scope.instanceUrl}. Work only with that install, and confirm your tools or commands point to it. If you are not connected to it, stop and send me to ${scope.instanceUrl}/settings?report=agents.

${[tools, commands].filter(Boolean).join('\n\n')}

${steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}

${secret}Do not start any other check, scan or sync, or change anything else, unless I ask.

This setting in the dashboard: ${rowUrl(rowId, scope)}`,
  }
}
