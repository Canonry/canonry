# Compare AI crawler visits with citations and referrals

Canonry reads AI crawler visits (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot and others), AI user fetches and AI referrals from your server traffic. It also keeps the AI answers that cite your pages. This guide joins them by page path. For each page you see whether AI crawlers fetched it, whether AI answers cited it, and whether people arrived from an AI product.

Everything on this page is in the open-source Canonry (MIT). Reading stored traffic and citations calls no provider.

## The three kinds of server traffic

| Kind | What it is | Examples |
| --- | --- | --- |
| `crawler` | A bot that fetches pages to build a search index or to train a model. Classic search engines are in this kind too | GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Googlebot, Bingbot |
| `ai-user-fetch` | An AI product that fetches a page while it answers a person | ChatGPT-User, Perplexity-User |
| `ai-referral` | A visitor who arrived from an AI product | Clicks from chatgpt.com or perplexity.ai |

A **citation** is a link to your page in an AI answer's sources. Canonry gets citations from its sweeps of your tracked queries, not from your logs. A page can be crawled and never cited, and it can be cited without a crawl in the same window.

## Connect a traffic source

Canonry reads traffic from four hosts:

| Host | Connect with |
| --- | --- |
| Google Cloud Run | `cnry traffic connect cloud-run acme --gcp-project <id> --start-from-now` |
| WordPress | The Canonry Traffic Logger plugin, then `cnry traffic connect wordpress acme --url https://acme.example --username <user> --app-password-file <path>` |
| Vercel | `cnry traffic connect vercel acme --project-id <id> --team-id <id> --token-file <path>` |
| Cloudflare | `cnry traffic connect cloudflare` writes a Worker, with direct push or Queue pull delivery. With `--deploy --zone-id <id> --confirm-route --confirm-fail-open` it also deploys it, and you then attach the route by hand |

Each source needs credentials and some setup on the host. Read [Server-side traffic](../../skills/canonry/references/server-side-traffic.md) for the steps. `cnry traffic sources acme --format json` lists the connected sources and their IDs.

## 1. Read the traffic and the cited pages

```bash
since=$(date -u -v-30d +%F 2>/dev/null || date -u -d '30 days ago' +%F)
cnry traffic events acme --kind crawler --group-by agent,path,status --since "$since" --limit 5000 --format json > crawler.json
cnry traffic events acme --kind ai-user-fetch --group-by path,status --since "$since" --limit 5000 --format json > ai-user-fetch.json
cnry traffic events acme --kind ai-referral --group-by path,status --since "$since" --limit 5000 --format json > ai-referral.json
for class in non-brand branded; do
  cnry citations urls acme --domain acme.example --window 30d --query-class "$class" --limit 1000 --format json > "cited-$class.json"
done
```

