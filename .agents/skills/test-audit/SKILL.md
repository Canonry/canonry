---
name: test-audit
description: "Invoke whenever writing, changing, reviewing, running, or sweeping Canonry tests. Authoring gate for new tests plus audit workflow for low-value, implementation-coupled, or duplicative tests and the test-only production seams they demand."
---

# Test Audit

Repository development skill adapted from [OpenClaw](https://github.com/openclaw/openclaw/blob/main/.agents/skills/test-audit/SKILL.md).
Read [UPSTREAM.md](UPSTREAM.md) for provenance and the Canonry adaptations.

Three modes, one value bar. Authoring mode gates every new or changed test at
write time. Audit mode runs focused sweeps of tests that re-assert source,
duplicate stronger proof, couple behavior to implementation, or keep test-only
production seams alive. Continue broad audits as separate coherent follow-up
PRs; optimize for confidence, not deletion count. Campaign mode prunes one
whole subsystem's test surface (every test file a plugin or core area owns);
before starting one, read [CAMPAIGN.md](CAMPAIGN.md).

## Authoring gate

Canonry tests protect business logic, exact calculations, stored data, input
validation, permissions and observable product behavior. Name the wrong
result a test would catch. Find the existing owner and extend that scenario,
table or property first. A new `it` needs an input, state, permission or
transition the existing test cannot reach. A refactor can reuse adequate coverage.
Each expanded table row counts toward the [project budget](../../../docs/testing.md#test-budgets).
Review any increase with the distinct failure it catches.

Choose the cheapest check that can actually catch the failure.

- State the rule independently of the implementation. Check `pnpm proof:inventory`
  for an existing proof first. For any pure decision over whole numbers, strings
  or flags — including auth/scope gates, state-transition actions, cookie/origin
  policies, capacity caps, revocation guards, thresholds, and labels inside HTTP
  routes or stateful workflows — extract it as a top-level function and
  [add a proof](../../../docs/testing.md#formal-verification). Retire examples
  the proof covers. The runner rejects a registry contract that allows two
  answers, so it needs no separate fault run; a new or changed model does. Keep
  one caller-side runtime test covering wiring, `await` ordering, invalid
  values, and a negative control that fails if the call site drops or flips the
  guard.
  For histories, SQL and JSX, bind the proof to the actual loop, emitted
  query or rendered control: a copied function proves nothing about production.
- For a finite domain enumerate its meaningful states. For larger domains
  prefer a seeded `fast-check` property with a small budget, realistic
  inputs, and explicit regressions. A sample is not a proof.
- For SQL, transport or UI behavior, use a single stored history, request or
  render per scenario. Assert exact identities, totals and exclusions.
  Reset all state before reuse. A rollback leaves caches, timers, settings,
  other connections and background tasks untouched.
- Before retiring examples, identify the surviving assertion and a change
  to production logic that breaks it. Count expensive operations saved.
  Putting the same calls in a loop only changes the reported test count.
  See [invariants and proofs](../../../docs/testing.md#invariants-and-proofs).

Run each expensive operation once per distinct scenario. Share a seeded
database or server only when state can be reset between cases. Assert
related fields on the same response. Keep separate calls for a transition,
concurrency, or a materially different input. Avoid one test per constant,
fixture row, flag or layer when they all exercise the same behavior.

For a test diff, compare the number of database setups, server starts,
requests, renders and isolated workers before and after. Count from the
changed code and existing timing evidence. Do not start another full run
to gather counts. In the handoff identify the regression, the existing
test extended and why any extra work needs a separate scenario. Reject a
second fixture that only checks another field of the same result. For each
security, scope or guard refusal, pair the exact code and an allowed control
for the same input in one scenario. Follow transitions on one history.

Product tests must not start Git, npm, pnpm, builds or linters, mirror
workflows, or simulate infrastructure outages. Hooks and release jobs own
their checks. Existing root tooling checks are opt-in for work on the
tools themselves. Keep them out of product verification.

Before adding any test, answer five questions; a missing answer means do not
add it yet:

1. Does this change add or alter a pure decision (auth/scope guard,
   state-transition action, cookie/origin policy, cap, eligibility rule,
   threshold, or label — even inside an HTTP route or stateful class)? If yes,
   extract it as a top-level pure function, prove it in `scripts/proofs/`, and
   pair it with one caller-side negative-control test instead of enumerating
   cases in Vitest.
2. What observable behavior, invariant, or independent contract does it protect?
3. What credible regression makes it fail?
4. What input, state, permission or transition is missing from existing coverage?
   Keep each contract at its strongest boundary. Another layer needs a distinct
   risk, such as a transport or lifecycle failure the owner cannot reach.
   Consolidate repeated setup in the same change.
5. Does it need a production seam (export, flag, wrapper, injection hook) that no
   production caller needs? If yes, move the test to the real boundary instead.

Then check the test against every [junk pattern](#junk-patterns); a match fails
the gate unless the [retention bar](#retention-bar) names the contract it
independently guards. A test that would break under behavior-preserving
refactoring is asserting implementation, not behavior; rewrite it at the
owning boundary before landing it.

At final validation, run finalized bug regression tests against pre-fix and repaired code.
Require the intended failure on pre-fix code and a passing result after the owner-boundary repair.
A regression test that never demonstrably
failed proves the mock, not the fix. One regression at the owner boundary
covers the bug; do not replay the same scenario at every layer it crosses.

## Junk patterns

The shared checklist for both modes: the authoring gate rejects a new test that
matches one, and audits hunt for existing tests that do.

- assertion-free coverage probes;
- self-comparisons and identity copiers;
- copied fixtures, inventories, manifests, or export lists;
- exact source, import, or string greps;
- private predicate or call-shape tests duplicated at real boundaries;
- duplicate invocations of the same contract;
- provider-local replays of shared helpers;
- tests whose only purpose is preserving test-only exports, globals, or wrappers;
- dead production code whose only callers are tests;
- expected values produced by the helper or renderer under test;
- mocks that implement the asserted behavior, or one identical mock standing in
  for different APIs;
- fixtures that supply the receipt, admission, or callback ordering the owner
  should produce, or persistence asserted against a store the path never writes;
- capability tests that restate declared flags instead of exercising the
  delivery or acknowledgement the flag promises;
- negative controls that pass for an unrelated reason, such as a denial from a
  different guard or a rejection the production path never reaches;
- names or fixtures that promise more than the input exercises, such as a
  "retires the window" test asserting the window was not cleared.

## Value bar

Tests justify their maintenance cost by protecting behavior, a credible
regression, or an independently meaningful contract. In an audit, an existing
test that must change for behavior-preserving source reorganization is suspect,
not automatically deletable; the authoring gate still rejects new ones.

Before judging a candidate, read the complete test and production owner, its
entry point, callers, callees, sibling implementations, overlapping tests, CI
routing, and relevant history. Read root and scoped `AGENTS.md` files first.
When the test claims dependency-backed behavior, inspect the dependency source
or types directly.

## Discovery

Keep discovery read-only and report evidence before editing. For broad scope,
run parallel discovery lanes when available:

- core, API, contracts, and integrations (`packages/`);
- CLI, MCP, and plugin contracts (`packages/canonry/`, `plugins/`);
- UI, apps, scripts, and tooling (`apps/`, `scripts/`, `test/`);
- a cross-cutting pattern sweep.

Outside campaign mode, prefer a few high-confidence candidates over a large
speculative inventory. Hunt for the [junk patterns](#junk-patterns).

## Retention bar

Keep a product test when it independently enforces a public API, plugin SDK,
protocol, config, migration, storage, security, default, prompt-byte, or
cross-language data contract. Also keep:

- call ordering when order is observable behavior;
- regressions with a credible failure mode;
- source inspection when it is the cheapest independent guard: it fails when
  the contract changes (the user-facing key, byte, or path) and survives an
  identifier-only refactor;
- a retained test that fails on the baseline: treat it as a possible product
  bug, reproduce it, and repair the owner rather than deleting it.

Static or slow is not a deletion reason. A test that resembles implementation
may still be the independent contract; prove otherwise before removing it.

## Candidate evidence

Record every field below before editing. A missing field means the candidate is
not ready for deletion:

- exact test name and location;
- what failure it can actually detect;
- non-test callers of the covered production or support seam;
- stronger remaining owner-boundary proof, or why no proof is needed;
- relevant history and the reason the test or seam exists;
- production or test-support deletion unlocked;
- risk and the focused validation command.

## Edit shape

Choose one coherent owner-boundary batch. Delete obsolete test-only exports,
globals, wrappers, and dead production paths instead of preserving aliases.
Move retained regressions to their canonical owners. Consolidate repeated
package or dependency assertions into one generic contract.

Prefer net-negative production LOC. Do not add replacement tests that restate
the same implementation, and do not convert uncertain candidates into cleanup
to increase deletion counts.

## Validation

Never edit source or tests while Vitest is running in the checkout. Follow
the root and scoped `AGENTS.md` files and [Canonry's testing guide](../../../docs/testing.md).
During local iteration, defer all test execution, including baseline checks.
Run focused tests only on finished changes. Reserve `pnpm verify`, full suites,
workspace lint, workspace typechecks and full builds for the FINAL commit before
an upstream push. One agent coordinates validation and shares the results.

1. Before running tests, identify the observable contract, its primary owner,
   and the credible regression the selected tests should catch. For routine
   runs, scope this check to the affected tests; a full audit is not required.
2. Run the smallest owner and sibling tests from the repository root:
   `pnpm exec vitest run <test-path-or-filter>`. Use
   `pnpm exec vitest run --project <project>` for an affected package.
   Run the relevant package typecheck when types are part of the contract.
   Runtime `expectTypeOf` assertions alone are not compile-time proof; verify
   that a TypeScript or Vitest typechecking gate actually includes the test.
3. At final validation for regression repairs, run the finalized test against
   pre-fix code and the repaired code. Prove the intended failure and the passing repair.
   Keep audits read-only. Never run mutation testing locally. Reserve it for scheduled cloud CI.
   A green baseline alone does not demonstrate regression detection.
4. For removed source greps or plan assertions, run the executable script or
   dry-run that owns the real contract.
5. Run `pnpm check`, relevant package typechecks for code changes, and
   `git diff --check`. Run generation or drift checks only when their inputs
   change. Follow `CONTRIBUTING.md`: outside code contributions require full
   workspace results before opening a PR; owner changes use affected checks.
6. Inspect `git diff --numstat`; report production/tooling separately from
   tests and test support. Report local tests, pre-fix controls and CI separately.
7. After audit edits to tests or production, obtain an independent preservation
   review comparing removed coverage with the remaining owner-boundary proof.
   Do not land a cleanup that lost its only contract test.

## Landing and continuation

Commit, push, open a PR, or land only when authorized. Follow Canonry's root
`AGENTS.md` landing and versioning rules. Land one coherent PR at a time;
after landing, refresh from current `main` and rerun read-only discovery for
the next high-confidence batch.

## Handoff

Report:

- root cause and removed low-value categories;
- production owner simplifications;
- retained false positives and why they remain valuable;
- focused and full proof actually run;
- production versus test LOC;
- PR and merge state;
- named follow-ups.
