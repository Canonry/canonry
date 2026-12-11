# Find answers that cite a competitor and not you

Canonry keeps every AI answer it collects, with the answer text and its source links. When a tracked competitor's site is in an answer's sources and your site is not, that answer is a citation gap. This guide lists the gap queries, then prints each answer with its source URLs, from a terminal or from Claude Code or Codex.

Every command in steps 1 to 3 reads stored answers. None of them calls a provider, so they cost nothing to run. To enforce that, add `--stored-only` to a command or set `CANONRY_STORED_ONLY=1`.

## What counts as a gap

- A gap is about source links only. A competitor that the answer names but does not link to is a **mention**, not a citation. Canonry keeps the two signals apart.
- Canonry checks the competitors you track. Add them with `cnry competitor add acme rival-one.example`, which is a write and is refused in stored-only mode. `cnry competitor suggest acme --window 30d --format json` ranks other sites that appear in your stored answers.
- An engine with no source list, such as a local model, records `not-measured`. That is never a gap.

## What you need

Canonry running, with a project, tracked competitors and at least one completed sweep. [Track AI mentions and citations as JSON](ai-visibility-json.md) covers the setup.

## 1. List the gap queries

```bash
cnry content gaps acme --format json
```

The result names the latest sweep (`latestRunId`, empty when there is no completed sweep yet) and gives one row per gap query. Rows with the highest `missRate` come first. Sample from the [public demo](https://custom-demo.canonry.ai/projects/summit-roofing), with fictional data:

```json
{
  "latestRunId": "demo-summit-week-6",
  "gaps": [
    {
      "query": "roof repair contractor near me",
      "competitorDomains": ["everlast-roofing.example", "roofcraft.example"],
      "competitorCount": 2,
      "missRate": 1,
      "lastSeenInRunId": "demo-summit-week-6"
    }
  ]
}
```

How the list is built:

- It reads the project's last five runs, at any location. A sweep with `--all-locations` makes one run per location, so with three locations that is less than two sweeps.
- A query is listed when a tracked competitor was cited in its answers and your domain was not cited every time. The competitor's citation and your miss can be in different answers. Step 2 prints the answers where both happened.
- `missRate` is the share of the query's recent answers that did not cite your domain. Answers from engines with no source list are left out, and a web-search answer that returned no sources counts as a miss.
- It skips queries that read as a purchase or a navigation: queries with words such as buy, price, cost, plan, trial, login, contact, help or app, or with `.com`, `.io`, `.net`, `.org`, `.app` or `.ai` in them. The demo query `how much does a roof replacement cost` never appears here. Step 2 still covers those queries.

`cnry analytics acme --feature gaps --format json` sorts each query of the latest sweep into one citation lane, under `.gaps`: `cited`, `gap`, `uncited` or `citationNotMeasured`. Each `gap` row lists `competitorsCiting`, and `--window` sets the sweeps that `consistency.citedRuns` and `consistency.citedTotalRuns` count. Mentions have their own lanes (`mentionedQueries`, `mentionGap` and `notMentioned`).

## 2. Print the answers and their sources

```bash
run=$(cnry content gaps acme --format json | jq -r '.latestRunId')
cnry run show "$run" --format json | jq '[.snapshots[]
  | select(.citationState == "not-cited" and (.citedCompetitorDomains | length) > 0)
  | {query, provider, citedCompetitorDomains, citedUrls, captureStatus, answerMentioned, answerText}]'
```

Each item is one answer from one engine, from every tracked query in that sweep:

- `citedCompetitorDomains` lists the tracked competitors in the answer's source links.
- `citedUrls` lists the source URLs Canonry captured. When `captureStatus` is not `complete`, the list can be partial or `null`. The gap still stands, because Canonry reads citations from the engine's source list.
- `answerMentioned` tells you if the answer still named your brand.

One answer from the demo:

```json
{
  "query": "roof repair contractor near me",
  "provider": "claude",
  "citedCompetitorDomains": ["everlast-roofing.example"],
  "citedUrls": [
    "https://everlast-roofing.example/services/",
    "https://local-contractor-directory.example/roofing/"
  ],
  "captureStatus": "complete",
  "answerMentioned": false,
  "answerText": "Fictional answer.\n\nSeveral roofers in the area handle repair work.\n\n1. **Everlast Roofing**: A repair and gutter company with a large emergency crew.\n2. **RoofCraft**: A replacement contractor known for metal and shingle installs.\n\nGet two or three written estimates before you commit."
}
```

A project swept with `--all-locations` gets one run per location. List them with `cnry runs acme --kind answer-visibility --limit 10 --format json`. Each run carries its `location`. Then do step 2 for each run ID.

## 3. See which competitor pages get cited

```bash
cnry citations urls acme --domain everlast-roofing.example --window 30d --format json |
  jq '.urls[] | {url, answers, answersMentioned, providers, queries}'
```

Each row is one page on that site:

- `answers` is how many answers cited the page.
- `providers` gives that count for each engine.
- `queries` lists the queries whose answers cited it.
- `answersMentioned` counts the answers that cited the page and still named your brand.

Sample:

```json
{
  "url": "https://everlast-roofing.example/services",
  "answers": 35,
  "answersMentioned": 11,
  "providers": { "claude": 12, "gemini": 13, "openai": 10 },
  "queries": [
    { "query": "roof inspection before buying a house", "answers": 9 },
    { "query": "seamless gutter installation", "answers": 9 }
  ]
}
```

Read that page next to your own page for the same query. The answer text from step 2 shows which claims the engine took from it.

## From Claude Code or Codex

Install the Canonry plugin. It adds the Canonry MCP tools and a skill that knows the mention and citation rules.

```bash
# Claude Code
claude plugin marketplace add Canonry/canonry
claude plugin install canonry@canonry

# Codex
codex plugin marketplace add Canonry/canonry
codex plugin add canonry@canonry
```

Then ask, for example:

> Use Canonry for project acme. List the queries where a tracked competitor is cited and acme.example is not. For each of those answers in the latest sweep, show the engine, the competitor domains, every source URL and the answer text. Read stored data only. Do not start a sweep.

The agent can read the gap list with `canonry_content_gaps`, the answers with `canonry_run_get` and the cited pages with `canonry_citation_urls`. This is the same data that the commands above read. A new sweep calls the providers with your keys, and Canonry's MCP instructions tell the agent to ask you before it starts one. For other MCP clients, see [MCP setup](../mcp.md). [Codex & Claude Code](../plugins.md) covers plugin updates and the remote option.

## Limits

- Canonry checks only the competitors you track. A site you do not track can take the citation and not show here. Read `citedDomains` in `cnry results export`, or use `cnry competitor suggest`.
- `cnry content gaps` skips purchase and navigation queries and reads the last five runs. Step 2 reads every query of one sweep.
- A competitor that the answer names but does not link to is a mention. See the `mentionGap` lane of `cnry analytics acme --feature gaps`.
- One sweep is a sample. Before you act on a gap, look for it across several sweeps (`consistency` in the gaps analysis).
