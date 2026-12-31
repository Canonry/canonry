import { credentialTextProblem, formatValidationIssues, trafficSamplesQuerySchema, type TrafficSamplesQuery, trafficUnrecognizedAgentsQuerySchema, type TrafficUnrecognizedAgentsQuery, referralAssessmentQuerySchema, type ReferralAssessmentQuery, WEB_BOT_AUTH_MANIFEST_PREFIX } from '@canonry/canonry-contracts'
import type {
  AgentTrust,
  BrowserAgentRequestKind,
  CloudflareQueueDrainStopReason,
  CloudflareQueueDrainSummary,
  RunDetailDto,
  TrafficBackfillResponse,
  TrafficConnectCloudflareResponse,
  TrafficEventEntry,
  TrafficEventsResponse,
  TrafficPageEntry,
  TrafficPagesResponse,
  TrafficSeriesGranularity,
  TrafficSourceDto,
  TrafficSourceListResponse,
  TrafficStatusResponse,
  TrafficSyncResponse,
} from '@canonry/canonry-contracts'
import { AgentTrustLevels, aiReferralEngineSchema, BrowserAgentRequestKinds, RunStatuses, TRAFFIC_EVENT_GROUP_BY_HINT, TRAFFIC_EVENT_STATUS_FILTER_HINT, TRAFFIC_EVENT_VERIFICATION_FILTER_HINT, TRAFFIC_PAGES_PATH_CLASS_HINT, TrafficPagesQueryClassBases, TrafficPagesScopeModes, parseTrafficPagesPathClasses, trafficPagesSortSchema, TRAFFIC_EVENT_KIND_FILTER_HINT, TrafficEventKinds, trafficSeriesGranularitySchema, describeError, formatPercent, parseTrafficAnalyticsPeriod, parseTrafficEventGroupBy, parseTrafficEventKindFilter, parseTrafficEventStatusFilter, parseTrafficEventVerificationFilter, shellQuote, WINDOW_SETS, WebBotAuthCoverages } from '@canonry/canonry-contracts'
import fs from 'node:fs'
import { getCloudflareTrafficConnectionBySourceId } from '../cloudflare-traffic-config.js'
import {
  assertCloudflareArtifactsDoNotContainSecrets,
  deployCloudflareWorker,
  preflightCloudflareWrangler,
  prepareCloudflareWorkerOutputDirectory,
  redactCloudflareSecrets,
  resolveCloudflareWorkerOutputDirectory,
  writeCloudflareWorkerArtifacts,
} from '../cloudflare-worker-deploy.js'
import { createApiClient } from '../client.js'
import { CliError, isMachineFormat, usageError } from '../cli-error.js'
import { emitJsonl, emitJsonlPage, printJson } from '../cli-output.js'
import { loadConfigRaw } from '../config.js'

export const DEFAULT_CLOUDFLARE_QUEUE_RETENTION_SECONDS = 345_600
const CLOUDFLARE_QUEUE_RETENTION_MIN_SECONDS = 60
const CLOUDFLARE_QUEUE_RETENTION_MAX_SECONDS = 1_209_600

function getClient() {
  return createApiClient()
}

function configString(value: unknown, fallback = '(unset)'): string {
  return typeof value === 'string' ? value : fallback
}

function errorMessage(error: unknown): string {
  return describeError(error)
}

/** Every traffic command that acts on one connected source refuses the same way without `--source`. */
function requireTrafficSource(project: string, source: string | undefined): asserts source is string {
  if (!source) {
    throw new CliError({
      code: 'TRAFFIC_SOURCE_REQUIRED',
      message: '--source <id> is required',
      displayMessage: `Error: --source <id> is required. List this project's sources with \`canonry traffic sources ${shellQuote(project)}\`.`,
      details: { project },
    })
  }
}

function requireCloudflareQueueOption(
  project: string,
  value: string | undefined,
  option: '--account-id' | '--queue-id' | '--queue-name' | '--api-token-file',
): string {
  if (value?.trim()) return value.trim()
  const code = option === '--account-id'
    ? 'TRAFFIC_CLOUDFLARE_QUEUE_ACCOUNT_REQUIRED'
    : option === '--queue-id'
      ? 'TRAFFIC_CLOUDFLARE_QUEUE_ID_REQUIRED'
      : option === '--queue-name'
        ? 'TRAFFIC_CLOUDFLARE_QUEUE_NAME_REQUIRED'
        : 'TRAFFIC_CLOUDFLARE_QUEUE_TOKEN_FILE_REQUIRED'
  throw new CliError({
    code,
    message: `${option} is required with --delivery-mode queue-pull`,
    displayMessage: `Error: ${option} is required with --delivery-mode queue-pull`,
    details: { project },
  })
}

/**
 * Refuses a credential that cannot be sent as given: two tokens on two lines
 * (a file appended to with `>>`), a stray space, a control character. Sent
 * anyway, it fails inside `fetch` with an error that quotes the whole header,
 * secret included. The message names the problem and never the value.
 */
function assertCredentialText(
  project: string,
  value: string,
  label: string,
  code: string,
  options: { allowSpaces?: boolean } = {},
): void {
  const problem = credentialTextProblem(value, label, options)
  if (problem) throw new CliError({ code, message: problem, displayMessage: `Error: ${problem}`, details: { project } })
}

function readCloudflareQueueApiToken(project: string, tokenFile: string): string {
  let apiToken: string
  try {
    const stat = fs.lstatSync(tokenFile)
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error('not a regular file')
    }
    apiToken = fs.readFileSync(tokenFile, 'utf-8').trim()
    if (!apiToken) throw new Error('file is empty')
  } catch (error) {
    const message = errorMessage(error)
    throw new CliError({
      code: 'TRAFFIC_CLOUDFLARE_QUEUE_TOKEN_FILE_READ_ERROR',
      message: `Failed to read --api-token-file: ${message}`,
      displayMessage: `Error: failed to read --api-token-file "${tokenFile}": ${message}`,
      details: { project, tokenFile },
    })
  }
  assertCredentialText(project, apiToken, 'Cloudflare API token in --api-token-file', 'TRAFFIC_CLOUDFLARE_QUEUE_TOKEN_INVALID')
  return apiToken
}

