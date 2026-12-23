/**
 * Classification of raw provider failure text into a stable bucket.
 *
 * Provider adapters throw plain `Error`s carrying whatever the upstream API
 * said, so the only signal available is the message. Best-effort regex match.
 *
 * Lives here because every caller needs the same answer and must not drift: the
 * job runner, which stamps `errorCode` on `run.completed` and a per-provider
 * `code` on the stored run error, and the query generation route, which has to
 * preserve the provider's failure kind instead of flattening it to
 * `INTERNAL_ERROR` on the way to the dashboard.
 *
 * One decision rests on it: run admission refuses new runs after a streak of
 * runs in which every provider failed on its account (`isProviderAccountFailure`).
 * `PROVIDER_AUTH` is a written 401/403 status or auth wording, which covers a rejected key
 * and also access the account lacks (a region, a disabled API, a blocking
 * proxy). Both are standing failures that a retry cannot fix until someone
 * changes something, which is what the rule needs. It backs off to one run a
 * day rather than stopping for good, and `force` overrides it. A 401/403 whose
 * words are about the model is `MODEL_UNAVAILABLE`: the key still runs others.
 */
import { z } from 'zod'

export const providerErrorCodeSchema = z.enum([
  'PROVIDER_AUTH',
  'PROVIDER_BILLING',
  'MODEL_UNAVAILABLE',
  'RATE_LIMITED',
  'PROVIDER_UNAVAILABLE',
  'NETWORK',
  'TIMEOUT',
  'PARSE_ERROR',
  'UNKNOWN',
])
export type ProviderErrorCode = z.infer<typeof providerErrorCodeSchema>
export const ProviderErrorCodes = providerErrorCodeSchema.enum

/**
 * A failure only the operator can fix, in the provider's console: a rejected
 * key or an account out of credit. Retrying cannot help until they act.
 */
export function isProviderAccountFailure(code: ProviderErrorCode | null | undefined): boolean {
  return code === ProviderErrorCodes.PROVIDER_AUTH || code === ProviderErrorCodes.PROVIDER_BILLING
}

/**
 * A provider failure in a few plain words, shared by the dashboard's hold
 * notice and the `providers.account-failures` doctor check so the two always
 * name a failure the same way. Codes other than the account failures are
 * named as the API names them.
 */
export function providerFailureLabel(code: ProviderErrorCode): string {
  switch (code) {
    case ProviderErrorCodes.PROVIDER_BILLING:
      return 'out of credit'
    case ProviderErrorCodes.PROVIDER_AUTH:
      return 'key rejected or access denied'
    case ProviderErrorCodes.MODEL_UNAVAILABLE:
    case ProviderErrorCodes.RATE_LIMITED:
    case ProviderErrorCodes.PROVIDER_UNAVAILABLE:
    case ProviderErrorCodes.NETWORK:
    case ProviderErrorCodes.TIMEOUT:
    case ProviderErrorCodes.PARSE_ERROR:
    case ProviderErrorCodes.UNKNOWN:
      return code
  }
}

/**
 * Priority when several providers fail differently in one run: report the one
 * an operator can act on first. Auth and billing are standing account
 * problems that stop every model, a missing model fails until another is
 * chosen, a rate limit is a retry, and `UNKNOWN` is what is left when nothing
 * matched.
 */
const PROVIDER_ERROR_PRIORITY: readonly ProviderErrorCode[] = [
  'PROVIDER_AUTH',
  'PROVIDER_BILLING',
  'MODEL_UNAVAILABLE',
  'RATE_LIMITED',
  'PROVIDER_UNAVAILABLE',
  'TIMEOUT',
  'NETWORK',
  'PARSE_ERROR',
  'UNKNOWN',
]

/**
 * What providers write when they cannot run the model a request names: it was
 * retired or never existed, nothing that hosts it can do what the request
 * needs, or the account's settings rule it out. Another model fixes each one.
 */
