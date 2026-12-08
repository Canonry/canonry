import { isRetryableHttpError, retryAfterDelayMs, withRetry, youtubeOembedSchema } from '@canonry/canonry-contracts'

/** YouTube's public oEmbed endpoint: no key, one small JSON record per video. */
export const YOUTUBE_OEMBED_URL = 'https://www.youtube.com/oembed'
const YOUTUBE_OEMBED_TIMEOUT_MS = 10_000
const YOUTUBE_OEMBED_MAX_RETRIES = 2
/**
 * The longest `Retry-After` a lookup waits out. A limiter asking for longer
 * fails the lookup at once, so the caller's request is never held open for
 * minutes; the video has no record and is asked again on a later call.
 */
const YOUTUBE_OEMBED_MAX_RETRY_WAIT_MS = 5_000

/**
 * Statuses that mean YouTube has no public record for the video, which no
 * retry changes: 400 (not a video link), 401 and 403 (private, or embedding
 * turned off) and 404 (removed, or never existed).
 */
const NO_PUBLIC_RECORD_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404])

export class YoutubeOembedError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfter: string | null = null) {
    super(message)
    this.name = 'YoutubeOembedError'
  }
}

export type YoutubeVideoRecord =
  | { status: 'found'; title: string; channelName: string; channelUrl: string }
  | { status: 'unavailable'; httpStatus: number }

export interface YoutubeOembedOptions {
  fetchImpl?: typeof fetch
  /** Sleep between retries. Injected in tests. */
  sleep?: (ms: number) => Promise<void>
}

async function fetchVideoRecordOnce(videoUrl: string, fetchImpl: typeof fetch): Promise<YoutubeVideoRecord> {
  const endpoint = `${YOUTUBE_OEMBED_URL}?url=${encodeURIComponent(videoUrl)}&format=json`
  const response = await fetchImpl(endpoint, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(YOUTUBE_OEMBED_TIMEOUT_MS),
  })
  if (NO_PUBLIC_RECORD_STATUSES.has(response.status)) return { status: 'unavailable', httpStatus: response.status }
  if (!response.ok) {
    throw new YoutubeOembedError(`YouTube oEmbed answered ${response.status}`, response.status, response.headers.get('retry-after'))
  }
  const body = youtubeOembedSchema.safeParse(await response.json().catch(() => null))
  // A 200 that is not the oEmbed record is a server-side fault, so it is retried like one.
  if (!body.success) throw new YoutubeOembedError('YouTube oEmbed returned an unexpected body', 502)
  return { status: 'found', title: body.data.title, channelName: body.data.author_name, channelUrl: body.data.author_url }
}

/**
 * One video's public record: its title and channel, or `unavailable` when
 * YouTube has none. Backs off on rate limits and server errors and honors
 * `Retry-After` up to a few seconds; throws when the request still fails or
 * the limiter asks for a longer wait.
 */
export function fetchYoutubeVideoRecord(videoUrl: string, options: YoutubeOembedOptions = {}): Promise<YoutubeVideoRecord> {
  const fetchImpl = options.fetchImpl ?? fetch
  return withRetry(() => fetchVideoRecordOnce(videoUrl, fetchImpl), {
    maxRetries: YOUTUBE_OEMBED_MAX_RETRIES,
    isRetryable: (err) => isRetryableHttpError(err) && (retryAfterDelayMs(err) ?? 0) <= YOUTUBE_OEMBED_MAX_RETRY_WAIT_MS,
    computeDelayMs: (_attempt, err, defaultMs) => retryAfterDelayMs(err) ?? defaultMs,
    sleep: options.sleep,
  })
}