export async function trafficConnectCloudflare(project: string, opts: {
  deliveryMode?: 'direct-push' | 'queue-pull'
  displayName?: string
  zoneId?: string
  accountId?: string
  queueId?: string
  queueName?: string
  /** Queue token must be read from a regular local file, never an argv value. */
  apiTokenFile?: string
  retentionSeconds?: number
  outputDirectory?: string
  /** Forward page views too; undefined keeps the source's current setting. */
  forwardPageViews?: boolean
  deploy?: boolean
  confirmRoute?: boolean
  confirmFailOpen?: boolean
  format?: string
}, deps: {
  client?: Pick<ReturnType<typeof createApiClient>, 'trafficConnectCloudflare'>
  loadLocalConfig?: typeof loadConfigRaw
  deployWorker?: typeof deployCloudflareWorker
  preflightWrangler?: typeof preflightCloudflareWrangler
} = {}): Promise<void> {
  const deliveryMode = opts.deliveryMode ?? 'direct-push'
  let queuePull: {
    accountId: string
    queueId: string
    queueName: string
    apiToken: string
    retentionSeconds: number
  } | undefined
  if (deliveryMode === 'queue-pull') {
    const accountId = requireCloudflareQueueOption(project, opts.accountId, '--account-id')
    const queueId = requireCloudflareQueueOption(project, opts.queueId, '--queue-id')
    const queueName = requireCloudflareQueueOption(project, opts.queueName, '--queue-name')
    const tokenFile = requireCloudflareQueueOption(project, opts.apiTokenFile, '--api-token-file')
    const retentionSeconds = opts.retentionSeconds ?? DEFAULT_CLOUDFLARE_QUEUE_RETENTION_SECONDS
    if (
      !Number.isInteger(retentionSeconds)
      || retentionSeconds < CLOUDFLARE_QUEUE_RETENTION_MIN_SECONDS
      || retentionSeconds > CLOUDFLARE_QUEUE_RETENTION_MAX_SECONDS
    ) {
      throw new CliError({
        code: 'TRAFFIC_CLOUDFLARE_QUEUE_RETENTION_INVALID',
        message: '--retention-seconds must be an integer between 60 and 1209600',
        displayMessage: 'Error: --retention-seconds must be an integer between 60 and 1209600',
        details: { project },
      })
    }
    queuePull = {
      accountId,
      queueId,
      queueName,
      apiToken: readCloudflareQueueApiToken(project, tokenFile),
      retentionSeconds,
    }
  }
  if (opts.deploy && !opts.zoneId) {
    throw new CliError({
      code: 'TRAFFIC_CLOUDFLARE_DEPLOY_ZONE_REQUIRED',
      message: '--zone-id is required with --deploy',
      displayMessage: 'Error: --zone-id <id> is required with --deploy',
      details: { project },
    })
  }
  if (opts.deploy && !opts.confirmRoute) {
    throw new CliError({
      code: 'TRAFFIC_CLOUDFLARE_ROUTE_CONFIRMATION_REQUIRED',
      message: '--confirm-route is required with --deploy',
      displayMessage:
        'Error: inspect existing Worker routes first. Pass --confirm-route to acknowledge the required manual route attachment after Worker deployment.',
      details: { project, zoneId: opts.zoneId },
    })
  }
  if (opts.deploy && !opts.confirmFailOpen) {
    throw new CliError({
      code: 'TRAFFIC_CLOUDFLARE_FAIL_OPEN_CONFIRMATION_REQUIRED',
      message: '--confirm-fail-open is required with --deploy',
      displayMessage:
        'Error: pass --confirm-fail-open to acknowledge the required Fail open setting during manual route attachment after Worker deployment.',
      details: { project, zoneId: opts.zoneId },
    })
  }
  if (opts.deploy) {
    try {
      await (deps.preflightWrangler ?? preflightCloudflareWrangler)({ deliveryMode, forwardPageViews: opts.forwardPageViews === true })
    } catch (error) {
      const message = errorMessage(error)
      throw new CliError({
        code: 'TRAFFIC_CLOUDFLARE_WRANGLER_UNSUPPORTED',
        message,
        displayMessage: `Error: Wrangler preflight failed before Canonry changed state.\n${message}`,
        details: { project },
      })
    }
  }

  const outputDirectory = resolveCloudflareWorkerOutputDirectory(project, opts.outputDirectory)
  let artifacts
  try {
    artifacts = prepareCloudflareWorkerOutputDirectory(outputDirectory)
  } catch (error) {
    const message = errorMessage(error)
    throw new CliError({
      code: 'TRAFFIC_CLOUDFLARE_OUTPUT_INVALID',
      message,
      displayMessage: `Error: cannot use Cloudflare Worker output directory: ${message}`,
      details: { project, outputDirectory },
    })
  }

  const client = deps.client ?? getClient()
  const result: TrafficConnectCloudflareResponse = await client.trafficConnectCloudflare(project,
    deliveryMode === 'queue-pull'
      ? {
        deliveryMode,
        displayName: opts.displayName,
        zoneId: opts.zoneId,
        ...(opts.forwardPageViews === undefined ? {} : { forwardPageViews: opts.forwardPageViews }),
        ...queuePull!,
      }
      : {
        deliveryMode,
        displayName: opts.displayName,
        zoneId: opts.zoneId,
        accountId: opts.accountId,
        ...(opts.forwardPageViews === undefined ? {} : { forwardPageViews: opts.forwardPageViews }),
      },
  )

  const localConfig = (deps.loadLocalConfig ?? loadConfigRaw)()
  const localCredential = localConfig
    ? getCloudflareTrafficConnectionBySourceId(localConfig, result.sourceId)
    : undefined
  const deploymentCredential = localCredential?.deliveryMode === result.deliveryMode
    ? localCredential
    : undefined
  // Queue setup receives the pull token from a regular local file. It is a
  // secret even when this CLI cannot read the server's credential store, so
  // always scan generated artifacts against that input before writing them.
  const artifactSecrets = deploymentCredential
    ?? (queuePull ? { apiToken: queuePull.apiToken } : undefined)

  if (artifactSecrets) {
    try {
      assertCloudflareArtifactsDoNotContainSecrets(result, artifactSecrets)
    } catch {
      throw new CliError({
        code: 'TRAFFIC_CLOUDFLARE_SECRET_EXPOSURE',
        message: 'Cloudflare setup response unexpectedly contained a cleartext secret',
        displayMessage: 'Error: refused to write Cloudflare artifacts because the response contained a cleartext secret',
        details: { project, sourceId: result.sourceId },
      })
    }
  }

  try {
    writeCloudflareWorkerArtifacts(artifacts, result)
  } catch (error) {
    const message = errorMessage(error)
    throw new CliError({
      code: 'TRAFFIC_CLOUDFLARE_ARTIFACT_WRITE_FAILED',
      message,
      displayMessage: `Error: Cloudflare source connected, but artifact writing failed: ${message}`,
      details: { project, sourceId: result.sourceId, outputDirectory },
    })
  }

  if (opts.deploy && result.deliveryMode === 'direct-push' && !deploymentCredential) {
    throw new CliError({
      code: 'TRAFFIC_CLOUDFLARE_DEPLOY_CONFIG_UNSHARED',
      message: 'Cloudflare auto-deploy requires the CLI and Canonry server to share the same local config',
      displayMessage:
        'Error: source connected and artifacts written, but auto-deploy is unavailable because this CLI cannot read the server-stored Worker credentials. Ask the Canonry server operator to deploy the Worker and install its secrets.',
      details: {
        project,
        sourceId: result.sourceId,
        outputDirectory,
      },
    })
  }

  if (opts.deploy && result.deliveryMode === 'direct-push' && deploymentCredential?.deliveryMode === 'direct-push') {
    try {
      await (deps.deployWorker ?? deployCloudflareWorker)({
        wranglerTomlPath: artifacts.wranglerTomlPath,
        secrets: deploymentCredential,
      })
    } catch (error) {
      const message = redactCloudflareSecrets(errorMessage(error), deploymentCredential)
      throw new CliError({
        code: 'TRAFFIC_CLOUDFLARE_DEPLOY_FAILED',
        message,
        displayMessage:
          `Error: Cloudflare source connected and artifacts written, but Wrangler deploy failed: ${message}`,
        details: { project, sourceId: result.sourceId, outputDirectory },
      })
    }
  }

  if (opts.deploy && result.deliveryMode === 'queue-pull') {
    try {
      await (deps.deployWorker ?? deployCloudflareWorker)({
        wranglerTomlPath: artifacts.wranglerTomlPath,
        deliveryMode: 'queue-pull',
      })
    } catch (error) {
      const message = artifactSecrets
        ? redactCloudflareSecrets(errorMessage(error), artifactSecrets)
        : errorMessage(error)
      throw new CliError({
        code: 'TRAFFIC_CLOUDFLARE_DEPLOY_FAILED',
        message,
        displayMessage: `Error: Cloudflare source connected and artifacts written, but Wrangler deploy failed: ${message}`,
        details: { project, sourceId: result.sourceId, outputDirectory },
      })
    }
  }

  const summary = {
    sourceId: result.sourceId,
    deliveryMode: result.deliveryMode,
    activationRequired: result.activationRequired === true,
    workerVersion: result.workerVersion,
    forwardPageViews: result.forwardPageViews === true,
    outputDirectory: artifacts.outputDirectory,
    files: {
      workerScript: artifacts.workerScriptPath,
      wranglerConfig: artifacts.wranglerTomlPath,
    },
    autoDeployAvailable: result.deliveryMode === 'queue-pull' || Boolean(deploymentCredential),
    ...(result.deliveryMode === 'queue-pull'
      ? {
        queuePullConsumer: {
          required: true,
          queueName: result.queueName,
          configuredBy: 'wrangler-or-cloudflare-dashboard',
        },
      }
      : {}),
    deployment: opts.deploy ? 'worker-deployed-route-unattached' : 'not-requested',
    routeAttachment: 'required-manual',
    requestLimitFailureMode: {
      required: 'fail-open',
      status: 'required-during-manual-route-attachment',
      configuredBy: 'cloudflare-dashboard',
      configuredByWrangler: false,
    },
    postDeployInstructions: result.instructions,
  }

  if (isMachineFormat(opts.format)) {
    printJson(summary)
    return
  }

  console.log(`Cloudflare ${result.deliveryMode} traffic source connected for project "${project}".`)
  console.log(`  Source ID:       ${result.sourceId}`)
  console.log(`  Worker version:  ${result.workerVersion}`)
  console.log(`  Page views:      ${result.forwardPageViews ? 'forwarded (AI visitor journeys record later visits)' : 'not forwarded (AI and bot traffic only)'}`)
  console.log(`  Worker script:   ${artifacts.workerScriptPath}`)
  console.log(`  Wrangler config: ${artifacts.wranglerTomlPath}`)
  console.log(`  Deployment:      ${opts.deploy ? 'Worker deployed; route not attached' : 'not requested'}`)
  console.log('')
  console.log('The required manual route is a catch-all. Inspect existing Worker routes before deployment.')
  console.log('Wrangler deployment does not attach the route. Attach it manually after the Worker deploys.')
  console.log('Required: set the route Request limit failure mode to Fail open before route activation.')
  console.log('Wrangler cannot configure this toggle. Workers Free includes 100,000 requests per day for the account.')
  console.log('Use one authoritative server-traffic source for this site. Overlapping adapters double-count project totals.')
  if (result.deliveryMode === 'queue-pull') {
    console.log(`Required: enable HTTP pull with \`wrangler queues consumer http add ${result.queueName}\` before the first sync.`)
  }
  if (result.activationRequired) {
    console.log(`Activation required: run \`canonry traffic activate ${project} --source ${result.sourceId}\`. This command does not activate delivery.`)
  }
  if (opts.deploy) {
    console.log('')
    console.log('Required Cloudflare Dashboard steps:')
    console.log(result.instructions)
    if (result.deliveryMode === 'direct-push') {
      console.log('Keep the Canonry public HTTPS URL reachable so the Worker can push events.')
    }
  } else if (deploymentCredential) {
    console.log('Next: install and authenticate Wrangler. Inspect the route, then rerun with --deploy --confirm-route --confirm-fail-open and --zone-id <id>.')
  } else if (result.deliveryMode === 'queue-pull') {
    console.log('Next: install and authenticate Wrangler externally, then rerun with --deploy --confirm-route --confirm-fail-open and --zone-id <id>.')
  } else {
    console.log('Auto-deploy is unavailable because this CLI and the Canonry server do not share local config. Ask the server operator to deploy and install the Worker secrets.')
  }
}

export async function trafficActivate(project: string, opts: {
  sourceId?: string
  format?: string
}, deps: {
  client?: {
    trafficActivate: (project: string, sourceId: string) => Promise<TrafficSourceDto>
  }
} = {}): Promise<void> {
  requireTrafficSource(project, opts.sourceId)
  const client = deps.client ?? getClient() as {
    trafficActivate: (project: string, sourceId: string) => Promise<TrafficSourceDto>
  }
  const source = await client.trafficActivate(project, opts.sourceId)

  if (isMachineFormat(opts.format)) {
    printJson(source)
    return
  }

  const sourceMode = typeof source.config.deliveryMode === 'string'
    ? source.config.deliveryMode
    : source.sourceType
  const trafficSync = sourceMode === 'direct-push'
      ? 'not required for direct-push delivery'
      : 'enabled for this pull source'
  console.log(`Traffic source activated for project "${project}".`)
  console.log(`  Source ID:       ${source.id}`)
  console.log(`  Source mode:     ${sourceMode}`)
  console.log(`  Status:          ${source.status}`)
  console.log(`  Traffic sync:    ${trafficSync}`)
}

