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
 * day rather than stopping for good, and `force` overrides it. A 401/403 that
 * refuses only the model is `MODEL_UNAVAILABLE`: the key still runs others.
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
  /invalid model (?:name|id|identifier)\b|invalid model ['"`\\]|unknown model\b/i,
]

/**
 * A 401/403 that refuses the model and not the key. OpenAI: "Project `p` does
 * not have access to model `x`", "Your organization must be verified to use the
 * model `x`". LiteLLM: "key not allowed to access model".
 */
const MODEL_REFUSED_WORDING = [/(?:\bdo(?:es)?(?: not|n't) have access to|\bmust be verified to use|\bnot allowed to access) (?:the |this )?model\b/i]

/**
 * Whether the provider's own words say the model is the problem. A status alone
 * never does: a wrong endpoint answers 404 as well, sometimes with a web page
 * that can say anything.
 */
function saysOfModel(message: string, wordings: readonly RegExp[]): boolean {
  return !/<(?:!doctype|html)\b/i.test(message) && wordings.some(wording => wording.test(message))
}

/** Canonry's own daily request limit for an engine: it refused the work before calling the provider. */
export function isCanonryDailyLimit(message: string): boolean {
  return /^Daily quota exceeded\b/.test(message)
}

export function classifyProviderErrorMessage(message: string): ProviderErrorCode {
  // A number counts as an HTTP status only where one is written (see
  // `extractProviderHttpStatus`), never anywhere in the text: canonry's own
  // messages carry counts ("401 queries used today") that are not statuses.
  const status = extractProviderHttpStatus(message)
  // Before the rejected-key rule: the refusal carries the same 401 or 403.
  if (saysOfModel(message, MODEL_REFUSED_WORDING)) {
    return 'MODEL_UNAVAILABLE'
  }
  // Gemini rejects a bad or expired key with a 400 INVALID_ARGUMENT, so only
  // its wording says auth: "API key not valid", "API_KEY_INVALID", "API key expired".
  if (
    status === 401
    || status === 403
    || /unauthorized|forbidden|invalid[_ -]?api[_ -]?key|missing[_ -]?api[_ -]?key|api[_ -]?key[_ -]?(?:is[_ -]?)?(?:not[_ -]?valid|invalid|expired)|authentication/i.test(message)
  ) {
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

/**
 * What an operator does about one engine's failed check, as one sentence that
 * names the engine (pass its display name). Null when the failure kind names
 * no step of its own: a parse error, an error stored before kinds were
 * recorded, or a kind only a newer server knows. Shared so the dashboard and
 * the CLI say the same.
 */
export function providerFailureRemedy(failure: { code?: ProviderErrorCode | null; message: string }, engine: string): string | null {
  const { code } = failure
  switch (code) {
    case ProviderErrorCodes.PROVIDER_BILLING:
      return `Your ${engine} account is out of credit. Add credit at ${engine}, then run the check again.`
    case ProviderErrorCodes.PROVIDER_AUTH:
      return `${engine} rejected its key or denied access. Save a working key for ${engine}, then run the check again.`
    case ProviderErrorCodes.MODEL_UNAVAILABLE:
      return `${engine} cannot run the chosen model. Choose another model, then run the check again.`
    case ProviderErrorCodes.RATE_LIMITED:
      return isCanonryDailyLimit(failure.message)
        ? `Canonry's daily limit for ${engine} is used up. Allow more requests per day in the engine's settings, or run the check again after midnight UTC.`
        : `${engine} limited the requests. Wait a few minutes, then run the check again.`
    case ProviderErrorCodes.PROVIDER_UNAVAILABLE:
      return `${engine} was unavailable. Run the check again later.`
    case ProviderErrorCodes.NETWORK:
    case ProviderErrorCodes.TIMEOUT:
      return `Canonry could not reach ${engine}. Check the network and the engine's endpoint, then run the check again.`
    case ProviderErrorCodes.UNKNOWN:
      return `The ${engine} check failed. Read the engine message for the cause, or try another engine.`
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
