import { randomUUID } from 'node:crypto'
import type { SocialPlatform } from '@canonry/canonry-contracts'
import { connectedAccountRef, SocialError, type AdapterOperationContext, type ConnectedAccountRef } from '@opencoredev/social-sdk'
import { SocialStatsError, type SocialStatsFailureKind } from '../core/errors.js'
import type { SocialStatsConnection, SocialStatsRequestContext } from '../core/types.js'
import { httpFailureKind } from './status.js'

const REQUEST_TIMEOUT_MS = 60_000
/** The largest answer the SDK will read, for a raw request's `maxResponseBytes`. */
export const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
/** Error answers are far smaller; anything longer is not one. */
const MAX_ERROR_BYTES = 16 * 1024
const BACKEND = 'canonry'

/** What a platform's error body says. `detail` reaches the error message, so it must be fixed text or a code. */
export interface RefusalReason {
  /** Null leaves the decision to the HTTP status. */
  kind: SocialStatsFailureKind | null
  detail: string
}

/** One platform's way into the SDK. */
export interface SdkTarget<Native> {
  platform: SocialPlatform
  /** The account id the adapter is configured with. */
  accountId: string
  /** Builds the platform's direct adapter on the given `fetch`. */
  adapter: (fetchImpl: typeof fetch) => { native?: Native }
  /** Reads the platform's own reason from a refusal's JSON body. */
  refusal?: (body: unknown) => RefusalReason | null
}

/** A refusal's JSON body, or null when it is not JSON or too long to be an error. */
async function errorBody(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_ERROR_BYTES) {
        // The SDK holds the other copy of this body, so do not wait for it here.
        void reader.cancel().catch(() => undefined)
        return null
      }
      text += decoder.decode(value, { stream: true })
    }
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

async function refusalError(target: Pick<SdkTarget<unknown>, 'platform' | 'refusal'>, response: Response): Promise<SocialStatsError> {
  const reason = target.refusal?.(await errorBody(response)) ?? null
  const retryAfter = response.headers.get('retry-after')
  return new SocialStatsError(
    `${target.platform} refused the read (HTTP ${response.status}${reason ? `, ${reason.detail}` : ''}).`,
    reason?.kind ?? httpFailureKind(response.status),
    { status: response.status, ...(retryAfter === null ? {} : { retryAfter }) },
  )
}

/** Every message here is fixed text: a raw error can quote the credentials. */
function unreadError(platform: SocialPlatform, error: unknown): SocialStatsError {
  if (!(error instanceof SocialError)) return new SocialStatsError(`${platform} read failed before it was sent.`, 'rejected')
  if (error.code === 'invalid_config') return new SocialStatsError(`The ${platform} connection settings are not valid.`, 'reconnect')
  if (error.code === 'timeout') return new SocialStatsError(`${platform} did not answer in time.`, 'unavailable')
  if (error.code === 'upstream_failure' && error.upstreamStatus === undefined) {
    return new SocialStatsError(`${platform} could not be reached.`, 'unavailable')
  }
  return new SocialStatsError(`${platform} gave an answer that cannot be read (${error.code}).`, 'rejected')
}

/** A credential as one unbroken word, which is all a request header can carry. Undefined when it is not set. */
export function credential(platform: SocialPlatform, connection: SocialStatsConnection, key: string): string | undefined {
  const value = connection.credentials[key]?.trim()
  if (value && !/^[\x21-\x7E]+$/.test(value)) {
    throw new SocialStatsError(`The ${platform} ${key} has a space, a line break or another character it cannot have.`, 'reconnect')
  }
  return value || undefined
}

export function requiredCredential(platform: SocialPlatform, connection: SocialStatsConnection, key: string): string {
  const value = credential(platform, connection, key)
  if (value === undefined) throw new SocialStatsError(`${platform} needs ${key}.`, 'reconnect')
  return value
}

/**
 * Runs one read through a platform's direct SDK adapter: `call` is a raw
 * request or one of the SDK's typed reads. Every failure is a
 * `SocialStatsError`, except a cancelled read, which ends the way the caller
 * cancelled it. The SDK keeps little of a refusal, so the body is read on its
 * way through.
 */
export async function sdkRead<Native, Result>(
  target: SdkTarget<Native>,
  call: (native: Native, account: ConnectedAccountRef, context: AdapterOperationContext) => Promise<Result>,
  context: SocialStatsRequestContext,
): Promise<Result> {
  if (!target.accountId.trim()) throw new SocialStatsError(`${target.platform} needs an account id.`, 'reconnect')
  let refused: SocialStatsError | undefined
  try {
    const { native } = target.adapter(async (input, init) => {
      const response = await context.fetchImpl(input, init)
      if (!response.ok) refused = await refusalError(target, response.clone())
      return response
    })
    if (!native) throw new Error('no direct access')
    return await call(native, connectedAccountRef({ backend: BACKEND, platform: target.platform, accountId: target.accountId }), {
      backendInstance: BACKEND,
      correlationId: randomUUID(),
      retryBudget: { maxAttempts: 1, maxElapsedMs: REQUEST_TIMEOUT_MS },
      ...(context.signal ? { signal: context.signal } : {}),
    })
  } catch (error) {
    context.signal?.throwIfAborted()
    throw refused ?? unreadError(target.platform, error)
  }
}
