# Track AI answers by city on one domain

Canonry tracks one website across many cities in a single project. Add each branch as a location, and a sweep asks the same queries once per location. Each answer records whether it named your brand, which of your pages it cited, and whether the engine applied the location. A cited `/locations/denver` page then tells you which branch got the link.

Everything on this page is in the open-source Canonry (MIT). You do not need a separate project or website per branch.

## What you need

- Canonry installed and running (`npm install -g @canonry/canonry`, `cnry bootstrap`, `cnry start`).
- A key for at least one answer engine that accepts a location. See [how each engine receives the location](#how-each-engine-receives-the-location).
- One project for the shared domain.
- Ideally, one page per branch at a predictable path such as `/locations/<city>`. Citations then show which branch an answer linked to.

## Add the locations

```bash
cnry project create acme --domain acme.example --country US --language en
cnry project add-location acme --label "Denver" --city "Denver" --region CO --country US
cnry project add-location acme --label "Austin" --city "Austin" --region TX --country US
cnry project locations acme --format json
```

For 30 branches, read them from a file:

```bash
# branches.csv: label,city,region
while IFS=, read -r label city region; do
  cnry project add-location acme --label "$label" --city "$city" --region "$region" --country US
done < branches.csv
```

Track queries a local buyer would ask, such as `emergency plumber open on sunday`. The location goes with the request, so you do not need to write the city into each query. To draft queries for each city, `cnry discover run acme --icp "..." --locations Denver,Austin` keeps generated suggestions inside those service areas. Discovery calls providers, so it uses API credit.

## Sweep every location

```bash
cnry query add acme "emergency plumber open on sunday"
cnry run acme --all-locations --wait --format json
```

This makes one run per location and prints them as a JSON array, each with its `id` and `location`. A project with a published [measurement plan](#many-properties-or-markets-measurement-plans) sets the locations in the plan instead, and refuses `--all-locations`.

`--wait` stops waiting after 10 minutes and exits 2, while the runs carry on. By default Canonry sends each engine at most 10 requests a minute, and every location repeats the basket, so a large basket over many locations can take longer. Then leave out `--wait` and list the runs later with `cnry runs acme`.

A recurring schedule (`cnry schedule set`) sweeps only the project's default location (`cnry project set-default-location acme Denver`), or no location if none is set. To sweep every location each week, run the command above from cron or your agent's scheduler:

```bash
# Every Monday at 07:00
0 7 * * 1  cnry run acme --all-locations --wait --format json > "$HOME/canonry/runs-$(date -u +\%F).json"
```

## Read the results by city

An answer's own `location` is `null` when its engine did not apply the location (see [the engine table](#how-each-engine-receives-the-location)). Count by the location of the run instead, so those answers stay with their city, and report how many applied it. A measurement-plan sweep has no run location, so there an answer whose engine did not apply the location cannot be placed. Keep branded and non-brand queries apart: a branded query names your company, so the engine was handed the answer.

Save this filter as `by-location.jq`:

```jq
($runs[0] | map({(.id): .location}) | add // {}) as $where
| ($q[0] | map({(.id): (.queryClass // "unclassified")}) | add // {}) as $class
| .records
| map(. + {
    sweepLocation: ($where[.runId] // .location // "none"),
    queryClass: ($class[.queryId // ""] // "unclassified")
  })
| group_by([.sweepLocation, .queryClass])
| map({
    location: .[0].sweepLocation,
    queryClass: .[0].queryClass,
    answers: length,
    locationApplied: (map(select(.location != null)) | length),
    mentioned: (map(select(.answerMentioned == true)) | length),
    mentionMeasured: (map(select(.answerMentioned != null)) | length),
    cited: (map(select(.cited == true)) | length),
    citationMeasured: (map(select(.cited != null)) | length)
  })
```

Then read the same window three ways and join them:

```bash
since=2026-12-01   # the first day to include
cnry runs acme --kind answer-visibility --since "$since" --limit 5000 --format json > runs.json
cnry query list acme --format json > queries.json
cnry results export acme --since "$since" --format json --output - > answers.json
jq --slurpfile runs runs.json --slurpfile q queries.json -f by-location.jq answers.json
```

- `location` is the run's location. A measurement-plan sweep has no single run location, so its answers use their own. Answers end up under `none` when their sweep had no location, or when a plan answer's engine did not apply it.
- Divide `mentioned` by `mentionMeasured` and `cited` by `citationMeasured`. A zero denominator means that rate is unavailable. On a portfolio these mentions refer to the portfolio brand. See [Property verdicts](ai-visibility-json.md#fields-in-each-record).
- `locationApplied` counts answers with a recorded location label. Check [how each engine receives the location](#how-each-engine-receives-the-location) before inferring that the engine used it.
- `unclassified` collects answers whose query has no single class, and answers to queries removed since (`queryId: null`). Never fold them into `non-brand`.

Sample output from the [Harbor Resorts demo](https://custom-demo.canonry.ai/projects/harbor-resorts), one domain with three locations, with `since=2026-12-01`, which covered two weekly sweeps when this guide was written. It is a measurement-plan project, and the data is fictional. The demo sets mentions and citations together, so those two columns match here. In real answers they differ.

```json
[
  { "location": "Coastal Maine", "queryClass": "branded", "answers": 24, "locationApplied": 24, "mentioned": 18, "mentionMeasured": 24, "cited": 18, "citationMeasured": 24 },
  { "location": "Coastal Maine", "queryClass": "non-brand", "answers": 24, "locationApplied": 24, "mentioned": 16, "mentionMeasured": 24, "cited": 16, "citationMeasured": 24 },
  { "location": "Key West", "queryClass": "branded", "answers": 24, "locationApplied": 24, "mentioned": 18, "mentionMeasured": 24, "cited": 18, "citationMeasured": 24 },
  { "location": "Key West", "queryClass": "non-brand", "answers": 24, "locationApplied": 24, "mentioned": 16, "mentionMeasured": 24, "cited": 16, "citationMeasured": 24 },
  { "location": "Pacific Northwest", "queryClass": "branded", "answers": 24, "locationApplied": 24, "mentioned": 18, "mentionMeasured": 24, "cited": 18, "citationMeasured": 24 },
  { "location": "Pacific Northwest", "queryClass": "non-brand", "answers": 24, "locationApplied": 24, "mentioned": 16, "mentionMeasured": 24, "cited": 16, "citationMeasured": 24 }
]
```

To see which of your pages each answer linked to, keep only your domain's URLs. The city comes from the run, as above:

```bash
jq --slurpfile runs runs.json '($runs[0] | map({(.id): .location}) | add // {}) as $where
  | [.records[] | select(.cited == true)
     | {location: ($where[.runId] // .location // "none"), query, provider,
        pages: [.citedUrls[]? | select(test("^https?://(www\\.)?acme\\.example/"))]}]' answers.json
```

In the demo, Key West answers cite `https://harbor-resorts.example/destinations/key-west/resort` and Coastal Maine answers cite `https://harbor-resorts.example/destinations/coastal-maine/resort`. An answer in one city that links to another city's page is a finding in itself.

Other reads that take a location:

- `cnry visibility-compare acme --from 2026-10 --to 2026-11 --location Denver` compares two months for one location, with confidence intervals.
- `mention.lost`, `mention.gained`, `citation.lost` and `citation.gained` webhooks name the location of each change. It is `null` when the engine did not apply the location. A Simple project still compares such an answer with earlier answers from the location its run asked from. An Advanced project leaves it out.

## How each engine receives the location

| Engine | How Canonry sends the location |
| --- | --- |
| OpenAI | An approximate `user_location` on the `web_search` tool |
| Claude | `user_location` on the web search tool |
| Perplexity | `user_location` with city, region and country on the search tool |
| Muse | An approximate `user_location` on the `web_search` tool |
| Gemini | A location clause added to the prompt text |
| Local models | A location sentence added to the prompt text |
| Exa, Cloro, DataForSEO | Country only. City and region are not sent |
| OpenRouter, Parallel, ChatGPT (Browser) | Not sent |

Canonry stores an answer with `location: null` when the location did not reach it in full: Exa, Cloro, DataForSEO, Parallel and OpenRouter answers, and answers from the first four engines when they ran no search. In a sweep without a measurement plan, ChatGPT (Browser) answers keep the sweep's location label, so `locationApplied` counts them. Canonry does not send them the location: the answer follows the browser's own location.

Each provider decides how much a location changes its search. Read the [provider guides](../providers/README.md) for the exact request each adapter sends.

## Many properties or markets: measurement plans

Some brands need different queries, pages or competitors per branch or market. A [Target measurement plan](../../skills/aero/references/portfolio-analysis.md) groups properties into markets under one domain and keeps each property's queries, pages and results apart, with a shared view across them. A published plan sets the location of each answer itself, so runs of it refuse `--location`, `--all-locations` and `--no-location`. The [Harbor Resorts demo](https://custom-demo.canonry.ai/projects/harbor-resorts) shows 12 properties in three markets. Plan commands are in the [CLI handbook](../../skills/canonry/references/canonry-cli.md#target-measurement-plans).

## What it costs

Canonry is free under the MIT license. Provider API usage grows with every location: a sweep makes queries × engines × locations answers. 10 queries, 2 engines and 30 locations make 600 answers. `cnry run preview acme --format json` previews one sweep of the default location only, so multiply its request count by the number of locations. After a sweep, `cnry run show <run-id> --format json` gives the estimated cost per provider for that location's run.

## Limits

- An API answer with an approximate location is not the same as a person using the ChatGPT app in that city. Results show how each engine answers for that location, not a ranking.
- Gemini receives the city in the prompt text, which can change the answer more than a location setting would.
- Each location is one point (a city, region and country), not a grid of coordinates inside the city.
- If branches use different names, add them as brand aliases so mentions count. See [Brand aliases](../../skills/canonry/references/canonry-cli.md#brand-aliases).