export async function trafficConnectWordpress(project: string, opts: {
  url?: string
  username?: string
  /** Inline Application Password value. Mutually exclusive with `appPasswordFile`. */
  appPassword?: string
  /** Path to a file containing the Application Password. Preferred — keeps the secret out of shell history. */
  appPasswordFile?: string
  displayName?: string
  format?: string
}): Promise<void> {
  if (!opts.url) {
    throw new CliError({
      code: 'TRAFFIC_WP_URL_REQUIRED',
      message: '--url is required',
      displayMessage: 'Error: --url is required',
      details: { project },
    })
  }
  if (!opts.username) {
    throw new CliError({
      code: 'TRAFFIC_WP_USERNAME_REQUIRED',
      message: '--username is required',
      displayMessage: 'Error: --username is required',
      details: { project },
    })
  }
  if (opts.appPassword && opts.appPasswordFile) {
    throw new CliError({
      code: 'TRAFFIC_WP_APP_PASSWORD_CONFLICT',
      message: '--app-password and --app-password-file are mutually exclusive',
      displayMessage: 'Error: pass either --app-password <pw> or --app-password-file <path>, not both',
      details: { project },
    })
  }
  let applicationPassword = opts.appPassword?.trim() ?? ''
  if (!applicationPassword && opts.appPasswordFile) {
    const fs = await import('node:fs')
    try {
      applicationPassword = fs.readFileSync(opts.appPasswordFile, 'utf-8').trim()
    } catch (e) {
      const msg = describeError(e)
      throw new CliError({
        code: 'TRAFFIC_WP_APP_PASSWORD_FILE_READ_ERROR',
        message: `Failed to read --app-password-file: ${msg}`,
        displayMessage: `Error: failed to read --app-password-file "${opts.appPasswordFile}": ${msg}`,
        details: { project, appPasswordFile: opts.appPasswordFile },
      })
    }
  }
  if (!applicationPassword) {
    throw new CliError({
      code: 'TRAFFIC_WP_APP_PASSWORD_REQUIRED',
      message: '--app-password or --app-password-file is required',
      displayMessage: 'Error: pass --app-password <pw> or --app-password-file <path>',
      details: { project },
    })
  }
  // WordPress shows Application Passwords in groups separated by spaces, so
  // spaces are fine; a second line is not.
  assertCredentialText(
    project,
    applicationPassword,
    opts.appPasswordFile && !opts.appPassword ? 'WordPress application password in --app-password-file' : 'WordPress application password',
    'TRAFFIC_WP_APP_PASSWORD_INVALID',
    { allowSpaces: true },
  )

  const client = getClient()
  const result: TrafficSourceDto = await client.trafficConnectWordpress(project, {
    baseUrl: opts.url,
    username: opts.username,
    applicationPassword,
    displayName: opts.displayName,
  })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`WordPress traffic source connected for project "${project}".`)
  console.log(`  Source ID:    ${result.id}`)
  console.log(`  Display name: ${result.displayName}`)
  console.log(`  Status:       ${result.status}`)
  console.log(`  Site URL:     ${configString(result.config.baseUrl)}`)
  console.log(`  Username:     ${configString(result.config.username)}`)
  console.log('')
  console.log(`Next: canonry traffic sync ${project} --source ${result.id}`)
}

export async function trafficConnectCloudRun(project: string, opts: {
  gcpProject?: string
  service?: string
  location?: string
  serviceAccountKey?: string
  startFromNow?: boolean
  displayName?: string
  format?: string
}): Promise<void> {
  if (!opts.gcpProject) {
    throw new CliError({
      code: 'TRAFFIC_GCP_PROJECT_REQUIRED',
      message: '--gcp-project is required',
      displayMessage: 'Error: --gcp-project is required',
      details: { project },
    })
  }
  let keyJson: string | undefined
  if (opts.serviceAccountKey) {
    const fs = await import('node:fs')
    try {
      keyJson = fs.readFileSync(opts.serviceAccountKey, 'utf-8')
      JSON.parse(keyJson)
    } catch {
      throw new CliError({
        code: 'TRAFFIC_KEY_FILE_READ_ERROR',
        message: 'Failed to read service-account key as JSON',
        displayMessage: `Error: failed to read --service-account-key "${opts.serviceAccountKey}" as JSON`,
        details: { project, keyFile: opts.serviceAccountKey },
      })
    }
  }

  const client = getClient()
  const result: TrafficSourceDto = await client.trafficConnectCloudRun(project, {
    gcpProjectId: opts.gcpProject,
    serviceName: opts.service,
    location: opts.location,
    startFromNow: opts.startFromNow,
    displayName: opts.displayName,
    keyJson,
  })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`Cloud Run traffic source connected for project "${project}".`)
  console.log(`  Source ID:    ${result.id}`)
  console.log(`  Display name: ${result.displayName}`)
  console.log(`  Status:       ${result.status}`)
  console.log(`  GCP project:  ${configString(result.config.gcpProjectId)}`)
  if (result.config.serviceName) console.log(`  Service:      ${configString(result.config.serviceName)}`)
  if (result.config.location) console.log(`  Location:     ${configString(result.config.location)}`)
  console.log('')
  console.log(`Next: canonry traffic sync ${project} --source ${result.id}`)
}

export async function trafficConnectVercel(project: string, opts: {
  projectId?: string
  teamId?: string
  /** Inline Vercel personal access token value. Mutually exclusive with `tokenFile`. */
  token?: string
  /** Path to a file containing the Vercel personal access token. Preferred: keeps the secret out of shell history. */
  tokenFile?: string
  environment?: string
  displayName?: string
  /** Path prefixes stored without the detail below them. Undefined keeps the stored list on a reconnect. */
  privatePaths?: string[]
  format?: string
}): Promise<void> {
  if (!opts.projectId) {
    throw new CliError({
      code: 'TRAFFIC_VERCEL_PROJECT_ID_REQUIRED',
      message: '--project-id is required',
      displayMessage: 'Error: --project-id is required (the Vercel project id, e.g. prj_...)',
      details: { project },
    })
  }
  if (!opts.teamId) {
    throw new CliError({
      code: 'TRAFFIC_VERCEL_TEAM_ID_REQUIRED',
      message: '--team-id is required',
      displayMessage: 'Error: --team-id is required (the Vercel team or personal account that owns the project)',
      details: { project },
    })
  }
  if (opts.token && opts.tokenFile) {
    throw new CliError({
      code: 'TRAFFIC_VERCEL_TOKEN_CONFLICT',
      message: '--token and --token-file are mutually exclusive',
      displayMessage: 'Error: pass either --token <token> or --token-file <path>, not both',
      details: { project },
    })
  }
  let token = opts.token?.trim() ?? ''
  if (!token && opts.tokenFile) {
    const fs = await import('node:fs')
    try {
      token = fs.readFileSync(opts.tokenFile, 'utf-8').trim()
    } catch (e) {
      const msg = describeError(e)
      throw new CliError({
        code: 'TRAFFIC_VERCEL_TOKEN_FILE_READ_ERROR',
        message: `Failed to read --token-file: ${msg}`,
        displayMessage: `Error: failed to read --token-file "${opts.tokenFile}": ${msg}`,
        details: { project, tokenFile: opts.tokenFile },
      })
    }
  }
  if (token) {
    assertCredentialText(project, token, opts.tokenFile && !opts.token ? 'Vercel token in --token-file' : 'Vercel token', 'TRAFFIC_VERCEL_TOKEN_INVALID')
  }
  if (!token) {
    throw new CliError({
      code: 'TRAFFIC_VERCEL_TOKEN_REQUIRED',
      message: '--token or --token-file is required',
      displayMessage: 'Error: pass the Vercel personal access token via --token <token> or --token-file <path>',
      details: { project },
    })
  }
  if (opts.environment && opts.environment !== 'production' && opts.environment !== 'preview') {
    throw new CliError({
      code: 'TRAFFIC_VERCEL_INVALID_ENVIRONMENT',
      message: '--environment must be "production" or "preview"',
      displayMessage: 'Error: --environment must be "production" or "preview"',
      details: { project, environment: opts.environment },
    })
  }

  const client = getClient()
  const result: TrafficSourceDto = await client.trafficConnectVercel(project, {
    projectId: opts.projectId,
    teamId: opts.teamId,
    token,
    environment: opts.environment as 'production' | 'preview' | undefined,
    displayName: opts.displayName,
    privatePaths: opts.privatePaths,
  })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`Vercel traffic source connected for project "${project}".`)
  console.log(`  Source ID:    ${result.id}`)
  console.log(`  Display name: ${result.displayName}`)
  console.log(`  Status:       ${result.status}`)
  console.log(`  Project ID:   ${configString(result.config.projectId)}`)
  console.log(`  Team ID:      ${configString(result.config.teamId)}`)
  console.log(`  Environment:  ${configString(result.config.environment)}`)
  if (Array.isArray(result.config.privatePaths)) console.log(`  Private:      ${result.config.privatePaths.join(', ')}`)
  console.log('')
  console.log(`Next: canonry traffic sync ${project} --source ${result.id}`)
}

