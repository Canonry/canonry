# integration-social-stats

Reads an account's own social posts and their numbers. Facebook Pages first.
Reading only: nothing here publishes, edits or deletes, whatever the SDK offers.

Three layers, each knowing only the ones above it:

- `src/core/` knows no platform and no SDK: the provider contract (`types.ts`),
  failures by what helps (`errors.ts`), and retries, paging, the start date and the
  account check (`read.ts`).
- `src/sdk/` is every platform's way through `@opencoredev/social-sdk`: `read.ts`
  runs a raw request or a typed SDK read with the deadline, credential checks and
  error mapping;
  `status.ts` explains an HTTP status; `meta.ts` explains Meta's error codes, which
  Facebook and Instagram share.
- `src/providers/<platform>/` holds only what is that platform's own: its SDK
  adapter, the fields it asks for and how they become `SocialPost` rows. It is one
  folder and one entry in `src/providers/index.ts`. If a provider needs something
  another could use, it belongs in `src/sdk/` or `src/core/`.

Rules:

- The SDK is pinned to an exact version. Import it only in `src/sdk/` and
  `src/providers/`. Before raising the version, read its changelog: minor versions
  break.
- `null` is a number the platform did not give. Zero is a measured zero. Meta drops
  zero kinds and an unshared post's `shares`, so those absences are zeros.
- Do not use the SDK's ready-made `analytics.getPostMetrics` for Facebook. It asks
  for the post's `reactions` and `comments` fields, which need
  `pages_read_user_content`; a Page token without it gets no numbers at all.
- The SDK keeps little of a refusal, and Meta answers 400 for most of them, so
  `src/sdk/read.ts` reads the error body on its way through. The two failure
  decisions are proved in `scripts/proofs/integrations.mjs`.
- List posts by publish date. Paging stops at the first page that holds only posts
  older than the start date, so another order would lose posts.
- Failure messages never quote a raw error and have no `cause`; the account check
  names the account it found. The SDK and `fetch` can quote a header they refuse,
  and that header holds the token.
- Totals are lifetime totals at the time of the read. Meta keeps no history of
  them, so a day nobody synced cannot be recovered.
- This is not `social-monitoring` in contracts, which is about other people's posts.
- `test/core.test.ts` runs the shared layers through another platform's SDK adapter,
  so nothing shared can come to depend on Facebook.

Read root AGENTS.md and the test-audit skill before changing tests.
