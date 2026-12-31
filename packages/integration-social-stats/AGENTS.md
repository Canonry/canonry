# integration-social-stats

Reads an account's own social posts and their numbers. Facebook Pages first.
Reading only: nothing here publishes, edits or deletes, whatever the SDK offers.

- The transport is `@opencoredev/social-sdk`, pinned to an exact version. It adds
  the credentials, the app-secret proof, the deadline and the size cap. Import it
  only inside `src/providers/<platform>/`, so it can be replaced per platform.
  Before raising the version, read its changelog: minor versions break.
- `src/core/` is platform-neutral: the provider contract (`types.ts`), failures by
  what helps (`errors.ts`), and retries, paging and the account check (`read.ts`).
- A provider makes one request per call and returns `SocialPost` rows. It is one
  folder under `src/providers/` and one entry in `src/providers/index.ts`.
- `null` is a number the platform did not give. Zero is a measured zero. Meta drops
  zero kinds and an unshared post's `shares`, so those absences are zeros.
- Do not use the SDK's ready-made `analytics.getPostMetrics` for Facebook. It asks
  for the post's `reactions` and `comments` fields, which need
  `pages_read_user_content`; a Page token without it gets no numbers at all.
- Apart from Meta's code 190 the SDK reports only an HTTP status, and Meta answers
  400 for most refusals, so
  the Facebook provider reads Meta's error code itself (`failure.ts`, proved in
  `scripts/proofs/integrations.mjs`).
- Failure messages never quote a raw error and have no `cause`; the account check
  names the Page it found. The SDK and `fetch` can quote a
  header they refuse, and that header holds the token.
- Totals are lifetime totals at the time of the read. Meta keeps no history of
  them, so a day nobody synced cannot be recovered.
- This is not `social-monitoring` in contracts, which is about other people's posts.

Read root AGENTS.md and the test-audit skill before changing tests.
