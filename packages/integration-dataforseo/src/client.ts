import { z } from 'zod'
import { isRetryableHttpError, retryAfterDelayMs, withRetry } from '@canonry/canonry-contracts'

const taskSchema = z.object({
  id: z.string().nullish(), status_code: z.number().int(),
  cost: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 1_000_000).nullish(), result: z.array(z.unknown()).nullish(),
})
export const dataForSeoEnvelopeSchema = z.object({
  status_code: z.number().int(), cost: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER / 1_000_000).nullish(),
  tasks: z.array(taskSchema).nullish(),
})
export type DataForSeoEnvelope = z.infer<typeof dataForSeoEnvelopeSchema>
export interface DataForSeoCredentials { login: string; password: string }

/** Never includes upstream bodies, credentials, or provider billing explanations. */
export class DataForSeoTransportError extends Error {
  constructor(
    readonly status: number,
    readonly unaccepted: boolean,
    readonly throttle: boolean,
    readonly retryAfter: string | null = null,
  ) {
    super(throttle ? 'SEO provider rate limit exceeded.' : 'SEO provider request could not be completed.')
  }
}

function rejectedWithoutCharge(status: number, cost: number | null | undefined): boolean {
  return (status === 40202 || status === 40209) && cost === 0
}

/** `path` is the API path under `/v3/`, such as `dataforseo_labs/google/keyword_overview/live`. */
async function fetchOnce(
  credentials: DataForSeoCredentials, path: string, task: Record<string, unknown>, signal?: AbortSignal,
): Promise<DataForSeoEnvelope> {
  const response = await fetch(`https://api.dataforseo.com/v3/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${credentials.login}:${credentials.password}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify([task]),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
  })
  if (!response.ok) {
    // Explicit gateway rejection is safe to repeat; a 5xx or lost response is not.
    const throttle = response.status === 429
    const unaccepted = throttle || [400, 401, 402, 403, 404].includes(response.status)
    throw new DataForSeoTransportError(response.status, unaccepted, throttle, response.headers.get('Retry-After'))
  }
  const envelope = dataForSeoEnvelopeSchema.parse(await response.json())
  const tasks = envelope.tasks ?? []
  // A whole request rejected with explicit zero task charges can be retried.
  // Never retry the successful siblings of a partially accepted batch.
  const rejected = tasks.length > 0
    ? tasks.every(item => rejectedWithoutCharge(item.status_code, item.cost))
    : rejectedWithoutCharge(envelope.status_code, envelope.cost)
  if (rejected) {
    throw new DataForSeoTransportError(429, true, true, response.headers.get('Retry-After'))
  }
  return envelope
}

/** The only retry owner. Callers must persist ambiguity rather than retrying a paid submission. */
export async function dataForSeoFetch(
  credentials: DataForSeoCredentials, path: string, task: Record<string, unknown>, signal?: AbortSignal,
): Promise<DataForSeoEnvelope> {
  let refusal: DataForSeoTransportError | null = null
  return withRetry(() => {
    if (signal?.aborted) throw refusal ?? new Error('SEO request was cancelled.')
    return fetchOnce(credentials, path, task, signal)
  }, {
    maxRetries: 2, baseDelayMs: 2000, maxDelayMs: 30_000,
    isRetryable: error => !signal?.aborted && error instanceof DataForSeoTransportError
      && error.unaccepted && error.throttle && isRetryableHttpError(error),
    computeDelayMs: (_attempt, error, defaultMs) => retryAfterDelayMs(error) ?? defaultMs,
    onRetry: ({ err }) => { if (err instanceof DataForSeoTransportError) refusal = err },
    sleep: ms => new Promise<void>((resolve, reject) => {
      if (signal?.aborted) { reject(refusal ?? new Error('SEO request was cancelled.')); return }
      const cancelled = () => { clearTimeout(timer); reject(refusal ?? new Error('SEO request was cancelled.')) }
      const timer = setTimeout(() => { signal?.removeEventListener('abort', cancelled); resolve() }, ms)
      signal?.addEventListener('abort', cancelled, { once: true })
    }),
  })
}
