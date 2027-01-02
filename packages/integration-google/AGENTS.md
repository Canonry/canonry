# integration-google

## Purpose

Shared Google OAuth 2.0 helpers and a Google Search Console (GSC) client. The client handles search analytics, URL inspection, sitemaps, and Indexing API notifications.

## Key Files

| File | Role |
|------|------|
| `src/gsc-client.ts` | Search analytics, URL inspection, sitemaps, and Indexing API notifications |
| `src/oauth.ts` | Google OAuth 2.0 flow — authorization URL generation, token exchange, refresh |
| `src/failures.ts` | Failures a person can repair: a refused refresh (`googleRefreshFailure` sorts it, `googleRefreshRepair` gives the repair), an API that is off (`disabledSearchConsoleApi`), and the text to store or list (`describeGoogleFailure`) |
| `src/types.ts` | Type definitions, `GoogleApiError`, and `GoogleAuthError` (`refreshError` holds Google's error code for a refused refresh) |
| `src/constants.ts` | API URLs, OAuth scopes, timeouts |
| `src/index.ts` | Re-exports public API |

## Patterns

- **OAuth flow**: The `oauth.ts` module handles the full OAuth 2.0 authorization code flow. Credentials (client ID/secret, access/refresh tokens) are stored in `~/.canonry/config.yaml`, not the database. Every sign-in uses PKCE.
- **Two Google apps**: `own` (saved in Settings) and `canonry` (Canonry's, whose secret only the sign-in service has). `GoogleClient` in `oauth.ts` is one or the other: with `signInService`, a token request goes there without an ID or secret. `googleAppForSignIn` in contracts picks one: the saved app always wins, and Canonry's serves only `CANONRY_GOOGLE_APP_SOURCES` (and the preview sources a test build turns on), read-only, at an https or loopback address. A connection records its app as `googleApp`. Refresh its token with that app's client only (`googleClientOfConnection`, or `requireGoogleClient` in the Google routes): Google refuses any other.
- **Error handling**: Uses `GoogleApiError` for API-specific errors. Callers in `packages/api-routes` catch and wrap these as `AppError`.
- **Token refresh.** API routes and sync jobs call `refreshAccessToken` with the stored refresh token. GSC client methods take an access token from their caller.

## Common Mistakes

- **Committing Canonry's Google client ID or secret**: Google forbids it in a public repository. Both live only in the sign-in service's environment (`apps/connect`).
- **Storing OAuth tokens in the database** — credentials belong in `~/.canonry/config.yaml`.
- **Not handling token expiry** — always use the refresh flow for long-lived integrations.

## See Also

- `docs/google-search-console-setup.md` — user-facing setup guide
- `packages/api-routes/src/google.ts` — API routes that use this client

## Test ownership

- `test/gsc-client.test.ts` owns native HTTP URLs, authentication, methods, complete request/response payloads, and ordered pagination. API route tests own project admission and persistence.
- Capture the real client's requests. Keep protocol expectations independent from production endpoint constants; do not expose unused client methods for tests.
