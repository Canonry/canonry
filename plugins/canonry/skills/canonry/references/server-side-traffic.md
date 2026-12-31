# Server-side traffic (AI Visibility — Server-Side)

Server-side traffic ingestion captures **what AI engines actually do at
your site** — bots crawling pages, AI products fetching pages for users,
and AI products sending click-through arrivals. Citation data measures
**what models say** about you. The two surfaces are independent.

## When to use it

Reach for server-side traffic when an analyst or operator asks:

- *"Is GPTBot / ClaudeBot / PerplexityBot actually fetching my pages?"*
- *"Did an AI product fetch this page for a user?"*
- *"Which paths are AI engines paying attention to?"*
- *"Are users clicking through from chatgpt.com / claude.ai / etc.?"*
- *"My citation rate is fine but there's no traffic — why?"*

GA4 referrals (chatgpt.com → your site) catch click-throughs after they
land. Server logs catch the upstream bot activity AND referrals at the
edge — including arrivals GA4 missed because of cookie consent, ad
blockers, or analytics gaps.

## Reviewing suspicious referral bursts

Run `canonry traffic referral-assessment <project> --start-date YYYY-MM-DD
--end-date YYYY-MM-DD --format json`, or call MCP
`canonry_traffic_referral_assessment`. This reads stored evidence only.

The response preserves raw counts, separates redirects and subresources, and
flags candidate groups: one source, product, normalized path and UTC hour each.
A separate adjusted estimate subtracts those candidates from countable hits.
Legitimate peaks can qualify and small automated bursts can escape the rule.
`--burst-threshold` changes the default 100-hit review trigger; the default has
not been calibrated against live traffic distributions.

