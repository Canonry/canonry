# Compare AI crawler visits with citations and referrals

Canonry reads AI crawler visits (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot and others), AI user fetches and AI referrals from your server traffic. It also keeps the AI answers that cite your pages. `cnry traffic pages` joins these signals by page path in one read, over the same window.

Everything on this page is in the open-source Canonry (MIT). Reading stored traffic and citations calls no provider.

## The three kinds of server traffic

| Kind | What it is | Examples |
| --- | --- | --- |
| `crawler` | A bot that fetches pages to build a search index or to train a model. Classic search engines are in this kind too | GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Googlebot, Bingbot |
| `ai-user-fetch` | An AI product that fetches a page while it answers a person | ChatGPT-User, Perplexity-User |
| `ai-referral` | A visitor who arrived from an AI product | Clicks from chatgpt.com or perplexity.ai |

A **citation** is a link to your page in an AI answer's sources. Canonry gets citations from its sweeps of your tracked queries, not from your logs. A page can be crawled and never cited, and it can be cited without a crawl in the same window.

## Connect a traffic source

Connect a live source or import access-log files:

| Host | Connect with |
| --- | --- |
| Google Cloud Run | `cnry traffic connect cloud-run acme --gcp-project <id> --start-from-now` |
| WordPress | The Canonry Traffic Logger plugin, then `cnry traffic connect wordpress acme --url https://acme.example --username <user> --app-password-file <path>` |
| Vercel | `cnry traffic connect vercel acme --project-id <id> --team-id <id> --token-file <path>`. Add `--private-path /checkout` for each part of the site whose addresses hold booking or account codes |
| Cloudflare | `cnry traffic connect cloudflare acme` writes a Worker, with direct push or Queue pull delivery. With `--deploy --zone-id <id> --confirm-route --confirm-fail-open` it also deploys it, and you then attach the route by hand |
| nginx or Apache access logs | `cnry traffic import acme --file /var/log/nginx/access.log` reads Combined logs, plain text or gzip |

Live sources need credentials and some setup on the host. Read [Server-side traffic](../../skills/canonry/references/server-side-traffic.md) for the steps. `cnry traffic sources acme --format json` lists the sources and their IDs.

### Import several log files

```bash
# Import older rotated files first; stop if a file fails.
for file in /var/log/nginx/access.log.2.gz /var/log/nginx/access.log.1 /var/log/nginx/access.log; do
  cnry traffic import acme --file "$file" --format json || break
done
```

In the dashboard, open **Traffic → Connect a source → Access-log files**. Select multiple plain or gzip files, older files first, then choose **Import files**. Files run one at a time in selection order. Use **Import logs** on an existing log source to add more files. The queue lasts until the window closes; imported traffic remains saved.

Retry a failed or stopped file to finish it. Canonry skips previously imported lines. The displayed counts belong to the current attempt. The CLI also supports rerunning the same file.

If another source records the project, Canonry stages the log source. **Switching pauses the current source and removes its sync schedule.** Save any custom cadence first. Reactivating a pull source creates the default schedule if none exists. Confirm the switch in the dashboard or run `cnry traffic activate acme --source <log-source-id>`, then retry the import.