const MODEL_UNAVAILABLE_WORDING: readonly RegExp[] = [
  // OpenRouter keeps rewording these ("x is no longer available on OpenRouter",
  // "No endpoints found that support tool use", "Grok 4 is deprecated"), so its
  // 404 counts when the reason is about a model or who serves it. A wrong path
  // answers "Not Found", or lists the addresses that do exist ("/v1/models").
  /OpenRouter request failed \(HTTP 404\): .*(?<![/\w])(?:models?|endpoints (?:found|available|out of)|providers?|deprecated)\b/i,
  // Its 400 for a model missing from the catalog, and the same service behind Aero or a gateway.
  /is not a valid model id|no endpoints found|no provider serves this model/i,
  // "The model `x` does not exist", "models/x is not found", "model not
  // supported". Anything between has to read as a model's name (quoted, or
  // holding a digit, hyphen or slash), and a model inside a URL's path does not
  // count: "the model endpoint was not found" is about the address.
  /(?<![/\w])models?(?:[ :/]+(?:[`'"\\]+[^`'"\\]{1,200}[`'"\\]+|[\w.@:/-]{0,100}[-\d/][\w.@:/-]{0,100}))?\s+(?:(?:does )?not exist|(?:(?:is|was) )?not (?:found|available|supported)|is no longer available|has been (?:deprecated|decommissioned))/i,
  // Claude's error type, then the name alone: `"type":"not_found_error","message":"model: x"`.
  /not_found_error"?[:,]\s*(?:"message"\s*:\s*")?model: /i,
  /invalid model (?:name|id|identifier)\b|invalid model(?: ['"`\\]|:)|unknown model\b/i,
]

/**
 * Refusals of the model and not the key. OpenAI: "Project `p` does not have
 * access to model `x`", "Your organization must be verified to use the model
 * `x`", "You are not allowed to sample from this model". LiteLLM: "key not
 * allowed to access model".
 */
const MODEL_REFUSED_WORDING = [/(?:\bdo(?:es)?(?: not|n['’]t) have access to|\bmust be verified to use|\bnot allowed to (?:access|sample from|use)) (?:the |this )?(?:requested )?model\b/i]

/** Words about the key, whatever else the message names. */
const KEY_REJECTED_WORDING = /(?:invalid|incorrect|missing)[_ -]?api[_ -]?key|api[_ -]?key[_ -]?(?:is[_ -]?)?(?:not[_ -]?valid|invalid|expired)|invalid authentication credential/i

/**
 * How a refusal reads when every later request will be refused too: "Your API
 * key was reported as leaked", "Key limit exceeded (total limit)", "Consumer
 * 'api_key:x' has been suspended", "This organization has been disabled".
 */
const ACCESS_ENDED_WORDING = /\bkey (?:was reported as leaked|limit exceeded)\b|\b(?:key|account|consumer|organization)\b[^.]{1,80}\bhas been (?:suspended|disabled|deactivated|revoked)\b/i

/**
 * Words about the address: a route, a URL, a request nothing answers, or a web
 * page, which can say anything. "No route found … This gateway serves models at
 * /v1/models" names models too, so these rule a missing model out.
 */
const WRONG_ADDRESS_WORDING = /<(?:!doctype|html)\b|(?<![/\w-])(?:route|ur[il])(?![-\w"])|\bcannot (?:get|post) \/|\bmodel endpoint\b/i

/**
 * Whether the provider's own words say the model is the problem. A status alone
 * never does: a wrong endpoint answers 404 as well.
 */
function saysOfModel(message: string, wordings: readonly RegExp[]): boolean {
  return !WRONG_ADDRESS_WORDING.test(message) && wordings.some(wording => wording.test(message))
}

/**
 * Canonry's own daily request limit for an engine: it refused the work before
 * calling the provider, so no engine message explains it and this one names the
 * next step. Waiting is one only when a whole day's limit could hold the work.
 */
export function dailyLimitMessage({ engine, used, limit, needed, work }: {
  engine: string
  used: number
  limit: number
  needed: number
  work: 'run' | 'fill' | 'batch'
}): string {
  const wait = needed > limit ? '' : `, or ${work === 'fill' ? 'fill' : 'run'} again after midnight UTC`
  return `Daily quota exceeded for ${engine}: ${used} queries used today, limit is ${limit}. This ${work} needs ${needed} more. `
    + `Allow more requests per day in the engine's settings${wait}.`
}

/** Whether a stored reason is `dailyLimitMessage`'s, or the shorter one earlier versions stored, alone or beside another run's (` • `). */
export function isCanonryDailyLimit(reason: string): boolean {
  return reason.split(' • ').some(part => /^Daily quota exceeded for .+: \d+ queries used today, limit is \d/.test(part))
}

export function classifyProviderErrorMessage(message: string): ProviderErrorCode {
  // A number counts as an HTTP status only where one is written (see
  // `extractProviderHttpStatus`), never anywhere in the text: canonry's own
  // messages carry counts ("401 queries used today") that are not statuses.
  const status = extractProviderHttpStatus(message)
  const refused = status === 401 || status === 403
  // No credit, too many requests and an outage are what they are, whatever the text says of the model.
  const anotherCause = status === 402 || status === 429 || (status !== undefined && status >= 500)
  // Before the rejected-key rule: a refusal of the model alone carries the same
  // 401 or 403, in its own words or in those of a missing model.
  if (
    !anotherCause
    && !KEY_REJECTED_WORDING.test(message)
    && (saysOfModel(message, MODEL_REFUSED_WORDING) || (refused && saysOfModel(message, MODEL_UNAVAILABLE_WORDING)))
  ) {
    return 'MODEL_UNAVAILABLE'
  }
  // Gemini rejects a bad or expired key with a 400 INVALID_ARGUMENT, so only
  // its wording says auth: "API key not valid", "API_KEY_INVALID", "API key expired".
  if (refused || KEY_REJECTED_WORDING.test(message) || /unauthorized|forbidden|authentication/i.test(message)) {
    return 'PROVIDER_AUTH'
  }
  // An account out of credit fails every run until someone pays, so it must
  // not read as a retryable rate limit. Checked before the 429 rule because
  // OpenAI reports an exhausted balance as a 429. Gemini words its
  // per-minute and per-day limits the same way ("You exceeded your current
  // quota") but always tags them `RESOURCE_EXHAUSTED`, so those stay
  // `RATE_LIMITED`.
  if (
    status === 402
    || /payment required|credit balance|insufficient[_ -]?(?:quota|credits?|balance|funds)/i.test(message)
    || (/exceeded your current quota/i.test(message) && !/RESOURCE_EXHAUSTED/.test(message))
  ) {
    return 'PROVIDER_BILLING'
  }
  if (status === 429 || /rate[_ -]?limit|too many requests|quota[_ -]?exceeded/i.test(message)) {
    return 'RATE_LIMITED'
  }
  // A provider-side outage (5xx, Anthropic's 529 "overloaded") is not ours to
  // fix and not the operator's either. Checked before timeout/network so a
  // "503 Service Unavailable" is never counted as a local connectivity issue.
  if ((status !== undefined && status >= 500) || /overloaded|service unavailable|bad gateway|internal server error/i.test(message)) {
    return 'PROVIDER_UNAVAILABLE'
  }
  // After the rules a written status decides, before the ones that look for a
  // single word: a model's name can hold any of those ("vendor/parse-1").
  if (saysOfModel(message, MODEL_UNAVAILABLE_WORDING)) {
    return 'MODEL_UNAVAILABLE'
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) {
    return 'TIMEOUT'
  }
  // The OpenAI and Anthropic SDKs report an unreachable endpoint as
  // `APIConnectionError` with the bare message "Connection error.": the
  // ECONNREFUSED or ENOTFOUND behind it is only on the error's `cause`.
  if (/ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|network|fetch failed|socket hang up|connection error|APIConnectionError/i.test(message)) {
    return 'NETWORK'
  }
  if (/parse|unexpected token|invalid json|malformed|JSON\.parse/i.test(message)) {
    return 'PARSE_ERROR'
  }
  return 'UNKNOWN'
}

/** One engine's failure in a run or check. `answers` counts what it answered in the same one, omitted when unknown. */
export interface EngineFailure {
  code?: ProviderErrorCode | null
  message: string
  /** The run did not call it, because it kept failing on its account. */
  skipped?: boolean
  answers?: number
  /** Until when checks leave it out for that reason, null when the next one asks it, omitted when unknown. */
  heldUntil?: string | null
}

/**
 * Whether an engine that failed some queries answered others, so its key and
 * connection work. False when something must still change first: no credit, no
 * such model, a key that stopped working, Canonry's own daily limit, or a run
 * that skipped it.
 */
export function engineStillAnswers(failure: EngineFailure): boolean {
  const { code = null, message } = failure
  // A key's limit per minute ("429 API key limit exceeded") passes by itself.
  const keyRejected = extractProviderHttpStatus(message) === 401 || KEY_REJECTED_WORDING.test(message)
    || (code !== ProviderErrorCodes.RATE_LIMITED && ACCESS_ENDED_WORDING.test(message))
  return answersAgain(code, failure.skipped === true, failure.answers ?? 0, keyRejected || isCanonryDailyLimit(message))
}

/** `engineStillAnswers` on what a failure says. `stopped`: its words end every request, whatever its code. */
export function answersAgain(code: ProviderErrorCode | null, skipped: boolean, answers: number, stopped: boolean): boolean {
  if (skipped || stopped || answers === 0) return false
  return code !== ProviderErrorCodes.PROVIDER_BILLING && code !== ProviderErrorCodes.MODEL_UNAVAILABLE
}

/**
 * How the missing answers are collected: with a new check, by adding them to
 * the partial one, or left unsaid ('none') where the reader cannot do it or it
 * is not known which applies.
 */
export type MissingAnswersRetry = 'check' | 'fill' | 'none'

/**
 * What an operator does about one engine's failure, naming the engine (pass its
 * display name). A run lists an engine after its first failed query, so the
 * words must hold for one answer missing and for all. Null when the message
 * says it (a skipped engine, Canonry's own daily limit) or the kind names no
 * step of its own: a parse error, an error stored before kinds were recorded,
 * or a kind only a newer server knows. Shared so the dashboard and the CLI say
 * the same.
 */
export function providerFailureRemedy(failure: EngineFailure, engine: string, retry: MissingAnswersRetry = 'check'): string | null {
  if (failure.skipped || isCanonryDailyLimit(failure.message)) return null
  // A new check leaves out an engine on hold, where a fill asks it all the same.
  const again = { check: failure.heldUntil ? '' : 'run the check again', fill: 'fill in the missing answers', none: '' }[retry]
  const then = again && `, then ${again}`
  const { code } = failure
  switch (code) {
    case ProviderErrorCodes.PROVIDER_BILLING:
      return `Your ${engine} account is out of credit. Add credit at ${engine}${then}.`
    case ProviderErrorCodes.PROVIDER_AUTH:
      return engineStillAnswers(failure)
        ? `${engine} refused some requests but answered others. Read the engine message for the cause.`
        : `${engine} rejected its key or denied access. Save a working key for ${engine}${then}.`
    case ProviderErrorCodes.MODEL_UNAVAILABLE:
      // A fill asks the model the run froze, so another one needs a new check.
      return `${engine} cannot run the chosen model. Choose another model${again && ', then run the check again'}.`
    case ProviderErrorCodes.RATE_LIMITED:
      return `${engine} limited the requests. Wait a few minutes${then}.`
    case ProviderErrorCodes.PROVIDER_UNAVAILABLE:
      return `${engine} was unavailable.${again && ` ${sentenceStart(again)} later.`}`
    case ProviderErrorCodes.NETWORK:
      return `Canonry could not reach ${engine}, or lost the connection. Check the network and the engine's endpoint${then}.`
    case ProviderErrorCodes.TIMEOUT:
      return `${engine} did not answer in time.${again && ` ${sentenceStart(again)}.`} If it keeps failing, check the engine's endpoint.`
    case ProviderErrorCodes.UNKNOWN:
      return `Answers from ${engine} are missing. Read the engine message for the cause, or try another engine.`
    case ProviderErrorCodes.PARSE_ERROR:
    case null:
    case undefined:
      return null
    default:
      // Only a newer server sends another kind, so there is no advice for it here.
      code satisfies never
      return null
  }
}

/**
 * Until when checks leave out an engine that keeps failing on its account,
 * with the time as the reader's surface writes it (`when`). Only a change to the
 * engine's own settings ends that sooner, not another model in the project or
 * plan. Null when checks do not leave it out, when its own message gives that
 * time (an engine the check skipped), and when its answers can be filled in,
 * since a fill asks it all the same.
 */
export function engineHoldNote(failure: EngineFailure, retry: MissingAnswersRetry, when = (iso: string): string => iso): string | null {
  const { heldUntil, message } = failure
  if (!heldUntil || message.includes(heldUntil) || retry === 'fill') return null
  return `Checks leave it out until ${when(heldUntil)}, or until a new key, model or endpoint is saved in its settings.`
}

function sentenceStart(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Collapse a set of per-provider failure messages to one reportable code. */
export function classifyProviderErrorMessages(
  messages: Iterable<string>,
): ProviderErrorCode {
  return mostActionableProviderErrorCode([...messages].map(classifyProviderErrorMessage))
}

/** The code an operator can act on first among several (see `PROVIDER_ERROR_PRIORITY`); `UNKNOWN` for none. */
export function mostActionableProviderErrorCode(codes: Iterable<ProviderErrorCode>): ProviderErrorCode {
  const present = new Set(codes)
  return PROVIDER_ERROR_PRIORITY.find(code => present.has(code)) ?? 'UNKNOWN'
}

/**
 * The HTTP status a provider failure carried, read back out of its message.
 *
 * Provider adapters rethrow SDK errors as plain `Error`s, and batch runs persist
 * only the message, so the text is the one place the status survives on every
 * path. The OpenAI and Anthropic SDKs lead the message with it (`429 Rate limit
 * reached…`), Gemini embeds it in its JSON body (`"code":429`) or as `got status:
 * 429`. Telemetry only: an unparseable message yields `undefined`, never a guess.
 */
export function extractProviderHttpStatus(message: string): number | undefined {
  const text = message.replace(/^(?:\[[^\]]+\]\s*)+/, '')
  const match = /^([1-5]\d\d)\b/.exec(text)
    ?? /\b(?:status(?: code)?|http)[:=]?\s*([1-5]\d\d)\b/i.exec(text)
    ?? /"(?:code|status)"\s*:\s*([1-5]\d\d)\b/.exec(text)
  return match ? Number(match[1]) : undefined
}
