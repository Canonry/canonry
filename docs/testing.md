# Testing Guide

## Test Audit Skill

Before writing, changing, reviewing, running, or auditing tests, read
[the repository test-audit skill](../.agents/skills/test-audit/SKILL.md).
It applies to every package and app through the root `AGENTS.md`.
The development skill stays in `.agents/skills/`; it is separate from the
operator skills bundled in the published Canonry plugin.

For a routine run at final validation, identify the affected tests' observable
contract, primary owner, and credible regression. Then run the focused commands below.
A routine run does not require a full audit. Before adding or changing a test, apply the
skill's authoring gate: name the behavior and failure, explain the distinct risk
not already covered, and avoid production hooks used only by tests.

For audits, keep discovery read-only and record the skill's candidate evidence
before editing. Keep independent API, permission, storage and migration checks. A source grep or slow test is not automatically low value.
At final validation, run finalized regression tests against pre-fix and repaired code.
Require the intended failure on pre-fix code and a passing result on repaired code.
Reserve mutation testing for scheduled cloud CI. Never run it locally.
A green baseline alone does not prove a test catches the claimed regression. Verify
type assertions run through a compiler gate that includes their test files.

Never edit source or tests while Vitest is running in the checkout. After
coverage cleanup, request an independent preservation review of the remaining
owner-boundary tests. Report baseline results, pre-fix controls and CI separately.
Read [the campaign guide](../.agents/skills/test-audit/CAMPAIGN.md) only for a
whole-subsystem pruning campaign. Upstream attribution and local adaptations
are recorded in [UPSTREAM.md](../.agents/skills/test-audit/UPSTREAM.md).

## Product test scope

Name the wrong result, input validation bug, permission error or broken
transition the check catches. Extend the existing scenario, table or property
first. A new `it` needs an input, state, permission or transition the current
test cannot reach. Reuse expensive setup when its state can be reset.

`pnpm test`, `pnpm verify` and CI shards run the app and package suites.
Keep Git, package managers, linters, builds and CI failure simulations out
of product tests. The push hooks and release workflows run their own checks.
`pnpm test:tooling` is an optional command for work on the repository tools
in `test/`. To check one tool, pass its test path to that command.

### Preventing repeated work

Before adding a case, find the closest test of the production operation.
If the input, state and permission are unchanged, add the assertion to that
result. For example, seed overlapping and duplicate rows together and check
a report's totals, per-event labels and exclusions on one response. For a
permission check, pair the exact refusal code with a successful read of the
same report under the allowed credential. Keep both requests in that scenario.
For retries, follow the same operation through replay and verify idempotence.

`pnpm check`, staged lint and workspace lint flag duplicate sibling test
callbacks, repeated literal table inputs, direct launches of developer tools
and fresh migration imports. [Lint guards](GUARDS.md) describes their scope.
Static checks cannot infer that two different helpers reach the same route.
In review name the failure, the existing check you extended, and why each
extra expensive operation is necessary. Use existing timings or the planned
final run. Never repeat verification just to collect timing data.

### Test budgets

`pnpm verify` checks the completed run against [test-setup/test-budget.json](../test-setup/test-budget.json).
CI combines all six shards for each Node version before checking it. A single
shard never enforces the budget. Missing or duplicate shards fail the aggregate.

Each Vitest project has limits on files, collected cases (including expanded
table rows) and isolated files (isolated forks and all `vmForks` contexts).
Note that `vitest list` does not expand `it.each` tables, so check local budget
deltas from the exact collected cases added or removed in the edited files
rather than raw `vitest list` line counts.
New projects start at zero. Exceeding a count fails with `TEST_BUDGET_EXCEEDED`.
Lower limits when the check reports savings. If new coverage needs more work,
edit the JSON and explain the old limit, new limit and risk in the PR.

CPU seconds only warn. The reporter sums worker CPU from file setup through
teardown, excluding the parent process. The initial limits use the first
instrumented run, rounded up to hundredths of a second per project.

File time includes setup and collection. A new file over 2 seconds or a
listed file growing by more than 50% triggers a warning. Only a file over
30 seconds fails with `TEST_FILE_TOO_SLOW`. The slowest
file on GitHub's Node 22 runner takes 27 seconds
(`packages/canonry/test/session-setup-authority.test.ts`). Split a file that
reaches the limit, as `portfolio-route` was, before raising it.

## Invariants and proofs

For a small decision table, enumerate the input states once and compare the
results with independent business rules. For stored data, batch histories in
one fixture and check exact totals through the route. Include distinct
inputs or transitions for ordering, identity, validation and isolation risks.
Bounded checks cover only the inputs they enumerate.

For larger input spaces, use `fast-check` in the owning package with a fixed
seed and a small run budget. Build expectations independently, for example
from distinct queries before expanding their answers into rows. Include fixed
examples for known regressions. Use the reported seed and path to replay a
shrunk failure. Keep generators away from database setup and network calls.

For example, `measurement-portfolio-reads.test.ts` checks that a larger
cohort can gain mentions in raw counts while losing ground on the rate.
The oracle replicates the smaller population and counts votes. The
production implementation uses rate differences. Fixed examples cover
the two-answer noise boundary, opposite signals and changing denominators.

For a single-connection route suite, seed a real server and database in
`beforeAll` and use `useSharedRouteFixture` for per-test rollback and cleanup.
Keep fresh identities for cached versions and stateful hosts. Exercise real
upgrades from `createSchemaFixture(version)`, and keep file databases for
commit visibility, multiple connections and restart. Use a shuffled run of
the affected cases when validating a new shared fixture.

### Formal verification

A proof checks a business rule for every input, not a few examples.
`pnpm prove` runs them all in about 35 seconds: the rule registry, the models
below and the Z3 equivalences. `pnpm proof:inventory` lists what is proved.

**When to use one.** Use a proof for any pure decision you can express as one
small top-level function — including auth/scope gates, state-transition actions,
cookie/origin binding policies, admission/capacity caps, revocation guards,
thresholds, labels, statuses, eligibility rules and null cases — even when the
caller is an HTTP route or stateful workflow. Extract the decision, prove it
here, and use a test or a `fast-check` property for lists, loops, dates, SQL,
HTTP transport, `await` ordering, side effects and rendering.

**Add a proof**

1. Write down what the business rule says. Do not copy conditions from the
   function, because a copy repeats its mistakes.
2. Add an entry to [the proof registry](../scripts/proofs/rules.mjs), or the
   module it imports for that area (`dashboard.mjs`, `http.mjs`, ...): the file,
   the function with its parameters in order, and the postconditions. In these,
   use the parameter names, and `outcome` for the return value. Write cutoffs
   and labels as literals. Cover null inputs and ties.
3. Raise `proofs.rules` in [test-budget.json](../test-setup/test-budget.json).
4. Run `pnpm prove`.
5. Keep one caller-side test covering wiring, side-effect/`await` ordering and
   a negative control that fails if the call site drops, mispasses or flips the
   proved guard. Remove test cases that only repeat the rule, and keep cases
   that also check something else.

```js
// `intelligence` is a path prefix from the top of the registry.
rule(intelligence + 'movement-summary.ts', 'movementTone(gained, lost)', [
  '(outcome === "positive") === (gained > lost)',
  '(outcome === "negative") === (lost > gained)',
  '(outcome === "neutral") === (gained === lost)',
]),
```

The postconditions must leave one possible answer for every input. With only
the first line above, a function that swaps "negative" and "neutral" would
pass, so the runner rejects it.

The runner reads constants from the production file, its relative imports and
`@canonry/canonry-contracts`. A contract may name another proved function, such
as `isRefreshKind(kind)`, because that function is pinned to its own contract.
Contracts that name each other in a circle, and comparators, are refused. A
quantifier binds its own variable: `exists(s: string, s in scopes && !(s in held))`.
Some functions need an option in a last argument:

| Option | Use it for | Example |
|---|---|---|
| `strings` | Named parameter types that are unions of strings | `{ strings: ['QueryWorkspace'] }` |
| `output` | A return type that can be null or is an alias for a number | `{ output: 'string \| null' }` |
| `defaults` | Parameter defaults, as written in the code | `{ defaults: { max: 'MAX_STARS' } }` |
| `id` | A unique name when two proved functions share one | `{ id: 'pageScoreTone' }` |
| `unique` | Sort comparators only, where any number with the right sign is correct | `{ unique: 'sign' }` |