export async function trafficBackfill(project: string, opts: {
  source?: string
  days?: number
  wait?: boolean
  pollIntervalMs?: number
  format?: string
}): Promise<void> {
  requireTrafficSource(project, opts.source)

  const client = getClient()
  const submitted: TrafficBackfillResponse = await client.trafficBackfill(project, opts.source, {
    days: opts.days,
  })

  if (!opts.wait) {
    if (isMachineFormat(opts.format)) {
      printJson(submitted)
      return
    }
    console.log(`Backfill submitted for "${project}" (source ${opts.source}).`)
    console.log(`  Run ID:        ${submitted.runId}`)
    console.log(`  Window:        ${submitted.windowStart}  →  ${submitted.windowEnd}`)
    console.log(`  Days applied:  ${submitted.daysApplied} (requested ${submitted.daysRequested})`)
    console.log(`  Status:        ${submitted.status}`)
    console.log('')
    console.log(`Poll: canonry run show ${submitted.runId}`)
    return
  }

  // Poll until terminal. Backfill at ainyc volume completes in seconds; cap
  // the wait at 5 minutes so a stuck run doesn't hang the CLI forever.
  const intervalMs = opts.pollIntervalMs ?? 1500
  const deadlineMs = Date.now() + 5 * 60_000
  let final: RunDetailDto | null = null
  while (Date.now() < deadlineMs) {
    const run = await client.getRun(submitted.runId)
    if (run.status !== RunStatuses.running && run.status !== RunStatuses.queued) {
      final = run
      break
    }
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs))
  }

  if (!final) {
    throw new CliError({
      code: 'TRAFFIC_BACKFILL_TIMEOUT',
      message: `Backfill did not complete within 5 minutes (run ${submitted.runId} still running)`,
      displayMessage: `Error: backfill run ${submitted.runId} did not finish within 5 minutes — check status with "canonry run show ${submitted.runId}"`,
      details: { project, runId: submitted.runId },
    })
  }

  if (isMachineFormat(opts.format)) {
    printJson({ ...submitted, finalStatus: final.status, finalRun: final })
    return
  }

  if (final.status === RunStatuses.completed) {
    console.log(`Backfill complete for "${project}" (source ${opts.source}).`)
    console.log(`  Run ID:        ${final.id}`)
    console.log(`  Window:        ${submitted.windowStart}  →  ${submitted.windowEnd}`)
    console.log(`  Days applied:  ${submitted.daysApplied}`)
    console.log(`  Started:       ${final.startedAt ?? 'unknown'}`)
    console.log(`  Finished:      ${final.finishedAt ?? 'unknown'}`)
    console.log('')
    console.log(`Inspect rebuilt rollups: canonry traffic events ${project} --source ${opts.source} --since-minutes ${submitted.daysApplied * 24 * 60}`)
    return
  }

  const errorMessage = final.error?.message ?? null
  throw new CliError({
    code: 'TRAFFIC_BACKFILL_FAILED',
    message: errorMessage ?? 'backfill run did not complete successfully',
    displayMessage: `Error: backfill run ${final.id} ${final.status}${errorMessage ? ` — ${errorMessage}` : ''}`,
    details: { project, runId: final.id, status: final.status },
  })
}

export async function trafficSync(project: string, opts: {
  source?: string
  sinceMinutes?: number
  format?: string
}): Promise<void> {
  requireTrafficSource(project, opts.source)

  const client = getClient()
  const result: TrafficSyncResponse = await client.trafficSync(project, opts.source, {
    sinceMinutes: opts.sinceMinutes,
  })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`Traffic sync complete for "${project}" (source ${opts.source}).`)
  console.log(`  Run ID:           ${result.runId}`)
  console.log(`  Window:           ${result.windowStart}  →  ${result.windowEnd}`)
  console.log(`  Pulled events:    ${result.pulledEvents}`)
  if (result.selfTrafficExcluded > 0) {
    console.log(`  Self-traffic excl: ${result.selfTrafficExcluded}  (Canonry's own tooling, dropped before rollup)`)
  }
  if (result.logImportCoveredEvents) {
    console.log(`  Left to log import: ${result.logImportCoveredEvents}  (an access-log import already read these requests; not counted again)`)
  }
  console.log(`  Crawler hits:     ${result.crawlerHits}  (${result.crawlerBucketRows} hourly bucket${result.crawlerBucketRows === 1 ? '' : 's'})`)
  console.log(`  AI user fetches:  ${result.aiUserFetchHits}  (${result.aiUserFetchBucketRows} hourly bucket${result.aiUserFetchBucketRows === 1 ? '' : 's'})`)
  console.log(`  Likely fake agents: ${result.aiUserFetchLikelyFakeHits}  (claimed an AI agent; not counted as AI user fetches)`)
  if (result.aiUserFetchBrowserNonPageHits) {
    console.log(`  Browser agent non-page: ${result.aiUserFetchBrowserNonPageHits}  (files, data calls and form posts; only page loads count as AI user fetches)`)
  }
  console.log(`  AI referral hits: ${result.aiReferralHits}  (${result.aiReferralBucketRows} hourly bucket${result.aiReferralBucketRows === 1 ? '' : 's'})`)
  console.log(`  Unknown hits:     ${result.unknownHits}`)
  console.log(`  Sample rows:      ${result.sampleRows}`)
  if (result.queueDrain) {
    console.log(`  Queue drain:      ${describeQueueDrain(result.queueDrain)}`)
    if (result.remainingBacklogCount !== undefined) {
      console.log(`  Queue backlog:    ${result.remainingBacklogCount} message(s) reported after the sync`)
    }
  }
  console.log(`  Synced at:        ${result.syncedAt}`)
}

const QUEUE_STOP_LABELS: Record<CloudflareQueueDrainStopReason, string> = {
  'backlog-empty': 'Queue empty',
  'empty-pulls': 'no more messages to pull (the rest is leased or not yet visible)',
  'unleased-only': 'only unleased entries left',
  deadline: 'time limit reached',
  'batch-cap': 'pull cap reached',
  error: 'failed',
}

/** One line: why a Queue sync stopped and what it pulled. */
export function describeQueueDrain(drain: CloudflareQueueDrainSummary): string {
  const redelivered = drain.duplicateEvents > 0 ? `, ${drain.duplicateEvents} redelivered` : ''
  return `${QUEUE_STOP_LABELS[drain.stopReason]}; ${drain.pulls} pull(s), ${drain.messagesPulled} message(s)${redelivered}, ${Math.round(drain.elapsedMs / 1000)}s`
}

/**
 * Operator recovery: advance `lastSyncedAt` to NOW and clear `lastError` so
 * the next scheduled sync resumes from a recent timestamp. Primary use case
 * is an idle Vercel/Cloud Run source whose `lastSyncedAt` aged past the
 * upstream retention window and now throws on every sync. A WordPress reset
 * also clears its `lastCursor` and pending-window marker, so it intentionally
 * starts a fresh bounded drain at NOW. That prevents replay; it does not
 * repair prior rollups. Archived sources are rejected — re-connect via
 * `canonry traffic connect ...` instead.
 *
 * For Cloud Run and Vercel, skipped history may be recoverable with a bounded
 * backfill. WordPress generic replace-mode backfill is unavailable: record a
 * span that cannot be recovered with `canonry traffic declare-gap` instead.
 *
 * `--advance-to-now` must be passed — no implicit reset.
 */
/**
 * Record a source's unrecovered skip as lost for good and clear it. Reads the
 * marker first and sends it back, so the server refuses if a newer skip was
 * recorded in between. For WordPress, this is the only way to clear one.
 */
export async function trafficDeclareGap(project: string, opts: {
  source?: string
  format?: string
}): Promise<void> {
  requireTrafficSource(project, opts.source)
  const client = getClient()
  const { sources } = await client.trafficListSources(project)
  const source = sources.find(entry => entry.id === opts.source)
  if (!source) {
    throw new CliError({
      code: 'TRAFFIC_SOURCE_NOT_FOUND',
      message: `traffic source ${opts.source} not found`,
      displayMessage: `Error: no traffic source "${opts.source}" on "${project}" (run \`canonry traffic sources ${project}\` to list them)`,
      details: { project, source: opts.source },
    })
  }
  if (!source.skippedThroughAt) {
    throw new CliError({
      code: 'TRAFFIC_NO_GAP',
      message: `traffic source ${opts.source} has no unrecovered gap`,
      displayMessage: `Error: "${source.displayName}" has no unrecovered gap to declare.`,
      details: { project, source: opts.source },
    })
  }

  const updated = await client.trafficDeclareGap(project, opts.source, source.skippedThroughAt)

  if (isMachineFormat(opts.format)) {
    printJson(updated)
    return
  }

  console.log(`Recorded the gap through ${source.skippedThroughAt} on "${source.displayName}" as lost for good.`)
  console.log('The traffic gap warning clears at the next health check. Existing traffic data is unchanged.')
}

export async function trafficReset(project: string, opts: {
  source?: string
  advanceToNow?: boolean
  format?: string
}): Promise<void> {
  requireTrafficSource(project, opts.source)
  if (!opts.advanceToNow) {
    throw new CliError({
      code: 'TRAFFIC_RESET_REQUIRES_FLAG',
      message: '--advance-to-now is required',
      displayMessage:
        'Error: --advance-to-now is required. This skips history between the source\'s current lastSyncedAt and now. For WordPress, generic replace-mode backfill is unavailable; record a span that cannot be recovered with `canonry traffic declare-gap <project> --source <id>`.',
      details: { project, source: opts.source },
    })
  }

  const client = getClient()
  const updated = await client.trafficReset(project, opts.source)

  if (isMachineFormat(opts.format)) {
    printJson(updated)
    return
  }

  console.log(`Traffic source reset for "${project}" (source ${opts.source}).`)
  console.log(`  Status:        ${updated.status}`)
  console.log(`  Last synced:   ${updated.lastSyncedAt ?? 'never'}  (advanced to NOW)`)
  console.log(`  Last error:    ${updated.lastError ?? 'none'}`)
  if (updated.skippedThroughAt) {
    console.log(`  Skipped span:  WordPress can't replay it. Once you accept it is lost, run \`canonry traffic declare-gap ${project} --source ${opts.source}\`.`)
  }
  console.log('')
  console.log('Next scheduled sync will resume from this timestamp.')
}

function formatSourceLine(source: TrafficSourceDto): string {
  const parts = [
    source.id,
    source.sourceType,
    source.status,
    source.lastSyncedAt ?? 'never synced',
    source.displayName,
  ]
  return parts.join('  ')
}

export async function trafficSources(project: string, opts: { format?: string }): Promise<void> {
  const client = createApiClient()
  const result: TrafficSourceListResponse = await client.trafficListSources(project)

  if (opts.format === 'json') {
    printJson(result)
    return
  } else if (opts.format === 'jsonl') {
    // One self-contained source per line; `project` is prepended so a line
    // lifted out of the envelope still says which project it belongs to.
    emitJsonl(result.sources.map(source => ({ project, ...source })))
    return
  }

  if (result.sources.length === 0) {
    console.log(`No traffic sources connected for project "${project}".`)
    console.log('Run: canonry traffic connect cloud-run <project> --gcp-project <id> --service-account-key <path>')
    return
  }

  console.log(`Traffic sources for "${project}":`)
  console.log('  ID  TYPE  STATUS  LAST_SYNCED  DISPLAY_NAME')
  for (const source of result.sources) {
    console.log(`  ${formatSourceLine(source)}`)
  }
}

