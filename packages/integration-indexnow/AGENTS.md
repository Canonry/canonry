# integration-indexnow

## Purpose

IndexNow client. It sends a host's new and changed URLs to `api.indexnow.org`, which shares them with the search engines that use IndexNow (Bing among them; Google does not take part), and checks a site's key file the way IndexNow does. It is free and needs no account: the site proves ownership by serving its key in a text file.

## Key Files

| File | Role |
|------|------|
| `src/indexnow-client.ts` | `submitIndexNow` (one request, up to 10,000 URLs on one host) and `checkIndexNowKeyFile` (HTTP 200 with exactly the key). |
| `src/types.ts` | `IndexNowApiError` and the request, result and key file types. |
| `src/constants.ts` | Endpoint, timeouts, key file size cap, retry tuning. |
| `src/index.ts` | Re-exports the public API. |

Routes, key storage and the submission records live in `packages/api-routes/src/indexnow.ts`; the doctor check in `packages/api-routes/src/doctor/checks/indexnow.ts`.

## Patterns

- **Shapes come from captured responses.** `test/fixtures/*.json` are real answers from `api.indexnow.org` (2026-12-07), sent for example hosts with a throwaway key. Errors are `{"errorCode","message","details"}` JSON; 200 and 202 have empty bodies. No 200 or 403 has been captured: do not invent their bodies. Capture a new answer before relying on its shape, and never against a client's site.
- **What each status means.** 200 accepted; 202 received, key file not checked yet (normal for a new key); 400 bad request; 403 key file missing or wrong; 422 a URL is not on `host`, the key is malformed, or `keyLocation` is on another host; 429 too many requests, also IndexNow's answer for a host it treats as spam (`example.com` always gets it). `indexNowSubmissionOutcome` in contracts maps status to outcome.
- **The key never leaves unmasked.** The default key file URL contains the key, and so can a fetch error or IndexNow's message. Every message, log entry and error that could carry it goes through `redactIndexNowKey`. Logs carry the host and counts, never URLs.
- **Retry lives here.** `submitIndexNow` retries a 429, a 5xx and a lost answer twice, 5 to 30 seconds apart, `Retry-After` aware (IndexNow sent none when captured): telling the engines about a page twice is harmless, and a refused host is better left alone than hammered. A 400, 403 or 422 fails at once. The route supplies `canRetry` to revalidate after backoff. Preserve the last HTTP status when a body breaks or authorization changes. `checkIndexNowKeyFile` retries a 5xx and a lost answer; a 404 is an answer.
- **The key file fetch is the caller's.** `checkIndexNowKeyFile` requires `fetchImpl` because the URL is the operator's site: api-routes passes its SSRF-guarded fetch. The body read stops at `INDEXNOW_KEY_FILE_MAX_BYTES`.

## Common Mistakes

- **Sending URLs from several hosts in one request** — IndexNow answers 422; group by host first.
- **A `keyLocation` on another host** — IndexNow answers 422; the key file must be on the host it covers.
- **Logging the request body** — it carries the key.

## See Also

- `skills/canonry/references/indexing.md` — agent workflow for IndexNow submissions
- `packages/api-routes/src/indexnow.ts` — routes that use this client