**Limits**

- Dafny treats numbers as whole. The [JavaScript checker](#numbers) rechecks
  numeric decisions over every finite double, so `score > 69` fails where
  `score >= 70` is the rule, unless the function is listed as integral there.
  `NaN`, infinity and overflow need the numeric registry or a test.
- The function must be a top-level `function` with a return type, no generics
  and no destructured parameters.
- The body can use `const`, `if`, `switch`, conditional expressions,
  comparisons and calls to other proved functions. Loops, `%`, `throw`,
  `Number.isFinite`, reassigned variables and casts that could hide `null`
  (anything but `as const` or a cast of a non-null value) are not supported.
  Neither is `in`: JavaScript reads `x in list` as a property-key test, which
  the prover would read as membership. Use `.includes()` or `.has()`.
- A proof covers the function, not its callers or the stored data.

If a function does not fit, keep ordinary tests. Change it only when the result
is also clearer production code.

**When it fails**

| Message | What to do |
|---|---|
| `the code breaks this contract` | Compare both with the business rule. Fix the code, or update the contract if the rule changed and say so in the PR. |
| `the contract allows two different answers` | Add postconditions. |
| `could not decide` | The solver gave no clear answer. The reason is in parentheses. This is not a proof, and does not show that the code is wrong. At the resource limit, simplify the claim, or raise `WORK_LIMIT` in [smt.mjs](../scripts/proofs/smt.mjs) and say so in the PR. If a lemma runs out only now and then, its search depends on chance. Spell out its steps, each in its own `assert ... by`, as in `ExactReduction`. |
| `Z3 would misread` | Z3 reads the claim's text differently from JavaScript, so a false claim could pass. Build that side as one term in printable ASCII, with a space between two values. Write any other character by its code, for example `(str.from_code 183)`. |
| `mixes types` | One side is, for example, a boolean and the other a number, as in `flag === 1`. If the production code compares them like that, fix it. If only the claim does, convert the value there: `(ite flag 1 0)` for a boolean, `(to_real n)` for a whole number beside a fraction. |
| `would rest on an assumption` | The proof text has the named word, and Dafny would take something for granted there. Prove it instead. `requires` usually comes from `%` in the production code. |
| `Dafny warns about` | Dafny's own warning follows, for example about a lemma without a body. It does not show that the code is wrong, but it fails the run. Change that lemma or contract. The runner refuses `{:axiom}`, even if the warning suggests it. |
| `Dafny stopped at` | Its solver has probably died, for example because memory ran out. The proofs from there on have no result. Run `pnpm prove` again. |
| `The parameters are now` | Check the argument order at every caller, then update the entry. |
| `PROOF_COUNT_CHANGED` | Restore the proof, or change `proofs` and explain why in the PR. |
| `cannot be modelled`, `not supported` | Check the limits above. |
| `the proof model X in <file> does not verify` | A [model](#models-beyond-the-registry) no longer holds for the code it binds. Read `X` in that file, then the production code its extractor names. |
| `<file>:<line> no longer matches the production code it reads` | A model's extractor no longer recognises the code. Read that line, then update the code or the model together. The other proofs still run. |

Never loosen a contract or delete a proof to get a passing run.

**When it runs.** `pnpm check` runs the proofs if an uncommitted change touches
any `src/` folder under `packages/` or `apps/`, `plugins/`, the proof code or the
budget, because models read routes, CLI commands and SQL across the codebase.
`pnpm verify` and contributor CI always run them. The pre-commit hook does not,
so run `pnpm prove` at final validation. To see whether a function is proved,
run `pnpm proof:inventory` or search for its name under `scripts/proofs`.

Z3 runs beside LemmaScript and Dafny on hosts with four or more CPUs; smaller
hosts run them in sequence. Dafny runs twice side by side, once for the rules and
once for the models, because it needs longer for each proof when it has more text
loaded. Each run has two workers, or one on hosts with fewer than eight CPUs. Each
Z3 claim has its own process, and the processes use a third of the cores.

Each proof has a limit on solver work, not on time, so a busy machine makes the
proofs slower and does not change the result. The 10-minute limit for each proof
is only for a solver that hangs. Dafny can wait for ever if its solver dies, so
the run also ends after 11 minutes without a line from it. The longest silence
seen in a healthy run is 12 seconds.

`pnpm install` pins LemmaScript 0.6.23, which translates the production code.
That translation is trusted. The first run downloads Dafny 4.11.0 with its
solver, checks its SHA-256 and unpacks it into `~/.cache/canonry` in your
account's home folder, one copy for all your worktrees (`$XDG_CACHE_HOME/canonry`
if set, `%LOCALAPPDATA%\canonry` on Windows). If that folder cannot take it, as in
a container whose user has no account, the checkout keeps its own copy in
`node_modules/.cache`. For containers you throw away, set `XDG_CACHE_HOME` to a
folder you keep. This works on macOS arm64/x64, Linux x64 and Windows x64.
Elsewhere or offline, set `DAFNY_PATH` to an installed Dafny 4.11.0 executable,
and `Z3_PATH` to Z3 4.14.1 if its `z3/bin` folder lacks the bundled solver.

#### Numbers

Dafny checks mathematical integers, strings, booleans, records, collections and
optional values. The same extracted bodies with numeric scalar or flat record
inputs also pass through the [JavaScript checker](../scripts/proofs/ecmascript.mjs).
It rechecks postconditions over all finite binary64 inputs by default, including
fractions and both zeros. For explicitly listed integral decisions, inputs are
integers of magnitude at most 2^49.
It proves each reached arithmetic intermediate fits the JS safe-integer range.
These limits are assumptions on callers. The checker distinguishes omitted
values from null, respects short-circuit control flow and rejects an unguarded
numeric operation on a missing value. An integer decision needs an integral
business domain. Never use that setting to bypass a fractional counterexample.

The [numeric registry](../scripts/proofs/numbers.mjs) checks
selected production decisions separately with Z3 over every binary64 input,
including infinities, signed zero and NaN. Division, `Math.round`, conversion
through `toFixed(6)` and the call to percent-unit wire rounding are arbitrary
fixed functions of their operands. This checks the guards, operands, scale
and order of operations. It assumes the same primitive on both sides.
The wire rounding implementation has its own scale and operation-order check.
Translation is trusted. Keep executable checks for JS arithmetic outside
that model, coercion, unsupported types, callers and persisted or transported
data. Replace equivalent examples once the invariant covers them.

#### Models beyond the registry

A model is a hand-written Dafny lemma or Z3 claim that an extractor binds to
the production loop, query or call chain. The one-answer check does not apply
to it. When you add or change a model or its extractor, break the production
code it binds once on purpose and check that `pnpm prove` fails. The number of
inductive lemmas is budgeted as `proofs.lemmas` in
[test-budget.json](../test-setup/test-budget.json).

For GA acquisition the [grouping proof](../scripts/proofs/ga-grouping.dfy)
checks dimension selection, deduplication, projection, and conservation of
sessions over every finite filtered input, before paging. It binds the
selected columns, sum, grouping and tie-breaks to the production query.
The SQL check keeps repeated keys, fallback paths, filters and pagination.
It binds the project scope and each query filter to its own column as written.
The proof assumes SQLite groups equal keys together and sums exactly.

The [alias proofs](../scripts/proofs/alias-conflict.dfy) cover adjacent
word matching, stored claims, collision handling, first spelling, blocked
names and curated precedence. [Automatic detection](../scripts/proofs/auto-alias.mjs)
checks evidence counts, unrounded admission and retention, business and
place predicates and selection order. Text segmentation, domain extraction,
affinity, case folding, message formatting and output caps remain runtime
inputs. [Social attribution](../scripts/proofs/social-identity.dfy) checks
platform and path selection, account comparisons and precedence of the
longest matching source. URL parsing, regex matches and the reserved name
lists are trusted inputs.

The [spot-check proof](../scripts/proofs/plan-identity.dfy) derives v1
target and query slices from frozen indexes, including shared targets,
overlapping groups, unknown keys and empty selections. It trusts query
normalization and the parsed scope. The [competitor landscape proof](../scripts/proofs/landscape.dfy)
checks evidence counts by snapshot, pinned and observed domains, inherited
zero rows, withheld shares and percentage operands. Matching, source
normalization, unique domain inputs and final rounding remain assumptions.

For [traffic rollups](../scripts/proofs/traffic-rollup.mjs) the solver
checks merge precedence, paid attribution and hourly counter updates for
each session. Classification, session identity, time windows and database
writes need runtime checks.

The [input language check](../scripts/proofs/language.mjs) compares minimal
automata for whole-string validators and their specified formats. For
example, it enumerates legal clock fields and calendar months independently
of the production patterns. A mismatch reports a string accepted by only one
side. It checks the regex and declared string length bounds on the named
Zod fields. Optionality, preprocessing, cross-field rules and the engines
that execute the regexes remain runtime assumptions.

For [numeric CLI inputs](../scripts/proofs/cli-numbers.mjs) the language
check covers signed integers, unsigned paging flags and decimal discovery
thresholds. Z3 checks the resulting limit, offset, positive integer and
threshold decisions, including out-of-range binary64 values. It takes the
option reader, whitespace trimming, numeric conversion, safe integer
predicate and Zod execution as given. The [integer parameter model](../scripts/proofs/integer-params.mjs)
checks the actual preprocessing step, defaults and numeric bounds of shared
paging, reporting and revision fields. Keep dispatch and I/O checks.

The [cron grammar](../scripts/proofs/cron.mjs) checks each field's legal
values, ranges, steps and modifiers. Scheduler feasibility and state
changes need runtime checks. Calendar proofs cover inclusive counts on day
indices and shifted dates bounded by years 0000 and 9999. The
[Amplitude partition](../scripts/proofs/amplitude.dfy) covers every
requested day exactly once. Date parsing, UTC conversion and label
formatting are runtime assumptions.

The [CLI resolver](../scripts/proofs/cli-match.dfy) selects the longest
registered prefix, taking the first entry on a tie. The [registration
check](../packages/canonry/test/helpers/cli-registration.ts) resolves each
shipped command, checks literal option reads on its input against the
parser's scalar, array and boolean types, and compares recognized
unconditional refusals with every usage form. The latter follows four
calls and cannot infer schema checks or arbitrary dynamic flag names.
The [Unicode model](../scripts/proofs/alias-unicode.dfy) checks character
subsequences and the abbreviation fallback after earlier affinity rules.

The [route check](../scripts/proofs/route-params.mjs) binds documented
operations to server path-parameter reads. It checks the names read when
a handler runs. HTTP registration, reachability and subsequent use remain
runtime boundaries, so a check that a row read by id belongs to the project
needs a route test with the exact refusal code and a control. The [web cache checks](../scripts/proofs/web-keys.mjs)
compare the dashboard predicates with the GET catalog over project and
profile scope cases. They also check that project detail keys name the
project id second, and request closures. Refetch timing and mounted subscriptions still need UI checks.

The [ownership proofs](../scripts/proofs/url-ownership.dfy) check raw
domain and page comparisons in reports, measurement, attribution and
integrations. A subdomain must end on a dot boundary and a descendant
path must start on a slash boundary. The numeric sitemap comparison
requires two resolved hosts. The proofs start after URL parsing, host
normalization and operand selection and cover the named comparisons only.

The [landing repair proof](../scripts/proofs/landing-repair.dfy) checks
table and project scope, page progress within an ordered snapshot, guarded
writes, accounting, conflict handling and version ordering across restarts.
It assumes deterministic normalization, exact counters and SQLite query,
transaction and persistence semantics. Concurrent ordinary writes and
older binaries unaware of repair versions fall outside that protocol.

The [query projection](../scripts/proofs/url-query.dfy) proves that both URL
policies preserve the count and relative order of retained pairs for each
key. Landing queries also sort by raw key. A second projection is a no-op.
The extractor checks the actual tracking vocabulary, flags, slicing and
encoding against these rules. URL parsing, percent decoding, case folding,
slug cleanup and the stable sort primitive rely on the runtime. Stored-path
version vectors and database repair checks cover those boundaries.

The [history lemmas](../scripts/proofs/aggregation.dfy) use induction over
arbitrary sequences of normalized answers and runs, including empty sequences,
duplicates, missing measurements and unrelated queries. They connect production
loops to citation rollups, coverage, competitor-only gaps and consecutive
misses. For a positive integer gap threshold the published streak matches
the trailing measured misses for each nonempty query, including when
other queries fill an otherwise missing run. The citation fold distinguishes an empty input from an unmeasured
one and proves that any hit wins, followed by a measured miss, for every
finite ordering. The lemmas assume typed observations, standard maps, correct grouping and
one visit per row. The reductions check distinct key counts, empty and
unmeasured states, and the operands supplied to percentage and display
functions. Rounding, formatting, source unions and ordering before grouping
remain outside this proof.

For visibility scores and gaps the same model verifies provider counts,
partial-coverage warnings, tone and delta selection. Keep the wire-format
and singular/plural text checks at the publication boundary.

The [transition proofs](../scripts/proofs/transitions.dfy) fold every prior
answer at both query and provider granularity. They check each current row's
gain, loss, first citation, pickup, last URL and deduplication update. Location
must match at both run and snapshot level. A citation moving between
applied locations in one run stays present. Project insights report each change
once per query and provider. These keys do not identify plan market memberships.
Keys assume standard JSON tuple encoding. The regression fixture exercises real strings containing colons.

The [competitor proofs](../scripts/proofs/rivals.dfy) require a tracked rival,
an observed query at the same location on both sides, and source evidence
on only one side. A prior rival citation at any applied location vetoes a gain.
Each query and rival appear once across all matching locations within a run, in either
direction. JS insertion order stays a runtime check.

The [movement proofs](../scripts/proofs/movement.dfy) compare the gained
and lost query sets with the measured intersection, including changed baskets
and missing labels. A first sweep has no losses. Mention movement can include
sourceless answers. Native sorting and route selection stay in runtime checks.

The [content scorer](../scripts/proofs/content.mjs) checks the arithmetic
and action weights, the attribution of demand, and each driver. The caller
check starts at the resolved page and competitor lists. It distinguishes
cited domains from the additional mention-only domains and rejects ranks
without GSC data. It assumes standard set membership and fixed functions
for logarithms, division, rounding and formatting. Route tests cover evidence
selection and examples retain the native logarithm and percent output.

The [health proofs](../scripts/proofs/health.dfy) partition answers by provider,
compare the measured and total populations, and check the final two rates
used for each trend. They check division and subtraction operands and order.
The wire test covers JSON keys and the displayed percentages.

The [query and run proofs](../scripts/proofs/metrics.dfy) count distinct
queries, keep branded, non-brand and unclassified populations separate, and
check both denominators. A query's classification must stay fixed for a read.
The [timeline](../scripts/proofs/location-history.dfy) and
[model history](../scripts/proofs/model-history.dfy) proofs compare each
point with a backwards scan of the same location. Missing models interrupt
comparison. The literal model name `unknown` is an ordinary name.
[Streaks](../scripts/proofs/streak.dfy) count the maximal matching suffix
of the selected series. [Sweep ordering](../scripts/proofs/sweep-order.mjs)
checks both window queries and the comparator that places late fills back
in their original sweep, and binds their filter to this project's non-probe
visibility runs. It assumes canonical UTC stamps and standard SQLite
ordering. Keep route and dashboard coverage for selection, merging and the
displayed precision.

The [Mention Share proofs](../scripts/proofs/mention.dfy) partition answers
by query class, count each named subject once per answer, and check headline
and ranking denominators. They assume distinct tracked domains, exact counts
within the JS safe integer range and an observed match set per answer.
The actual prose matcher, native tie sorting and display text have runtime checks.

The [provider proofs](../scripts/proofs/provider-totals.dfy) count measured
answers per provider and model for the headline and distinct measured queries
per run for the trend. For a selected history, absence gives a zero point
and unmeasured answers alone give a null point. Native sorting, truncation
and percentage rounding are covered in JavaScript.

The [measurement proofs](../scripts/proofs/slots.dfy) check slot identity
after normalization. For any valid manifest and any sequence of snapshot
keys, recorded and missing slots partition the manifest. A complete planned
run has exactly one row per expected key. A duplicate, unexpected key or
unbound row disqualifies it even if every expected key is present.
The [plan presence check](../scripts/proofs/plan-presence.mjs) compares the SQL
predicate with the runner's first branches. Only a run with both fields null
can use the live query set. One field alone fails before the manifest parser.
These checks trust SQL null preservation, standard string normalization,
JSON tuples and Map/Set semantics. SQLite reads, damaged manifests and fill jobs keep runtime tests.

The [batch dispatch checks](../scripts/proofs/dispatch.mjs) project the
normalized roster onto any one provider. They verify explicit mode and
scheduled preferences, run-level refusal priority, availability and the
requirement for a nonempty group of slots with a frozen model on every slot.
They assume standard string, array and Set behavior. Keep the queue checks
for actual admission, persisted modes and provider calls.

The [provider lookup check](../scripts/proofs/dictionary.mjs) distinguishes
stored values from inherited properties and absent records. It covers
display names, model notices and location handling. It assumes stable data
properties and ordinary JS built-ins. Check the actual catalog values and
JSON round trips at runtime.

The [model evidence proofs](../scripts/proofs/model-evidence.dfy) check
known, missing and mixed observations, equality and monthly continuity. IDs
have ranks in default JavaScript string order after trimming. The
[attribution proof](../scripts/proofs/attribution.dfy) starts with grouped,
ordered sweeps. It checks which provider observations to compare, the first
transition from an anchor, the latest state, the exact retained suffix of
changes and the full count. It takes classification, equality and bucket
assignment as inputs. [Substitution checks](../scripts/proofs/model-mismatch.mjs)
require both observations to be known and from the same sweep, and leave out
an answer service's route, which names an app rather than a model. They check
the month and day bounds after a native suffix match. Route checks still
cover grouping, query scope, stored timestamps and raw served IDs.

The [model key checks](../scripts/proofs/model-key.mjs) follow the provider
and nullable model into scores, trends and timeline groups. They check the
legacy label owner and collision fallback, assuming standard JSON tuple
serialization, URI encoding and nonempty groups. The [ordering checks](../scripts/proofs/order.mjs)
compare SEO sort callbacks to independent ordered field lists. They use
finite numbers, UTF-16 ordering and separate order ranks for lowercased
text. Market observations must have a rank exactly for ranked outcomes.

The [sort laws](../scripts/proofs/lexical.dfy) also cover mirrored field
comparisons across packages. The checker extracts the keys from each
callback and proves its sign agrees with lexicographic order. Equal keys
compare equal, swapping operands reverses the sign and ties are transitive.
This assumes finite numeric keys, stable projections and a fixed ordering
for the active locale. Check the choice of keys and their directions against
the business rule separately. The JSON inventory shows each extracted order.

The [array proofs](../scripts/proofs/array-folds.dfy) assume dense arrays,
stable records and ordinary JS built-ins. [Count predicates](../scripts/proofs/count-sites.mjs)
are checked over partitions of their typed inputs. Each matching position
contributes once, even for duplicate values. [Sum checks](../scripts/proofs/sum-sites.mjs)
bind the named population, metric projection, fallback and operand order to
the source. Each reduction keeps the original left-to-right order. Z3 checks
binary64 representability for safe integer addition. Exact mathematical totals
require safe integer inputs and **every** prefix sum to stay safe. Fractional
totals retain JS rounding. Test the actual selection of rows, missing data
and publication of results at their owners.

The [index contracts](../scripts/proofs/index-contracts.mjs) bind the source,
key and projected field to each named lookup, count or ordered list.
[The proof](../scripts/proofs/indexes.dfy) establishes membership, distinct
cardinality, first appearance order and the last value for duplicate keys
under JS `SameValueZero` equality. It does not establish that a source has
unique keys or that a last-write policy suits every report.

The [response size check](../scripts/proofs/stream-size.mjs) counts bytes in
chunks returned by the JSON and event stream readers, including framing and
partial UTF-8 data on interrupted streams. The read limit is 8 MiB. Raw data
over 1 MiB gets a marker with the byte count. These bounds apply to received
payloads. The stored JSON can have a different encoded size. Retry, decoding,
provider behavior and storage still need runtime coverage.

The [dashboard proofs](../scripts/proofs/dom.mjs) follow the rendered JSX
disabled conditions through account and API-key permissions, the shared
write button and the native button. [Configuration checks](../scripts/proofs/dashboard-mode.mjs)
cover optional browser settings, viewer capabilities, managed runs and embed
mode. Unexpanded inputs are independent observations at render time. Native browser
behavior, click handlers, re-render timing and server authorization remain
separate concerns.

The [contract checks](../scripts/proofs/domains.mjs) compare selected Zod
string vocabularies, constant maps, defaults, subsets and discriminator
partitions. They assume Zod's literal and enum membership semantics. They
do not establish acceptance of a whole payload.

The [checked-answer proofs](../scripts/proofs/contracts-extra.mjs) cover
integer validation, the exclusion fold, zero denominators and which counts
are divided. Arithmetic assumes array-sized populations. Native division and
serialization have separate runtime checks. The [dashboard scope proofs](../scripts/proofs/web-extra.mjs)
check tab access, tracking scope, filter updates and which fields reach
visibility and sentiment queries for ordinary data records and dense arrays.

The [HTTP catalog check](../scripts/proofs/catalog.mjs) enumerates every
OpenAPI operation, checks its SDK method and route template (excluding event
streams), and verifies that overlapping templates agree on access. It assumes
a parameter occupies exactly one nonempty segment. The [client check](../scripts/proofs/client.mjs)
follows positional arguments into the primary SDK callback. The
[input checks](../scripts/proofs/client-inputs.mjs) also follow body, query
and header bindings, including optional fields and their guards. The
[dashboard checks](../scripts/proofs/web-client.mjs) bind `invokeWeb`
callers to HTTP operations, URL parameters and selected payload fields.
They assume ordinary typed data and successful parsing. The [MCP check](../scripts/proofs/mcp.mjs)
links direct calls to those methods, the declared operations and the input
fields for project and resource IDs. It checks the visibility preflight
separately and verifies that deprecated aliases reuse their canonical handler.
This is a finite check of the actual dispatch sites, given ordinary typed
inputs. It trusts the GTM normalizers and the resolved notification row.
Keep runtime checks for indirect protocols, defaults, payloads, errors,
fallbacks, reachability, URL encoding, server registration and transport.

The [generated helper checks](../scripts/proofs/sdk-cache.mjs) follow cache
keys and dispatch from React Query into each SDK operation. A URL filter
named `page` must survive pagination. They assume plain options and a nonempty
override URL when supplied. Cache hashing, session boundaries and network
behavior still require runtime checks.

The SQL gate checks the predicates emitted by Drizzle. It asks Z3 for any
row on which the query and the contract disagree. AI and social arrivals
exclude redirect hops and asset paths. The underscore in `/_next/static/`
is literal. The proof covers arbitrary integer statuses and ASCII-folded
paths without embedded NUL, assuming non-null schema columns and SQLite's
default `LIKE` semantics. For traffic path filters the gate checks the SQL
and bindings emitted for the root and a representative page with and without
a trailing slash. It proves the resulting prefix law over arbitrary byte
sequences after normalization. SQLite slices the stored bytes, preserving
supplementary characters and embedded NUL.
The gate also checks probe and spot-check exclusion, site audit scope
and status, and case-folded crawler domain exclusions on the emitted queries.
For each ordered pair of traffic tables it checks the generated cursor
predicate against the read order for every combination of key comparisons.
The keys must be non-null and unique per project. This assumes well-typed
cursor values and SQLite ordering. Unsupported SQL or an inconclusive solver
fails the gate. The [database rules](../scripts/proofs/database-sql.mjs) also
check job settlement, write guards, retry eligibility and cursor advances by
translating the supported query fragments into predicates over typed values.
The route tests still check persistence and aggregation in SQLite.

The [schema check](../scripts/proofs/relations.mjs) enumerates Drizzle tables,
unique targets and foreign keys, then follows required links to a project
for every non-null `project_id` except the runtime log correlation label.
It checks declared types and nullability. It cannot prove that unrelated
links agree on project identity or that historical rows are well formed.
The migration test compares actual key tuples, update and delete actions,
unique index predicates and required project links. It checks foreign-key
enforcement on the migrated connection. Other connections and pre-existing
rows require separate checks.

[Search Console checks](../scripts/proofs/api-windows.mjs) follow the emitted
queries for query-day selection, legacy fallback, aggregation operands,
ordering and page boundaries. They assume canonical dates, SQLite binary
order and integer pagination. SQL rounding, returned rows and response
mapping stay covered by stored-data checks.

The [error contracts](../scripts/proofs/error-contract.mjs) follow parameters
through error factories, constructors and JSON envelopes. They check message
inputs and detail precedence, treating wording and remediation helpers as
opaque. The [HTTP classifier](../scripts/proofs/error-response.mjs) checks
local limits, upstream throttling, unexpected error masking and the reply
for integer statuses or absent fields. It takes the provider marker as input.
[CLI checks](../scripts/proofs/cli-exits.mjs) bind HTTP status to the retry
decision for JSON, streams, exports and local errors. They also verify the
404/405 fallback and prove batch severity for any finite failure list.
[MCP result checks](../scripts/proofs/mcp-results.mjs) follow successful
and rejected calls to structured output and the corresponding text payload.
The [dashboard decoder](../scripts/proofs/web-errors.mjs) checks which
message, code and details survive a failed request. The [record
proof](../scripts/proofs/dictionary.mjs) distinguishes arrays, null and
non-objects from records including error instances.
These checks assume ordinary JSON data, valid Zod issues, unmodified classes
and built-ins. Exercise provider detection, fetch, headers, command dispatch
and serialization at runtime.

The [transaction check](../scripts/proofs/transactions.mjs) follows direct
SQLite calls and their callback arguments. It checks for suspension,
deferred work, promises and escaped handles in the supported call shapes.
It trusts static types, synchronous helpers and plain row data. Indirect
dispatch, helper side effects, persistence and rollback still need runtime
coverage.

The [WordPress checks](../scripts/proofs/wordpress.mjs) parse the plugin with
`php-parser` and follow the inputs to its SQL, row projection and cursor.
They verify all eight combinations of cursor and date bounds, including tied
timestamps, and check rounding on the UTC millisecond grid, lookahead,
the last emitted key, recording eligibility, retention and strict pruning.
They assume successful PHP conversions, date parsing, a stable ordered
snapshot, canonical stored timestamps, representable IDs and the documented
WordPress database operations. The PHP job covers the runtime boundaries.
The local proof command needs no PHP interpreter.
For the pull client, [decimal proofs](../scripts/proofs/wordpress-window.dfy)
show that trimming fractional zeros preserves the exact instant, compare
arbitrary-length digit sequences and check both bounds against the stored
millisecond grid. They start after parsing the UTC floor and fraction.

#### Finding proofs

Use `pnpm proof:inventory` to find gaps by package. Run
`pnpm --silent proof:inventory --json` for file, line, name, model and numeric bounds. This
counts registered JS/TS function bodies once each, including private decisions,
and lists unregistered bodies including methods, callbacks and generated code
under app and package `src`, `bin` and `plugin` directories. PHP is listed
separately under `php` with method, function and closure counts. A registered function has specific obligations, with no implication
for other behavior, its callers or I/O. SQL predicate proofs do not mark a
whole containing function as covered. The inventory extracts the bindings
without running the solvers.

## Test Runner

Canonry uses **Vitest**. `vitest.config.ts` defines the workspace projects. `vitest.package.config.ts` supports package tests: most packages' `pnpm test` runs its default export, and each package and app with tests keeps a `vitest.config.ts` that calls its `packageTestConfig()`. Vitest 5 reads a config only from the directory it starts in, so that file is what gives a run started inside a package the shared setup (throwaway home and config directories, telemetry off, network blocked). `test/package-vitest-configs.test.ts` fails when a package or app with tests could start without it.

```typescript
import { test, expect, describe, it, beforeEach, afterEach } from 'vitest'
```

Tests live in `test/` directories colocated with each package (e.g. `packages/canonry/test/`).

### Migrated test databases

Use `createTestDatabase()` from `packages/db/test/fixture.ts` for an independent
in-memory database. Pass an absolute path inside the test's temporary directory
when the scenario needs a second connection, a report reader or a real file.
Close the client before deleting its directory.

Global setup runs migrations once, checks the replayed schema and rows against
the result, then saves a private SQLite image for this run. Workers copy the
image for new fixtures. The per-run directory is removed at teardown. An
already-open empty connection can still use the SQL replay via `migrate(db)`.

Use `createClient` and explicit migrations for installation and upgrade tests.
Custom version lists and populated databases run the actual migrations.
Pass `migrate(db, [...MIGRATION_VERSIONS])` to exercise every version from
scratch. Standalone helpers outside Vitest must use the production client.

A suite can share a single server and roll back a savepoint after each case
when all operations use that connection. Keep independent setups for commit
visibility, concurrent readers, external files and mutable server state that
cannot be reset. Await in-flight work before rolling back.

### Shared workers

Before starting workers, the root runner checks the resolved pool of every
selected file. A new isolated fork fails with `UNREVIEWED_TEST_FORK`. Prefer
a scoped spy with teardown, or use a fresh VM when module state must be
private. If a real process is essential, document the reproduced failure
and exact file in `test-setup/workers.ts`. Never weaken isolation to clear
the check. Keep the root reporter in verification and CI. Overriding the
reporter or starting inside a package bypasses this workspace check.

The root test run shares Vite transforms across Node projects. Each project keeps its own discovery directory. A workspace or package environment file keeps the affected projects on separate Vite servers.

Projects in `SHARED_WORKER_PROJECTS` (`vitest.config.ts`) run their test files in shared workers, so each worker imports the package graph once instead of once per file. Before each file, the shared setup file restores the environment, stubbed globals, the working directory, real timers, and the network guards. Module state persists between files, so a test that changes a module-level cache resets it. The real `clearImmediate` rejects an immediate that fake timers created, because it corrupts Node's count and can stall a later file: close an app before `vi.useRealTimers()` if it started under fake timers.
A cached import can hold a mocked dependency after Vitest restores its mock registry. Keep native module substitutions in separate processes. The Webflow upload suites use fresh VM contexts for their import-time transport. Select both `api-routes:shared` and `api-routes:isolated` with `--project 'api-routes:*'`.

`--project canonry` and `--project web` each select all worker groups for that package. For split Node packages, use the wildcard form above, including `--project 'provider-cdp:*'` and `--project 'integration-commoncrawl:*'`.

In CLI dispatch tests, `mockApiClient(() => ({ … }))` from `packages/canonry/test/helpers/mock-api-client.ts` restores the real factory after each case. Use it when the command resolves its client at dispatch. Keep module mocks for import-time behavior. Restore other spies in teardown so they stay installed during the test.

Pure web helpers listed in `test-setup/vitest.web.config.ts` share a Node worker without jsdom or Testing Library. Check the entire import graph for browser APIs and mutable stores before adding a file. Route tests await the matched route and preload only the components they need.

CLI server, provider and scheduler suites can opt into `runtimeSuites` in `test-setup/vitest.canonry.config.ts` after reviewing their lifetimes. Register teardown as each resource is created. Stop background work, await server shutdown, close database handles, then remove files. The shared sandbox runs first. After the suite's teardown, `packages/canonry/test/helpers/runtime-worker.ts` drains update work and clears rate limits and caches. Those limits still apply across calls and restarts within a file. Use `useSourceParser()` at file scope so each suite closes its own native compiler handle. CLI files with import-time mocks or process-lifetime telemetry can opt into `sandboxSuites` after review. Each file gets fresh modules in a VM, but process listeners, working directory and native state still need explicit teardown. Keep tests with unresettable process state in isolated forks. Validate new entries together on one worker in shuffled file order.

The CLI sandbox and the Webflow upload suites use `vmPool` from `test-setup/workers.ts`: VM forks on Node 24 and 26, per-file forks on Node 22. Node 22's vm cannot evaluate an ES module synchronously, so a CommonJS `require()` of an ESM-only package (Fastify's inject loads `cookie`) fails there with `Unexpected token 'export'`. CI runs every Node major, and owner CI may skip tests, so run a change to worker pools on Node 22 before merging.