export async function trafficAnalytics(project: string, opts: { period?: string | number; format?: string }): Promise<void> {
  let period
  try {
    period = parseTrafficAnalyticsPeriod(opts.period)
  } catch (error) {
    throw usageError(`Error: ${describeError(error)}\n\nUsage: canonry traffic analytics <project> [--window ${WINDOW_SETS.trafficAnalytics.join('|')}] [--format json]`)
  }
  const result = await createApiClient().getTrafficAnalytics(project, period)
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }
  const activity = result.activity
  if (!activity) {
    console.log(`No traffic sources connected for project "${project}".`)
    return
  }
  console.log(`Traffic analytics for "${project}": ${activity.windowStart} to ${activity.windowEnd}`)
  console.log(`  First stored observation: ${activity.coverageStart ?? 'none'}`)
  if (!activity.priorWindowComplete) console.log('  Prior recording window is incomplete; percentage changes are unavailable.')
  if (activity.aiReferralCountingChangedAt) {
    console.log(`  AI-referral arrivals counted once per visit since ${activity.aiReferralCountingChangedAt}; earlier hours also counted later requests in a visit and read high.`)
  }
  if (activity.aiUserFetchCountingChangedAt) {
    console.log(`  AI user fetches count only the page loads of browser agents (Google-Agent, Claude-Agent) from ${activity.aiUserFetchCountingChangedAt}; earlier hours were counted differently and can read high or low.`)
  }
  for (const [label, counts] of [
    ['Verified crawler hits', activity.verifiedCrawlerHits],
    ['Unverified crawler hits', activity.unverifiedCrawlerHits],
    ['AI user-fetch hits', activity.aiUserFetchHits],
    ['AI-referral arrivals', activity.referralArrivals],
    ['Paid AI-referral arrivals', activity.referralArrivalsByClass.paid],
    ['Organic AI-referral arrivals', activity.referralArrivalsByClass.organic],
    ['Unclassified AI-referral arrivals', activity.referralArrivalsByClass.unclassified],
  ] as const) {
    console.log(`  ${label}: ${counts.current} (prior ${counts.prior}; change ${counts.deltaPct === null ? 'unavailable' : formatPercent(counts.deltaPct, 'percent')})`)
  }
  console.log(`  AI-referral redirect hops: ${activity.referralRedirects}`)
  console.log('Operators: OPERATOR  VERIFIED  UNVERIFIED  USER_FETCH  REFERRALS  CHANGE')
  for (const row of activity.byOperator) console.log(`  ${row.operator}  ${row.verifiedHits}  ${row.unverifiedHits}  ${row.userFetchHits}  ${row.referralArrivals}  ${row.deltaPct === null ? 'unavailable' : formatPercent(row.deltaPct, 'percent')}`)
  console.log('Crawled paths: PATH  VERIFIED  UNVERIFIED  OPERATORS')
  for (const row of activity.topCrawledPaths) console.log(`  ${row.path}  ${row.verifiedHits}  ${row.unverifiedHits}  ${row.distinctOperators}`)
  console.log('AI-referral products: PRODUCT  ARRIVALS  LANDING_PATHS')
  for (const row of activity.referralProducts) console.log(`  ${row.product}  ${row.arrivals}  ${row.distinctLandingPaths}`)
  console.log('Daily history: DATE  VERIFIED  UNVERIFIED  USER_FETCH  REFERRALS')
  for (const row of activity.dailyTrend) console.log(`  ${row.date}  ${row.verifiedCrawlerHits}  ${row.unverifiedCrawlerHits}  ${row.userFetchHits}  ${row.referralArrivals}`)
  console.log('AI-referral landing paths: PATH  ARRIVALS  PRODUCTS')
  for (const row of activity.topReferralLandingPaths) console.log(`  ${row.path}  ${row.arrivals}  ${row.distinctProducts}`)
}

export async function trafficStatus(project: string, opts: { format?: string }): Promise<void> {
  const client = createApiClient()
  const result: TrafficStatusResponse = await client.trafficStatus(project)
  const details = result.sources

  if (opts.format === 'json') {
    printJson(result)
    return
  } else if (opts.format === 'jsonl') {
    // One self-contained per-source status (totals24h + latestRun) per line;
    // `project` is prepended so a line lifted out still identifies its project.
    emitJsonl(details.map(detail => ({ project, ...detail })))
    return
  }

  if (details.length === 0) {
    console.log(`No traffic sources connected for project "${project}".`)
    console.log('Run: canonry traffic connect cloud-run <project> --gcp-project <id> --service-account-key <path>')
    return
  }

  printTrafficSources(details)
}

export async function trafficSource(project: string, id: string, format?: string): Promise<void> {
  const source = await createApiClient().trafficGetSource(project, id)
  if (isMachineFormat(format)) return printJson(source)
  printTrafficSources([source])
}

function printTrafficSources(details: TrafficStatusResponse['sources']): void {
  for (const d of details) {
    console.log(`Source ${d.id} (${d.sourceType})`)
    console.log(`  Display name:    ${d.displayName}`)
    console.log(`  Status:          ${d.status}`)
    console.log(`  Last synced:     ${d.lastSyncedAt ?? 'never'}`)
    if (d.lastError) console.log(`  Last error:      ${d.lastError}`)
    console.log(`  24h content:     ${d.totals24h.crawlerContentHits} crawls`)
    console.log(`  24h infra:       ${d.totals24h.crawlerInfraHits} sitemap/robots/asset fetches`)
    console.log(`  24h other:       ${d.totals24h.crawlerSegments.other} fetches`)
    console.log(`  24h crawler:     ${d.totals24h.crawlerHits} hits total`)
    console.log(`  24h AI referral: ${d.totals24h.aiReferralLandedHits} sessions  (+${d.totals24h.aiReferralRedirectedHits} redirect hops excluded)`)
    console.log(`  24h samples:     ${d.totals24h.sampleCount}`)
    if (d.latestRun) {
      console.log(`  Latest run:      ${d.latestRun.runId} (${d.latestRun.status})`)
      console.log(`    Started:       ${d.latestRun.startedAt}`)
      if (d.latestRun.finishedAt) console.log(`    Finished:      ${d.latestRun.finishedAt}`)
      if (d.latestRun.error) console.log(`    Error:         ${d.latestRun.error}`)
      if (d.latestRun.syncSummary?.type === 'cloudflare-queue') {
        console.log(`    Queue drain:   ${describeQueueDrain(d.latestRun.syncSummary)}`)
      }
    } else {
      console.log(`  Latest run:      (none)`)
    }
    console.log('')
  }
}

function formatVerificationProvenance(
  event: Extract<TrafficEventEntry, { kind: 'crawler' | 'ai-user-fetch' }>,
): string {
  const parts = (event.verificationManifests ?? []).map(({ manifestId, manifest, hits }) =>
    manifest && manifestId.startsWith(WEB_BOT_AUTH_MANIFEST_PREFIX)
      ? `Web Bot Auth ${manifest.source} ${manifest.version}×${hits}`
      : `${manifest?.version ?? manifestId}×${hits}`,
  )
  const unattributedHits = event.verificationUnattributedHits ?? event.hits
  if (unattributedHits > 0) {
    parts.push(`legacy/unattributed ${unattributedHits}`)
  }
  return `provenance ${parts.length > 0 ? parts.join(' · ') : 'none'}`
}

function formatEventLine(event: TrafficEventEntry): string {
  switch (event.kind) {
    case TrafficEventKinds.crawler:
      return [
        event.tsHour,
        'crawler',
        event.botId,
        event.verificationStatus,
        formatVerificationProvenance(event),
        String(event.status),
        `${event.pathNormalized} [${event.pathClass}]`,
        `${event.hits} hits`,
      ].join('  ')
    case TrafficEventKinds['ai-user-fetch']:
      return [
        event.tsHour,
        'ai-user-fetch',
        event.botId,
        event.verificationStatus,
        formatVerificationProvenance(event),
        String(event.status),
        event.pathNormalized,
        `${event.hits} hits`,
      ].join('  ')
    case TrafficEventKinds['ai-referral']:
      return [
        event.tsHour,
        'ai-referral',
        event.product,
        event.evidenceType,
        event.sourceDomain,
        event.landingPathNormalized,
        `${event.hits} hits`,
        `(paid ${event.paidHits} · organic ${event.organicHits} · unclassified ${event.unknownHits})`,
      ].join('  ')
    case TrafficEventKinds['social-referral']:
      return [
        event.tsHour,
        'social-referral',
        event.platform,
        event.evidenceType,
        event.sourceDomain,
        event.landingPathNormalized,
        `${event.hits} hits  HTTP ${event.status}  ${event.landedHits} landings`,
        `(paid ${event.paidHits} · organic ${event.organicHits} · unclassified ${event.unknownHits})`,
      ].join('  ')
  }
}

