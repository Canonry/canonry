# Database and scheduler design

Keep one scheduler and one SQLite file per installation. Measure the remaining stalls before moving writes. Calendar Google Business Profile syncs use atomic admission and can resume before the first worker claim.

## Where a request can wait

```text
canonry serve
  HTTP ──┬─ large file-backed visibility report ── read-only worker ──┐
         └─ ordinary reads and writes ────────────────────────────────┤
  timers ── schedule admission ── run or source lease ────────────────┤ SQLite
                                 │                                    │   WAL
                                 └─ sweep ── provider gate ── I/O ────┘
```

The [SQLite client](../packages/db/src/client.ts) uses synchronous calls and a five-second busy timeout. When another process holds the write lock, a waiting write can stall the host's event loop. In a local two-process probe, a 200 ms write lock delayed a 1 ms timer to 201–209 ms. A concurrent read took under 0.1 ms. Production frequency is unknown.

The report worker isolates large Simple and Advanced report reads. Other paths, including overview reads and writes, still share the host thread. A read transaction keeps one consistent view but can hold back WAL checkpoints. Keep its lifetime short and measure WAL growth, queue wait, worker memory and response transfer separately.

The standalone [Cloud Run API](deployment.md#standalone-cloud-run-api) opens its own local SQLite path and omits the local scheduler and job runner. Neither host supports unrelated tenants in one installation. Never start a second scheduler against the same file. One host's boot recovery can fail another's active runs.

## Existing ownership and recovery

| Owner | Contract to preserve |
| --- | --- |
| [Scheduler](../packages/canonry/src/scheduler.ts) and [run admission](../packages/api-routes/src/run-queue.ts) | One schedule per project and kind. After a successful bind, startup handles a missed due slot. Calendar answer sweeps and integration refreshes advance the occurrence inside admission. Callback-only calendar jobs can crash between advancing the schedule and starting work. |
| [JobRunner](../packages/canonry/src/job-runner.ts) | Different kinds can overlap. Simple sweeps capture inputs at dispatch. Advanced sweeps pin the plan at admission. On restart, ordinary unfinished runs fail. Interrupted fills retain saved answers on the partial parent. SEO has separate receipt recovery. |
| [Provider gate](../packages/canonry/src/provider-execution-gate.ts) | Sweeps and research share process-wide concurrency and rolling-minute limits per connection. Bounded producers control pending sweep work. Browser tab reuse stays serial. [Daily reservations](../packages/canonry/src/usage-quota.ts) survive restarts. |
| [Batch poller](../packages/canonry/src/provider-batch-poller.ts) | Resume accepted batches by upstream ID. A crash during submission leaves an unknown outcome. Never resubmit or refund uncertain spend. Cancellation keeps committed answers and blocks later ingestion. |
| [Traffic](../packages/api-routes/src/traffic-sync-lease.ts) and [sentiment](../packages/db/src/sentiment-repository.ts) | Traffic checks source ownership and generation. Sentiment leases work by owner and checks the enablement epoch. Keep both domain checks even if scheduling changes. |

## Smallest durable handoff

The [scheduler](../packages/canonry/src/scheduler.ts) commits the Google Business Profile schedule advance and queued run together. If insertion fails, the calendar slot stays due for the next check. The [server](../packages/canonry/src/server.ts) dispatches after commit. Only the [sync worker](../packages/canonry/src/gbp-sync.ts) that claims the unstarted run performs provider I/O and hands off completion.

### Restart recovery

A cron that specifies both day of month and weekday requires both to match in its timezone. For example, `0 4 1-7 * 1` runs at 04:00 on the first Monday. At startup, Canonry corrects older predictions before checking for a missed occurrence.

Cron skips missing local minutes and runs a repeated minute once at the offset selected by node-cron. A restart in the first copy of the hour still arms pending minutes in the second. Cron writes its firing timestamp to `calendar_dispatch` alongside `last_run_at`. If an older writer only changed `last_run_at` during the repeated hour, recovery skips a possible replay. A timestamp never authorizes recovery of a queued run.

After a successful bind, the existing stale-run scan checks queued calendar syncs before starting timers. One nullable digest on the schedule identifies its latest admission. It binds the schedule ID, run ID, revision, next due instant, project domain, grant identity and selected locations. A new admission replaces the old digest. No credentials are stored in SQLite.

| Event | Result |
| --- | --- |
| Restart before the worker claim | Resume the original queued run only while the schedule remains enabled and current, the next slot is in the future, and the grant and location selection still match. |
| Start fails while the server runs | Retry the same queued run once a minute while it can still resume, until ten minutes after it was queued, and only while the next retry comes before the timer's next occurrence. Then fail it, so the next occurrence starts its own run. A server that stops before then leaves the run queued for the restart row above. |
| Duplicate delivery | The conditional update requires the same project and kind, queued status, and empty start and finish timestamps. Only one worker can reach Google. |
| Crash after claim | Fail the interrupted run even if the process might have stopped before the request reached Google. Never retry an uncertain request. |
| Cancelled, superseded, unmarked or ineligible | Preserve terminal states. Close stale runs without calling Google. Manual syncs, cron jobs and data refreshes have no calendar recovery key. |

### Independent integration schedules

Each integration in `data-refresh` can run on its own timer. An enabled dedicated timer takes precedence unless both timers predate migration 237. Pausing or removing it leaves the job on the combined schedule. Migration 239 stores the kinds older schedulers never knew in `integration_schedules`. On rollback, older servers list and run only supported timers. Upgrading again restores the independent timers with their settings intact. Existing cron expressions, calendar recurrences and direct sync responses stay unchanged.

| State and event | Action |
| --- | --- |
| Google Business Profile or ChatGPT Ads and combined timers both predate migration 237 | Keep both times across edits. Recreating either timer gives the dedicated schedule precedence. |
| Due, unchanged schedule, idle integration | Advance the schedule and reserve each eligible child in one SQLite transaction. Use the live cron tick or the stored due instant for catch-up. Keep that UTC instant per project and child across edits and deletions. |
| Combined and dedicated timers due at the same UTC instant | Advance them together before dispatch. A rollback during cron jitter then sees the next occurrence. |
| Duplicate or older occurrence, or work already running | Skip that integration. Other children can proceed. |
| Newer occurrence while waiting | Keep the oldest pending request if its schedule and connection still match. Otherwise replace it with the new occurrence. |
| Another web analytics Property is ready | Recheck the schedule, active plan and connections before starting the next run. |
| Edit or pause a sibling timer | Keep pending work on its original timer. A successful reservation stamps `last_refresh_reserved_at` and `last_run_at` together, and edits preserve both. |
| Upgrade after a 7.172.0 timer fired | The old server changed only the firing time, so the reservation timestamp is missing or differs. If that time covers a pending or overdue sibling slot, skip the ambiguous dispatch. A delayed old timer can cover the following minute. The `ScheduledRefresh` warning `skip.ambiguous-legacy-dispatch` records the project, integration, due time and the other timer’s firing time. If the older server deletes that timer, SQLite keeps its firing time as a closed receipt for each surviving sibling integration. The next eligible slot runs normally. |
| Pending at restart | After binding, recheck the owning schedule, connection and selection. Resume only if they still match and the next slot is in the future. A rollback can rewrite an unchanged cron’s version, so unstarted work with a stale version is skipped on upgrade. |
| Request started, even if its result is unknown | Close the receipt on restart. Never replay the request. |

The [queue](../packages/canonry/src/refresh-queue.ts) dispatches up to three integrations per server through authenticated in-process requests. A queued response holds its place until the worker settles. GA4 and web analytics complete within their existing requests. Dedicated GBP and OpenAI Ads keep their direct run handoffs and share the same occurrence check. The guarantee covers dispatch per scheduled occurrence on one server. Manual syncs and provider-level HTTP retries remain separate.

[Traffic pulls](../packages/api-routes/src/traffic.ts) need a separate step. They create a running row inside the HTTP handler and own the source lease there. Share admission with that handler and pin the source generation before adding recovery. A schedule edit, reconnect or backfill must not allow a stale worker to commit a watermark or release its successor's lease. Add a durable occurrence record only if recovery needs several outstanding slots or an independent lease history.

## Decision gates

1. **Measure first.** In the host, record event-loop delay, synchronous statement duration, busy failures, scheduled start delay beyond deliberate spread and oldest queued work. Keep metrics operator-only and omit SQL values and user content. Replay concurrent reports, sweeps and manual edits on a temporary database. Proposed investigation threshold is p99 loop delay above 20 ms in three consecutive five-minute windows. Attribute the stalls before choosing a change.
2. **Isolate writes only if needed.** If writes account for most slow turns, shorten transactions first. If stalls persist, move one complete operation at a time to a bounded writer worker in `packages/db`. Send typed commands with revision checks, perform synchronous transactions with audit rows, then notify after commit. Preserve immediate read-after-write. A second connection still contends with unconverted writers. Avoid global timeout reductions and never retry an ambiguous commit without a receipt.
3. **Pilot the handoff independently.** Exercise crashes at each transition, duplicate ticks, disable/reconnect, cancellation and daylight-saving changes. Test lease takeover and backfill overlap before extending to traffic. Require zero duplicate admissions, stale commits or unexplained lost slots. Compare decisions in observation-only mode before switching one sync kind. To revert, drain or close queued runs, then restore the old timer and restart behavior.
4. **Revisit distributed storage only for multiple execution hosts.** PostgreSQL would need a new repository and migration path for SQLite transactions, triggers and full-text search, plus shared provider limits and fenced recovery. An external queue alone cannot supply those guarantees. Retain local SQLite and the existing API, CLI and MCP contracts throughout.