Browser tests reuse jsdom in VM forks. Each file gets a new window, document, module graph and mock registry, so browser module mocks can use that pool. The browser setup supplies native streams. Replace individual window properties and restore them after use. The two Vite checks run in a separate Node pool. Put new isolation requirements in the corresponding config in `test-setup/`.

For runs of ten or more files the log lists the ten slowest files with total, tests and hooks, and collection times in milliseconds. Total includes environment and setup time. Files run concurrently, so these times do not add up to wall time. Set `CANONRY_TEST_TIMINGS=1` on the planned run to save the breakdown for every file in `.tmp/ci-local/test-timings.json`. Each row includes the project, worker ID and phase durations in milliseconds. `duration` is the time spent on tests and hooks.
Local workers reuse Node bytecode under `.tmp/test-compilation/node` unless `NODE_COMPILE_CACHE` points elsewhere or `NODE_DISABLE_COMPILE_CACHE=1` disables it. No passing results are cached.

## Fast Local Checks

Run changed-file lint from the repository root:

```bash
pnpm check
```

`pnpm check` and `pnpm lint:changed` lint staged, unstaged, and untracked JS/TS files using their working content.
`pnpm check` also runs the [proofs](#formal-verification) when one of those files holds a proved function.
They skip deleted files, symlinks, and files `.oxlintrc.json` ignores.
The lint runs oxlint's syntax rules and repository guards without type information. They do not run tests, builds, or code generation.
They cover local changes, not every committed change on the branch. Contributor CI checks the full workspace; owner changes require local validation.
`pnpm lint` runs one type-aware oxlint pass over the paths declared by each package’s lint script. Package-level lint still works independently. Unsupported scripts stop the workspace run so a new path or flag cannot silently lose coverage. Neither lint mode caches results.

Agents write tests during iteration and use `pnpm check` and diff review for feedback. Leave tests and watchers off.
Integrate upstream and finish review before committing. Reserve `pnpm verify`, full test suites, workspace lint and typechecks, and full builds for the **FINAL commit** before an upstream push. One agent runs each required check once. A passing `pnpm verify` already covers its component commands.
For local-only work, use focused checks on the finished change. These examples cover the contracts package.

```bash
pnpm exec vitest run --project contracts
pnpm exec vitest run packages/contracts/test/citations.test.ts
pnpm --filter @canonry/canonry-contracts typecheck
```

Replace the project, test path, and package with the affected scope.
Reuse passing results while their inputs remain unchanged.
After another edit or rebase, defer affected checks until the changes are ready again.

Generated SDK type contracts live in `packages/api-client-generated/test/*.test-d.ts`.
Run `pnpm --filter @canonry/canonry-api-client typecheck` to compile the SDK,
its runtime test code, and these contracts through `tsconfig.test.json`.
The root typecheck includes both SDK projects in CI.
Vitest owns the SDK's runtime request-wiring tests; it does not execute the
compiler-only contracts or validate their `expectTypeOf` assertions.

## Git Hooks

Pre-commit runs `node scripts/lint-changed.mjs --staged` directly, without a pnpm startup or dependency scan.
`pnpm lint:staged` runs the same check manually. It reads the exact staged blobs, including partially staged files.
oxlint reads files from disk, so the staged blobs are written to a temporary tree at their repository paths and linted there.
It never fixes files, stages changes, or stashes work. Errors block the commit. Warnings remain visible.
Documentation-only commits skip the linter and do not need installed npm dependencies.

Changes to `.oxlintrc.json` or `eslint-rules/` trigger `pnpm run lint` across the repository, with all type-aware rules enabled.
It can find new violations in unchanged files.
For staged checks, code and configuration must match the index before the fallback runs.
The hook refuses partially staged inputs for full typed lint, because type-aware lint reads the project from disk.
Ordinary code commits retain the fast path. Agents must run affected package typechecks and type-aware lint locally before pushing code.

The commit-message hook checks Conventional Commits.
Pre-push runs `pnpm gen:check --committed` and then `pnpm plugin:check`.
A failed gate stops the push. These checks can generate temporary comparison files but never rewrite tracked artifacts.
Git hooks never run tests, builds, or workspace typechecks.

Drift inputs must match each commit being pushed. They include packages, scripts, skill/plugin files, manifests, and the checked codemap documents.
Uncommitted changes in those paths cannot supply a missing fix to the checks. Other work, such as a README edit, can remain uncommitted.
Deletion-only pushes skip these gates. For another branch with different inputs, run the push from a checkout of that branch.

## Codegen and Build Checks

`pnpm gen:check` generates into a temporary directory and compares it with the SDK in the working tree.
It does not change generated files or the Git index. After generation, the cache records input and output content hashes.
Unchanged checks skip the generator. Missing or edited output files invalidate the cache.
Every check also compares generated files with the Git index, including cache hits. Unstaged or untracked generated files fail the check.
After `pnpm gen`, review and stage the generated changes before running `pnpm gen:check` or `pnpm verify`.
Use `pnpm gen:check --committed` to compare with `HEAD` instead. Pre-push uses this mode to catch generated changes missing from the commit.
For a fresh generator run, use `pnpm gen:check --force`. To update the SDK, use `pnpm gen`.

Use the build command for the affected surface:

```bash
pnpm build:cli:dev          # Local CLI/server JavaScript and agent assets only
pnpm build:cli              # CLI/server bundle and checked declarations
pnpm build:web              # SPA build and package asset copy
pnpm build                  # Complete publishable package
pnpm build:web --force      # Fresh SPA build
pnpm -r run build           # All packages, with one SPA compilation
```

Dashboard builds include source, workspace dependencies, configuration, environment, and output contents in the cache check.
Vite resolves environment values before the cache check. Variable expansion and symlinked environment files participate in invalidation.
The web package supports standard Vite build flags:

```bash
pnpm --filter @canonry/canonry-web build --mode staging --base /preview/ --sourcemap
```

These options participate in cache identity. Other Vite flags pass through to the native CLI without caching.
Cached builds leave previous output intact if compilation fails. Asset copies retain agent files and do not rewrite identical SPA files.
TypeScript incremental metadata leaves the bundle cache intact. The packaging step verifies the source and shipped files before reusing Brotli and gzip output. `pnpm build:web --force` refreshes both stages.
Recursive builds order the dashboard before Canonry, which reuses its output.

## Full Workspace Checks

Outside code contributors must run `pnpm check` and `pnpm verify` before opening a PR, including a draft.
Use the [contribution checklist](../CONTRIBUTING.md#before-submitting-a-pr) and [PR template](../.github/pull_request_template.md).
Include the tested SHA, exact commands, test totals, and results before submission. Focused tests and future CI are insufficient.
Failed or unrun required checks block submission without an explicit maintainer exception.
Docs/comment-only and configuration changes use the applicable checks under [Before Merging](#before-merging).

`pnpm verify` includes generated-file drift, workspace tests, typechecks, proofs and lint. It reports elapsed seconds per command. With at least eight available CPUs and 24 GiB of memory, lint starts alongside the typechecks and drift checks. The two typechecks run in sequence. Proofs start when both drift checks pass. Smaller machines run the checks serially. Vitest starts only after all six checks pass.
Contributor CI also checks that each package has an `AGENTS.md` with `bash scripts/check-docs.sh`.
It stops at the first failure. Report only checks that actually ran.
For owner (`arberx`) changes, `pnpm verify` remains optional locally, not a per-commit or per-push requirement.
Owner changes use affected package checks at final validation, including dependent packages for changes that span the workspace.
Full workspace checks also run in contributor CI after submission.

## Before Merging

Follow the [final commit rule](#fast-local-checks) for local validation.

1. Run `pnpm check` before committing. Run `pnpm prove` and affected package tests, typechecks, and type-aware lint at final validation. Cover meaningful invalid, boundary, and permission cases; broaden validation for shared runtime, contracts, dependencies, migrations, and authorization changes.
2. Build the affected surface and smoke its actual behavior through the relevant API, CLI, MCP, or browser. Packaging changes require a packed install smoke check; database changes require applicable fresh-install and upgrade migration checks.
3. Run the applicable SDK and plugin drift checks. Regenerate from the source and review the generated changes. Keep the drift checks in place.
4. Fetch the latest PR target, integrate upstream changes, inspect the complete target-to-head diff, and resolve conflicts. At final validation, rerun only checks whose inputs changed.
5. Recheck an attempted version bump against the current target tip and published npm versions immediately before pushing. Publish compares against the previous main commit; reusing the target's version skips npm and Homebrew even if merge-base checks pass.
6. After pushing, before handoff or merge, verify the validated commit matches the remote branch and PR `headRefOid`; require GitHub `mergeable: MERGEABLE`. Report remaining working-tree changes without discarding another agent's work. Record exact commands, results, validated SHA, and blockers; failed or unrun required checks mean the change is not ready.

For stacked PRs after a squash merge, rebase away the old parent commits with `git rebase --onto origin/main <old-base-tip> <branch>`; retargeting alone does not rewrite history.
For contributor CI, an empty `gh pr checks` result means no evidence, not success. Owner validation jobs intentionally skip; cite local results instead.
Auto-merge is disabled; passing validation and approval still require a manual merge.
Docs/comment-only changes use diff and documentation checks. Workflow configuration uses Actionlint and live GitHub verification; do not add tests solely to mirror workflow YAML.

## CI Mapping

`arberx` changes skip automatic validation; outside or unknown authorship runs full CI.
The shared metadata policy checks PR and commit authors, so merging an outside PR as the owner does not exempt it.
All release workflows stay enabled: npm, Homebrew, Docker, and WordPress. GitHub handles merge conflicts.
Publish builds owner releases in a read-only job and checks the installed tarball
before handing it to the npm job. Outside releases use the exact validated CI artifact.
For owner changes, report local checks instead of treating skipped CI as a pass.

Separate jobs in `ci.yml` cover the checks in `pnpm verify`:

- `pnpm gen:check`
- `pnpm plugin:check` (CI also supplies `--base-ref`)
- `pnpm run typecheck`
- `pnpm run typecheck:source`
- `pnpm prove` in the typecheck job
- `pnpm run lint`
- `pnpm run test` in shards, followed by the combined [test budget check](#test-budgets)

CI also runs build and release guards. `pnpm verify` does not replace those additional checks.

### TypeScript checks

`pnpm typecheck` runs TypeScript 7.1 in build mode with up to four parallel
projects and one checker per project. It checks every `tsconfig*.json` directly
under each app and package, plus the root scripts, tests and test setup.
The workspace build extends each config under its own `.tmp/typecheck/`.
Only the contracts package emits declarations. Project references and the
`canonry-typecheck` export condition let consumers reuse those declarations
after implementation-only edits. A content hash ties the declarations to the
last successful compiler state. A missing or mismatched cache triggers a rebuild.
If another check or watcher owns the cache, the next check reads source directly.

`pnpm typecheck:source` forces a fresh check of all original project configs
with `--noEmit`. It bypasses workspace declarations. Both `pnpm verify` and CI
run this check independently of the incremental pass.

For a focused check, use the package's `typecheck` script. It calls
`node ../../scripts/typecheck.mjs --noEmit -p tsconfig.json` so it always uses
the workspace compiler. Focused checks and editors resolve contracts from
source without a prior build. The CLI and dashboard source scans use the
compiler's native file reader through `test-setup/typescript.ts`.
Only the SDK generator uses TypeScript 6.0.3 as a private development dependency. Hey API 0.99.0 needs its JavaScript compiler API. Run `pnpm gen:check --force` after changing it.

The CLI build uses tsup for JavaScript. TypeScript checks and emits the public graph in one pass into a fresh temporary directory. Rolldown then bundles those declarations.
`pnpm build:cli:dev` clears the previous CLI output and skips declarations.
Run `pnpm build` before packing. The prepack hook rejects missing or empty
entry points, including the public declaration file.
The build-only config under `packages/canonry/scripts/` limits declaration emit to
the public entry and its dependencies. The packaged smoke job compiles
`test/fixtures/packaged-types.mts` next to the scratch installation so local
workspace types cannot mask missing declarations. The installed JavaScript
consumer loads configuration with the HTTP server dependency blocked, then
starts the server and requests its health endpoint under a base path.

### CI caches

Lint reads workspace source directly and runs four package processes at a time.
Builds retain dependency ordering.

Typechecks reuse TypeScript incremental state, including the root `scripts/`, `test/` and `test-setup/` projects (`test-setup/tsconfig.json` also covers the root Vitest configs).
CI caches the workspace `.tsbuildinfo` files, contracts declarations and their checksum together.
This avoids scanning `node_modules` during cache uploads. TypeScript still validates the current inputs on every run.

Tests run in six shards on each patched Node 22, 24, and 26 release. All supported majors run the complete suite.
CI persists Vitest's module-transform cache and Node's compile cache.
These caches reuse compilation work; they never skip test assertions or reuse a passing test result.
Cache keys separate the OS, architecture, Node major, shard, lockfiles, manifests, and configuration.
Adding or removing tracked files also invalidates the cache because it can change import resolution.
Vitest checks module contents before reusing a transform. Changes to transform plugins or their external inputs must also invalidate the CI cache key.

Successful `main` runs warm caches that PRs can restore. Each PR can also reuse its own caches.
A cache miss runs the checks normally. To bypass both compilation caches, run `NODE_DISABLE_COMPILE_CACHE=1 pnpm test --no-fsModuleCache`.

For outside contributions, npm publishing waits for the `validate` job of the `ci.yml` push run on the exact release commit and branch.
`validate` requires typecheck, tests, lint, the drift checks, the WordPress plugin suite, the package build, and the install smoke test.
The Docker image build is outside it, so a Docker failure cannot skip npm; Docker publishes from its own Publish job.
It does not repeat typechecks or an unsharded test suite. Failed, cancelled, missing, or timed-out validation blocks publication.
The wait has a 25-minute deadline. After fixing CI, rerun the failed Publish jobs to retry the gate.

Before each image build, CI and Publish run `scripts/pull-docker-base-images.sh Dockerfile`.
It retries failed pulls with backoff. For ECR Public's Docker Official Images, it also tries the same image on Docker Hub, which has a separate quota.
When the Docker Hub copy is used, the script points that image's `FROM` lines in the Dockerfile at it, because Docker cannot retag a digest-pinned image. The build must read the same file.
BuildKit then uses the local copy instead of the registry, so leave `pull` off in `docker/build-push-action`.

After building the default image, run `bash scripts/smoke-docker.sh <local-tag>`
with Docker, curl and jq. CI runs the same check. It creates a temporary volume,
checks dashboard and API access through a public hostname, then recreates the
container and reads the same project. It checks both boots for a logged root key.
Connect keeps its own build command, `docker build --platform linux/amd64 -f apps/connect/Dockerfile .`.
Build the gateway with `docker build --target mcp-gateway .`.

Docker builds push commit tags and, on version changes, release tags. The queued Publish job checks
`main`, each live version and revision, and the candidate digest before moving `latest`.
If a tag update fails after the images have been pushed, run **Publish** on `main` with `promote_only` enabled.
This reuses the image from the last commit that changed Docker inputs. Check that its digest matches
`latest` on each registry. Missing labels or different candidate digests stop promotion.

After a push to `main`, the Docker build waits for the checks npm waits for: CI's `validate` job, or the owner package check.
A manual **Publish** run skips that wait.

The build job includes the root README and packs Canonry once.
Both release paths install the tarball in a scratch directory outside the checkout,
check `canonry --version` and compile a TypeScript consumer against the installed package.
The shared action then runs `scripts/smoke-sentiment.mjs` against the installed package. Checkout dependencies only seed synthetic data and run the harness.
The server, CLI, HTTP MCP, and stdio MCP behavior comes from the installed binaries.
The scenario covers Simple and Advanced portfolios, credential scopes, idempotent replay, and exact stored results.
Provider requests go to a bounded loopback stub; CI uses no live provider credentials.
Reports, provider receipts, and redacted failure logs are uploaded as `packaged-sentiment-smoke` artifacts.
For outside contributions, Publish downloads the artifact from the push CI run whose `validate` job passed for the exact release commit.
It publishes only the tested Canonry tarball, unchanged.
Publication runs no build or lifecycle scripts. Missing artifacts or a mismatched package name or version stop publication.
Artifacts remain available for seven days; after expiry, rerun CI before retrying publication.

For a local artifact dry run, set `CANONRY_NPM_PUBLISH_TARBALL` to the absolute tarball path and run
`CANONRY_NPM_PUBLISH_DRY_RUN=1 node scripts/publish-canonry-npm.mjs`.
Without the tarball variable, the publisher retains its local build-and-publish workflow.
Homebrew waits for npm's public metadata and tarball before dispatching the tap update.
If the wait expires, confirm that `npm view @canonry/canonry@<version> dist.tarball` returns a URL
and the file downloads. Then retry `publish-homebrew` or run the tap's **Bump formula** workflow with
that version. The tap verifies npm integrity and skips versions at or below the current formula.

## Package Verification

To verify the publishable package:

```bash
cd packages/canonry && npm pack
npm install -g ./canonry-canonry-*.tgz
canonry init
canonry serve
```

## Dependency Verification Checklist

1. Run tests and typechecks for the affected packages.
2. Check the audit-engine dependency against the published package and review its integration boundaries.
3. Confirm `packages/api-routes/` has no direct dependency on `apps/*`.
4. Confirm `packages/canonry/` bundles SPA assets correctly (`build-web.ts`).

## Provider Tests

Extend the provider's existing fixtures in `packages/provider-*/test/`.
Use one validation table for accepting a valid key and rejecting an empty
one. In one stubbed SDK exchange verify custom model passthrough, extracted
answer text and grounding domains. Include duplicate, `www.` and invalid
URIs in that response to check prefix removal, deduplication and invalid URI
handling. Include an empty response as a separate input. Keep shared parsing
rules in the parser suite. See the [provider guide](providers/README.md).

### Provider-specific response formats

- **Gemini** uses the first candidate's text and the chunks referenced by `groundingSupports`. It falls back to grounding chunks when no support index is valid.
- **OpenAI**: `output[].content[].text` + `output[].content[].annotations[]` (URL citations)
- **OpenRouter**: chat completion message text and `url_citation` annotations
- **Muse** uses final `message` text and `url_citation` annotations. `web_search_call` items supply separate retrieval evidence.
- **Claude** uses final text blocks and their `web_search_result_location` citations.
- **Perplexity** reads Agent API message text and sources from search results, page reads, and message annotations. Historical Sonar rows keep their own parser.
- **Local**: chat completion text for mentions, with citations marked as unmeasured
- **ChatGPT (Browser)** reads answers and citations from the rendered page.
- **Search answer services** use profile-specific parsers and preserve the relationship of each source to the answer.

To test live API calls, use the CLI with real API keys:

```bash
canonry init                                    # provide API keys for one or more providers
canonry project create test --domain example.com --country US --language en
canonry query add test "best dentist brooklyn"
canonry run test                                # uses the project selection, or configured direct engines by default
canonry run test --provider gemini              # single-provider run
canonry citations visibility test               # view mention and citation results
```

## End-to-End Verification

### Webflow

Run `pnpm build:cli`. Supply `WEBFLOW_TEST_SITE_ID` and `WEBFLOW_TEST_TOKEN` from the environment for a dedicated disposable site. Then run:

```bash
WEBFLOW_SMOKE_PHASE=reads node --import tsx scripts/smoke-webflow.mjs
```

For a clean package check, build the CLI, pack `packages/canonry` and install that tarball in a fresh npm directory. Set `WEBFLOW_SMOKE_PACKAGE_ROOT` to the absolute path of the installed `node_modules/@canonry/canonry` directory. Use only your own verified package. This runs the CLI, server and stdio MCP adapter from the installed build.

Each phase runs in a temporary home and database with separate keys. The server starts under a base path. The harness checks Simple and Advanced projects, CLI JSON, API, hosted MCP, stdio MCP, denied keys and credential removal. Choose one phase per run.

| Phase | Fixture and inputs |
| --- | --- |
| `reads` (default) | Use a read-only site token, homepage, published CMS item, draft revision and asset. Keep the site stable over the two Simple snapshots. To check a localized CMS article, set `WEBFLOW_TEST_LOCALIZED_ARTICLE_URL` and `WEBFLOW_TEST_LOCALIZED_SITE_LOCALE_ID`. If the fixture has a known SEO issue that cites evidence, also set `WEBFLOW_TEST_SEO_FINDING_CODE`. |
| `draft` | Set `WEBFLOW_TEST_COLLECTION`, `WEBFLOW_TEST_STAGING_SHORT_NAME` and `WEBFLOW_TEST_ALLOW_DRAFT_WRITES=1`. The site must have no custom domains. An optional `WEBFLOW_TEST_PUBLISHED_ITEM_ID` checks that changing a staged title leaves its live version unchanged, then restores the original staged title. |
| `metadata` | Set `WEBFLOW_META_SMOKE_ALLOW_WRITE` to the exact disposable site ID, `WEBFLOW_META_SMOKE_SHORT_NAME` to its short name, and `WEBFLOW_META_SMOKE_PAGE_IDS` to two comma-separated page IDs. The harness restores the original fields. |
| `assets` | Set the collection and staging short name, and set `WEBFLOW_TEST_ALLOW_ASSET_WRITES` to the exact site ID. To verify two placements, also set `WEBFLOW_TEST_ALLOW_DRAFT_WRITES=1` and the distinct `WEBFLOW_TEST_ASSET_COVER_FIELD` and `WEBFLOW_TEST_ASSET_DECORATIVE_FIELD` Image slugs. |
| `schema` | Set the collection and staging short name, `WEBFLOW_SCHEMA_SMOKE=missing` or `matched`, and `WEBFLOW_TEST_ALLOW_SCHEMA_WRITES` to the exact disposable site ID. The phase creates and publishes its own item, checks graph evidence, and unpublishes it in cleanup. |
| `release` | Set the collection and staging short name, `WEBFLOW_TEST_RELEASE=1`, `WEBFLOW_TEST_STAGING_HOST` to the site's `.webflow.io` host, and `WEBFLOW_TEST_DESIGNER_PAGE_ID` to a published static page with a pending Designer edit. Set the distinct `WEBFLOW_TEST_DESIGNER_PENDING_TITLE` and `WEBFLOW_TEST_DESIGNER_PUBLIC_TITLE`. |
| `controlled-diff` | Use the release inputs. The same two item-only publications produce the two snapshots, with no extra remote writes. The harness unpublishes the disposable item and verifies the exact diff offline. |

For mutation phases, use a disposable collection with a Rich Text body and a Plain Text reference field. Set `WEBFLOW_TEST_ALLOW_FIELD_CREATION=1` only when you intend to exercise creation of a missing reference field. For publication, bind Name to the public title and H1, and Post Body to Rich Text. For the dedicated `/instructions` page, `WEBFLOW_TEST_TEMP_TITLE=1` can provide the pending Designer edit and restore the SEO and Open Graph metadata afterward. It requires `pages:write`.

Offline replay denies external DNS and socket access. The controlled check compares old and new text by evidence ID across all four transports, checks project isolation, and verifies query dates and incoming links using synthetic stored fixtures. Missing integrations remain unavailable. It starts no Google or crawl jobs. The release tests leave a staged item but never publish the site. Record only redacted receipts, fixture coverage and known gaps in the PR.

### General verification

1. `canonry init` creates `~/.canonry/` with SQLite DB and auto-generated API key
2. `canonry serve` starts server, dashboard loads
3. `canonry project create`, `query add`, and `run` produce results from the selected providers
4. Run results show mention and citation outcomes plus any grounding sources and search queries the provider supplies
5. `canonry export` produces valid `canonry.yaml`
6. `canonry apply` is idempotent and records audit log entries
7. Dashboard shows visibility data
8. `GET /runs/:id` returns snapshots with `groundingSources`, `searchQueries`, and `model` fields

## Conventions

- Test the public API of each module, not internal implementation details.
- Group the happy path and meaningful edge cases (invalid input, env var overrides, errors) in one scenario, table or property for the rule.
- When testing CLI commands, capture stdout/stderr and assert on output rather than only checking side effects.
- Use temp directories (`os.tmpdir()`) for file-system tests; clean up in `afterEach`.
- **Test default-value propagation end-to-end.** Extend one scenario from storing the default through its use by the consuming feature with no explicit override.
