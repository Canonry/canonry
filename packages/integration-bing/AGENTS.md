# integration-bing

## Purpose

Bing Webmaster Tools integration. It is the API client for every Bing Webmaster read: URL info, daily traffic, weekly query and page stats, query and page drill-downs, crawl stats and issues, sitemaps, submission quotas, site settings (blocks, parameters, geo-targeting, crawl settings), Fetch as Bingbot, inbound links, and keyword research. It also covers URL submission and signing in to Bing (OAuth).

## Key Files

| File | Role |
|------|------|
| `src/bing-client.ts` | Bing Webmaster API client: every read method, URL submission, WCF date parsing (`parseBingDate`, `bingDateToDay`) and the keyword market helper (`bingKeywordMarket`). |
| `src/oauth.ts` | The OAuth protocol: the authorize address, the code exchange and one renewal request, with `BingAuthError` |
| `src/sign-in.ts` | `BingCredential` (an API key or a `BingSignIn`), and `bingSignIn`, which hands out a working access token and saves renewed ones in the store it is given |
| `src/log.ts` | The package's JSON log line |
| `src/types.ts` | Type definitions and `BingApiError` custom error class |
| `src/constants.ts` | API URLs, timeouts |
| `src/index.ts` | Re-exports public API |

## Patterns

- **Credentials**: every method takes a `BingCredential`: a person's Bing Webmaster API key (a string, sent as `apikey`) or a `BingSignIn` (its access token, sent as `Authorization: Bearer`). Both are stored in `~/.canonry/config.yaml`. This package never reads or writes that file: the caller passes a `BingGrantStore`.
- **Renewing a sign-in**: `bingSignIn` renews 60 seconds before a token ends, and once more when Bing answers 401 or `ErrorCode 18 InvalidToken`. A second refusal, or a renewal that Bing refuses for good, means that the person has to sign in again. The answer is `ended()`, which the caller makes for its own project, because projects that share a connection cannot all sign in again. A renewal whose connection has a key now, or is gone, is `bingConnectionChanged`. `tokenRefusal` in `oauth.ts` separates that from a busy Bing (repeat it) and from a refused OAuth client. A 403 renews nothing: the account lacks the right. Calls made at the same time share one renewal, and its tokens are saved only while the connection still has the sign-in (`grantId`) they belong to. A renewal never replaces the refresh token. Bing can send one with a renewal, but developers report that it then answers `invalid_grant` to it, while the first one keeps working until the person revokes it. The service of `{ signInService }` (Canonry's own read-only app) takes the same requests without an ID and secret.
- **One account, one key**: `bingAccountKey` names the Bing account behind a credential, for the cooldown here and for the queue and rate gate in `packages/canonry`. For a sign-in it is a digest of the `AuthenticationCode` that Bing lists with an account's sites, so several sign-ins with one account share it. An account without a site lists none, so each sign-in with it counts as an account of its own.
- **Shapes come from captured responses.** `test/fixtures/*.json` are live Bing responses, anonymised (hosts, queries and pages replaced) but otherwise byte-for-byte, `__type` included. Add a new method by capturing its real response first. Microsoft's .NET docs list property names but not always the JSON shape (the `Verified` / `IsVerified` bug came from trusting a type over a response).
- **Bing quirks the types document:** `QueryStats.Query` holds the PAGE URL for `GetPageStats` / `GetQueryPageStats`; query and page stats are WEEKLY buckets; `AvgClickPosition` is `-1` for "no value" even on rows with clicks; dates are WCF `/Date(ms)/` strings (use `parseBingDate` / `bingDateToDay`); `GetChildrenUrlInfo` is a read that only accepts POST (sent with `idempotent: true` so it retries like a GET); `GetConnectedPages` / `GetSiteRoles` return `ErrorCode 14 NotAuthorized` for a key that is not the site owner's; `GetUrlSubmissionQuota` reports what is LEFT, not the allowance.
- **Not in the API:** Bing's AI Performance report (Copilot citations, grounding queries, Topics Portfolio). Probing showed none of 68 plausible method names exist (an unknown method returns 404, a real one 400 `InvalidApiKey` without a key).
- **Error handling**: Uses `BingApiError` for API-specific errors. Bing answers most failures with HTTP 400 and puts its own `ErrorCode` in the body; `BingErrorCodes` (`src/types.ts`) is Microsoft's published `ApiErrorCode` enum, so compare against a name, never a number. `isThrottle` is a 429 or `ThrottleUser` / `ThrottleHost`; `isServerFault` is a 5xx or `InternalError` / `UnknownError`. Both mean a later attempt may succeed, and callers code them `PROVIDER_ERROR`. `isServerFault` does not make the client retry.
- **Retry lives here, and only here.** `bingFetch` wraps `bingFetchOnce` in `withRetry` (`BING_MAX_RETRIES`, `Retry-After` aware, throttle-aware via `BingApiError.isThrottle`). A refused `GetUrlInfo` waits for the next clock minute instead of backing off, counted from when the check itself went out and not from a renewal before it: Bing answers `BING_PAGE_CHECKS_PER_MINUTE` (10) per clock minute for one account and for one site, measured and undocumented. Other methods keep the backoff: their refusals are not known to clear by the minute, and people wait on them. A renewal that Bing could not answer is repeated there too, on any method, because the call that needed it was not sent. The code exchange is never repeated: a code works once. Callers must NOT add a second retry layer — layers multiply: a driver retrying 4 times around this client's 5 attempts issued 20 HTTP requests for one throttled URL.
- **Throttle cooldown.** A call that exhausts its retry budget and is STILL throttled opens a `BING_THROTTLE_COOLDOWN_MS` window for that account, during which `bingFetch` fails fast without touching the network. Bing's throttle is on the **account** (`ErrorCode 4 ThrottleUser`) as well as the host (`ErrorCode 5 ThrottleHost`), and measurement showed it outlasting the run by over an hour — a site untouched for six days was still refused with nothing in flight. Continued requests are what hold it open, so backing off entirely is the only thing that helps. Keyed by a digest, never the raw key. `bingThrottleCooldownRemainingMs(credential)` reads what is left of it, so `packages/canonry/src/bing-job-lane.ts` can wait it out before starting a job. `__resetBingThrottleCooldownForTest(now?)` clears it and pins the clock; because the state is module-level (deliberately — the limit is per account, not per call site), any suite touching this client should reset it in `beforeEach`.
- Final `BingApiError` values carry the HTTP client's actual `retryCount`; a local cooldown refusal has zero retries and the remaining wait in `Retry-After`. Recovered retries log their count and wait locally. Callers may report these through the shared outcome diagnostics helper, never by parsing messages or transmitting endpoints.

## Common Mistakes

- **Storing API keys or tokens in the database** — credentials belong in `~/.canonry/config.yaml`.
- **Adding retry at the call site** — it is already here, and stacking multiplies load against an API that is refusing you.
- **Treating a throttle as per-site** — one key or account serves several projects on the instance, so one project's burst throttles all of them.

## See Also

- `docs/bing-webmaster-setup.md` — user-facing setup guide
- `packages/api-routes/src/bing.ts` — API routes that use this client
- `packages/api-routes/src/bing-sign-in.ts` — the start and the callback of a sign-in