- `--group-by` returns totals for the whole window in `groups.entries`, one row for each combination of the fields you name. If `groups.truncated` is `true`, narrow the window.
- `citations urls --domain acme.example` lists your own pages that answers cited, one row per URL with its `answers` count. If `truncated` is `true`, page through with `--cursor <nextCursor>`.
- Branded and non-brand citations go in separate files. A branded query names your company, so a citation for it says little about how engines rank you for the category. `unclassifiedAnswers` counts answers to queries with no class, which neither file includes. `--query-class` needs a brand name or alias on the project, unless a measurement plan classifies the queries. See [Brand aliases](../../skills/canonry/references/canonry-cli.md#brand-aliases).
- The traffic window starts at UTC midnight on `$since`; the citation window is the rolling 30 days before the read, so their start times can differ by less than a day. `--window` takes `7d`, `30d`, `90d` or `all`.

## 2. Join them by path

Save this filter as `join.jq`:

```jq
def norm: sub("^https?://[^/]+"; "") | sub("[?#].*$"; "")
  | gsub("/(\\d+|[0-9a-fA-F]{16,}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?=/|$)"; "/:id")
  | if . == "" then "/" elif . != "/" then sub("/$"; "") else . end;
def search_engines: ["googlebot", "bingbot", "duckduckbot", "yandexbot", "baiduspider"];
def counted: ((.status // 200) | . < 300 or . >= 400) and ((.agent // "") | IN(search_engines[]) | not);
def hits($doc): reduce ($doc.groups.entries[] | select(counted)) as $e ({}; .[$e.path | norm] += $e.hits);
def cites($doc): reduce ($doc.urls[]) as $u ({}; .[$u.url | norm] += $u.answers);
hits($crawls[0]) as $crawl | hits($fetches[0]) as $fetch | hits($referrals[0]) as $ref
| cites($nonbrand[0]) as $nb | cites($branded[0]) as $br
| [$crawl, $fetch, $ref, $nb, $br] | map(keys) | add | unique
| map({path: ., crawlerHits: ($crawl[.] // 0), userFetches: ($fetch[.] // 0), aiReferrals: ($ref[.] // 0),
       citedNonBrand: ($nb[.] // 0), citedBranded: ($br[.] // 0)})
| sort_by(-.citedNonBrand, -.aiReferrals, -.crawlerHits, -.citedBranded)
| .[]
```

What the filter does:

- It removes the host, the query string and a trailing slash, so `https://acme.example/pricing/` and `/pricing` become one row.
- It writes number, long hex and UUID path segments as `:id`, as Canonry does when it stores traffic paths, so `/blog/2024/launch` matches the stored `/blog/:id/launch`.
- It leaves out redirects (3xx), so a visit that redirects to another path counts once.
- It leaves out classic search engines. Edit `search_engines` to keep them, or to drop other bot IDs from `--group-by agent` output.

Then run it:

```bash
jq -c -n --slurpfile crawls crawler.json --slurpfile fetches ai-user-fetch.json \
  --slurpfile referrals ai-referral.json --slurpfile nonbrand cited-non-brand.json \
  --slurpfile branded cited-branded.json -f join.jq
```

Some of the rows from the [public demo](https://custom-demo.canonry.ai/projects/summit-roofing). The data is fictional, and the demo stores only one day of traffic:

```json
{"path":"/guides/how-much-does-a-roof-replacement-cost","crawlerHits":0,"userFetches":0,"aiReferrals":0,"citedNonBrand":7,"citedBranded":0}
{"path":"/financing","crawlerHits":0,"userFetches":0,"aiReferrals":0,"citedNonBrand":6,"citedBranded":0}
{"path":"/services","crawlerHits":0,"userFetches":36,"aiReferrals":48,"citedNonBrand":0,"citedBranded":0}
{"path":"/","crawlerHits":108,"userFetches":0,"aiReferrals":0,"citedNonBrand":0,"citedBranded":0}
{"path":"/about/warranty","crawlerHits":0,"userFetches":0,"aiReferrals":0,"citedNonBrand":0,"citedBranded":12}
```

The demo's most cited page, `/about/warranty`, is cited only for the branded query `Summit Roofing warranty`. Pooled with the non-brand counts, it would rank first.

## Read the table

- **Crawled, not cited.** Engines can read the page, but answers to your tracked queries do not link to it. `cnry content gaps acme` names the competitors that answers cite instead, and `cnry citations urls acme --domain <competitor>` lists their cited pages.
- **Cited, not crawled in the window.** An engine can cite a page from an older crawl or from a search index. A citation does not need a crawl in the same window. If a bot never fetches the page, check that `robots.txt` lets it in.
- **Cited, no referrals.** People read the answer and did not click. This is common.
- **Referrals or user fetches with no citations.** AI products send people to the page from answers to queries you do not track. Look at the landing page, then track the queries people probably ask.

Check which bot did the crawling before you compare. [OpenAI documents](https://developers.openai.com/api/docs/bots) GPTBot as a crawler for model training and OAI-SearchBot as the crawler that surfaces sites in ChatGPT search. Canonry records them as separate bots under `crawler`, and it counts ChatGPT-User under `ai-user-fetch`. To compare with ChatGPT citations, look at OAI-SearchBot and ChatGPT-User, not only at GPTBot.

To see which bots read a page and the pages under it, run `cnry traffic events acme --kind crawler --path /pricing --group-by agent --since "$since" --format json`. To see which pages one bot read, use `--agent <bot-id> --group-by path`. The bot IDs are in `--group-by agent` output.

## Count only verified crawlers

The totals include `claimed_unverified` hits: requests with a known bot user agent that Canonry could not match to the operator's published IP ranges. That happens when the operator publishes no ranges, when the request has no client IP, or when the IP is outside the ranges. The bot can be real or an imitator. To count only verified hits, read the rows and filter them:

```bash
cnry traffic events acme --kind crawler --since "$since" --limit 5000 --format json |
  jq -c '[.events[] | select(.verificationStatus == "verified")]
      | group_by([.botId, .pathNormalized])
      | map({bot: .[0].botId, path: .[0].pathNormalized, verifiedHits: (map(.hits) | add)})
      | .[]'
```

If `eventRows.nextCursor` is set, run the command again with `--cursor <value>` to get the next page. Vercel does not give Canonry the client IP, so every Vercel crawler hit is unverified.

## From Claude Code or Codex

With the [Canonry plugin](../plugins.md) installed, ask:

> Use Canonry for project acme. For the last 30 days, join crawler hits, AI user fetches and AI referrals by path with the acme.example pages that AI answers cited, with non-brand and branded citations in separate columns. Give one row per path and list the pages that are crawled but never cited.

The agent reads the same data with `canonry_traffic_events` and `canonry_citation_urls`.

## Limits

- These examples use connected Cloud Run, WordPress, Vercel or Cloudflare sources. For access-log files, check the [server-side traffic reference](../../skills/canonry/references/server-side-traffic.md) and `cnry traffic --help` for the adapters supported by your installed version.
- An AI referral is an arrival counted at the server, not a GA session. Requests from one visitor to the same landing page within a minute count once. See [Server-side traffic](../../skills/canonry/references/server-side-traffic.md) for the full rules.
- Citations cover your tracked queries only. Traffic covers every visitor. A page with traffic and no citations can be cited for queries you do not track.
- The join merges hosts. Traffic rows do not record the host, and `citations urls --domain` includes every subdomain. If a subdomain such as `blog.acme.example` has its own traffic source, read that source with `--source <id>` and keep only its URLs from the citation files.
