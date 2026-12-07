# integration-webflow

This package is the internal client for Webflow Data API v2. See the [Webflow API reference](https://developers.webflow.com/data/reference).

- Supply `createGuardedFetch({ honorErrorRedirect: true })` as `fetchImpl` from API routes. Store the token in `~/.canonry/config.yaml`. Keep the transport in memory.
- The client retries throttled GET requests up to twice when Webflow specifies a delay of at most five seconds. For longer or unknown delays, return the throttle to the caller. If a write returns `unknown_outcome`, read the resource before you try the operation again.
- The client publishes one CMS item per request. Verify the result with a separate read. Keep signed upload fields inside the asset uploader.
- The list methods use pages of up to 100 rows. Each call stops after 100 pages or 10,000 rows. The collections endpoint returns all collections in one request.
- `getPageContent` reads the static page DOM. Treat its HTML as untrusted content. A multi-window read requires the same page, branch, revision and total in each response.
- Use `listLiveItems` for published CMS content. Use `listItems` for staged CMS content.

- Use `createDraftItem` and `updateDraftItem` for staged writes. They force `isDraft: true`; verify fields through a separate staged read. The provider has no documented atomic revision precondition.

## Record fixtures

1. Use a disposable Webflow site. For reads, use a token with only the read scopes in use.
2. Turn off shell tracing. Read the token into an unexported shell variable.
3. Pass the authorization header to `curl --config -` through stdin. Save the response in a temporary file with mode `0600`.
4. Replace identifiers and domains consistently. Replace site content that identifies the test site. Preserve field presence, types, nulls and array order.
5. Remove tokens, authorization headers and signed upload credentials. Copy only the sanitized response body into the test fixture.
6. Record the endpoint, status and capture date with the fixture. Delete the temporary file.

## Component reads

Use `readPageComponents` for optional component expansion. It caches definition reads within one page and locale. Distinguish instance overrides from defaults. Preserve coverage when a cycle, limit or missing permission prevents expansion.

## Page metadata writes

Use the site-scoped page inventory to confirm page membership before updating
settings. Omit `localeId` for primary settings. Send it only for the selected
secondary locale. Keep SEO and Open Graph values and copy flags separate.
Verify with the independent page metadata read. The PUT never publishes.
Pass one CMS locale to `publishItem` for a translation. The default request targets the primary locale. Use `deleteLiveItem` to withdraw a live item and preserve its staged version.

Use the API route’s guarded transfer for asset files. The official Webflow client reserves the upload and reads or updates asset metadata, but never sends its bearer to storage or CDN hosts.
