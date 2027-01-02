# intelligence

## Purpose

Pure analysis library for computing intelligence insights from run data. Takes run snapshots as input and produces regression/gain/opportunity insights plus health metrics. No database, network, or filesystem access. Analysis depends only on supplied evidence; large suggestion scans yield to the event loop.

## Key Files

| File | Role |
|------|------|
| `src/analyzer.ts` | `analyzeRuns()` — main entry point, orchestrates all analysis |
| `src/citation-changes.ts` | Shares one measured baseline across gains, regressions, first citations and pickups |
| `src/health.ts` | Computes overall and per-provider citation health metrics |
| `src/causes.ts` | Root cause analysis for regressions (competitor displacement, etc.) |
| `src/insights.ts` | Transforms raw analysis into user-facing insight objects |
| `src/observation-coverage.ts` | `observedKeys(run, keyOf)` — what a run actually measured about citation, so a missing snapshot row, or one whose citation was not measured (`cited === null`), is never read as "not cited". See "Absence is not a negative observation" below. |
| `src/last-measured.ts` | The baseline of a sweep: the previous answers, looking past skipped web searches |
| `src/insight-severity.ts` | `classifyRegressionSeverity({ gscImpressions, recurrenceCount })` — pure tiering rule. Caller supplies the signals (lookups happen in `IntelligenceService`); rule lives here so the dashboard, CLI, and Aero classify identically. |
| `src/query-categorize.ts` | `buildBrandTokens()` + `categorizeQueryByIntent()` — brand/lead-gen/industry/other classifier. Uses contracts' exact approved-alias matcher across spacing/hyphenation variants; suffix stripping and fuzzy/edit-distance attribution are forbidden. |
| `src/competitor-landscape-history.ts` | Stored-evidence competitor aggregation. Global pins intentionally reinterpret history; competitors frozen only in an old Advanced revision match answer text only in snapshots from that revision. Stored classifications retain exact-host identity until deterministic registrable-domain aggregation. |
| `src/competitor-suggestions.ts` | Async stored-evidence candidate builder. It yields during bounded work and uses canonical matchers and receives tracked, claimed, classification, and market data from the route. |
| `src/types.ts` | Shared types: `RunData`, `Snapshot`, `AnalysisResult`, `Insight` |
| `src/index.ts` | Barrel re-export of all modules |

## Patterns

### Usage

```typescript
import { analyzeRuns } from '@canonry/canonry-intelligence'
import type { RunData, AnalysisResult } from '@canonry/canonry-intelligence'

const result: AnalysisResult = analyzeRuns(currentRun, previousRun)
// result.regressions, result.gains, result.health, result.insights
```

### Design principles

- **No I/O**: This package never touches the database, network, or filesystem. Callers provide `RunData`, receive `AnalysisResult`.
- **Deterministic**: Same inputs always produce the same outputs. No randomness, no timestamps.
- **Consumed by**: `IntelligenceService` in `packages/canonry/` which handles DB reads/writes.

### Absence is not a negative observation (Critical)

`RunData.snapshots` records what a run OBSERVED, not what is true. A provider
call that throws writes no snapshot row at all — that is what `status='partial'`
means — so a sweep can be missing whole (query × provider) pairs. **A missing
row must never be read as "not cited".**

Any detector that claims a TRANSITION ("started being cited", "dropped off")
has to confirm the relevant side observed the thing before claiming it moved.
Use `observedKeys(run, keyOf)` from `observation-coverage.ts`, keyed the same
way that detector keys its cited set. Which side depends on which direction the
claim runs: a GAIN or pickup is claimed from absence in the baseline, so the
baseline must have observed it; a LOSS is claimed from absence in the current
run, so the current run must have.

Measured against a baseline sweep where one provider errored, skipping this
produced 6 false insights for a site where nothing had changed.

`Snapshot.cited` is tri-state: `null` is an answer whose engine returns no
sources (a local model), so it observed nothing about citation. It counts like
a missing row for every citation detector (`observedKeys` leaves it out, and
detectors read `cited === true` / `=== false`, never `!cited`), it never
extends or starts a persistent-gap streak, and health leaves it out of every
cited rate (`citationNotMeasured`) while still counting it for mention.

`Snapshot.searchSkipped` is an answer written without a web search
(`searchWasSkipped` in contracts). It observed neither signal. `analyzeRuns`
reads it as not measured for every detector, and compares each (query,
provider, location) with the last sweep that searched it (`lastMeasuredBaseline`).
A missing row is not looked past, so an outage cannot report one loss twice. A competitor loss is judged on what is still known
of every provider (`lastKnownRun`). Health keeps the answer in `totalPairs`,
counts it in `excludedNoRetrieval`, and leaves it out of both rates.

`detectRegressions` and `detectPersistentGaps` are correct by construction —
the first iterates the current run's rows and requires a prior CITED
observation, the second breaks a streak on any run missing the query.
Extend the histories in `packages/intelligence/test/observation-coverage.test.ts`
for every new detector. Use one scenario or property to prove a missing
observation is suppressed and the real transition still fires.

## See Also

- `packages/canonry/src/intelligence-service.ts` — DB integration layer that calls `analyzeRuns()`
- `packages/contracts/src/intelligence.ts` — DTOs for API/CLI consumers (`InsightDto`, `HealthSnapshotDto`)

### Suggestion evidence and scheduling

Compile one canonical matcher per frozen identity scope and preserve every
candidate owner of a shared alias. Count bare-add mentions unchanged; untracked,
unclassified candidates without same-answer pairing stay excluded as
`unpaired-name`, regardless of capitalization. Tracked identities and stored
direct-competitor classifications retain their meaning. Scheduling must yield
during source collection, matcher construction, and answer matching, including
answers with no matches. The API refuses oversized exact reads before analysis.
