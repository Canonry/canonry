import { z } from 'zod'
import { AppError, internalError, operationInProgress, validationError } from './errors.js'
import { OutcomeReasonCodes, type OutcomeReasonCode } from './outcome-telemetry.js'
import { shellQuote } from './shell.js'

/**
 * WHY A SIGN-IN TO BING CANNOT BE USED, AND WHAT TO DO.
 *
 * The first three are the reader's to fix and no retry changes them, so they are
 * `VALIDATION_ERROR` (400, CLI exit 1), like a source that is not connected.
 * Never 401 for a Bing cause: the dashboard reads any 401 as its own session
 * ending and signs the person out.
 *
 * The last two stop work that already used the sign-in: somebody connected
 * another way or disconnected meanwhile (409), or this server could not save
 * what Bing renewed (500).
 */
export const bingSignInReasonSchema = z.enum([
  'bing-oauth-not-configured',
  'bing-sign-in-ended',
  'bing-oauth-client-refused',
  'bing-connection-changed',
  'bing-sign-in-not-saved',
])
export type BingSignInReason = z.infer<typeof bingSignInReasonSchema>
export const BingSignInReasons = bingSignInReasonSchema.enum

const SAVE_BING_CLIENT_COMMAND = '`canonry settings bing --client-id <id> --client-secret <secret>`'

function signInRefusal(reason: BingSignInReason, cause: string, remediation: string): AppError {
  return validationError(`${cause} ${remediation}`, { reason, remediation })
}

/** What `error` says about a sign-in to Bing that cannot be used, or null when it says something else. */
export function bingSignInFailure(error: unknown): { reason: BingSignInReason; cause: string; remediation: string } | null {
  if (!(error instanceof AppError)) return null
  const reason = bingSignInReasonSchema.safeParse(error.details?.reason)
  const remediation = error.details?.remediation
  if (!reason.success || typeof remediation !== 'string') return null
  return { reason: reason.data, cause: error.message.slice(0, -remediation.length).trimEnd(), remediation }
}

const SIGN_IN_OUTCOMES: Record<BingSignInReason, OutcomeReasonCode> = {
  'bing-oauth-not-configured': OutcomeReasonCodes.INVALID_CREDENTIALS,
  'bing-sign-in-ended': OutcomeReasonCodes.INVALID_CREDENTIALS,
  'bing-oauth-client-refused': OutcomeReasonCodes.INVALID_CREDENTIALS,
  'bing-connection-changed': OutcomeReasonCodes.OPERATION_IN_PROGRESS,
  'bing-sign-in-not-saved': OutcomeReasonCodes.INTERNAL,
}

/** The outcome reason of a sign-in that cannot be used. Undefined for any other error, whose own class and status give the reason. */
export function bingSignInOutcome(error: unknown): OutcomeReasonCode | undefined {
  const failure = bingSignInFailure(error)
  return failure ? SIGN_IN_OUTCOMES[failure.reason] : undefined
}

/**
 * What to do when another project made the connection that the projects of a
 * domain share. The step comes first, because an alert shows one sentence. It
 * does not say which project that is: the reader may not be allowed to see it.
 */
export const BING_RECONNECT_ELSEWHERE = 'Reconnect Bing Webmaster Tools from the project that made the connection, which is another project with this domain.'

/** A sign-in started from a project that may not replace the connection. */
export function bingConnectionMadeElsewhere(): AppError {
  return validationError(BING_RECONNECT_ELSEWHERE, { reason: 'bing-connection-made-elsewhere', remediation: BING_RECONNECT_ELSEWHERE })
}

/** The instance has no Bing app, so nobody can sign in and no sign-in can be renewed. */
export function bingOAuthNotConfigured(): AppError {
  return signInRefusal(
    BingSignInReasons['bing-oauth-not-configured'],
    'Signing in to Bing is not set up on this instance.',
    `Register an OAuth client in Bing Webmaster Tools (Settings, API Access) with the Redirect URI that \`canonry settings\` shows, then run ${SAVE_BING_CLIENT_COMMAND}.`,
  )
}

/** The connection was made with Canonry's own Bing app, whose sign-in service is turned off here. */
export function builtInBingSignInOff(): AppError {
  return signInRefusal(
    BingSignInReasons['bing-oauth-not-configured'],
    'This connection uses the built-in Bing sign-in, which is turned off on this server.',
    "Remove CANONRY_GOOGLE_SIGN_IN_SERVICE=off from the server's environment, or connect with an API key.",
  )
}

/** Canonry's own Bing app can sign in, but the tokens would return over plain http to another computer. */
export function bingSignInNeedsSafeAddress(): AppError {
  return signInRefusal(
    BingSignInReasons['bing-oauth-not-configured'],
    'The built-in Bing sign-in needs a safe address to return to.',
    'Set `publicUrl` in config.yaml to an https address, open Canonry at http://localhost on the computer that runs it, or connect with an API key.',
  )
}

/** The built-in Bing sign-in only reads. `action` says what was refused. */
export function bingOwnAccessNeeded(action: string, projectName: string): AppError {
  const remediation = `Connect with an API key. From the CLI: \`canonry bing connect ${shellQuote(projectName)} --api-key <key>\`. Your own OAuth client works too.`
  return validationError(`The built-in Bing sign-in can only read, so it cannot ${action}. ${remediation}`, {
    reason: 'bing-own-access-needed', remediation,
  })
}

/** The instance does not know its own address, so Bing cannot send anybody back to it. */
export function bingOAuthAddressUnknown(): AppError {
  return signInRefusal(
    BingSignInReasons['bing-oauth-not-configured'],
    'Canonry does not know its own public address, so Bing cannot send people back to it after they sign in.',
    'Set `publicUrl` in config.yaml to the address that people open Canonry at, then restart Canonry.',
  )
}

/**
 * Bing no longer accepts the sign-in: the person revoked it, or the instance
 * changed its Bing app. `project` is the one to sign in from again, or null
 * when that is another project (`reconnectProject` in api-routes).
 */
export function bingSignInEnded(project: string | null): AppError {
  return signInRefusal(
    BingSignInReasons['bing-sign-in-ended'],
    'The Bing sign-in ended.',
    project === null
      ? BING_RECONNECT_ELSEWHERE
      : `Sign in again. From the CLI: \`canonry bing connect ${shellQuote(project)} --sign-in\`.`,
  )
}

/** The connection that a call or a run used is gone: it has an API key now, or none. */
export function bingConnectionChanged(): AppError {
  const remediation = 'Try again.'
  return operationInProgress(`The Bing connection changed while Canonry was using it. ${remediation}`, {
    reason: BingSignInReasons['bing-connection-changed'], remediation,
  })
}

/** Bing renewed the sign-in, but config.yaml could not be written. */
export function bingSignInNotSaved(): AppError {
  const remediation = 'Make sure that the server can write its config.yaml, then try again.'
  return internalError(`Canonry could not save the renewed Bing sign-in. ${remediation}`, {
    reason: BingSignInReasons['bing-sign-in-not-saved'], remediation,
  })
}

/** Bing does not accept the instance's own client ID and secret. The sign-in itself may be fine. */
export function bingOAuthClientRefused(): AppError {
  return signInRefusal(
    BingSignInReasons['bing-oauth-client-refused'],
    "Bing refused this instance's OAuth client.",
    `Check the client ID and secret in Bing Webmaster Tools (Settings, API Access), then save them again. From the CLI: ${SAVE_BING_CLIENT_COMMAND}.`,
  )
}
