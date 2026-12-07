/**
 * The shared IndexNow endpoint. It passes every submission on to the search
 * engines that take part (Bing, Yandex, Naver, Seznam, Yep), so one request
 * reaches them all.
 */
export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow'

/** One request to IndexNow. */
export const INDEXNOW_REQUEST_TIMEOUT_MS = 30_000

/** One fetch of a key file, the page the site serves to prove it owns the key. */
export const INDEXNOW_KEY_FILE_TIMEOUT_MS = 15_000

/**
 * A key file holds one key of at most 128 characters. The check reads no
 * further than this, so a page served in its place cannot fill memory.
 */
export const INDEXNOW_KEY_FILE_MAX_BYTES = 4_096

// Retry policy. A submission only tells the engines a page changed, and
// sending the same URLs twice spends no quota, so a 5xx or a lost answer is
// safe to repeat. IndexNow answers 429 both for a burst and for a host it
// treats as spam (example.com always gets it), and sends no Retry-After, so
// the retries are few and spaced: two, at 5 s then 10 s.
export const INDEXNOW_MAX_RETRIES = 2
export const INDEXNOW_RETRY_BASE_DELAY_MS = 5_000
export const INDEXNOW_RETRY_MAX_DELAY_MS = 30_000
