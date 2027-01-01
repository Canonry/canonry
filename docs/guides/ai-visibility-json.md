# Track AI mentions and citations as JSON

Canonry is an agent-first, open-source (MIT) AEO operating platform. Its CLI records when ChatGPT, Claude, Gemini, Perplexity and other answer engines name your company in an answer or link to your site in its sources. It prints JSON for scripts and coding agents, and `cnry results export` writes one record per answer for a weekly report.

A **mention** is your brand name in the answer text. A **citation** is a link to your domain in the answer's sources. Canonry stores them as separate fields, because an answer can do either one without the other.

## What you need

- Node.js `>=22.23.4 <23`, `>=24.22.1 <25` or `>=26.12.1 <27`. [Installation](../site/quickstart.md) has the full steps.
- An API key for at least one answer engine, such as `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `PERPLEXITY_API_KEY`. Canonry calls each provider with your key. There is no Canonry account. See [Providers](../providers/README.md) for every option, including OpenRouter and local models.
- A running Canonry server. The CLI talks to it, and it stores every answer in a local SQLite database. `cnry start` runs it in the background.

## Set up once

Export the provider key in your own terminal, not in an agent chat. `cnry bootstrap` saves it in `~/.canonry/config.yaml`. When it creates a local API key, it prints the key, so keep its output out of chats too.

```bash
npm install -g @canonry/canonry
export OPENAI_API_KEY="<your key>"   # or ANTHROPIC_API_KEY, GEMINI_API_KEY, PERPLEXITY_API_KEY
cnry bootstrap
cnry start
cnry project create acme --domain acme.example --country US --language en
cnry query add acme "best crm for small agencies" "crm with built-in invoicing"
cnry competitor add acme rival-one.example rival-two.example
```

Track queries a buyer would ask without your brand name. Canonry classifies each tracked query as branded or non-brand, and the two classes are reported separately.

## Run the weekly job

Most commands print JSON when their output goes to a pipe or a file. `--format json` makes that explicit at a terminal too.

```bash
#!/usr/bin/env bash
set -euo pipefail
project=acme
today=$(date -u +%F)

cnry start
cnry run "$project" --wait --format json > "run-$today.json"
run_id=$(jq -r '.id' "run-$today.json")
cnry query list "$project" --format json > "queries-$today.json"
cnry results export "$project" --since "$today" --format json --output - |
  jq --arg run "$run_id" '.records |= map(select(.runId == $run)) | .recordCount = (.records | length)' \
  > "answers-$today.json"
```

`cnry start` starts the background server. If it started the server earlier, it reports that the server is already running and exits 0. If you run the server another way, such as `cnry serve`, systemd or Docker, remove that line: `cnry start` exits 1 (`DAEMON_ALREADY_RUNNING`) when a server it did not start is answering.

`--since` takes a UTC date and selects sweeps by when they were created, so the export can include an earlier sweep from the same day. The second `jq` step keeps only the records of the sweep that just ran and updates `recordCount`.

`cnry run --wait` exits with status 2 (`RUN_FAILED`) when every provider call failed, for example with an invalid API key, so `set -e` stops the script. If only some providers failed, often from a rate limit, the run ends `partial` and exits 0 with the answers it got. Check `.status` in the run file before you report. To get the missing answers, run that engine again with `cnry run acme --provider <name> --wait`, which records a new sweep. A project with a published [measurement plan](../../skills/canonry/references/canonry-cli.md#target-measurement-plans) can instead add them to the same run with `cnry run fill <run-id> --wait`, within 24 hours and while the plan is unchanged.

`--wait` also stops after 10 minutes: it exits 2 (`CLI_SYSTEM_ERROR`) and leaves the sweep running. By default Canonry sends each engine at most 10 requests a minute, so a basket of more than about 100 queries per engine outlasts the wait. For a basket that size, use the scheduled sweep below.

You can also let the server run the sweep on its own schedule. Then the script only exports, and each record's `runId` and `runCreatedAt` tell you which sweep it came from:

```bash
cnry schedule set acme --cron "0 7 * * 1" --timezone America/New_York
cnry notify add acme --webhook https://hooks.example.com/canonry \
  --events mention.lost,mention.gained,citation.lost,citation.gained