Import complete, unfiltered logs, including rotated files. A partial log still claims the span between the first and last request it reads in each hour, so live sources can leave requests missing from that file to the import. Identical lines in separately imported files can collapse as duplicates, including lines from different servers. These imports do not establish complete multi-server coverage. See the [access-log limits](../../skills/canonry/references/server-side-traffic.md#importing-an-access-log) before combining sources or servers.

## Read the page table

```bash
# Last 30 days, with separate branded and non-brand citation columns.
cnry traffic pages acme --format json

# ChatGPT evidence for one page and the pages under it.
cnry traffic pages acme --engine chatgpt --path /pricing --format json

# Content pages, ordered by organic AI-referral arrivals.
cnry traffic pages acme --path-class content --sort arrivals --format json
```

Each row shows AI crawler hits, verified AI crawler hits, classic search-engine crawler hits, AI user fetches and AI-referral arrivals. Arrivals split into organic, paid and unknown. Older arrivals recorded before the split stay in `aiReferralUnknownArrivals`. Redirect hops count separately.

An answer gives a page one citation credit even if it links to that page several times. The columns are `citedAnswers.nonBrand`, `.branded` and `.unclassified`. The report excludes mentions in the answer text.

- Both halves use whole UTC hours. `--until` includes the specified hour, or the whole day for a date alone. The response's `window.until` is the first hour **outside** the window.
- The default order starts with non-brand cited answers. Check `scope.queryClassBasis`. An active v2 plan uses frozen assignments (`plan-assignments`). An answer can count in both classes, so avoid adding the columns. Otherwise Canonry uses [brand names and aliases](../../skills/canonry/references/canonry-cli.md#brand-aliases). When the basis is `unavailable`, classified counts are `null` and answers are unclassified.
- `--engine chatgpt` narrows traffic to the engine operator's bots and referrals, and citations to its sweep providers' answers. It does not prove that a crawl caused a citation. A channel with no known representative is `null` (shown as `—` in text), not zero. Citations are also `null` when no in-scope sweep captured pages.
- Paths lose their host, query string, fragment and trailing slash; number, long hex and UUID segments become `:id`. `/pricing/` and `https://acme.example/pricing?ref=x` therefore share a row. `citedHosts` lists the cited hosts joined there.
- Follow `nextCursor` with `--cursor <value>` and the same filters until it is `null`. A changed evidence set refuses the cursor with reason `evidence-changed`; restart at the first page. The response's `pagingUntil` gives an older window for paging while sources sync. Keep the response's coverage and scope alongside exported rows.

The same read is available through `GET /api/v1/projects/acme/traffic/pages` and MCP `canonry_traffic_pages`.

## Interpret the table

- **Crawled, not cited.** When citation pages were measured, the crawls show access but the tracked answers did not link to the page. `cnry content gaps acme` names the competitors that answers cite instead, and `cnry citations urls acme --domain <competitor>` lists their cited pages.
- **Cited, not crawled in the window.** An engine can cite a page from an older crawl or from a search index. A citation does not need a crawl in the same window. If a bot never fetches the page, check that `robots.txt` lets it in.
- **Cited, no referrals.** The tracked answers linked to the page, but the recorded traffic has no AI-referral arrival. That alone does not show how many people saw the answer or whether traffic recording was complete.
- **Referrals or user fetches with no citations.** These can come from answers to queries you do not track. Look at the landing page, then track the queries people probably ask.

To see which bots read a page and the pages under it, run `cnry traffic events acme --kind crawler --path /pricing --group-by agent --format json`. To see which pages one bot read, use `--agent <bot-id> --group-by path`. The bot IDs are in `--group-by agent` output.

To see what is behind missing pages, run `cnry traffic events acme --kind crawler,ai-user-fetch --status 404,410 --group-by path,status,agent,verification --format json`. A bot marked `verified` signed its request or asked from an address its company publishes. `claimed_unverified` only says it is that bot, and scanners often do. `--operator <company>` and `--verification <state>` narrow any of these reads.

To match the page report, set `--since` to `window.since` and `--until` to one hour before `window.until`. For example, if the window ends at midnight on December 2, pass `--until 2026-12-01T23:00:00Z`. On `traffic events`, a date alone includes just that day's first hour.

## Count only verified crawlers

`aiCrawlerHits` includes requests that identify as a known bot by name alone. Anyone can copy that name. Use `aiCrawlerVerifiedHits` to count only hits that matched the operator's published IP ranges or passed [Web Bot Auth verification on Cloudflare](../cloudflare-traffic-setup.md#web-bot-auth).

```bash
cnry traffic pages acme --format json |
  jq -c '.pages[] | {path, aiCrawlerVerifiedHits, citedAnswers}'
```

Follow `nextCursor` for every page as above. Vercel does not give Canonry the client IP, so every Vercel crawler hit is unverified.

## From Claude Code or Codex

With the [Canonry plugin](../plugins.md) installed, ask:

> Use Canonry for project acme. Read traffic pages for the last 30 days, scoped to ChatGPT. Keep branded and non-brand citations separate, preserve missing measurements and traffic coverage limits, and list pages that were crawled but have zero measured citations.

The agent uses `canonry_traffic_pages` with `engine: "chatgpt"`. It can use `canonry_traffic_events` for bot details. `canonry_traffic_import` accepts bounded log-text batches; use the CLI or dashboard to stream whole files.

## Limits

- A zero traffic count does not establish a measured zero. Check `traffic.coverageStart`, `recordedThrough`, `allSourcesRecordedThrough`, `sourcesNeverSynced` and `partialFrom`; preserve warnings about older counting rules. Missing log hours also read as zero, and imports cannot prove complete coverage.
- An AI referral is an arrival counted at the server, not a GA session. Follow-on requests from the same visitor remain part of the earlier arrival. See [Server-side traffic](../../skills/canonry/references/server-side-traffic.md) for the full rules.
- Check `citations.answersPagesIncomplete` and `citations.answersPagesNotCaptured` before reporting zero citations. Partial records contribute the links Canonry captured. Answers without page capture are excluded. A zero can miss links in either group.
- Citations cover your tracked queries only. Traffic is not limited to those queries. A page with traffic and no citations can be cited for queries you do not track.
- The read is project-wide for Simple and Advanced portfolios. Advanced Property, Target and market splits are unavailable; `scope` reports that limit and the plan revision. An answer's locations are counted together.
- The page report matches citations on your own domains. An [owned URL prefix](../owned-url-prefixes.md) on a shared site such as GitHub counts in citation reports. It does not give Canonry traffic for that site. Use `cnry citations urls acme --category own` to include those links.
- Traffic rows do not record the host. `--source <id>` narrows traffic only; `--domain <own-host>` narrows citations only, including subdomains. Neither establishes that the two halves came from the same host.
