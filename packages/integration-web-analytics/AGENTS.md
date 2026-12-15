# integration-web-analytics

One shared layer for web analytics providers: tools a site uses instead of
GA4 (Amplitude first). It brings in aggregate AI-referral counts by day, AI
source and landing page, plus each day's site total. Behavior, privacy rules
and the provider checklist: `docs/web-analytics.md`.

- `src/core/` is provider-neutral: the adapter contract (`types.ts`), the one
  HTTP entry point (`http.ts`: `getJson` with `withRetry` for throttles, 5xx and
  dropped connections, a deadline, a size cap, errors that never carry a URL or
  a secret, and `createJson` for a single setup POST during verification), the AI source fragments and classification (`ai-sources.ts`, built
  from `AI_REFERRAL_ENGINE_DEFINITIONS`), connect-input checks against the
  descriptor (`connection.ts`), report checks and classification
  (`report.ts`) and the verify/fetch wrappers and sync window (`adapter.ts`).
  Nothing in `core/` may name a provider or read a provider field.
- A provider is `src/providers/<id>/` (descriptor, pure request builders, pure
  parsers, the adapter), one entry in `src/providers/index.ts`, fixtures under
  `test/providers/<id>/`, a scenario in `test/conformance.ts` and its page in
  `docs/web-analytics/`. A provider never edits `core/`, contracts, db,
  api-routes, canonry or the docs and skill pages shared by every provider. If
  it seems to need one, the shared contract is missing a concept: change it for
  every provider.
- Mark one-time credential names in `setupCredentialKeys`. Never use them as source identity. Require explicit opt-in for creation, reconcile by read after ambiguous writes and never replay a POST. Sync receives only the read transport.
- Aggregate only. An adapter asks for counts, never raw events, user or device
  ids, or user properties. Secrets go in request headers, never in URLs.
- An adapter reports a page as a full URL when the provider has one; the
  shared layer splits it into host and path, so one path on two sites stays
  two pages. Connections and Properties are the routes' concern, never an
  adapter's.
- An adapter never classifies engines: it returns the reported source value and
  the shared layer runs `aiEngineForReferralSource`. It may use
  `context.aiSourceFragments` for a provider-side "contains" pre-filter and
  `context.isAiSource` to decide which values get a page breakdown.
- Definition members are function-typed properties, never methods: the shared
  layer passes them on detached.
- `countUnit` is fixed per provider id. A provider that counts something else
  is a different provider.
- Fixtures follow the documented responses exactly, including fields the parser
  ignores, and say which page they come from and that they are
  documentation-derived, not captured. `test/conformance.test.ts` runs every
  registered provider through the same matrix; a provider adds a scenario, not
  test logic.
- `test/fake-provider.ts` (exported as `./testing`) is a test-only provider for
  other packages' tests. It is not a vendor and must never be registered.

Read root AGENTS.md and the test-audit skill before changing tests.
