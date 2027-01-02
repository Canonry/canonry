# Architecture

Canonry tracks whether an AI answer mentions a brand and whether its sources cite the brand’s domain. It saves both observations for each query, provider and location.

## Local architecture

`canonry serve` runs the dashboard, scheduler, job runner and Aero in one Node.js process. Aero is Canonry’s built-in analyst. The CLI and [MCP clients](mcp.md) can connect from another machine.

```mermaid
flowchart TB
  user["CLI or dashboard"] --> host
  agents["Agents via MCP"] --> host
  host["canonry serve"] -->|Start a run| runner["Job runner"]
  timer["Scheduler"] --> runner
  runner -->|Check queued calendar GBP syncs after bind| timer
  host -->|Read results| db[("SQLite")]
  runner -->|Save results| db
```

One instance serves one operator or team. Projects on the same domain can share search connections. Use [separate deployments](deployment.md#tenancy-model-read-this-first) for unrelated teams.

By default, `~/.canonry/config.yaml` holds provider credentials and `~/.canonry/data.db` holds project data. Reading saved answers costs no provider credits. A new run can incur charges.

The standalone Cloud Run entry point also uses SQLite. It omits the dashboard, scheduler and job runner. Use `canonry serve` for the full engine.

Both servers use a read-only worker for large visibility reports on file-backed databases. The worker checks the project identity and computes one report at a time. Overview reads and writes still run on the server thread.

## From query to answer

A sweep asks the selected providers to answer a set of tracked queries. The [query assignments](query-visibility.md) determine what each answer measures.

```mermaid
flowchart TB
  simple["Simple project"] -->|Tracked queries| work
  advanced["Advanced Measurement"] -->|Published plan| work
  work["Query, provider and location"] --> direct["Direct request"]
  work -->|Eligible full plans only| batch["Provider batch"]
  direct --> adapter["Normalize the answer"]
  batch -->|Poll for results| adapter
  adapter --> saved[("Answer snapshot")]
```

In a Simple project, Canonry checks each answer against the project's brand names and domains. Advanced Measurement pins the published plan revision when it queues the run. Several Properties can share one answer when their query and execution context match. Results retain the Property, Target, market, provider and query class.

[Provider adapters](providers/README.md) normalize direct and batch results into the same [snapshot format](data-model.md). An answer can mention a brand and cite only a competitor. It can also cite the brand's site without naming it.

Canonry compares snapshots when you read results. It skips `not-measured` observations when it looks for citation gains or losses. For example, Local models supply answer text without a source list. Their answers still count toward mentions.

## Run lifecycle

Manual and scheduled sweeps use the same [job runner](../packages/canonry/src/job-runner.ts). Full sweeps of published plans can mix direct requests and [batches](batch-mode.md). The run stays `running` while a batch is outstanding.

```mermaid
flowchart TB
  queued --> running
  queued --> cancelled
  running --> cancelled
  running --> failed
  running --> partial
  running --> completed
  partial -->|Fill all gaps| completed
```

A sweep is `partial` if it saved answers but encountered a provider error, skipped a provider or missed a planned answer. If it saved none and recorded a failure, the sweep is `failed`.

A fill requests only the missing answers from an eligible partial sweep of a published plan. The run keeps its ID and existing answers. Check eligibility with `canonry run completeness <run-id>`. A fill requires an explicit request.

For each active API provider, a sweep submits one waiting query at a time to the shared provider gate. Each dispatch makes room for the next waiter. Concurrent projects and research requests share the same connection limits. Browser queries stay sequential to reuse their tabs.

## What happens after a run

The [run coordinator](../packages/canonry/src/run-coordinator.ts) checks the trigger, scope and coverage before it starts follow-up work.

| Work | What happens to the answers |
| --- | --- |
| Complete sweep | Canonry can generate insights, send configured notifications and wake Aero. Eligible sweeps can also start [sentiment analysis](sentiment.md). |
| Non-probe spot check or incomplete plan | Canonry keeps the answers and can send a completion notification. It skips project-wide analysis and the Aero follow-up. |
| Probe, including a slice of a published plan | You can inspect the run directly. Its answers stay out of aggregate results, notifications and Aero follow-ups. |
| Ad hoc research | A [separate runner](../packages/canonry/src/research-runner.ts) shares provider quotas and saves research results outside tracked history. |

[Aero](../skills/aero/SKILL.md) uses project tools from the MCP catalog. Canonry saves operator conversations in SQLite. Optional read-only viewer conversations stay in memory.

## Package dependencies

Each arrow points to a dependency. The [server](../packages/canonry/src/server.ts) connects the adapters and analysis code. They share the types and validation rules in `contracts`.

```mermaid
flowchart TB
  host["packages/canonry"] --> providers["Providers"]
  host --> analysis["Intelligence"]
  host --> integrations["Integrations"]
  providers --> shared["Contracts"]
  analysis --> shared
  integrations --> shared
```

Provider adapters collect AI answers. The intelligence package analyzes stored observations and generates insights.

## Crawls and integrations

- [Agent Readiness](../skills/aero/references/site-health.md) uses a separate crawl engine to record pages, links and findings. Its score describes the site independently of AI answers.
- [Search Console](google-search-console-setup.md), [Analytics](google-analytics-setup.md) and [server traffic](../skills/canonry/references/server-side-traffic.md) show search activity and visits. A citation alone provides no evidence of a visit.
- [WordPress](wordpress-setup.md) and [Webflow](webflow-setup.md) connect findings to editorial work. Each integration has its own draft and publication controls.

See the [code map](CODEMAP.md) for package boundaries and the [data model](data-model.md) for stored relationships.