export async function trafficSamples(project: string, opts: Omit<TrafficSamplesQuery, 'kind'> & { kind?: string; sinceMinutes?: number; format?: string }): Promise<void> {
  const { format, sinceMinutes, ...input } = opts
  if (sinceMinutes !== undefined) {
    if (!Number.isSafeInteger(sinceMinutes) || sinceMinutes <= 0 || !Number.isFinite(Date.now() - sinceMinutes * 60_000)) throw usageError('--since-minutes must be a positive integer')
    if (input.since) throw usageError('--since and --since-minutes cannot be combined')
    const end = input.until === undefined ? Date.now() : Date.parse(input.until)
    if (!Number.isFinite(end) || !Number.isFinite(new Date(end - sinceMinutes * 60_000).getTime())) throw usageError('Invalid traffic sample time window')
    input.since = new Date(end - sinceMinutes * 60_000).toISOString()
  }
  const parsed = trafficSamplesQuerySchema.safeParse(input)
  if (!parsed.success) throw usageError(formatValidationIssues(parsed.error.issues), { details: { issues: parsed.error.issues.map(({ path, message }) => ({ path, message })) } })
  const result = await createApiClient().trafficListSamples(project, parsed.data)
  if (isMachineFormat(format)) {
    if (format === 'jsonl') emitJsonl(result.samples.map(sample => ({ project, windowStart: result.windowStart, windowEnd: result.windowEnd, ...sample })))
    else printJson(result)
    return
  }
  console.log(`Stored traffic samples for "${project}": ${result.samples.length} of ${result.totalRows} matching sample rows. Sampled tail, not visits; use traffic events for totals.`)
  console.log('Retention: 30 days. Caps: 100 per sync, 500 per backfill, 100 per source per push hour.')
  console.log('traffic status shows the last-24h sample count per source, including unknown samples. This selection excludes unknown unless requested.')
  if (result.samples.some(({ classifier: { aiUserFetch } }) => uncountedBrowserAgentRequestKind(aiUserFetch?.requestKind || undefined, aiUserFetch?.trust) !== null)) {
    console.log('Browser agents count only page loads. "not counted" marks a resource (a file, data call, prefetch or beacon its page fetched) or an action (a form post).')
  }
  for (const sample of result.samples) {
    const classifier = sample.classifier.aiReferral ?? sample.classifier.aiUserFetch ?? sample.classifier.crawler
    // Agent samples carry their trust verdict, so likely fakes stay recognizable
    // here, and a browser agent's uncounted requests say so.
    const userFetch = sample.classifier.aiUserFetch
    const uncounted = uncountedBrowserAgentRequestKind(userFetch?.requestKind || undefined, userFetch?.trust)
    const qualifiers = [...(userFetch?.trust ? [userFetch.trust] : []), ...(uncounted ? [`${uncounted}, not counted`] : [])]
    const label = classifier?.product ? (qualifiers.length > 0 ? `${classifier.product} (${qualifiers.join('; ')})` : classifier.product) : '-'
    console.log([sample.ts, sample.kind, sample.status ?? '-', sample.pathNormalized, sample.refererHost ?? '-', label, sample.userAgent ?? '-'].join('  '))
  }
}

/**
 * The kind of a browser agent's request that was not counted as an AI user
 * fetch, or null: only page loads count, and a likely fake is counted on its own.
 */
function uncountedBrowserAgentRequestKind(
  kind: BrowserAgentRequestKind | undefined,
  trust: AgentTrust | null | undefined,
): BrowserAgentRequestKind | null {
  if (kind === undefined || kind === BrowserAgentRequestKinds.page || trust === AgentTrustLevels.likely_fake) return null
  return kind
}

export async function trafficUnrecognized(project: string, opts: TrafficUnrecognizedAgentsQuery & { format?: string }): Promise<void> {
  const { format, ...input } = opts
  const parsed = trafficUnrecognizedAgentsQuerySchema.safeParse(input)
  if (!parsed.success) throw usageError(formatValidationIssues(parsed.error.issues), { details: { issues: parsed.error.issues.map(({ path, message }) => ({ path, message })) } })
  const result = await createApiClient().trafficUnrecognizedAgents(project, parsed.data)
  if (isMachineFormat(format)) {
    if (format === 'jsonl') emitJsonl(result.agents.map(agent => ({ project, windowStart: result.windowStart, windowEnd: result.windowEnd, ...agent })))
    else printJson(result)
    return
  }
  if (result.agents.length === 0) {
    console.log(`No unrecognized bots or agents for "${project}" between ${result.windowStart} and ${result.windowEnd}.`)
    return
  }
  const shown = result.agents.length < result.totalAgents ? `, busiest ${result.agents.length} shown` : ''
  console.log(`Unrecognized bots and agents for "${project}": ${result.totalAgents} names, ${result.totalHits} hits (${result.windowStart} to ${result.windowEnd}${shown}).`)
  console.log('Self-identified clients no rule names yet. Browsers, generic HTTP tools and static files are left out.')
  for (const agent of result.agents) {
    console.log([agent.name, `${agent.hits} hits`, `first ${agent.firstSeenAt}`, `last ${agent.lastSeenAt}`, agent.samplePath ?? '-', agent.sampleUserAgent ?? '-'].join('  '))
  }
}

export async function trafficEvents(project: string, opts: {
  kind?: string
  sinceMinutes?: number
  since?: string
  until?: string
  limit?: number
  source?: string
  granularity?: string
  path?: string
  agent?: string
  operator?: string
  status?: string
  verification?: string
  cursor?: string
  groupBy?: string
  format?: string
}): Promise<void> {
  if (opts.kind && !parseTrafficEventKindFilter(opts.kind)) {
    throw new CliError({
      code: 'TRAFFIC_INVALID_KIND',
      message: `--kind must be ${TRAFFIC_EVENT_KIND_FILTER_HINT}`,
      displayMessage: `Error: --kind must be ${TRAFFIC_EVENT_KIND_FILTER_HINT}`,
      details: { project, kind: opts.kind },
    })
  }

  if (
    opts.granularity
    && !trafficSeriesGranularitySchema.safeParse(opts.granularity).success
  ) {
    throw new CliError({
      code: 'TRAFFIC_INVALID_GRANULARITY',
      message: `--granularity must be one of: ${trafficSeriesGranularitySchema.options.join(', ')}`,
      displayMessage: `Error: --granularity must be "hour", "day" or "month"`,
      details: { project, granularity: opts.granularity },
    })
  }

  if (opts.groupBy !== undefined && !parseTrafficEventGroupBy(opts.groupBy)) {
    throw new CliError({
      code: 'TRAFFIC_INVALID_GROUP_BY',
      message: `--group-by must be ${TRAFFIC_EVENT_GROUP_BY_HINT}`,
      displayMessage: `Error: --group-by must be ${TRAFFIC_EVENT_GROUP_BY_HINT}`,
      details: { project, groupBy: opts.groupBy },
    })
  }

  if (opts.status !== undefined && !parseTrafficEventStatusFilter(opts.status)) {
    throw new CliError({
      code: 'TRAFFIC_INVALID_STATUS',
      message: `--status must be ${TRAFFIC_EVENT_STATUS_FILTER_HINT}`,
      displayMessage: `Error: --status must be ${TRAFFIC_EVENT_STATUS_FILTER_HINT}`,
      details: { project, status: opts.status },
    })
  }

  if (opts.verification !== undefined && !parseTrafficEventVerificationFilter(opts.verification)) {
    throw new CliError({
      code: 'TRAFFIC_INVALID_VERIFICATION',
      message: `--verification must be ${TRAFFIC_EVENT_VERIFICATION_FILTER_HINT}`,
      displayMessage: `Error: --verification must be ${TRAFFIC_EVENT_VERIFICATION_FILTER_HINT}`,
      details: { project, verification: opts.verification },
    })
  }

  const params: {
    since?: string; until?: string; kind?: string; limit?: number; sourceId?: string; granularity?: TrafficSeriesGranularity
    path?: string; agent?: string; operator?: string; status?: string; verification?: string; cursor?: string; groupBy?: string
  } = {}
  if (opts.kind && opts.kind !== 'all') params.kind = opts.kind
  if (opts.path) params.path = opts.path
  if (opts.agent) params.agent = opts.agent
  if (opts.operator) params.operator = opts.operator
  if (opts.status) params.status = opts.status
  if (opts.verification) params.verification = opts.verification
  if (opts.cursor) params.cursor = opts.cursor
  if (opts.groupBy) params.groupBy = opts.groupBy
  if (opts.source) params.sourceId = opts.source
  if (opts.limit !== undefined) params.limit = opts.limit
  if (opts.granularity) params.granularity = opts.granularity as TrafficSeriesGranularity
  // A cursor carries the first page's window, so a later page sends no window
  // of its own: --since-minutes is relative to now and would move it.
  if (!opts.cursor) {
    if (opts.sinceMinutes !== undefined) {
      params.since = new Date(Date.now() - opts.sinceMinutes * 60_000).toISOString()
    } else if (opts.since) {
      params.since = opts.since
    }
    if (opts.until) params.until = opts.until
  }

  const client = createApiClient()
  const result: TrafficEventsResponse = await client.trafficListEvents(project, params)

  if (opts.format === 'json') {
    printJson(result)
    return
  } else if (opts.format === 'jsonl') {
    // One self-contained record per line. Each row loses the envelope's window
    // bounds, so `project` + `windowStart`/`windowEnd` are prepended; the
    // record's own fields (including `kind`) win by spreading last. With
    // --group-by the records are the groups, since those were asked for.
    const records = result.groups ? result.groups.entries : result.events
    emitJsonl(records.map(record => ({
      project,
      windowStart: result.windowStart,
      windowEnd: result.windowEnd,
      ...record,
    })))
    if (result.groups?.truncated) {
      console.error(`Showing ${result.groups.returned} of ${result.groups.total} groups. Narrow --path or --agent, or raise --limit (max 5000).`)
    } else if (!result.groups && result.eventRows.nextCursor) {
      console.error(`Showing ${result.eventRows.returned} of ${result.eventRows.total} rows. Next page: --cursor ${result.eventRows.nextCursor}`)
    }
    return
  }

  console.log(`Traffic events for "${project}"  ${result.windowStart}  →  ${result.windowEnd}`)
  const filterNotes = [
    result.filters?.path ? `path ${result.filters.path}*` : null,
    result.filters?.agent ? `agent ${result.filters.agent}` : null,
    result.filters?.operator ? `company ${result.filters.operator}` : null,
    result.filters?.statuses ? `status ${result.filters.statuses.join(', ')}` : null,
    result.filters?.verifications ? `verification ${result.filters.verifications.join(', ')}` : null,
  ].filter((note): note is string => note !== null)
  if (filterNotes.length > 0) console.log(`  Filtered to ${filterNotes.join(' · ')} (totals, rows and groups)`)
  console.log(`  Content crawls (window):       ${result.totals.crawlerContentHits}`)
  console.log(`  Infra fetches (window):        ${result.totals.crawlerInfraHits}  (sitemap ${result.totals.crawlerSegments.sitemap} · robots ${result.totals.crawlerSegments.robots} · asset ${result.totals.crawlerSegments.asset})`)
  console.log(`  Other fetches (window):        ${result.totals.crawlerSegments.other}`)
  console.log(`  Crawler hits total (window):   ${result.totals.crawlerHits}`)
  console.log(`  AI user-fetch hits (window):   ${result.totals.aiUserFetchHits}`)
  console.log(`  AI referral sessions (window): ${result.totals.aiReferralLandedHits}  (+${result.totals.aiReferralRedirectedHits} redirect hops excluded)`)
  console.log(`    paid:                       ${result.totals.aiReferralPaidHits}`)
  console.log(`    organic:                    ${result.totals.aiReferralOrganicHits}`)
  console.log(`    unclassified:               ${result.totals.aiReferralUnknownHits}  (ingested before paid/organic classification)`)
  const socialStart = result.series.socialReferralCoverageStart
  if (socialStart && socialStart > result.windowStart) {
    console.log(`  Social referral coverage began ${socialStart}. Earlier hours are unmeasured.`)
  } else if (opts.kind?.split(',').includes(TrafficEventKinds['social-referral']) && result.totals.socialReferralHits === undefined) {
    console.log('  Social referrals were not measured in this window.')
  }
  if (result.totals.socialReferralHits !== undefined) {
    console.log(`  Social referral requests:      ${result.totals.socialReferralHits}`)
    console.log(`  Social referral landings:      ${result.totals.socialReferralLandedHits ?? 0}  (+${result.totals.socialReferralRedirectedHits ?? 0} redirect hops excluded)`)
    console.log(`    paid:                       ${result.totals.socialReferralPaidHits ?? 0}`)
    console.log(`    organic:                    ${result.totals.socialReferralOrganicHits ?? 0}`)
    console.log(`    unclassified:               ${result.totals.socialReferralUnknownHits ?? 0}`)
  }
  console.log('')

  if (result.groups) {
    console.log(`  Totals by ${['kind', ...result.groups.by].join(', ')} (whole window, most hits first)`)
    if (result.groups.entries.length === 0) console.log('  No matching hits in this window.')
    for (const group of result.groups.entries) {
      const parts = [group.kind, group.agent, group.operator, group.path, group.status === undefined ? undefined : String(group.status), group.sourceId, group.verification]
        .filter((part): part is string => part !== undefined)
      console.log(`  ${parts.join('  ')}  ${group.hits} hits  (${group.rows} hourly rows, ${group.firstHour} to ${group.lastHour})`)
    }
    if (result.groups.truncated) {
      console.log(`  Showing ${result.groups.returned} of ${result.groups.total} groups. Narrow --path or --agent, or raise --limit (max 5000).`)
    }
    return
  }

  if (result.events.length === 0) {
    console.log('No events in this window.')
    return
  }

  console.log('  TS_HOUR  KIND  IDENTITY  EVIDENCE/STATUS  PROVENANCE  PATH  COUNT')
  for (const event of result.events) {
    console.log(`  ${formatEventLine(event)}`)
  }
  if (result.eventRows.nextCursor) {
    console.log('')
    console.log(`  Showing ${result.eventRows.returned} of ${result.eventRows.total} rows. Next page: --cursor ${result.eventRows.nextCursor}`)
  }
}

