import { asRecord } from './record.js'
import { shellQuote } from './shell.js'

/** A Google API by its service id and the name Google shows for it. */
export interface GoogleApi {
  service: string
  apiName: string
}

/** Google's refusal that an API is off in the Google Cloud project the credential belongs to. */
export interface GoogleApiDisabled extends GoogleApi {
  /** Google's number for that project; null when the answer names none. */
  projectNumber: string | null
  /** The Google Cloud page that enables the API for that project. */
  enableUrl: string
}

/** A failure a person can repair: what is wrong, then the step that fixes it. */
export interface GoogleRepair {
  summary: string
  remediation: string
}

/** A Google connection that a person made by signing in. */
export type GoogleSignIn = 'gsc' | 'ga4'

const API_OFF_TEXT = /\bSERVICE_DISABLED\b|\baccess ?not ?configured\b|\bhas not been used in project\b/i

function textField(record: Record<string, unknown> | null | undefined, key: string): string | undefined {
  const value = record?.[key]
  return typeof value === 'string' ? value : undefined
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(asRecord).filter(item => item !== null) : []
}

function googleErrorOf(answer: string): Record<string, unknown> | null {
  try {
    return asRecord(asRecord(JSON.parse(answer))?.error)
  } catch {
    return null
  }
}

/**
 * Read "this API is off" from the answer Google gave a 403 with, or null for
 * every other refusal, such as an account without access.
 *
 * Current APIs say it in `error.details[]` (reason `SERVICE_DISABLED`, with
 * the project, service and title), older ones in `error.errors[]` (reason
 * `accessNotConfigured`). An integration client may put its own words before
 * the answer or cut it, so Google's sentence counts as well. A reason Google
 * names in `details` always wins over that sentence.
 *
 * `called` is the API the request went to, for an answer that names none. The
 * link is built from the service and project number, never copied.
 */
export function readGoogleApiDisabled(answer: string, called: GoogleApi): GoogleApiDisabled | null {
  const error = googleErrorOf(answer)
  const info = records(error?.details).find(detail => textField(detail, 'reason') !== undefined)
  if (info && info.reason !== 'SERVICE_DISABLED') return null
  const text = textField(error, 'message') ?? answer
  const older = records(error?.errors).some(item => item.reason === 'accessNotConfigured')
  if (!info && !older && !API_OFF_TEXT.test(text)) return null

  const metadata = asRecord(info?.metadata)
  const named = textField(metadata, 'service') ?? text.match(/\/apis\/(?:api|library)\/([a-z0-9.-]+)/)?.[1] ?? ''
  const service = /^[a-z0-9-]+\.googleapis\.com$/.test(named) ? named : called.service
  const title = textField(metadata, 'serviceTitle') ?? text.match(/([A-Z][\w+&()/ -]{0,80}?) has not been used in project\b/)?.[1] ?? ''
  const fallbackName = service === called.service ? called.apiName : service
  const projectNumber = textField(metadata, 'consumer')?.match(/^(?:projects\/|project_number:)(\d+)$/)?.[1]
    ?? text.match(/[?&]project=(\d+)/)?.[1]
    ?? text.match(/\bproject\s+(\d+)/i)?.[1]
    ?? null
  return {
    service,
    apiName: /^[A-Z][\w+&()/ -]{0,80}$/.test(title) ? title : fallbackName,
    projectNumber,
    enableUrl: googleApiEnableUrl(service, projectNumber),
  }
}

/** The Google Cloud page that enables an API, for one project when its number is known. */
export function googleApiEnableUrl(service: string, projectNumber: string | null): string {
  const project = projectNumber ? `?project=${projectNumber}` : ''
  return `https://console.developers.google.com/apis/api/${service}/overview${project}`
}

/** Which API is off, for which Google Cloud project, and how to enable it. */
export function googleApiDisabledRepair(api: GoogleApiDisabled): GoogleRepair {
  const project = api.projectNumber ? ` (project ${api.projectNumber})` : ''
  return {
    summary: `The ${api.apiName} is not enabled for your Google Cloud project${project}.`,
    remediation: `Enable it on this page, wait a few minutes, then try again: ${api.enableUrl}`,
  }
}

/**
 * How to sign in to Google again. It keeps the selected property and the
 * stored data.
 *
 * `reconnectFrom` is the project's name. It is null when another project on
 * the domain made the connection, because only that project can connect again,
 * and the text never names it. It is undefined where the caller does not know
 * the project. The step comes first: an alert shows only the first sentence.
 */
export function googleReconnectSteps(signIn: GoogleSignIn, reconnectFrom?: string | null): string {
  const source = signIn === 'gsc' ? 'Google Search Console' : 'Google Analytics 4'
  const project = reconnectFrom === null ? 'the project that made the connection, which is another project with this domain' : 'the project'
  const command = `canonry google connect ${reconnectFrom ? shellQuote(reconnectFrom) : '<project>'}${signIn === 'ga4' ? ' --type ga4' : ''}`
  return `Reconnect ${source} from ${project}. From the CLI: \`${command}\`. The saved data and property stay.`
}

/** A Google sign-in that ended, with `googleReconnectSteps` as its repair. */
export function googleSignInEndedRepair(signIn: GoogleSignIn, reconnectFrom?: string | null): GoogleRepair {
  return { summary: 'The Google sign-in ended.', remediation: googleReconnectSteps(signIn, reconnectFrom) }
}

/**
 * A token refresh in which Google refused the Google app, not the sign-in,
 * such as after a wrong client secret or a new app. `refreshError` is
 * Google's code for it.
 */
export function googleAppRefusedRepair(signIn: GoogleSignIn, reconnectFrom?: string | null, refreshError?: string): GoogleRepair {
  const code = refreshError && /^[a-z_]+$/.test(refreshError) ? `: ${refreshError}` : ''
  return {
    summary: `The stored Google credentials are no longer valid (token refresh failed${code}).`,
    remediation: `If you use your own Google app, make sure that its client ID and secret are correct. ${googleReconnectSteps(signIn, reconnectFrom)}`,
  }
}

/** The repair as text: sentences of its own, or continued after `context` and a colon. */
export function googleRepairText({ summary, remediation }: GoogleRepair, context?: string): string {
  const lead = context === undefined ? summary : `${context}: ${summary.charAt(0).toLowerCase()}${summary.slice(1)}`
  return `${lead} ${remediation}`
}