Server counts are arrivals, not GA sessions or verified people. A request
whose referer is outside the site (the AI engine's page, or none) is an
arrival; requests from one visitor (IP and user agent) to the same landing
page within a minute count once. A later page, asset or API call whose same-site
referer still carries the engine's utm belongs to that visitor's arrival from
the same engine for 30 days, in any sync or push, even one that reaches
Canonry before the landing does. It counts as the arrival only when the
visitor had none from that engine in those 30 days: a site whose pages a cache
serves before the logs see them shows nothing else, so a second click from
the same engine within 30 days is not counted there. Hours stored before Canonry 7.87.2
counted every later minute of a visit as another arrival and read high;
hourly rows keep no visitor, so they cannot be corrected. Normalized paths
can combine pages; multiple sources can overlap. No Property, Target or
market attribution is available. These limits apply equally to Simple and
Advanced portfolios.

The observed server/GA quotient, rounded to 2 decimals, uses
dimension-deduplicated GA sessions, but complete matching coverage and the GA
reporting timezone remain unknown. GA reads observed zero only when the window
lies inside the latest GA sync window and that sync stored no AI row for it;
otherwise absent GA rows are missing, never zero.
The silent `report.ai-referral-bursts` doctor advisory warns
(`report.ai-referral-bursts.bursts`) only when threshold-qualified bursts exist
to review; otherwise it passes (`no-bursts`) with these coverage limits in its
details. It skips a project whose traffic sources are all archived.
A high quotient does not confirm automation, and this diagnostic does not
replace GA or change the raw traffic totals.

## Architecture

Canonry stores the shared traffic evidence in these tables.

| Table | What's in it |
|---|---|
| `crawler_events_hourly` | One row per `(project, source, hour, bot, verification, path, status)` — bot crawls rolled up by hour |
| `ai_user_fetch_events_hourly` | One row per `(project, source, hour, bot, verification, path, status)` — user-initiated AI fetches rolled up by hour, excluding likely fake requests |
| `ai_user_fetch_likely_fake_hourly` | One row per `(project, source, hour, bot, first trust reason)` — requests that claimed a user-triggered agent but were judged likely fake |
| `agent_scanner_clients` | One row per `(project, source, client)` — the latest run of scanner probes from one IP (stored as a keyed hash), kept two days so a burst split across batches is still recognized |
| `journey_visitor_aliases` | One row per `(project, alias key)` — a visitor key found to be another visitor seen from a new IP (same AI-tagged page, same browser, within 5 seconds); requests under the alias key are kept under that visitor. Both are keyed hashes, never an IP |
| `ai_referral_events_hourly` | One row per `(project, source, hour, product, source_domain, evidence_type, landing_path, status)` — click-through arrivals rolled up by hour; a visitor's later same-site requests are not arrivals |
| `ai_referral_visitors` | Recent AI arrivals by project, source, and visitor key. The key hashes the IP address, user agent, and engine to group follow-up requests across batches. |
| `raw_event_samples` | Bounded forensic samples for spot checks. Source writes plus a startup/daily global sweep enforce 30-day retention; Cloudflare also uses a per-source, per-hour cap |
| `traffic_log_import_hours` | One row per `(project, UTC hour)` an import read — fingerprints of the access-log lines already imported, so a line imported again is never counted twice, and the span of the hour the log covered, which a pulled source leaves to the log |

Each `traffic_sources` row is one server-log integration for a project.
Adapters today:

| Adapter | Transport | Source | Best for |
|---|---|---|---|
| [`cloud-run`](#connecting-a-cloud-run-source) | Pull | GCP Cloud Run request logs via Logging API | Any service running on Cloud Run |
| [`wordpress`](#connecting-a-wordpress-source) | Pull | Canonry Traffic Logger REST endpoint | WordPress sites where you control wp-admin |
| [`vercel`](#connecting-a-vercel-source) | Pull | Vercel project logs via the Vercel API | Sites deployed on Vercel |
| [`cloudflare`](#connecting-a-cloudflare-source) | Direct push or Queue pull | A zone Worker selects edge events; Canonry either receives them directly or pulls them from Cloudflare Queues | Sites whose public traffic passes through Cloudflare |
| [`generic-log`](#importing-an-access-log) | Import | nginx or Apache access-log files sent with `traffic import` | Sites on any other host, or log history from before a source was connected |

Future adapters slot in by implementing the same contract.
Cloud Run, WordPress, Vercel, and Cloudflare Queue sources pull during
`traffic sync`. Cloudflare direct push sends selected events from its Worker
and does not use `traffic sync`. A `generic-log` source receives only what
`traffic import` sends.

## Connecting a Cloud Run source

For an approved MCP connection, call `canonry_traffic_connect_cloud_run`
with the Canonry project and `request.gcpProjectId`. Include the approved
`serviceName` and `location`. The server can use a service account saved
for that exact target. If it returns `cloud-run-credential-required`,
give the operator the returned `dashboardUrl`. It opens the requested target
for private key upload. On older instances, open the returned `dashboardPath`
at the Canonry dashboard address. Keep the key out of chat.
New keyless MCP connections start collecting at connection time. Set
`request.startFromNow` to false only for an approved historical import.
The CLI option `--start-from-now` starts a new source at connection time.
Read `canonry_traffic_sources_list` to verify the source.

```bash
# 1. Create a service account in the Cloud project that hosts the Cloud Run
#    service. Grant it `roles/logging.viewer`. Download the JSON key.

# 2. Connect from cnry CLI:
cnry traffic connect cloud-run <project> \
  --gcp-project <gcp-project-id> \
  --service-account-key <path/to/key.json>

# 3. (Optional) narrow to a specific service or location:
cnry traffic connect cloud-run <project> \
  --gcp-project <id> \
  --service-account-key <path> \
  --service my-service-name \
  --location us-east1
```

Omit `--service-account-key` to use the saved key for the same target.
Credentials are stored in `~/.canonry/config.yaml` (not the DB). The
canonical key lives only on the host that runs `cnry serve`. The
sync flow does NOT echo the private key back in any response.

## Connecting a WordPress source

The WordPress adapter pulls events from the **Canonry Traffic Logger**
WordPress plugin, which is PHP-only: it captures non-admin GET page-loads
**that reach PHP** and exposes a paginated REST endpoint protected by an
Application Password. It has no browser-side capture path.

> **Cache blind spot.** Cache-served requests never execute PHP, so they
> produce no plugin event. A full-page cache (LiteSpeed, WP Rocket, W3 Total
> Cache, WP Super Cache) or any CDN can therefore make the source look active
> while real page views, AI crawlers, and live AI user-fetches such as
> `Claude-User` and `ChatGPT-User` go uncounted. To use this source for
> AI-agent traffic, bypass **every** cache layer for the selected AI user
> agents, or capture from access/edge logs instead.

**Which user-agents to exclude from the cache** (enter them as described in
"Entering the list" below):

```text
GPTBot
OAI-SearchBot
OAI-AdsBot
ChatGPT-User
openai-mcp
ClaudeBot
Claude-
anthropic-ai
PerplexityBot
Perplexity-User
ShapBot
Shap-User
Google-Agent
Google-GeminiNotebook
Google-NotebookLM
Google-CloudVertexBot
Bytespider
Applebot
meta-externalagent
meta-webindexer
meta-externalfetcher
CCBot
cohere-ai
Diffbot
MistralAI-User
MistralAI-Index
MistralAI-Training
MistralBot
DeepSeekBot
xAI-Bot
Grok-Bot
GrokBot
YouBot
ExaSearchBot
DuckAssistBot
Amazonbot
Amzn-SearchBot
Amzn-User
```

This list mirrors Canonry's current classifier: answer-engine user-fetch,
crawl, search, and training agents for which WordPress has no cache-independent
measurement surface. `ClaudeBot` covers Anthropic's unhyphenated core crawler;
`Claude-` covers its hyphenated agents (Claude-SearchBot, Claude-User,
Claude-Agent) and any it names later. Do NOT add traditional search agents
`Googlebot`, `bingbot`, `DuckDuckBot`, `YandexBot`, or `Baiduspider`: caching
helps them crawl efficiently, and the important Google/Bing crawl evidence is
available through their webmaster tools.

**Entering the list.** Each cache plugin matches entries differently. A wrong
format fails silently: the agent keeps receiving cached pages and the plugin
never sees it.

- **LiteSpeed Cache** (Cache → Excludes → "Do Not Cache User Agents") and
  **W3 Total Cache** (Performance → Page Cache → Advanced → "Rejected user
  agents"): paste the list as-is, one per line. Both match case-insensitively
  anywhere in the user agent.
- **WP Rocket** ("Never Cache User Agent(s)"): paste the WP Rocket list
  below. WP Rocket's `.htaccess` rule only matches user agents that *start*
  with an entry, and most AI agents' user agents start with `Mozilla/5.0`, so
  plain entries keep receiving cached pages on Apache and LiteSpeed servers.
  The `(.*)` prefix matches anywhere in the user agent. Keep the casing shown,
  because WP Rocket's PHP check is case-sensitive. Use this form only in WP
  Rocket: the other plugins read `(.*)` as literal text.
- **WP Super Cache**: its "Rejected User Agents" setting only stops these
  agents from creating cache files; it still serves them existing cached
  pages. In **Simple** delivery mode, add the WP Super Cache snippet below to
  `wp-config.php`, above the `/* That's all, stop editing! */` line. **Expert**
  delivery mode serves cached files from `.htaccess` before PHP runs and has
  no user-agent bypass: switch to Simple, or capture from access/edge logs.

**WP Rocket list:**

```text
(.*)GPTBot
(.*)OAI-SearchBot
(.*)OAI-AdsBot
(.*)ChatGPT-User
(.*)openai-mcp
(.*)ClaudeBot
(.*)Claude-
(.*)anthropic-ai
(.*)PerplexityBot
(.*)Perplexity-User
(.*)ShapBot
(.*)Shap-User
(.*)Google-Agent
(.*)Google-GeminiNotebook
(.*)Google-NotebookLM
(.*)Google-CloudVertexBot
(.*)Bytespider
(.*)Applebot
(.*)meta-externalagent
(.*)meta-webindexer
(.*)meta-externalfetcher
(.*)CCBot
(.*)cohere-ai
(.*)Diffbot
(.*)MistralAI-User
(.*)MistralAI-Index
(.*)MistralAI-Training
(.*)MistralBot
(.*)DeepSeekBot
(.*)xAI-Bot
(.*)Grok-Bot
(.*)GrokBot
(.*)YouBot
(.*)ExaSearchBot
(.*)DuckAssistBot
(.*)Amazonbot
(.*)Amzn-SearchBot
(.*)Amzn-User
```

**WP Super Cache snippet** (`wp-config.php`):

```php
// Canonry Traffic Logger: don't serve cached pages to AI agents, so the plugin records their visits.
if ( isset( $_SERVER['HTTP_USER_AGENT'] ) && preg_match( '/GPTBot|OAI-SearchBot|OAI-AdsBot|ChatGPT-User|openai-mcp|ClaudeBot|Claude-|anthropic-ai|PerplexityBot|Perplexity-User|ShapBot|Shap-User|Google-Agent|Google-GeminiNotebook|Google-NotebookLM|Google-CloudVertexBot|Bytespider|Applebot|meta-externalagent|meta-webindexer|meta-externalfetcher|CCBot|cohere-ai|Diffbot|MistralAI-User|MistralAI-Index|MistralAI-Training|MistralBot|DeepSeekBot|xAI-Bot|Grok-Bot|GrokBot|YouBot|ExaSearchBot|DuckAssistBot|Amazonbot|Amzn-SearchBot|Amzn-User/i', $_SERVER['HTTP_USER_AGENT'] ) ) {
	define( 'WPSC_SERVE_DISABLED', true );
}
```

> **1.1.0 -> 1.1.1 measurement boundary.** Plugin 1.1.0 briefly added a
> JavaScript beacon to recover browser/referral page views served from cache.
> Plugin 1.1.1 removes it and returns to PHP-only capture. This intentionally
> means cache-served browser referrals can again be absent even when GA4
> reports sessions; neither version made cache-served crawler requests visible
> to PHP. Annotate the upgrade time, do not interpret a trend spanning it as
> like-for-like traffic, and purge HTML from both the WordPress cache and every
> outer CDN. A temporary `/wp-json/canonry/v1/pv` compatibility route returns
> `204` for scripts stranded in old cached HTML, but never records an event.

```bash
# 1. Download the latest Canonry Traffic Logger release zip from GitHub.
#    GitHub publishes a zip for each new plugin version.
#    In wp-admin, upload and activate it under Plugins → Add New → Upload Plugin.

# 2. In wp-admin, create an Application Password for the operator user:
#    Users → Profile → Application Passwords. Copy the generated password.

# 3. (Optional) Adjust settings at Settings → Canonry Traffic Logger:
#    - Retention window: clamps to 7-365 days, default 90.
#    - "Behind a proxy or CDN": enable this when the site sits behind
#      Cloudflare or another reverse proxy, so the real visitor IP
#      (needed to verify AI-bot hits) is read from forwarded headers
#      rather than the proxy's edge address.
#    The page also shows the current event count and oldest event.

# 4. Connect from cnry CLI:
cnry traffic connect wordpress <project> \
  --url https://example.com \
  --username admin \
  --app-password "xxxx xxxx xxxx xxxx xxxx xxxx"
```

What the events table looks like (mirrors the TS
`WordpressTrafficEventPayload`):

| Column | Meaning |
|---|---|
| `observed_at` | ISO 8601 UTC timestamp with millisecond precision |
| `method`, `host`, `path`, `query_string` | Split `REQUEST_URI` parts |
| `status` | HTTP response status code |
| `user_agent`, `referer` | Headers as captured at request time |
| `remote_ip` | Client IP address (IPv4 or IPv6), or empty when none was captured |

The plugin auto-prunes events older than the retention window (default
90 days) once per day via WP-Cron. Operators who want a different
window change it in `Settings → Canonry Traffic Logger`.

### WordPress incremental-window safety

Each incremental WordPress sync uses one fixed half-open `[since, until)`
window. A fresh source, or an idle source without an explicit
`--since-minutes`, starts with a 365-day horizon, matching the plugin's
maximum configurable retention. A site configured for less retention simply
returns its available tail. If the window needs more than one capped drain,
Canonry persists both its lower and upper bounds with the continuation cursor
and retries that exact interval until the plugin reports it is terminal. It
then advances the normal watermark. Every returned event is validated against
the requested interval; an older or custom extension that ignores `since` or
`until` fails closed before any rollup is written. Update that extension to a
bounded-window-capable Canonry traffic logger before syncing again.

Do not run generic replace-mode backfill for a WordPress source. The plugin
prunes retained events and cannot prove that it covers every bucket a replace
transaction would delete, even when no continuation is pending. Canonry
rejects that generic path universally. Keep existing rollups intact. Once a
skipped span cannot be recovered, record it with
`cnry traffic declare-gap <project> --source <id>`: the span goes into the audit
log, the unrecovered marker clears, and the `traffic.sync-lag.unrecovered-skip`
doctor check stops failing. Mention the gap before reporting a historical trend
across it.

After upgrading from the former unbounded WordPress sync, a source with an old
continuation cursor is intentionally rejected rather than guessed at. Keep its
schedule paused, record the ambiguous historical span, then use the explicit
reset below to start fresh. Reset stops future replay; it does not repair past
rollups. Generic WordPress replace-mode backfill remains unavailable until a
retention-aware repair can establish coverage.

Reconnecting with a different WordPress `baseUrl` archives the old source and
creates a fresh one. Its existing rollups and any unrecovered marker remain
with the old lineage rather than mixing with the new endpoint's traffic.

## Connecting a Vercel source

The Vercel adapter pulls per-request logs from the Vercel API for a
specific project + environment. Logs are filtered by canonical domain
before classification so a multi-tenant Vercel project only surfaces
hits for the tracked site.

```bash
# 1. In the Vercel dashboard, create a token with read access to the
#    target team (Settings → Tokens → Create). Note the team ID
#    (Settings → General → Team ID) and the Vercel project ID
#    (Project → Settings → General → Project ID).

# 2. Connect from cnry CLI:
cnry traffic connect vercel <project> \
  --project-id prj_xxxxxxxx \
  --team-id   team_xxxxxxxx \
  --token     <vercel-token>            # or: --token-file <path>

# 3. (Optional) scope to a specific environment (default: production):
cnry traffic connect vercel <project> \
  --project-id prj_xxx --team-id team_xxx --token ... \
  --environment preview
```

Credentials live in `~/.canonry/config.yaml` under `vercelTraffic:`,
mirroring the cloud-run / wordpress blocks. The adapter classifies bot
crawls + AI-referral arrivals into the same `crawler_events_hourly` /
`ai_referral_events_hourly` tables — downstream commands
(`cnry traffic events / sources / status`) are source-agnostic.

### Private pages

A booking reference or account id in a page address (`/checkout/QX7RT2`) can
be too short for the automatic masking of tokens and emails. Before you connect
a site with a checkout, booking or account area, name its path prefixes:

```bash
cnry traffic connect vercel <project> \
  --project-id prj_xxx --team-id team_xxx --token-file <path> \
  --private-path /checkout --private-path /account \
  --private-path /api --private-path /api/checkout/finalize
```

- A request below a prefix is stored as `<prefix>/*`, in counts, samples and
  journeys alike. The visit still shows that checkout was reached. Of the query,
  only `utm_*` is stored. Ad and social click ids are read to tell where the
  visit came from. The same detail is taken out of a referer.
- A prefix covers whole names: `/checkout` covers `/checkout/QX7RT2` and
  `/checkout.json`, not `/checkout-tips`. Name each language's copy too
  (`/es/checkout`). Write names unescaped (`/café`, not `/caf%C3%A9`).
- The longest prefix wins. Above, the call that completes a booking stays its
  own step and every other `/api` call is `/api/*`.
- A scanner's request below a prefix is stored as `<prefix>/*/.probe`, so it
  still counts as likely fake. A page's own background call can appear as
  `<prefix>/*/cdn-cgi`.
- Vercel's logs have no IP address, so two AI arrivals close together on the
  same browser version count once when they land below the same prefix.
- A reconnect without the option keeps the list. A new list replaces it, and
  `--clear-private-paths` removes it.
- **Set the list before the first sync.** It applies to requests pulled from
  then on. A `traffic backfill` replaces the hourly counts and samples it can
  still read from Vercel's logs. It does not clean AI visitor journeys, which
  stay until their retention ends, or hourly counts older than Vercel's logs.
- Vercel itself keeps the full addresses in its own logs.

### Vercel first-sync window (gotcha)

A new Vercel source captures **only going-forward traffic** by default.
`cnry traffic connect vercel` seeds `lastSyncedAt = NOW` so the first
scheduled sync uses a tight window inside Vercel's ~14-day
`request-logs` retention. Without this, the first sync would fall back
to a 30-day window, exceed retention, and throw — leaving the source
permanently stuck.

Run `cnry traffic backfill <project> --source <id> --days N` (capped at
~14 to stay inside retention) if you need any of the pre-connect
history. It's an explicit operator action; the connect flow never pulls
it implicitly.

A backfill holds the source's sync lease until it finishes, however long the
pull takes. Scheduled syncs for that source skip while it runs and resume
from the same watermark afterwards, so nothing commits into the window the
backfill replaces. A backfill requested while a sync is running returns
`OPERATION_IN_PROGRESS`; retry when that sync ends. A reset, reconnect or
deactivation during a backfill stops it within a minute: it releases the
source, stops pulling, and fails without writing. The CLI stops waiting
after 5 minutes, but the run continues on the server: follow it with
`cnry runs <project> --kind traffic-sync`.

## Connecting a Cloudflare source

Both Cloudflare modes run the same small ES-module Worker on the site's exact
zone route. It applies a broad AI filter and delivers selected edge events in
`ctx.waitUntil()`. The origin response remains independent from filtering,
scheduling, and delivery errors. Both modes use the same
`CloudflareEdgeEventBatch`, normalizer, classifier, receipts, and rollups.

- `direct-push` sends a signed batch to a public Canonry HTTPS receiver.
- `queue-pull` sends the batch to a Cloudflare Queue. The single-team Canonry
  server pulls and acknowledges it through the Cloudflare Queues HTTP API.

The adapter does not pull Cloudflare analytics or request logs.

```mermaid
flowchart LR
  request["Site request"] --> worker["Canonry Cloudflare Worker"]
  worker --> origin["Existing origin or Pages site"]
  origin --> response["Unchanged site response"]
  worker -. "direct-push" .-> ingest["Canonry public HTTPS ingest"]
  worker -. "queue-pull" .-> queue["Cloudflare Queue"]
  queue --> pull["Canonry scheduled pull"]
  ingest --> classify["Shared receipt and traffic pipeline"]
  pull --> classify
  classify --> rollups["Hourly crawler, user-fetch, and referral rollups"]
```

### Setup flow

1. Create or select a Canonry project with one exact canonical hostname.
2. Choose delivery: direct push needs a stable public Canonry HTTPS URL outside
   the site route; Queue pull needs a pre-created Queue and HTTP pull consumer.
3. Authenticate Wrangler with the Cloudflare account that owns the zone.
4. Inspect existing Worker routes for the exact canonical hostname.
5. **Size the request volume** (see below) and decide whether an
   asset-exclusion route is needed.
6. Run the local Cloudflare connect command with `--deploy`.
7. Attach the printed route in Cloudflare and set it to **Fail open** — it
   defaults to OFF.
8. Attach the asset-exclusion route if step 5 called for one.
9. For Queue pull, activate the source if it was staged. Check the project's
   `traffic-sync` schedule. Shorten the interval if a backlog builds.
   Direct push needs no schedule.
10. Send the smoke requests and run the Canonry doctor.

A full operator walkthrough with copy-paste commands lives in
`docs/cloudflare-traffic-setup.md`.

### Current support boundary

Both modes currently target one local, single-team `canonry serve` instance.
The Queue consumer is not a multi-tenant Cloudflare control plane. The CLI and
server must read the same `~/.canonry/config.yaml` credential store. Direct
push requires a stable public HTTPS receiver; Queue pull does not.

The Cloud Run `apps/api` service has no Cloudflare credential store.
Therefore, `apps/api` cannot retain direct-push bearer/HMAC values or the
Queue API token.

CAUTION: Use one authoritative server-traffic source for the canonical site.
Connecting any adapter while a sibling source is active creates or keeps a
paused staged source. `canonry traffic activate` validates the target's local
credential, atomically pauses every sibling, and moves or removes the one
traffic-sync schedule. Overlapping adapters outside this cutover can still
double-count project totals.

### Expose the Canonry receiver (direct push only)

Complete the local dashboard setup and set its password before you expose
Canonry. A tunnel makes the loopback server reachable from the public Internet.

Use a named Cloudflare Tunnel or another stable reverse proxy:

```text
https://canonry-ops.example.net
  -> stable tunnel or reverse proxy
  -> http://127.0.0.1:4100
```

Then complete these steps:

1. Back up `~/.canonry/config.yaml`.
2. Set `publicUrl` to the external Canonry URL.
3. If Canonry uses a base path, include that path in `publicUrl`.
4. Restart `canonry serve`.
5. Send an unsigned request to the ingest path from the public Internet.
6. Make sure that the response status is `401`.

```yaml
publicUrl: https://canonry-ops.example.net
```

```bash
CANONRY_PUBLIC_URL=https://canonry-ops.example.net

curl -sS -o /dev/null -w '%{http_code}\n' \
  -X POST -H 'content-type: application/json' --data '{}' \
  "${CANONRY_PUBLIC_URL%/}/api/v1/projects/<project>/traffic/cloudflare/ingest"
```

The `401` response proves that the request reached Canonry's transport
authentication. A `403` can mean that Cloudflare Access or a WAF rule blocked
the request first. Exempt only the exact ingest path from interactive
challenges. Keep the rest of Canonry behind its normal access controls.

Do not use a random TryCloudflare URL for production. The Worker stores the
ingest URL at deployment time. If a temporary URL changes, rerun connect and
redeploy the Worker.

The public URL is the Canonry receiver, not the tracked site. Use a different
hostname from the generated Worker route. Do not add credentials, a query, or
a fragment to this URL.

### Prerequisites and route preflight

1. Install a current Wrangler release.
2. Run `wrangler login`.
   If Wrangler lists multiple accounts, pass the exact `--account-id`.
3. Run `wrangler whoami` to get the account ID.
4. Get the zone ID from the Cloudflare zone Overview page.
5. Make sure that the zone belongs to the selected account.
6. Make sure that Cloudflare proxies the canonical hostname in DNS.
7. Inspect every Worker route that overlaps the canonical hostname. Cloudflare
   uses the most-specific matching route. Record any excluded path coverage.
8. Make sure that `<canonical-host>/*` is unclaimed. If a more-specific route
   must remain, integrate Canonry there or accept that those paths are absent.
9. If another Worker owns the catch-all route, stop. Integrate Canonry into that
   Worker instead of attaching a second Worker.
10. Review the account request volume. A route invokes the Worker for every
   matching request. The filter does not reduce Worker invocations.

### Sizing the route before you attach it

"Review the account request volume" is not a judgement call. Compute it:

```
sessions/day  x  pageviews/session  x  SAME-ORIGIN requests/pageview
```

Only same-origin requests count. Assets on a third-party CDN never reach the
zone and never invoke the Worker. Count them on one real page:

```bash
curl -s https://<host>/ \
  | grep -oE '(src|href)="/[^"]+\.(js|css|woff2?|png|jpg|svg)"' | wc -l
```

A JavaScript app will exceed the Workers Free allowance (100,000 requests/day,
account-wide) by a wide margin, because the HTML is one request and the bundle
is dozens. Measured on a Nuxt storefront: 7,238 sessions/day and 27 same-origin
`/_nuxt/*` assets per page projected 200k-400k/day, and the deployed Worker
logged 958 invocations in 4 minutes (~345k/day). Images were on
`cdn.shopify.com` and cost nothing.

Attach an asset-exclusion route unless the site is server-rendered with few
same-origin assets, or the account is on Workers Paid.

### Excluding static assets from the route

A route with no Worker assigned bypasses Workers on that path. Cloudflare's
most-specific-match rule lets an asset route override the broader Canonry
route. This reduces invocations while retaining page traffic; requests to the
excluded asset paths are intentionally absent from Canonry's evidence.

Use the zone's route management or the [Workers Routes API](https://developers.cloudflare.com/api/resources/workers/subresources/routes/methods/create/)
to create the exclusion. For a Nuxt site, the route creation payload is:

```json
{"pattern":"<host>/_nuxt/*"}
```

Replace `<host>` with the canonical hostname and omit `script` so no Worker is
assigned. Verify the saved route has the intended pattern and no Worker. Keep
the broader `<host>/*` route assigned to the Canonry Worker. Other asset
prefixes include `/_next/*` for Next.js, `/assets/*`, `/static/*`, and `/build/*`.
See [Cloudflare's route matching rules](https://developers.cloudflare.com/workers/configuration/routing/routes/#matching-behavior).

**The Worker's own "Domains and Routes" tab cannot do this.** That screen only
attaches routes TO that Worker, so adding the asset path there routes assets
INTO the Worker. Asset exclusion must leave the Worker unassigned, using zone
route management or the API above.

### Verify the route's fail mode

For a Worker used only to collect traffic, configure the route to **fail open**.
Cloudflare then bypasses the Worker if the Free account exhausts its daily
request allowance; fail closed returns a Cloudflare `1027` error page. This
keeps the origin available while traffic collection is interrupted. A Worker
that also enforces security needs its own fail-mode decision.

In the Cloudflare dashboard, inspect the corresponding route and set its fail
mode to open, then reopen it to confirm the saved setting. The API's
`request_limit_fail_open` field represents this route setting; verify it is
`true` when inspecting route state. Do not infer the setting from a successful
deployment. See [Cloudflare's daily request limits and route fail modes](https://developers.cloudflare.com/workers/platform/limits/#daily-requests).

API route changes require `Zone | Workers Routes | Edit` permission.

```bash
npm install -g wrangler@latest
wrangler login
wrangler whoami
```

Canonry does not pass a `--profile` option to Wrangler. Wrangler uses the auth
profile that is active for the current directory, or its default profile. If
you use named profiles, activate one before you run Canonry:

```bash
wrangler auth list
wrangler auth activate <profile> .
wrangler whoami --json
```

The project must already exist. Use a bare public hostname such as
`www.example.com` for its canonical domain. `--zone-id` is mandatory with
`--deploy`. You can omit `--account-id` when the active profile has one account.

The generated route covers only the project's exact canonical hostname. It
does not also cover `www` or the apex. Test and redirect the other hostname
separately.

A Worker Route can run in front of a Cloudflare Pages custom domain. If the
origin is another Worker, use a Custom Domain or integrate Canonry into that
Worker. A same-zone Worker Route cannot be the target of `fetch()`.

Workers Free includes 100,000 requests per account each day. The quota
resets at midnight UTC. A fail-closed route returns Cloudflare error 1027
after the account exhausts this quota. A fail-open route bypasses the
Worker and keeps the origin available. See [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/).

Free-plan classification uses user-agent, referer, and UTM evidence. Granular
`request.cf.botManagement` scores require the Enterprise Bot Management add-on.

### Generate or deploy direct push

```bash
# Generate secret-free worker.js and wrangler.toml in
# ./canonry-cloudflare-<project-slug>:
cnry traffic connect cloudflare <project> \
  --delivery-mode direct-push \
  --zone-id <cloudflare-zone-id> \
  --account-id <cloudflare-account-id>

# Deploy only the Worker after the route preflight.
# Both safety acknowledgements are mandatory:
cnry traffic connect cloudflare <project> \
  --delivery-mode direct-push \
  --zone-id <cloudflare-zone-id> \
  --account-id <cloudflare-account-id> \
  --deploy --confirm-route --confirm-fail-open

# Optional artifact directory / source label:
cnry traffic connect cloudflare <project> \
  --display-name "Cloudflare · production" \
  --output-dir ./infra/canonry-cloudflare
```

`--confirm-route` acknowledges that you inspected the exact route.
`--confirm-fail-open` acknowledges that you will configure the required route
toggle. Canonry does not persist these flags. Neither flag changes Cloudflare.

The command prints the source ID, artifact directory, and manual route steps.
Keep the source ID for the acceptance test and later diagnosis.

With `--deploy`, Canonry checks Wrangler before it connects the source. The
preflight uses `--dry-run --secrets-file ... --strict` to parse and bundle
representative generated artifacts. An incompatible Wrangler stops this step
before Canonry changes state. The generated `[secrets].required` table is an
[official Wrangler safety check](https://developers.cloudflare.com/changelog/post/2026-03-24-secrets-config-property/);
it does not contain secret values.

The generated TOML never declares `[[routes]]`. Thus, Wrangler deploys the
Worker without placing it on production traffic. After deployment, open
Cloudflare Dashboard and complete these steps:

1. Open **Workers & Pages → Overview** and select the generated Worker.
2. Open **Settings → Domains & Routes → Add → Route**.
3. Select the zone and enter the exact `<canonical-host>/*` route.
4. Set **Request limit failure mode** to **Fail open**.
5. Add the route.

Wrangler cannot configure the failure-mode toggle.

The generated source and TOML contain no credential values. Non-secret
configuration values are Worker vars. The `--account-id` option makes
connect write `account_id` at the top level.

The bearer and HMAC values stay in the local Canonry credential store.
They become `CANONRY_BEARER_TOKEN` and `CANONRY_HMAC_SECRET` Worker
secrets. With `--deploy`, the CLI uses a mode-0600 temporary secrets file.
Then it invokes Wrangler with `--secrets-file ... --strict` and removes
the file.

Rerun the same connect command to update an old generated Worker. Canonry
atomically replaces recognizable Canonry-generated files. It refuses
operator-owned files and symlinks. Therefore, doctor remediation does not
require manual file deletion.

Wrangler preflight failures occur before Canonry creates a source. Artifact or
deployment failures can occur after source creation. Rerun the same command
with the same output directory. Canonry reuses the source and its credentials.

Cloudflare connect is absent from MCP because deployment reads local
secrets. An agent can guide the CLI command. It must not request, print,
or send either secret through chat.

### Generate or deploy Queue pull

Queue pull reuses the same edge filter without requiring a public Canonry
receiver. Create the Queue first. Then use `wrangler queues info` to get its ID.
Create a Cloudflare API token with **Account Queues Edit** for the owning
account. Put only the token in a mode-0600 file. Keep that file off shell argv.

```bash
wrangler queues create canonry-traffic-<project>

# Workers Paid only: use this command to change the four-day default.
wrangler queues update canonry-traffic-<project> \
  --message-retention-period-secs <seconds>

wrangler queues info canonry-traffic-<project>
wrangler queues consumer http add canonry-traffic-<project>

cnry traffic connect cloudflare <project> \
  --delivery-mode queue-pull \
  --zone-id <cloudflare-zone-id> \
  --account-id <cloudflare-account-id> \
  --queue-id <cloudflare-queue-id> \
  --queue-name canonry-traffic-<project> \
  --api-token-file <path-to-mode-0600-token-file> \
  --retention-seconds <actual-queue-retention-seconds>

cnry traffic connect cloudflare <project> \
  --delivery-mode queue-pull \
  --zone-id <cloudflare-zone-id> \
  --account-id <cloudflare-account-id> \
  --queue-id <cloudflare-queue-id> \
  --queue-name canonry-traffic-<project> \
  --api-token-file <path-to-token-file> \
  --retention-seconds <actual-queue-retention-seconds> \
  --deploy --confirm-route --confirm-fail-open
```

Read the Queue ID from the `wrangler queues info` output. Pass that exact value
to `--queue-id`.

The `queues update` command sets Cloudflare retention on Workers Paid. The
Canonry `--retention-seconds` option only records the actual value. It does not
change the Queue. Use `86400` for Workers Free, where retention is fixed at one
day. Workers Paid defaults to `345600` (four days). Paid accounts accept values
from 60 seconds through 14 days. If you change the paid Queue, use the same
value in both commands. See Cloudflare's [Queue limits](https://developers.cloudflare.com/queues/platform/limits/).

The HTTP-consumer command is required. The producer binding does not enable
HTTP pull. Cloudflare does not support an HTTP pull consumer in
`wrangler.toml`. Remove any existing Worker consumer before you enable HTTP
pull. One Queue cannot use both consumer types at the same time. See
Cloudflare's [pull-consumer setup](https://developers.cloudflare.com/queues/configuration/pull-consumers/).

The token stays only in Canonry's local credential store. It is not written to
the source row, Worker, TOML, command output, MCP, or Worker bindings. Wrangler
authentication remains the operator's active Wrangler profile. Canonry does
not reuse the Queue pull token for deployment.

The generated TOML contains one `[[queues.producers]]` binding named
`CANONRY_TRAFFIC_QUEUE` and no direct-push ingest URL or Worker secrets. After
the Worker is deployed and the route is ready, activate a staged source:

```bash
cnry traffic activate <project> --source <source-id>
cnry traffic sync <project> --source <source-id>
```

A new project with no other active traffic source activates immediately. A
mode change stays paused until the explicit activation command. Activation
pauses the prior source and points the project's one `traffic-sync` schedule at
Queue pull; activating direct push removes that Queue schedule.

For Queue-to-direct rollback, drain Queue pull until its backlog is empty,
switch the Cloudflare route, then activate direct push immediately. The route
change and Canonry activation are separate operator actions, so keep the
cutover window short.

### Queue-pull acceptance test

Use this test after the Queue-pull source is active and the Worker route is
attached. The UTM request provides a deterministic classification signal.
If connect reports `activationRequired`, activate the source before this test:

```bash
cnry traffic activate <project> --source <source-id>
```

```bash
CANONRY_QUEUE_SMOKE_PATH="/canonry-cloudflare-queue-smoke/$(date -u +%Y%m%dT%H%M%SZ)"

curl -sS -o /dev/null -w '%{http_code}\n' \
  "https://www.example.com${CANONRY_QUEUE_SMOKE_PATH}?utm_source=chatgpt"

sleep 2
cnry traffic sync <project> --source <source-id>
cnry traffic events <project> --source <source-id> \
  --kind all --since-minutes 120 --limit 5000 --format json
cnry traffic status <project> --format json
cnry doctor --project <project> --check 'traffic.source.*' --format json
```

The manual sync must complete. The events output must contain the unique smoke
path as an AI referral. The status output shows `queueBacklogCount` and
`queueBacklogObservedAt`. The doctor must not report a credential failure. If
the path is absent, wait two seconds and repeat the sync up to ten times.

### Web Bot Auth

The Worker checks signed requests in both delivery modes, even when the
user agent looks like Chrome. For an existing source, regenerate and redeploy
the Worker with the same delivery options. Earlier logs lack signature evidence.

| Signed agent | Signing origin | Where to look |
|---|---|---|
| [Grok Bot](https://grok.com/bot-shopping-partner) | `https://cursorusercontent.com` | `cnry traffic agent-journeys <project> --agent xai-grok-browser --trust verified` |
| [YouBot](https://you.com/docs/youbot) | `https://you.com` | `cnry traffic events <project> --kind crawler --agent you-youbot` |
| [ExaSearchBot](https://crawler.exa.ai/) | `https://crawler.exa.ai` | `cnry traffic events <project> --kind crawler --agent exa-searchbot` |

The signature must cover the destination and the registered origin, either
as a quoted `Signature-Agent` or as a signed dictionary member. The Worker
allows ten seconds of clock lead and rejects expired requests or requests
older than five minutes at arrival. It rechecks cached public directories
on use. New keys can take up to 60 seconds to appear.

The Worker sends the signing origin and key ID to Canonry
without forwarding signature headers as traffic data. In `traffic events`
JSON, signed hits carry a `verificationManifests[].manifest` with the origin
in `source` and the key ID in `version`. Grok Bot requests appear separately
from `xai-grok-bot` crawler claims.

Missing, expired or invalid signatures leave the usual user-agent and IP
checks in place. Keep existing bot protection enabled. A signature identifies
the signer and grants no access. Requests blocked before reaching the Worker
are outside its coverage.

### Direct-push behavior and smoke test

The Worker forwards a request candidate when at least one condition is true:

- Its user-agent matches a known AI crawler or user-fetch agent.
- It carries a valid Web Bot Auth signature from a supported agent.
- Its user-agent contains the broad `bot`, `crawler`, or `spider` keyword.
- Its referer or `utm_source` matches a known AI product.
- Bot Management marks it as verified or gives it a score below 30.

The shared Canonry classifier makes the strict classification after delivery.
Thus, the broad edge filter can send a candidate that produces no rollup.

Direct push observes only requests that reach this Worker. A terminating
Access, WAF, bot-protection, or AI Crawl Control action can stop a request first.
For a crawler smoke test, use a narrow exception for only the smoke path when
the site's security policy permits it. Do not disable site-wide protection.

Direct push has bounded retries for network failures and HTTP 408, 425,
429, and 5xx responses (250 ms, then 1 s). Delivery is asynchronous and
never changes the site's response. If Canonry remains unavailable after
the retry budget, the selected event is lost. Direct push has no durable
edge buffer. Use Queue pull when delivery needs a durable edge buffer.

The receiver accepts at most 256 KiB per request. Its default budgets are
6,000 requests per minute for each source and each caller IP. A bearer token
and HMAC protect the route. The HMAC timestamp window is five minutes. A
transactional receipt protects each event ID for ten minutes. Receipt claims,
hourly rollups, samples, and source progress commit in one transaction.

Direct push sends one selected event per batch. It does not batch or sample at
the edge. Canonry retains at most 100 direct-push samples per source per UTC hour, while
it continues to add all classified events to hourly rollups.

The Worker transports the raw client IP, full query string, and full referer
URL for classification. Canonry does not persist these raw values. Raw samples
store `ipHash: null`, a normalized path without its query, and only the referer
host. A later privacy change can send only the query parameters that the
classifier requires.

Raw samples retain the user-agent and normalized path. Do not put personal
data in URL paths. Canonry replaces numeric, UUID, and long hexadecimal path
segments with `:id`, but it retains other path segments.

### Direct-push acceptance test

1. Choose a stable, harmless origin path and create a unique smoke-run name.
2. Before route attachment, capture the origin response and source rollups.
3. Attach the exact route with **Fail open**.
4. Capture the origin response again. Compare its body and critical headers.
5. Send four classified requests and one negative control.
6. Poll the source rollups, inspect the unique paths, and run the doctor.

Replace the example hostname, `<project>`, and `<source-id>` before you run
these commands:

```bash
CANONRY_SMOKE_SITE=https://www.example.com
CANONRY_SMOKE_RUN=run-$(date -u +%Y%m%dT%H%M%SZ)
CANONRY_SMOKE_PREFIX=/canonry-cloudflare-smoke/$CANONRY_SMOKE_RUN
CANONRY_SMOKE_DIR=$(mktemp -d)

# Run these commands before route attachment.
curl -sS -D "$CANONRY_SMOKE_DIR/origin-before.headers" \
  -o "$CANONRY_SMOKE_DIR/origin-before.body" \
  "$CANONRY_SMOKE_SITE$CANONRY_SMOKE_PREFIX/origin"
cnry traffic events <project> --source <source-id> \
  --kind all --since-minutes 120 --limit 5000 --format json \
  > "$CANONRY_SMOKE_DIR/events-before.json"

# Stop here. Attach the exact route with Fail open, then continue.
curl -sS -D "$CANONRY_SMOKE_DIR/origin-after.headers" \
  -o "$CANONRY_SMOKE_DIR/origin-after.body" \
  "$CANONRY_SMOKE_SITE$CANONRY_SMOKE_PREFIX/origin"
grep -Ei '^(HTTP/|content-type:|cache-control:|location:)' \
  "$CANONRY_SMOKE_DIR/origin-before.headers" \
  "$CANONRY_SMOKE_DIR/origin-after.headers"
cmp "$CANONRY_SMOKE_DIR/origin-before.body" \
  "$CANONRY_SMOKE_DIR/origin-after.body"

# AI crawler
curl -sS -o /dev/null -w '%{http_code}\n' -A 'GPTBot/1.2' \
  "$CANONRY_SMOKE_SITE$CANONRY_SMOKE_PREFIX/crawler"

# AI user fetch
curl -sS -o /dev/null -w '%{http_code}\n' -A 'ChatGPT-User/1.0' \
  "$CANONRY_SMOKE_SITE$CANONRY_SMOKE_PREFIX/user-fetch"

# AI referral by referer
curl -sS -o /dev/null -w '%{http_code}\n' -A 'Mozilla/5.0 CanonrySmoke' \
  -e 'https://chatgpt.com/' \
  "$CANONRY_SMOKE_SITE$CANONRY_SMOKE_PREFIX/referral"

# AI referral by UTM
curl -sS -o /dev/null -w '%{http_code}\n' -A 'Mozilla/5.0 CanonrySmoke' \
  "$CANONRY_SMOKE_SITE$CANONRY_SMOKE_PREFIX/utm?utm_source=chatgpt"

# Negative control: this request must not add a classified traffic rollup
curl -sS -o /dev/null -w '%{http_code}\n' -A 'Mozilla/5.0 CanonrySmoke' \
  "$CANONRY_SMOKE_SITE$CANONRY_SMOKE_PREFIX/control"

# Poll until the deterministic UTM event arrives, for at most 20 seconds.
for CANONRY_SMOKE_ATTEMPT in 1 2 3 4 5 6 7 8 9 10; do
  cnry traffic events <project> --source <source-id> \
    --kind all --since-minutes 120 --limit 5000 --format json \
    > "$CANONRY_SMOKE_DIR/events-after.json"
  grep -Fq "$CANONRY_SMOKE_PREFIX/utm" \
    "$CANONRY_SMOKE_DIR/events-after.json" && break
  sleep 2
done

cat "$CANONRY_SMOKE_DIR/events-before.json"
cat "$CANONRY_SMOKE_DIR/events-after.json"

if grep -Fq "$CANONRY_SMOKE_PREFIX/control" \
  "$CANONRY_SMOKE_DIR/events-after.json"; then
  echo 'Unexpected classified control rollup'
else
  echo 'Negative control passed'
fi

cnry doctor --project <project> --check 'traffic.source.*' --format json
```

The smoke paths can return `404`. The body and critical headers must match the
no-Worker baseline. When all four selected requests reach the Worker, the
unique paths must show one crawler, one AI user fetch, and two AI referrals.
The control path must not appear in a classified rollup. On Bot Management
plans, a low bot score can still cause its transport.

The crawler request uses a spoofed user agent. It tests forwarding and
classification only. Canonry reports it as `claimed_unverified` unless the
client IP belongs to the bot's published IP ranges. If only the crawler path is
absent, inspect AI Crawl Control, Access, WAF, and other terminating rules. The
UTM request is the deterministic direct-push transport check.

The events command returns hourly rollups, not raw request records. The doctor
must report current Worker version and recent traffic.

### Staging release test

1. Cause a receiver failure. Make sure that the origin stays healthy.
2. Return HTTP `429` from staging and send a bounded bot burst.
3. Make sure that delivery stops after one request and two retries.
4. Compare p50 and p95 TTFB before and after route attachment.
5. Inspect Worker logs. Make sure that logs contain no secret values.
6. Rehearse rollback and make sure that the origin stays healthy.

A direct-push source does not use `cnry traffic sync` or a traffic-sync
schedule. Its `lastSyncedAt` is the time of its newest batch, and `null` until
the first one arrives.

### Rollback and teardown

For a dedicated Canonry-generated Worker:

1. Detach the exact site route from the Worker.
2. Request an ordinary site page. Make sure that the origin status,
   headers, and body remain healthy.
3. If this source uses Queue pull, run manual syncs until its backlog is zero.
4. If a replacement source exists, activate it after the Queue is empty.
5. If no replacement source exists, run
   `cnry schedule remove <project> --kind traffic-sync`.
6. If this source uses Queue pull, run
   `wrangler queues consumer http remove <queue-name>`.
7. Run `wrangler delete --config <artifact-directory>/wrangler.toml`.
8. If this source uses direct push, stop its unused tunnel.
9. Run the doctor. Expect source-health warnings until Canonry supports
   Cloudflare disconnect.

CAUTION: If no other producer uses the Queue, delete it only after the drain:

```bash
wrangler queues delete <queue-name>
```

If the API token is dedicated to Canonry, revoke it after you remove the HTTP
consumer.

If Canonry code shares an existing Worker, remove only the Canonry code and
bindings. Redeploy the prior Worker version. Do not delete the shared Worker.

The current CLI and API have no Cloudflare disconnect operation. The source
row and local credential store remain after teardown. A follow-up must add
source archival and local credential cleanup.

### Cloudflare troubleshooting

| Symptom | Action |
|---|---|
| Wrangler preflight fails | Install the latest Wrangler. Run `wrangler whoami`. Then rerun connect. |
| Worker deploys to the wrong account | Make the correct Wrangler profile active. Pass the matching `--account-id`. |
| Route cannot attach | Make sure that the zone is active, DNS is proxied, and the exact route is unclaimed. Inspect every overlapping route. |
| Direct-push receiver returns `403` | Remove the Access or WAF challenge from the exact ingest path. |
| Direct-push Worker log shows ingest `401` | Rerun connect from the credential-owning host. Make sure that system clocks differ by less than five minutes. |
| No direct-push events arrive | Make sure that the route matches the exact host. Make sure that `publicUrl` is reachable. Inspect AI Crawl Control, Access, WAF, and route precedence. Then send the UTM smoke request. |
| No Queue-pull events arrive | Run `wrangler queues info <queue-name>` and `wrangler queues consumer http list <queue-name>`. Make sure that the producer binding uses that Queue. Make sure that the account ID, Queue ID, and token scope match. Then run the Queue acceptance test. |
| Queue pull returns `403` | Create a token with **Account Queues Edit** for the Queue account. Reconnect with the token file. |
| Queue backlog remains above 1,000 | Run a manual sync. If the backlog grows again, shorten the 30-minute schedule interval. |
| Some paths are absent | Inspect more-specific routes and terminating security rules. Integrate Canonry into those routes or document the excluded coverage. |
| Direct-push ingest returns `429` | Wait for the rate window. The Worker retries twice, then drops the event. |
| Site returns Cloudflare error `1027` | Set the route to **Fail open**, or detach it. The account exhausted its daily Worker requests. |
| Doctor reports stale or empty direct-push data | Do not run `traffic sync`. Inspect the route, receiver, and Worker logs. Then repeat the smoke request. |

### Queue pull delivery guarantees

Queue delivery is at least once. Canonry claims a durable source-scoped sync
lease, short-polls bounded batches, validates the transport-neutral event
schema and canonical host, and commits event receipts plus rollups in one DB
transaction. It acknowledges the Cloudflare lease only after that commit.

If acknowledgement fails after commit, Cloudflare can redeliver the batch.
The durable receipt makes the redelivery a no-op before Canonry acknowledges it
again. Unsupported V8 messages and malformed message bodies are acknowledged
as poison after their safe lease metadata is read; raw bodies and the API token
never enter errors or logs. A process crash leaves unacknowledged messages for
Cloudflare to redeliver after the visibility timeout.

The source lease rejects concurrent scheduler and operator drains. A stale
lease can be recovered after its expiry, and only its owner can release it.
Each sync reads the Queue's live message retention from Cloudflare and keeps
receipts for that long plus a 10-minute replay margin, since a message can only
be redelivered while it is retained. When the retention goes up, live receipts
are extended to it; when it goes down, new receipts never expire before the
newest receipt from the longer retention. If the read fails or returns no
usable value, receipts keep Cloudflare's 14-day maximum plus the margin.

Each Queue sync drains in batches of up to 100 messages for as long as
Cloudflare reports a backlog, up to a 4-minute time limit per sync
(`CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS`, 30 seconds to 15 minutes) and a
300-pull safety cap. Cloudflare can return a partial or empty batch while a
backlog waits (on a busy Queue, about 3 pulls in 10 come back empty). While 100
or more messages wait, the sync waits after each empty pull, 0.5, 1, 2, 4 and
then 8 seconds, and pulls again. It stops when Cloudflare reports no backlog,
when every wait came back empty, when fewer than 100 messages wait and two
pulls in a row came back empty, or at the limit. If a pull fails after earlier
batches were saved, the run ends `partial` and keeps them.

Each sync run records what it did and why it stopped in `syncSummary`: pulls,
empty pulls, messages pulled and acknowledged, redelivered (duplicate) events,
the backlog Cloudflare reported on the first and last pull, and `stopReason`
(`backlog-empty`, `empty-pulls`, `unleased-only`, `deadline`, `batch-cap` or
`error`). Read it with `cnry runs <project> --kind traffic-sync --format json`;
`cnry traffic status` shows the latest one.

Doctor treats a residual of up to 1,000 messages as normal (they arrived during
the drain) and warns above that, with the cause taken from the last stop
reason. After `deadline` or `batch-cap` the drain hit its limit: shorten the
`traffic-sync` interval or raise the time limit, or messages will pass the
Queue's retention and be dropped. After `empty-pulls` or `unleased-only`
Cloudflare still counted messages it would not return, even after the waits
(leased or not yet visible); later syncs pull them, and raising the time limit
does not help.

## Importing an access log

For a site whose traffic reaches none of the sources above (a VPS, a container
host, or a CDN that gives you log files), import the web server's access log.
The first import that reads a line creates the project's `generic-log` source.

In the dashboard, open **Traffic → Connect a source → Access-log files**.
Select multiple plain or gzip files and choose **Import files**. Files run in
selection order; select older rotated files first. An existing log source also
has an **Import logs** button. The queue lasts until the window closes; saved
traffic remains. Failed or stopped files can be retried, and the counts shown
belong to the current attempt. Switching from a recording source requires a
separate confirmation that pauses it and removes its sync schedule. Save any
custom cadence before switching. Reactivating a pull source creates the
default schedule if none exists. Retry the failed file after switching.

```bash
# nginx `combined` (the default log format) or Apache Combined Log Format.
# Plain or gzip.
cnry traffic import <project> --file /var/log/nginx/access.log
cnry traffic import <project> --file /var/log/nginx/access.log.2.gz --format json

# Rotated files, oldest first. Stop at a file that fails, so a newer file is
# not imported before an older one.
for file in /var/log/nginx/access.log.2.gz /var/log/nginx/access.log.1 /var/log/nginx/access.log; do
  cnry traffic import my-site --file "$file" || break
done
```

Files can be imported in any order without counting a request twice. Import
rotated files oldest first anyway. The CLI can send a scanner's probe and the
agent requests that follow it in different parts. Between parts, `canonry
serve` keeps the client's latest probes under its install secret
(`journeys.visitorKeySecret`). If a newer file was imported first, those agent
requests in the older file count as AI user fetches, not as likely fake
scanner requests. The Cloud Run `apps/api` service has no install secret and
judges each part alone, so there a scanner's agent requests in a later part
than its probe count as AI user fetches in any order.

The line layout is `host ident user [time] "request" status bytes "referer"
"user-agent"`. Fields after the user agent are ignored, so nginx's common
`main` format (with `"$http_x_forwarded_for"` at the end) also reads.
`canonry_traffic_import` (MCP) accepts up to 5,000 lines and 1,048,576 UTF-16
code units of log text per call (1 MiB for ASCII). The CLI and dashboard stream
whole files and send them in parts.

What an import does:

- Every line uses the shared classifier and IP checks. Combined logs lack the
  signature evidence the Cloudflare Worker uses for Web Bot Auth.
- Lines with AI evidence (crawlers, AI user fetches, AI referrals and
  unrecognized agents) go into the same hourly rollups and samples. Canonry's
  own traffic is counted (`selfTrafficExcluded`) and not stored. Other lines
  are counted (`linesWithoutAiEvidence`) and not stored as hits, but the pages
  a visitor goes on to see after arriving from an AI engine join their AI
  visitor journey, as with a live source.
- Canonry keeps a fingerprint of each imported line for its project and UTC
  hour. A line already imported, from the same file or from an overlapping
  rotated file, is counted in `linesDuplicate` and not added again. To finish
  an import a failed request stopped, run the same command again. A file that
  stops reading partway (a gzip cut short) has the lines it gave imported, then
  fails with `TRAFFIC_IMPORT_FILE_UNREADABLE`: replace it with a complete copy
  first, since a rerun stops at the same place.
- A request another of the project's sources (not a log import) already
  counted stays that source's: a log line in an hour that source stored
  traffic for, at or before its last sync, is counted in
  `linesCoveredByOtherSource` and not stored. The rest of the hour is the
  log's, so an hour where the other source stopped partway is split there. A
  line in an hour's first second is also checked against the hour before,
  since the request it records can have started then. A WordPress sync that
  stopped at its page cap has stored pages past its last sync, so the import
  leaves it every hour it stored traffic for, up to the end of its window. In
  the hour of its last page, the requests after that page are counted when
  WordPress is activated again and finishes the window.
- It works the other way too. Canonry keeps the span of each hour a log
  covered. Any other source that later delivers requests in that span leaves
  them to the log: a sync resuming after it failed, a new source's first sync
  (which reads back up to 30 days on Cloud Run), a backfill, or a Cloudflare
  Queue drain or Worker push. Times are compared to the second, from the second
  before the span starts, because nginx logs a request when it ends. `cnry
  traffic sync` reports these requests as `logImportCoveredEvents`, and a push
  counts them in `droppedEvents`. Within the limits below, moving between log
  imports and another source counts each request once.
- A line that cannot be read is counted by reason in `issueCounts`
  (`format-mismatch`, `client-address-not-first`, `invalid-timestamp`,
  `future-timestamp`, `invalid-request-line`, `invalid-status`,
  `line-too-long`), and `issues` gives the first line numbers. A bad line
  never stops the import. A request timed more than a day after the import
  (`future-timestamp`) comes from a wrong server clock and is not stored.
- The source's `lastSyncedAt` is the newest request time any import read, and
  never later than the import. An older file does not move it back, even while
  another import runs. The source has nothing to sync, backfill or
  reset.

The first field must be the visitor's IP address. Behind a load balancer or
CDN, log the forwarded address (nginx `set_real_ip_from` with
`real_ip_header`, or Apache `mod_remoteip`). If you do not, every request
comes from the proxy, and no crawler can be verified. A hostname in that field
(Apache `HostnameLookups On`) also leaves crawlers unverified. A line with
another field before the client address is skipped as
`client-address-not-first`: Apache's `vhost_combined` (`%v:%p %h …`, used for
`other_vhosts_access.log`), nginx `$host $remote_addr …`, or a forwarded-for
list logged first. Such a line has a value in the ident field and two in the
user field (`- -`), or a comma in the first field. lighttpd's default
(`%h %V %u`, the Host header where ident belongs) is read. To import a skipped
site, log it in `combined` (`CustomLog … combined`).

Only one source records a project's traffic. If another source records it
(connected, or in error after a failed sync), the first import creates the log
source as staged and is refused with reason `traffic-log-source-staged`, and
`details.recordingSourceId` names that source. To change to log imports, run
`cnry traffic activate <project> --source <id>`, which pauses the other source,
and then import again.

Limits:

- `cnry traffic samples` shows only the imported AI requests. The browser
  requests around them join AI visitor journeys but are not sampled.
- Canonry splits an hour between a log and another source at that source's
  last sync, not request by request. A log line in an hour the other source
  stored traffic for, at or before its last sync, is that source's even when it
  never saw that request (a CDN that saw only some of the origin's requests),
  or has not delivered it yet (the backlog of a paused Cloudflare Queue
  source): that request is counted only when the source is activated again and
  delivers it.
  Lines left to another source are not read for visits or scanner bursts
  either: an AI visitor who arrived before the split and browsed on after it
  counts as an arrival in both, and a scanner's probe before the split does not
  mark its agent requests after it.
- A log that holds only part of a site's traffic still covers the whole span
  of each hour it read, so another source leaves every request in those spans
  to the log, including ones the log does not have. That happens with one
  server's log of several, a log filtered to AI agents (`grep GPTBot`), or a
  rotated file left out between two imported files in the same hour. Import
  every server's whole log, with every rotated file, or none.
- A source that skipped part of an hour it stored traffic for keeps that
  whole hour, up to its last sync: after a `traffic reset` to now, or where a
  first sync's look-back starts. An import does not recover the requests it
  skipped. A request still in progress at another source's last sync can be
  counted by both.
- In an hour another source counted, a visitor's later pages join their AI
  visitor journey only if that source stored them. A Cloudflare Worker that
  forwards only AI and bot requests, or WordPress behind a page cache, does
  not.
- Missing log hours can yield zero counts even when traffic occurred.
  With only a log source recording, the event series marks empty buckets
  after the last imported request as unmeasured. Buckets with stored hits
  at or beyond that cutoff remain visible as partial and stay out of trends.
- Identical lines (same second, client, request, status, size, referrer and
  user agent) count as separate requests only when they reach Canonry in the
  same request. The CLI keeps a second's lines together, so within one file
  they count separately. In two separate imports they count once: the copy
  imported second is read as already imported. That happens when two servers'
  logs of the same site are imported separately, or when log rotation splits
  one second across two files. A second whose lines fill more than a quarter of
  a request (1,250 lines or 256 KiB) can also be split within one file.

## Syncing data

```bash
# Manual sync — pulls [lastSyncedAt, now]. For a freshly connected
# source the window is short (since connect-time NOW). For a
# regular-cadence schedule the window stays ~30 min wide.
cnry traffic sync <project> --source <id>

# Override the lookback window (minutes) — note: clamped forward to
# lastSyncedAt, so this can only NARROW the window, never widen it
# past data already pulled.
cnry traffic sync <project> --source <id> --since-minutes 4320  # 3 days
```

Cloudflare Queue pull is cursorless and ignores `--since-minutes`; each call
drains a bounded set of leased Queue messages. Repeat the command when you need
to accelerate a backlog, or let the auto-created 30-minute schedule continue
draining. Direct push still rejects `traffic sync` because it has no pull
transport.

### Unsticking a stuck source

If a Vercel (or Cloud Run) source has been failing for so long that
`lastSyncedAt` aged past the upstream retention boundary, every sync
will throw a retention error and `lastSyncedAt` will never advance —
the source is permanently stuck. Recovery:

```bash
# Advances lastSyncedAt to NOW, clears the error state. Skipped
# history is unrecoverable from the sync path; run backfill separately
# if any of it needs to be captured.
cnry traffic reset <project> --source <id> --advance-to-now
```

`--advance-to-now` is required — there is no implicit reset.

`reset` accepts any **non-archived** source type. A WordPress reset clears
its `last_cursor` and pending-window marker as well as advancing
`lastSyncedAt`, so the next bounded drain begins at the reset watermark
instead of combining it with an old cursor. The primary use case is the
retention-trap recovery above; clearing `lastError` for a transient WordPress
failure also works. Reset deliberately abandons any ambiguous pending history;
it is not a historical repair. Archived sources are rejected — re-connect them
with `cnry traffic connect ...` instead. Imported access logs and a Cloudflare
Worker that pushes are rejected too: nothing pulls them, so there is no cursor
to move.

Time-window and cursor adapters use the `last_event_ids` overlap ring. Queue
pull uses durable event receipts sized to Queue retention. Both paths make a
repeated pull safe to schedule or trigger from CI.

## Inspecting source state

```bash
# All sources with last-24h totals + latest sync run (single-call):
cnry traffic status <project> --format json

# Just the source list:
cnry traffic sources <project> --format json

# Windowed events (defaults to last 24h):
cnry traffic events <project> --kind crawler --limit 200 --format json
cnry traffic events <project> --kind ai-referral --since 2026-04-01 --until 2026-04-30
# Several kinds at once (rows, totals and series cover only those kinds):
cnry traffic events <project> --kind ai-user-fetch,ai-referral --format json
# Which bots read one page, totaled over the window (no row cap to page through):
cnry traffic events <project> --path /faq --group-by agent --since 2026-10-26 --format json
# Every row: follow eventRows.nextCursor until it is null (repeat the same filters):
cnry traffic events <project> --kind crawler --since 2026-10-26 --limit 5000 --cursor <next-cursor> --format json
# Per page, beside the answers that cite it (default window: the last 30 days):
cnry traffic pages <project> --since 2026-10-01 --format json
```

The `traffic status` composite returns the same per-source detail
(24h crawler hits, AI-referral arrivals, raw-event-sample count, latest
sync-run summary) whether you reach it via the CLI, the API, or the
MCP `canonry_traffic_status` tool.

**Crawler hits are segmented by path class (#719).** On real sites the raw
`crawlerHits` total is dominated by infrastructure polling — a bot re-fetching
`sitemap_index.xml`, `robots.txt`, and static assets — which overstates how
much of your *content* is being crawled. `traffic status` and `traffic events`
therefore return, alongside the unchanged `crawlerHits` total:

- `crawlerContentHits` — crawls of actual content/document pages (the signal you
  usually want: "are bots reading my pages?").
- `crawlerInfraHits` — sitemap + robots + asset fetches.
- `crawlerSegments` — the full `{ content, sitemap, robots, asset, other }`
  breakdown; the five buckets sum to `crawlerHits`, and
  `content + infra + other == crawlerHits`. `other` captures non-page downloads
  and feeds (PDF, CSV, RSS) plus WordPress polling endpoints that are not page
  reads (`/feed`, `/<path>/feed`, `/wp-json/...`, `xmlrpc.php`, `wp-cron.php`)
  and API calls under a root `/api/` folder, so they stay out of
  `crawlerContentHits`. Pages about an API still count as content: `/api`
  itself, `/docs/api/...` and `/api/<page>.html`.

Each crawler row from `traffic events` also carries a `pathClass`
(`content | sitemap | robots | asset | other`). The dashboard leads with the
content figure and shows infrastructure polling as a secondary number. The
classification is read-time only (the pure `classifyTrafficPath` helper) — no
schema change, the stored rollups are untouched.

## Where the data shows up

| Surface | What's rendered |
|---|---|
| Project dashboard `/projects/:name/activity` | Live source table + 24h totals + GA4 referrals (combined view) |
| Top-level `/traffic` route | Connect sources, inspect sync status and import multiple plain or gzip access logs |
| `cnry traffic pages <project> --engine chatgpt` | Compare ChatGPT citations, crawler hits, assistant fetches and referral arrivals by path. Omit `--engine` to include all engines. |
| `cnry traffic analytics <project> --period 30 --format json` | Complete stored 7/14/30/90/180-day totals, prior-window changes, operator/path/product breakdowns, and daily history |
| `cnry journeys summary <project>` | AI visitors, how many came back and through which entry, from every traffic source |
| `cnry doctor --project <name>` | Source health checks, including last-observed Worker drift for direct and Queue sources plus Queue local credential/sync state |
| MCP toolkit `traffic` | Read per-page evidence with `canonry_traffic_pages`, import log text with `canonry_traffic_import`, or set up and sync pull sources. Connect Cloudflare through the local CLI to keep Worker secrets out of MCP transcripts. |

For `traffic pages --engine grok`, a dash (`null` in JSON) means unmeasured.
Signature coverage starts when Canonry first accepts an event from Worker
1.2.0 or later on that source. `traffic.webBotAuthCoverage` is `full` only
when a connected, capable source spans all requested hours. Today's hours
(UTC) may still be open. Queue pulls allow
for backlog and 30 minutes of lag. A reset cannot extend coverage. Pauses,
Queue replacements and older Worker events end the current period.
With `partial` or `unmeasured` coverage, empty fetch and redirect counts stay
null. Recorded hits still count. Unsigned Grok browser visits may be missing.

Traffic analytics aggregates every matching stored row before limiting ranked
paths. A zero count means no matching events were stored for that metric and
window; it does not prove source sync or measurement coverage. Preserve
`coverageStart`, the earliest project
observation or null, and `priorWindowComplete`, which tests whether recording
began by the prior window's start. If false, headline, arrival-class, and
operator changes are unavailable (`deltaPct: null`) while raw totals remain.
These fields do not establish continuous collection or matching sources in
both windows. Check source status and sync evidence before interpreting changes.

## Doctor signals

The doctor checks are adapter-agnostic. When they fail or warn:

| Check | Code | What to do |
|---|---|---|
| `traffic.source.connected` | `traffic.source.none` | No source — `cnry traffic connect cloud-run …` |
| `traffic.source.connected` | `traffic.source.all-errored` | Re-connect the source. The check's `details.lastError` shows the underlying reason. |
| `traffic.source.recent-data` | `traffic.recent-data.stale` | For pull sources, run `cnry traffic sync …`. For a log source, import a newer log with `cnry traffic import …`. For Cloudflare direct push, inspect the route and receiver. |
| `traffic.source.recent-data` | `traffic.recent-data.empty` | Inspect source configuration. For Cloudflare direct push, send the UTM smoke request and inspect Worker logs. |
| `traffic.source.queue-backlog` | `traffic.queue-backlog.within-drain-budget` | 1–1,000 Queue messages remain. If no new messages arrive, the next scheduled sync can drain them. Run a manual sync to accelerate. |
| `traffic.source.queue-backlog` | `traffic.queue-backlog.remaining` | More than 1,000 Queue messages remain. Run a manual sync. If the backlog persists, shorten the traffic-sync schedule. |
| `traffic.source.sync-schedule` | `traffic.sync-schedule.missing` | Nothing syncs the source after its first sync: the Cloud Run and WordPress connects create no schedule. Add one with `cnry schedule set <project> --kind traffic-sync --source <id> --cron "*/30 * * * *"`. |
| `traffic.source.sync-schedule` | `traffic.sync-schedule.disabled` | The source's schedule is turned off. Only a person turns one off, so this is `skipped` and never alerts; it names the command that turns it back on. When it says the schedule was turned off before it moved to this source, a connect moved it here still off: the data checks keep reporting. Turn it on, or run `cnry schedule disable <project> --kind traffic-sync` to keep it off for this source too. |
| `traffic.source.sync-schedule` | `traffic.sync-schedule.other-source` | The project's one traffic-sync schedule is set to another source. Run the `cnry schedule set` command the check names; it keeps the schedule's timing when the schedule route accepts it, and otherwise offers every 30 minutes. |
| `traffic.source.sync-schedule` | `traffic.sync-schedule.invalid` | The schedule is on, but the scheduler will not run its timing: a cron node-cron refuses (such as `*/3O * * * *`, `5/15 * * * *` or February 31), or a corrupt calendar recurrence. Run the `cnry schedule set` command the check names. |
| `traffic.source.credentials` | `traffic.credentials.resolve-failed` | Reconnect from the host that owns the source credentials. Queue pull requires a non-empty Account Queues Edit token paired by source ID. |
| `traffic.source.cache-blindspot` | `traffic.cache-blindspot.wordpress-plugin` | Cache-served requests never execute PHP and produce no event, so a source can look active while real page views go uncounted. Exclude selected AI user agents from every page-cache and CDN layer, or switch to a log/edge source. Warns only, not a failure. |
| `traffic.source.worker-version` | `traffic.worker-version.waiting-for-first-event` | Send a smoke-test request through the Worker. For Queue delivery, run a sync to ingest it. Then run the doctor again. |
| `traffic.source.worker-version` | `traffic.worker-version.stale` | Regenerate and redeploy the Worker from the credential-owning host with the source's existing delivery mode, then verify the route or Queue binding. |

While `traffic.source.sync-schedule` fails, `traffic.source.sync-lag`,
`traffic.source.recent-data` and `traffic.source.queue-backlog` report
`skipped` with codes ending in `.superseded`; `details.supersededCode` keeps
the code each would have reported. Fix the schedule first: once one syncs the
source, each reports its own findings again. A recorded gap
(`traffic.sync-lag.unrecovered-skip`) is never set aside, because only a
backfill or `cnry traffic declare-gap` clears it.

While the source's schedule is turned off (`traffic.sync-schedule.disabled`),
the same three checks report `skipped` with codes ending in `.schedule-off`,
so data you stopped on purpose never alerts.
`details.scheduleOff.finding` keeps the status and code each would have
reported. Turn the schedule back on and each reports again, so a problem that
is still there alerts. A recorded gap is reported either way. When a connect
moved the schedule here while it was off, it was turned off for the source
before, so these checks keep reporting until you choose for this one.

Cloudflare doctor behavior is capability-driven: only
`deliveryMode=direct-push` (and legacy Cloudflare rows with no mode) skips
pull-watermark lag. Both direct and Queue modes enable
`traffic.source.worker-version`. That check compares the shared current
generated version with `lastWorkerVersion`, the version on the most recently
ingested batch. It is last-observed evidence, not proof that every deployment
or queued message runs that version. Queue pull also keeps its pull-lag checks.

## Scheduling

`cnry schedule` supports `--kind traffic-sync` for pull sources. Activation of
Queue, Cloud Run, WordPress, or Vercel repoints an existing schedule without
changing its cadence, or creates a 30-minute schedule if none exists.
Cloudflare direct push is event-driven and must not receive a traffic-sync
schedule. Recurring syncs are safe because of the adapter's overlap ring or
durable Queue receipts.

Keep the auto-created 30-minute schedule for Queue pull. The Worker sends one
selected event in each Queue message, and each sync drains for up to 4 minutes.
If doctor reports more than 1,000 messages remaining after syncs, shorten the
interval:

```bash
cnry schedule set <project> --kind traffic-sync \
  --source <source-id> --cron "*/10 * * * *"
```

Use these cadences only for Cloud Run, WordPress, and Vercel:

| Cadence | Use case |
|---|---|
| `0 */6 * * *` (every 6h) | Production agencies tracking active client sites |
| `0 0 * * *` (daily) | Lower-traffic sites or local dev |
| Manual only | First few weeks while validating data. Set a schedule, then turn it off with `cnry schedule disable <project> --kind traffic-sync`: with none, `traffic.source.sync-schedule` fails. While it is off the lag, recent-data and backlog checks stay quiet, so look at the data yourself |

## Telemetry

Every successful or failed sync emits a `traffic.synced` event to the
canonry telemetry pipeline:

```jsonc
{
  "event": "traffic.synced",
  "errorCode": "PROVIDER_AUTH",       // present only when status='failed'
  "properties": {
    "status": "completed" | "failed",
    "sourceType": "cloud-run",        // adapter type
    "sourceId": "<uuid>",             // opaque
    "pulledEvents": 234,
    "crawlerHits": 200,
    "aiReferralHits": 12,
    "durationMs": 4150
  }
}
```

Counts are aggregate. The sourceId is an opaque UUID. No raw paths,
domains, or PII are surfaced.

## Limits & caveats

- **The WordPress plugin is PHP-only.** The `wordpress` adapter records only
  requests that reach PHP. Cache-served page requests, including AI crawlers
  and live AI user-fetches, go uncounted even while crawls of uncached
  sitemaps, assets, or cache misses appear. On a cached WordPress site, treat
  this source as a floor unless the selected AI user agents bypass every
  page-cache and CDN layer. The static doctor warning surfaces this limitation
  without requesting the origin. Otherwise, use a cache-independent
  `cloud-run`, `vercel`, or edge-log source. Adapter coverage
  differs: `vercel` ingests edge request logs so cache hits are captured (it
  records the `cache` HIT/MISS label), and `cloud-run` logs every request that
  reaches the service, missing only what a CDN ahead of Cloud Run serves at its
  own edge.
- **Crawled paths.** Compare bot requests with cited answers in `cnry traffic pages <project>`. Inspect an individual answer and its sources with `cnry run show <run-id> --format json`.
- **Verified vs unverified.** Verified crawler hits match a published IP range
  or pass [Web Bot Auth](#web-bot-auth). Unverified crawler hits rely on a
  known user-agent name alone. The bot can be real or an
  imitator. Do not promote unverified counts in client-facing copy.
  **Vercel sources are a special case:** the Vercel pull API returns
  no client IP, so every Vercel crawler hit is unverified by
  construction (UA-only). A Vercel source reading 100% unverified is
  expected, not a misconfiguration.
- **Five adapters ship: Cloud Run, WordPress, Vercel, Cloudflare with
  direct-push and queue-pull delivery, and access-log import
  (`generic-log`). More adapters are planned.** The doctor checks and traffic analytics are
  adapter-agnostic — adding a new adapter is just a new entry in
  `traffic_sources.source_type` and a `TrafficSourceValidator`
  registration.

### Page caches and PHP-only coverage

A page cache (LiteSpeed, WP Rocket, Super Cache, or any
`advanced-cache.php` drop-in) can serve a request before WordPress boots. The
plugin therefore has one capture lane only: PHP. It cannot recover a
cache-served crawler, user fetch, referral, or browser page view after the
fact.

For the AI agents measured by this source, configure cache bypasses at every
layer that can answer the public request: the WordPress cache, a host/CDN cache,
and any edge cache. A LiteSpeed exclusion alone is insufficient when an outer
CDN can return a cached response first.

Cache exclusions for the selected AI agents can recover crawler and user-fetch
coverage, but they do not recover ordinary browser referrals served from cache.
Use GA4 for landed browser visits or edge/access logs for cache-independent
request coverage. The `traffic.source.cache-blindspot` doctor check is a static
warning; it does not request or impersonate traffic against the public origin,
and it never sends a `health.degraded` alert.

### Agent request journeys

In the dashboard, open the project's **Journeys** tab and select **Agent
requests**. The sibling **Visitors** view shows browser visitors who arrived
through AI, how many came back, and each visitor's visits in time order. The
view, period, filters and selected visitor stay in the page URL. Traffic
sources remains the connection-management page.

`cnry traffic agent-journeys <project>` lists recorded user-triggered agent
request sequences. Open one with `cnry traffic agent-journey <project> <id>`;
keep the list's window, source, agent, trust and Property filters. MCP
equivalents are `canonry_traffic_agent_journeys` and
`canonry_traffic_agent_journey` in the traffic toolkit.

Each timeline preserves time, hostname, masked path, method, status, available
latency, operator verification, trust level with reasons, and current-plan
Property attribution. IP/UA grouping is inferred and can combine different tasks
on shared infrastructure. Requests missing an IP or user agent stay unlinked. Neither
grouping nor trust identifies a person or establishes their task. Grok Bot,
Claude-Agent and Google-Agent journeys keep page loads, actions such as form
posts and failed requests. See `coverage.limitations` for exclusions.

Every user-triggered agent request gets a trust level when it is classified.
`verified` means the source IP is in the operator's published list or the
Worker verified a signature (`web-bot-auth` in `trustReasons`). For other requests,
Canonry uses these levels in order.

- `likely_fake` applies to requests for credential, config, version-control
  or admin files, requests from the same IP within 10 minutes of such a probe
  (`scanner-burst`), or a mismatch with an operator's published full user agent
  (OpenAI, Mistral). Browser agents can load app settings and Azure or Netlify
  sign-in endpoints without triggering this rule. Key and credential files
  inside those endpoints still count as probes.
- `likely_real` requires a match with a published full user agent when there
  was no IP or published list to check.
- `unknown` covers the rest. A missing IP match alone leaves trust unknown
  because lists can lag or rotate.

`trustReasons` lists the evidence. Likely fake requests are never added to AI user fetch hits or stored
as journey events: hourly totals count them (`totals24h.aiUserFetchLikelyFakeHits`,
`aiUserFetchLikelyFakeHits` on sync results, `coverage.likelyFakeRequests`),
and raw samples keep their classification for review. With a Property filter,
`coverage.likelyFakeRequests` is null: hourly totals carry no page path. When
the trust rules change, a server checks stored traffic again once after
startup (`cnry backfill traffic-classification` runs the same pass on demand):
hourly agent rows for a scanner path move to the likely fake counts, and stored
agent requests from a probing client (same IP and user agent) are removed when
the probe itself was stored. Each other removed request that was counted moves
one hit to the likely fake counts; a browser agent's request was counted only
if it was a page load, or came before its source's older count ended. Earlier
rules already flagged some probes and never stored them, so their clients'
other stored requests stay. Hourly rows keep no IP, so older hours get the
burst rule only through stored agent requests. The same pass removes the stored
requests a browser agent's pages made by themselves, unless they failed, since
capture now leaves them out; stored requests keep no query, so a `?_rsc=`
prefetch stays until retention drops it.

Preserve the
response's retention, daily-cap and source limitations; missing requests do
not prove the agent stopped. HTTP status alone does not prove business success.
Simple and Advanced projects use the same stored instrument. A Property filter
uses current-plan URL coverage with its revision; no market, query class, model
or task intent is inferred. No site snippet or provider call is required to
read stored events. New recording cannot recover discarded historical samples.

### AI visitor journeys

The project's **Journeys → Visitors** view uses the same summary, list and
detail reads as the CLI. Its period selects visitors by first AI arrival;
return behavior can include later visits beyond that period. Engine and
came-back controls filter the list, not the summary. The selected visitor's
visits read left to right in time order, and its requests load with
`events=pages` (pages plus every request that is not GET or HEAD), the same
filter as `cnry journeys show --events pages`. These are approximate visitor
keys, not unique people, and the scope is project-wide in Simple and Advanced
portfolios.

Every sync, backfill and push also follows visitors who arrived from an AI
engine: their later visits, how they came back (search, direct, social, paid,
referral, another AI visit) and each page or API request. It works the same for
every source and needs no site snippet or goal setup. Read it with
`cnry journeys summary|list|show` or the `canonry_journeys_summary`,
`canonry_journeys_list` and `canonry_journey_get` MCP tools.

- A background call (an API or JSON request) never starts a visit or counts as
  arriving from an AI engine. It carries its page's referer and utm tags, so the
  page that made it is the arrival. Calls seen without their page are not a
  visitor or an arrival: the page was logged under another key, or not logged
  at all (served from a cache the logs never see). Journeys stored under the
  earlier rule are corrected once after startup, or with
  `cnry backfill traffic-classification`.
- A visitor key is an HMAC of IP and user agent under the install secret
  `journeys.visitorKeySecret` (generated on first `serve` and saved in
  config.yaml, or `CANONRY_JOURNEY_KEY_SECRET`). No IP is stored. Changing the
  secret starts new keys.
- A phone can change IP between requests (iCloud Private Relay, mobile
  networks). A new key whose first request loads the same AI-tagged page as
  another key, with the same browser, within 5 seconds is that visitor on a new
  IP: it joins that visitor, and later requests from the new IP follow
  (`journey_visitor_aliases`). A person who changes IP without reloading a
  tagged page still counts as a new key, so IP-keyed sources can still
  overcount people slightly. The once-after-startup correction joins stored
  visitors the same way.
- Vercel logs carry no IP, so those visitors are keyed by user agent only.
  Chrome reports the same user agent for every Mac on one version, so one key
  can be many people. Visitor and return figures leave such keys out; with
  only those, `aiVisitors` and the return figures are null (not measurable)
  while `aiVisits` still counts. `cnry journeys list --key-basis ua` lists them
  as browser groups. A key stores at most 300
  requests per UTC day besides AI touches; `cappedDays` counts the days it hit
  that cap.
- By default the Cloudflare Worker filters traffic for AI, bot, and unrecognized agent signals.
  Reconnect with `--forward-page-views` and redeploy to forward ordinary browser page views
  (one Queue message or push per page view; see the Cloudflare setup guide for
  volume and Queue drain limits). Reads list a source in `partialSources` until
  its deployed Worker reports the `+page-views` version.
- Only requests within 30 days after an AI visit are kept, plus the rest of a
  visit already kept; rows are deleted after 180 days. Journeys start from the
  first sync after upgrade; backfill a Cloud Run or Vercel source to seed
  history it still retains.
- Sign-in, payment and booking-engine return pages (Google accounts, Stripe,
  PayPal, hosted hotel booking engines and the like) are steps inside a
  visit, not new arrivals. Listing marketplaces still count as referrals. Query strings keep only
  `utm_*`; path segments that look like secrets are masked.

### Inspect stored samples

`cnry traffic samples <project> --kind ai-referral --format json` exposes exact
stored timestamps, normalized paths, status, referer host, user agent and
classifier evidence. It never exposes IP hashes. These are a sampled tail with
30-day retention: pull syncs keep up to 100 per sync, backfills 500 per run, and
direct push up to 100 per source per UTC hour. There is no universal hourly cap.
`totalRows` counts matching samples, not visits. Use `traffic events` for rollup
totals; `traffic status` already reports last-24h sample counts per source across
all kinds. The new read excludes unknown requests by default and requires them
explicitly with `--kind unknown`. Viewers and embeds cannot read sample rows.

### Spot new bots and agents

`cnry traffic unrecognized <project>` lists self-identified bots and agents that
no rule names yet, summed by the name in their user agent (for example
`hatchfeed` or `example-user`), busiest first, with first and last
seen hours and an example user agent and path. The default window is the last 30
days. People's browsers, generic HTTP tools (curl, python-requests and the
like), static files and writes are left out, so the list is agents rather than
scripts. Every source records them; the Cloudflare Worker forwards them from
version 1.1.0. A name that keeps showing up is a candidate for a classifier rule.
A Claude bot Anthropic adds later is listed here too until a rule names it,
rather than counted as ClaudeBot.
Agents that drive a normal browser (their user agent is plain Chrome) look like
people and never appear here.

When a new rule recognizes a name, the engine moves its stored hours into that
bot's crawler or AI user-fetch counts once, shortly after it starts on the new
rules. Those hits stay claimed, because stored traffic keeps no IP to verify,
and their path reads `(path not recorded)`, because each hour kept one count
per name rather than per page. The same pass relabels unknown samples, renames
rows the naming now reads differently (Apple's link previews become
`imessage-link-preview`), and deletes Canonry's own monitoring requests. It
also files crawler hours whose sampled user agent today's rules file elsewhere
(such as hours an older version wrote after a rollback) where ingest would:
under the crawler rule that names it, in the AI user-fetch counts (likely fakes
in theirs), back in this list, or nowhere for Canonry's own tools. An hour
moves whole, by its one sampled user agent. Hours with no sampled user agent,
static-file hours of an agent no rule names, and hours under a bot the running
version has no rule for stay. Moved hours stay verified only when both rules
check the same published IP list, and the automatic pass never makes a change
that would leave verified hits claimed: it logs
`traffic-reclassify.verified-moves-held` instead. When it moves Claude-Agent's
older hours into the AI user-fetch counts, or the rules for counting browser
agents' requests changed, it marks the source's older count
(`aiUserFetchCountingChangedAt`). `cnry backfill traffic-classification
[--project <name>] [--dry-run]` runs the pass on demand and also makes the
changes that leave verified hits claimed; `--dry-run` shows them as
`crawlers.unverifiedHits`. An IP-list refresh does not re-verify stored hits.

Only `canonry serve` runs the pass, never a Cloud Run deployment of the API.
After a rollback, run the backfill yourself when the older version predates the
pass (before 7.84.0) or ran too briefly for its own pass to finish (it starts
30 s after startup): the newer version then finds its own rules already
recorded and skips the pass. Traffic the newer version ingested in its first
30 s can also replace a misfiled hour's sampled user agent, which hides that
hour from every pass; only `cnry traffic backfill` (Cloud Run and Vercel)
recounts it from the logs.