```

## Summarize the week

Branded and non-brand queries never share a denominator. A branded query names your company, so the engine was handed the answer. Pooled with category queries, it makes your brand look stronger than it is.

The export does not carry the class, so this filter joins it from `cnry query list` on `queryId`. Save it as `summary.jq`:

```jq
($q[0] | map({(.id): (.queryClass // "unclassified")}) | add // {}) as $class
| .records
| map(. + {queryClass: ($class[.queryId // ""] // "unclassified")})
| group_by([.queryClass, .provider])
| map({
    queryClass: .[0].queryClass,
    provider: .[0].provider,
    answers: length,
    mentioned: (map(select(.answerMentioned == true)) | length),
    mentionMeasured: (map(select(.answerMentioned != null)) | length),
    cited: (map(select(.cited == true)) | length),
    citationMeasured: (map(select(.cited != null)) | length)
  })
```

Then run it:

```bash
jq --slurpfile q "queries-$today.json" -f summary.jq "answers-$today.json"
```

Use `mentioned / mentionMeasured` for mention rate. If no answer was checked, report the rate as unavailable. The citation denominator (`citationMeasured`) leaves out answers from engines with no source list. On frozen measurement-plan frames, `cnry visibility-compare` also leaves out answers where the engine did not search the web; its Simple project frame counts them as misses. The export does not mark those answers, so the two cited rates can use different denominators. `unclassified` collects answers whose query has no single class, for example when the project has no brand name to match, and answers to queries removed since (`queryId: null`). Never fold them into `non-brand`.

Sample output for week 6 of the [Summit Roofing demo](https://custom-demo.canonry.ai/projects/summit-roofing). The demo uses fictional data.

```json
[
  { "queryClass": "branded", "provider": "claude", "answers": 2, "mentioned": 2, "mentionMeasured": 2, "cited": 1, "citationMeasured": 2 },
  { "queryClass": "branded", "provider": "gemini", "answers": 2, "mentioned": 2, "mentionMeasured": 2, "cited": 2, "citationMeasured": 2 },
  { "queryClass": "branded", "provider": "openai", "answers": 2, "mentioned": 2, "mentionMeasured": 2, "cited": 2, "citationMeasured": 2 },
  { "queryClass": "non-brand", "provider": "claude", "answers": 8, "mentioned": 3, "mentionMeasured": 8, "cited": 2, "citationMeasured": 8 },
  { "queryClass": "non-brand", "provider": "gemini", "answers": 8, "mentioned": 5, "mentionMeasured": 8, "cited": 3, "citationMeasured": 8 },
  { "queryClass": "non-brand", "provider": "openai", "answers": 8, "mentioned": 6, "mentionMeasured": 8, "cited": 5, "citationMeasured": 8 }
]
```

In this sweep, every branded answer names the brand. The non-brand rows show whether engines name or cite you when the buyer did not ask for you.

For a month-over-month verdict with confidence intervals, use `cnry visibility-compare`. Named and cited share of voice use non-brand queries by default. When Canonry cannot classify the queries, the shares pool all classes. Every row names the queries it counts in `queryClass`. A row marked `all`, such as `mention-rate` or `cited-rate`, pools branded and non-brand queries, so read `mention-rate-non-brand` and `cited-rate-non-brand` instead. With one sweep a week, a month holds 4 or 5 runs, and the command flags a month with fewer than 5 as `lowRunCount` because its interval is wide. `cnry visibility-stats` returns the counts behind each rate. See the [CLI handbook](../../skills/canonry/references/canonry-cli.md#aggregated-visibility-stats-cnry-visibility-stats).

## Fields in each record

`cnry results export` writes a versioned artifact (`schemaVersion: canonry.results-export/v1`) with a `records` array. Each record is one answer from one engine. These fields matter most for a report:

| Field | Meaning |
| --- | --- |
| `queryId`, `query` | The tracked query, as it read when the engine answered. `queryId` is `null` if the query was removed later |
| `provider`, `model` | The engine route and the model Canonry requested |
| `location` | The location label of the sweep. `null` when the sweep had no location, or when the engine did not apply it |
| `answerMentioned` | Whether the answer counts as a mention of the project brand. `null` means unchecked |
| `mentionIdentity` | `wrong-subject` for a namesake on a Simple project. Otherwise `null` |
| `wrongSubjectTargetKeys` | Stable Property keys excluded by wrong-subject verdicts on an Advanced portfolio. Otherwise `[]` |
| `mentionState` | `mentioned`, `not-mentioned` or `null` |
| `cited` | `true` when a source links to your domain, `false` when none does, `null` when the engine has no source list |
| `citationState` | `cited`, `not-cited` or `not-measured` |
| `citedDomains`, `citedUrls` | Every domain and URL in the answer's sources. `citedUrls` is `null` when Canonry did not capture the URLs |
| `recommendedCompetitors` | Competitor names the answer recommended |
| `answerText`, `groundingSources`, `searchQueries` | The answer, its sources and the searches the engine ran |
| `runId`, `runCreatedAt`, `runStatus` | The sweep that produced the answer |

In this answer from the same sweep, Claude named Summit Roofing but linked only to another site.

```json
{
  "runId": "demo-summit-week-6",
  "queryId": "demo-summit-query-3",
  "query": "emergency roof leak repair",
  "provider": "claude",
  "model": "claude-sonnet-demo",
  "location": null,
  "citationState": "not-cited",
  "cited": false,
  "answerMentioned": true,
  "mentionState": "mentioned",
  "mentionIdentity": null,
  "wrongSubjectTargetKeys": [],
  "citedDomains": ["homeowner-guides.example"],
  "citedUrls": ["https://homeowner-guides.example/roof-leaks/"]
}
```

Never count `null` as a miss. `answerMentioned: null` means the mention was not checked. `cited: null` means the engine has no source list to check, as with local models. A web-search answer that returned no sources is `false`.

The optional sentiment check can identify a different business with the same name. On Simple projects, `mentionIdentity: "wrong-subject"` means Canonry already set `answerMentioned` to `false`. On Advanced portfolios, `wrongSubjectTargetKeys` lists the Properties for which the answer no longer counts. The portfolio brand's `answerMentioned` is independent of those verdicts.

The check runs in the background. Export again after it finishes to pick up late verdicts. CSV exports append `mention_identity` and `wrong_subject_target_keys_json`. Older JSON exports may omit both fields.

## What it costs

Canonry is free under the MIT license. You pay each provider for the API calls it makes with your key:

- Each sweep sends every tracked query to every selected engine. 20 queries and 3 engines make 60 answers. Web search calls are billed by the provider on top of tokens.
- `cnry run preview acme --format json` shows the workload of the next sweep without starting it. To start only that sweep, pass its `previewToken` to `cnry run acme --preview-token <token> --format json`. If the workload changes, review it again.
- After a sweep, `cnry run show <run-id> --format json` reports tokens, searches and an estimated cost per provider.
- `--dispatch-mode batch` sends a provider's answers to its batch API at half the token price, and answers can take up to 24 hours. Today only Claude has a batch API. A run batches only when it is a full sweep of a published measurement plan, is not a probe, has its models frozen, and `providers.claude.batch.enabled` is `true` in `config.yaml`. See [Batch processing](../batch-mode.md).

## Limits

- Answers come from each provider's API with web search. They can differ from what a person sees in the ChatGPT or Gemini app. The ChatGPT (Browser) provider reads answers from the ChatGPT web interface in Chrome, and [Cloro](../providers/answer-services/cloro.md) returns logged-out answers for Cloro credits. See [Providers](../providers/README.md).
- A sweep is a sample of tracked queries, not every question people ask. Rerun the same queries for several weeks before you report a change.
- The CLI needs a running Canonry server. A weekly script can start one with `cnry start` and stop it with `cnry stop`.

## Use it from a coding agent

A shell agent such as Claude Code or Codex can run every command above. `--fields` keeps only the fields the agent asks for, for example `cnry runs acme --fields id,status,createdAt`. The [Canonry plugin](../plugins.md) adds the MCP tools and a skill for both agents, and [MCP setup](../mcp.md) covers other clients. `results export` is a CLI and REST command only, because a full export does not fit in a model's context. Agents that need a slice use the paginated reads.