/**
 * Per page: AI crawler hits, AI user fetches, AI referral arrivals and cited
 * answers over one window, in one read. Redirect hops and search-engine
 * crawlers are counted apart; cited answers are split by query class.
 */
export async function trafficPages(project: string, opts: {
  since?: string
  until?: string
  source?: string
  domain?: string
  path?: string
  pathClass?: string
  sort?: string
  engine?: string
  limit?: number
  cursor?: string
  format?: string
}): Promise<void> {
  const sort = opts.sort === undefined ? undefined : trafficPagesSortSchema.safeParse(opts.sort)
  if (sort && !sort.success) {
    const allowed = trafficPagesSortSchema.options.join(', ')
    throw new CliError({
      code: 'TRAFFIC_INVALID_SORT',
      message: `--sort must be one of: ${allowed}`,
      displayMessage: `Error: --sort must be one of: ${allowed}`,
      details: { project, sort: opts.sort },
    })
  }
  if (opts.pathClass !== undefined && !parseTrafficPagesPathClasses(opts.pathClass)) {
    throw new CliError({
      code: 'TRAFFIC_INVALID_PATH_CLASS',
      message: `--path-class must be ${TRAFFIC_PAGES_PATH_CLASS_HINT}`,
      displayMessage: `Error: --path-class must be ${TRAFFIC_PAGES_PATH_CLASS_HINT}`,
      details: { project, pathClass: opts.pathClass },
    })
  }
  const engine = opts.engine === undefined ? undefined : aiReferralEngineSchema.safeParse(opts.engine)
  if (engine && !engine.success) {
    const allowed = aiReferralEngineSchema.options.join(', ')
    throw new CliError({
      code: 'TRAFFIC_INVALID_ENGINE',
      message: `--engine must be one of: ${allowed}`,
      displayMessage: `Error: --engine must be one of: ${allowed}`,
      details: { project, engine: opts.engine },
    })
  }

  const result: TrafficPagesResponse = await createApiClient().trafficPages(project, {
    since: opts.since,
    until: opts.until,
    sourceId: opts.source,
    domain: opts.domain,
    path: opts.path,
    pathClass: opts.pathClass,
    sort: sort?.data,
    engine: engine?.data,
    limit: opts.limit,
    cursor: opts.cursor,
  })

  if (opts.format === 'jsonl') {
    // A header with the window, scope and totals, then one self-contained
    // record per page: each carries the project and window it was read over.
    const { pages, ...header } = result
    emitJsonlPage(
      { kind: 'traffic-pages-header', project, ...header },
      // The field names `traffic events` stamps, but `windowEnd` is the
      // window's exclusive end (`window.until`), where `traffic events`
      // stamps its inclusive `until`. It is not named `until`: as a flag,
      // that reads through the end of its hour.
      pages.map((page) => ({ kind: 'traffic-page', project, windowStart: result.window.since, windowEnd: result.window.until, ...page })),
    )
    if (result.nextCursor) console.error(`Showing ${result.returned} of ${result.total} pages. Next page: --cursor ${result.nextCursor}`)
    if (result.pagingUntil) console.error(pagingHint(result.window.since, result.pagingUntil))
    return
  }
  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  printTrafficPages(project, result)
}

function printTrafficPages(project: string, result: TrafficPagesResponse): void {
  const { traffic, citations, scope } = result
  console.log(`AI traffic and cited answers per page for "${project}"  ${result.window.since}  →  ${result.window.until}`)
  const filterNotes = [
    result.filters.sourceId ? `source ${result.filters.sourceId} (traffic only)` : null,
    result.filters.domain ? `cited pages on ${result.filters.domain}` : null,
    result.filters.path ? `path ${result.filters.path}*` : null,
    result.filters.pathClasses.length > 0 ? `class ${result.filters.pathClasses.join(', ')}` : null,
  ].filter((note): note is string => note !== null)
  if (filterNotes.length > 0) console.log(`  Filtered to ${filterNotes.join(' · ')}`)
  // One engine: what stands for it in each half. The cited line below says
  // when no sweep provider answers as it.
  const engine = scope.engine
  if (engine !== null) {
    const answers = engine.sweepProviders.length > 0 ? `; cited answers from ${engine.sweepProviders.join(', ')}` : ''
    const unmeasured = [traffic.aiCrawlerHits, traffic.searchEngineCrawlerHits, traffic.aiUserFetchHits, traffic.aiReferralArrivals]
      .some((value) => value === null)
    const legend = unmeasured ? ' A dash (—) marks an unmeasured figure.' : ''
    console.log(`  Engine ${engine.label}: traffic from ${engine.operator}'s bots and referrals${answers}.${legend}`)
  }
  if (scope.mode === TrafficPagesScopeModes.advanced) {
    console.log(`  Advanced portfolio, plan revision ${scope.planRevision ?? '?'}: project-wide, because traffic rows keep no host (no Property, Target or market split)`)
  }

  // The API marks unmeasured figures null, including signature-only agents
  // outside the selected sources' coverage.
  const figure = (value: number | null) => (value === null ? '—' : String(value))
  const line = (label: string, value: string) => console.log(`  ${label.padEnd(30)}${value}`)
  line('AI crawler hits:', traffic.aiCrawlerHits === null ? '—' : `${traffic.aiCrawlerHits}  (${figure(traffic.aiCrawlerVerifiedHits)} verified)`)
  line('Search-engine crawler hits:', traffic.searchEngineCrawlerHits === null ? '—' : `${traffic.searchEngineCrawlerHits}  (Googlebot, Bingbot, ...; not AI crawling)`)
  line('AI user fetches:', figure(traffic.aiUserFetchHits))
  if (traffic.webBotAuthCoverage !== undefined) {
    console.log(`  Web Bot Auth coverage is ${traffic.webBotAuthCoverage} for this window. Only browser fetches with verified signatures count. Unsigned visits can look like Chrome traffic.`)
  }
  const unknownArrivals = (traffic.aiReferralUnknownArrivals ?? 0) > 0
    ? ` · unclassified ${traffic.aiReferralUnknownArrivals}, stored before the paid/organic split`
    : ''
  line('AI referral arrivals:', traffic.aiReferralArrivals === null
    ? '—'
    : `${traffic.aiReferralArrivals}  (organic ${figure(traffic.aiReferralOrganicArrivals)} · paid ${figure(traffic.aiReferralPaidArrivals)}${unknownArrivals})`)
  const hops = traffic.redirectHops
  line('Redirect hops, counted apart:', `AI crawler ${figure(hops.aiCrawler)} · search engines ${figure(hops.searchEngineCrawler)} · user fetches ${figure(hops.aiUserFetch)} · referrals ${figure(hops.aiReferral)}`)
  // A source connected but never synced needs a sync, not another source. The
  // API syncs only an active source, and --source can name a paused or
  // archived one. Activating a source pauses the others, so the advice points
  // to each source's status rather than to `traffic activate`.
  const neverSynced = traffic.sourcesNeverSynced
  const syncAdvice = `\`canonry traffic sync ${shellQuote(project)} --source <id>\` once it is active; \`canonry traffic sources ${shellQuote(project)}\` lists the sources and their status.`
  if (traffic.coverageStart === null) {
    const advice = neverSynced > 0
      ? `${neverSynced === 1 ? 'A selected source has' : `${neverSynced} selected sources have`} never synced: sync ${neverSynced === 1 ? 'it' : 'each'} with ${syncAdvice}`
      : `Connect a source with \`canonry traffic connect <provider> ${shellQuote(project)}\`, or check the connected ones with \`canonry traffic sources ${shellQuote(project)}\`.`
    if (traffic.webBotAuthCoverage === WebBotAuthCoverages.full) {
      console.log('  The Worker reported across this window. No AI traffic was recorded.')
    } else {
      console.log(`  No traffic was ever stored for this selection: every traffic figure is unmeasured, not zero. ${advice}`)
    }
  } else {
    if (traffic.coverageStart > result.window.since) {
      console.log(traffic.webBotAuthCoverage === undefined
        ? `  Traffic recording began ${traffic.coverageStart}; earlier hours read 0 because nothing was recording.`
        : `  The first stored traffic hour was ${traffic.coverageStart}. Web Bot Auth coverage is tracked separately.`)
    }
    // The newest sync, then the first hour some selected source has not
    // delivered. Several causes can set that hour (a source that stopped, one
    // that never synced, a queue whose next pull can bring earlier requests),
    // so it is named once, apart from the warnings that name each cause.
    const readThrough = traffic.recordedThrough !== null && traffic.recordedThrough < result.window.until
      ? `Sources were read through ${traffic.recordedThrough}`
      : null
    if (traffic.partialFrom !== null) {
      const partial = `the figures can miss traffic not read yet, so a 0 there is not measured.`
      console.log(readThrough === null ? `  From ${traffic.partialFrom} ${partial}` : `  ${readThrough}; from ${traffic.partialFrom} ${partial}`)
    } else if (readThrough !== null) {
      console.log(`  ${readThrough}; later hours are not read yet.`)
    }
    // A source that stopped after the window ends read all of it.
    const behind = traffic.allSourcesRecordedThrough
    if (behind !== null && behind < result.window.until && (traffic.recordedThrough === null || behind < traffic.recordedThrough)) {
      console.log(`  Warning: a source was read only through ${behind}: after it the figures can miss its traffic.`)
    }
    if (neverSynced > 0) {
      const sources = neverSynced === 1 ? 'a selected source has' : `${neverSynced} selected sources have`
      console.log(`  Warning: ${sources} never synced, so the figures can miss ${neverSynced === 1 ? 'its' : 'their'} traffic. Sync ${neverSynced === 1 ? 'it' : 'each'} with ${syncAdvice}`)
    }
    // Only hours inside the window that an older rule counted are worth a note.
    if (traffic.aiReferralCountingChangedAt !== null && traffic.aiReferralCountingChangedAt > result.window.since) {
      console.log(`  AI-referral arrivals counted once per visit since ${traffic.aiReferralCountingChangedAt}; earlier hours also counted later requests in a visit and read high.`)
    }
    if (traffic.aiUserFetchCountingChangedAt !== null && traffic.aiUserFetchCountingChangedAt > result.window.since) {
      console.log(`  AI user fetches count only the page loads of browser agents (Google-Agent, Claude-Agent) from ${traffic.aiUserFetchCountingChangedAt}; earlier hours were counted differently and can read high or low.`)
    }
  }

  const classified = scope.queryClassBasis !== TrafficPagesQueryClassBases.unavailable
  const answersWord = (count: number) => `${count} answer${count === 1 ? '' : 's'}`
  if (engine !== null && engine.sweepProviders.length === 0) {
    console.log(`  Cited answers: no sweep provider answers as ${engine.label}, so no page has a cited figure.`)
  } else if (citations.latestRun === null && engine !== null) {
    // No command: a plan's sweep refuses a provider list of its own, and the project may ask none of these.
    console.log(`  Cited answers: no sweep in this window holds an answer from ${engine.label}'s sweep providers (${engine.sweepProviders.join(', ')}), so no page has a cited figure.`)
  } else if (citations.latestRun === null) {
    console.log(`  Cited answers: no sweep in this window, so no page has a cited figure. Run one with \`canonry run ${shellQuote(project)}\`.`)
  } else {
    const answers = citations.answers
    const split = classified
      ? `non-brand ${answers.nonBrand ?? 0} · branded ${answers.branded ?? 0} · unclassified ${answers.unclassified}`
      : `${answers.unclassified} unclassified: the project has no brand name or alias to split queries by`
    const sweeps = `${citations.runCount} sweep${citations.runCount === 1 ? '' : 's'}${engine === null ? '' : ` with a ${engine.label} answer`}`
    console.log(`  Cited answers: ${sweeps} in window, latest ${citations.latestRun.createdAt}; answers with captured pages: ${split}`)
    if (citations.answersInBothClasses > 0) {
      console.log(`    ${answersWord(citations.answersInBothClasses)} counted under both classes: the plan assigns the query with each`)
    }
    if (citations.answersPagesNotCaptured > 0) {
      console.log(`    Left out: ${answersWord(citations.answersPagesNotCaptured)} stored before page capture, whose pages are unknown`)
    }
    if (citations.citedHosts.length > 1) console.log(`    Rows join pages of several own sites: ${citations.citedHosts.join(', ')}`)
  }
  console.log('')

  if (result.pages.length === 0) {
    console.log('  No page has traffic or cited answers in this window.')
    return
  }
  const columns: Array<{ header: string; cell: (page: TrafficPageEntry) => string }> = [
    { header: 'AI CRAWL', cell: (page) => figure(page.aiCrawlerHits) },
    { header: 'SEARCH', cell: (page) => figure(page.searchEngineCrawlerHits) },
    { header: 'USER FETCH', cell: (page) => figure(page.aiUserFetchHits) },
    { header: 'ORGANIC ARRIVALS', cell: (page) => figure(page.aiReferralOrganicArrivals) },
    { header: 'PAID ARRIVALS', cell: (page) => figure(page.aiReferralPaidArrivals) },
    ...((traffic.aiReferralUnknownArrivals ?? 0) > 0
      ? [{ header: 'UNCLASSIFIED ARRIVALS', cell: (page: TrafficPageEntry) => figure(page.aiReferralUnknownArrivals) }]
      : []),
    { header: 'CITED NON-BRAND', cell: (page) => figure(page.citedAnswers?.nonBrand ?? null) },
    { header: 'CITED BRANDED', cell: (page) => figure(page.citedAnswers?.branded ?? null) },
    { header: 'CITED UNCLASSIFIED', cell: (page) => figure(page.citedAnswers?.unclassified ?? null) },
  ]
  const pathWidth = Math.max(4, ...result.pages.map((page) => page.path.length))
  const classWidth = Math.max(5, ...result.pages.map((page) => page.pathClass.length))
  console.log(`  ${'PATH'.padEnd(pathWidth)}  ${'CLASS'.padEnd(classWidth)}  ${columns.map((column) => column.header).join('  ')}`)
  for (const page of result.pages) {
    const cells = columns.map((column) => column.cell(page).padStart(column.header.length))
    console.log(`  ${page.path.padEnd(pathWidth)}  ${page.pathClass.padEnd(classWidth)}  ${cells.join('  ')}`)
  }
  if (result.nextCursor) {
    console.log('')
    console.log(`  Showing ${result.returned} of ${result.total} pages. Next page: --cursor ${result.nextCursor}`)
    if (result.pagingUntil) console.log(`  ${pagingHint(result.window.since, result.pagingUntil)}`)
  }
}

/** A sync into the window can refuse the next page; the API names a window out of its reach. */
function pagingHint(since: string, pagingUntil: string): string {
  return `A sync into this window can refuse the next page. To page while sources sync, read the first page again with --since ${since} --until ${pagingUntil}.`
}

/** Separate diagnostic: existing traffic/report headlines retain their meaning. */
export async function trafficReferralAssessment(project: string, options: Partial<ReferralAssessmentQuery> & { format?: string }): Promise<void> {
  const { format, ...query } = options
  if (!query.startDate || !query.endDate) throw usageError('--start and --end are required for traffic referral-assessment.')
  const parsed = referralAssessmentQuerySchema.safeParse(query)
  if (!parsed.success) throw new CliError({ code: 'TRAFFIC_INVALID_ASSESSMENT', message: formatValidationIssues(parsed.error.issues) })
  const result = await createApiClient().trafficReferralAssessment(project, parsed.data)
  if (isMachineFormat(format)) { printJson(result); return }
  console.log(`AI referral assessment for "${project}" · ${result.window.startDate} to ${result.window.endDate} UTC`)
  console.log(`  Raw stored hits: ${result.totals.raw.total}`)
  console.log(`  Countable stored hits: ${result.totals.countable.total}`)
  console.log(`  Suspected burst hits: ${result.totals.suspected.total} (not confirmed automation)`)
  console.log(`  Adjusted estimate: ${result.totals.adjustedEstimate.total} (countable minus candidate bursts)`)
  console.log(`  Rule: ${result.rule.version}; threshold ${result.rule.burstThreshold}; ${result.rule.calibration}`)
  console.log(`  Observed server/GA quotient: ${result.comparison.observedRatio ?? 'unavailable'}; comparable coverage: unavailable`)
  console.log(`  Evidence: ${result.evidence.returned} of ${result.evidence.total} candidate groups (source, product, normalized path, UTC hour)`)
  for (const burst of result.bursts) console.log(`  ${burst.tsHour} ${burst.sourceId} ${burst.product} ${burst.landingPathNormalized} ${burst.counts.total}`)
  for (const caveat of result.caveats) console.log(`  ${caveat}`)
}
