# Cloudflare Server-Side Traffic Setup

Canonry runs a Worker on your zone to record AI crawlers, assistant requests and AI referrals, including requests that never run Google Analytics.

Two delivery modes exist. This guide covers **Queue pull**, which keeps the API token server-side in Canonry so your zone holds no Canonry credential. For direct push, see `skills/canonry/references/server-side-traffic.md`.

---

## Before you start: size the request volume

**Do this first.** A Worker route runs for *every* matching request, and the Worker's filter does not reduce invocations — it only reduces what gets queued. On a JavaScript app a catch-all route will exceed the Workers Free allowance (100,000 requests/day, account-wide) several times over.

The arithmetic:

```
sessions/day  ×  pageviews/session  ×  same-origin requests/pageview
```

Only **same-origin** requests count. Assets on a third-party CDN never reach your zone, so they never invoke the Worker.

Count same-origin requests on one real page:

```bash
curl -s https://example.com/ \
  | grep -oE '(src|href)="/[^"]+\.(js|css|woff2?|png|jpg|svg)"' \
  | wc -l
```

A worked example from a real Nuxt storefront on Shopify:

| | |
|---|---|
| Sessions/day (GA4, 90d average) | 7,238 |
| Same-origin assets per page | 27 (all `/_nuxt/*`) |
| Images | 0 — served from `cdn.shopify.com`, never hit the zone |
| **Projected** | **~200k–400k/day** |
| Workers Free allowance | 100,000/day |

Measured after deploy: **958 invocations in 4 minutes**, about 345k/day. The estimate was right, and the free allowance would have been exhausted in roughly seven hours.

You have three options:

1. **Exclude static assets from the route** (below). On the example above this removed 27 of every 28 requests and brought it to ~14,500/day. Canonry cannot report requests or errors on excluded paths.
2. **Workers Paid**, $5/month for 10M requests.
3. Accept the cap with **Fail open** set, and lose data once it trips.

Option 1 is usually right.

---

## Step 1 — Create an API token

`https://dash.cloudflare.com/profile/api-tokens` → **Create Token** → **Create Custom Token**.

| Scope | Permission | Level |
|---|---|---|
| Account | Queues | Edit |
| Account | Workers Scripts | Edit |
| Zone | Workers Routes | Edit |

Account Resources: include the target account. Zone Resources: include the target zone.

Set the first dropdown in each row to **Account** or **Zone** before its permissions appear in the second — zone permissions stay hidden until a Zone row exists.

Store it outside your shell history:

```bash
echo 'TOKEN' > ~/.canonry/cf-token && chmod 600 ~/.canonry/cf-token
```

Editing a token's permissions later does **not** change its value, so nothing needs re-pasting. Changes take up to ~30 seconds to propagate.

---

## Step 2 — Create the Queue

```bash
export CLOUDFLARE_API_TOKEN=$(cat ~/.canonry/cf-token)
export CLOUDFLARE_ACCOUNT_ID=<account-id>

npx wrangler queues create example-events
```

Note the returned `queue_id`.

Then enable HTTP pull. Canonry pulls over the Queues HTTP API, which is not the default consumer type:

```bash
npx wrangler queues consumer http add example-events
```

Retention defaults to 345600 seconds (4 days). Record whatever the queue actually reports and pass the same number to Canonry — it is used for configuration-drift checks, so a value that disagrees with Cloudflare is worse than no value.

```bash
curl -s -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/queues/<queue-id>" \
  | jq '.result.settings.message_retention_period'
```

---

## Step 3 — Connect the source

```bash
canonry traffic connect cloudflare <project> --delivery-mode queue-pull \
  --zone-id <zone-id> \
  --account-id <account-id> \
  --queue-id <queue-id> \
  --queue-name example-events \
  --api-token-file ~/.canonry/cf-token \
  --retention-seconds 345600
```

This writes `worker.js` and `wrangler.toml` into `./canonry-cloudflare-<project>/`. Both are secret-free — the Worker gets only a Queue producer binding, and the API token stays in `~/.canonry/config.yaml`. Confirm before deploying:

```bash
grep -E 'CANONRY_(BEARER_TOKEN|HMAC_SECRET|INGEST_URL)' canonry-cloudflare-<project>/worker.js
```

Queue Workers should return no matches for those direct-push bindings.

### Web Bot Auth

The Worker automatically checks [Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/) signatures in both delivery modes. For an existing source, regenerate and redeploy the Worker using the same delivery options. Earlier traffic lacks this evidence.

- **Grok Bot** can look like an ordinary Chrome browser. Open **Journeys → Agent requests** or run `cnry traffic agent-journeys <project> --agent xai-grok-browser --trust verified`. This works without `--forward-page-views`.
- **YouBot and ExaSearchBot** appear as verified crawlers in **Server traffic**. Run `cnry traffic events <project> --kind crawler` to see which key verified each signed request group.

For each source, Canonry records when it first accepts an event from Worker 1.2.0 or later. Any accepted event establishes support, even an unsigned visit. For Queue delivery, this is the time Canonry pulls the event. A Queue reset cannot extend coverage. A pause, Queue or account replacement, or accepted event from an older Worker ends the current period. A fresh delivery from a capable Worker starts a new one.

In `traffic pages --engine grok`, check `traffic.webBotAuthCoverage` before interpreting browser fetches.

| Coverage | What Canonry observed | Empty fetch count |
| --- | --- | --- |
| `unmeasured` | No active, capable source reported in or across the window. | `—` or JSON `null` |
| `partial` | A source reported during the window, but no single source spans it. | `—` or JSON `null` |
| `full` | One connected, capable source began its current reporting period by the start and delivered through the exclusive end, or through 00:00 UTC today if the window includes today. Queue delivery accounts for backlog and a 30-minute delay. | `0` |

The report reads whole UTC hours. Today is still filling, so a zero in a window that includes today means none so far. Earlier hits, including late Queue deliveries and hits on archived sources, still count.

These bounds cannot prove uninterrupted collection or how often Grok signs requests. A zero means Canonry recorded no verified Grok page fetches. An unsigned visit can look like ordinary Chrome traffic. To check signing frequency, compare independently confirmed Grok page loads on a controlled site with the requests seen at the edge before filtering. Separate missing signatures from signatures that failed verification.

The Worker checks requests against public keys from known signing domains. A `Signature-Agent` header or Cloudflare's general verified bot flag alone cannot confirm a specific signer. If verification fails, normal traffic rules apply. Keep your bot protection in place. Verification records who signed a request. It grants no access and cannot show requests blocked before the Worker.

Canonry accepts both a quoted `Signature-Agent` and a dictionary such as `sig1="https://cursorusercontent.com"`. An Ed25519 signature must cover the destination and the registered signer. For a dictionary, the signature must cover that signer’s entry.

The Worker allows the signer’s clock to run up to ten seconds ahead. It rejects requests that have already expired or are more than five minutes old at arrival, before looking up keys. Each edge location can cache a verified public directory for up to 60 seconds or until its signature expires, whichever comes first. The Worker checks the directory on every use. A key rotation may take up to a minute to appear.

Signatures may omit the path, method and body. A signature replayed within the window can appear as another request. Use this evidence for traffic analysis only.

### Optional: forward page views for AI visitor journeys

By default the Worker forwards AI-referred requests and requests with bot or agent signals, including signatures, known names, user agents containing `bot`, `crawler` or `spider`, and page, text file, sitemap, feed or PDF requests from clients other than normal browsers and generic HTTP tools such as `curl`. Canonry classifies these requests server-side. Each forwarded request is one delivery, priced like a page view in the table below.

AI visitor journeys from a Cloudflare source record the AI landing but miss the visitor's later visits by default. Add `--forward-page-views` to `traffic connect cloudflare` to also forward people's page views, including document loads and form posts from browsers (Sec-Fetch-Dest `document`, or a GET that accepts HTML on older browsers). Assets, API and data calls, prefetches and non-browser clients are never page views. A reconnect without the flag keeps the current setting. `--no-forward-page-views` turns it off.

It does not add Worker invocations: the route already runs the Worker on every page. It adds one delivery per page view:

| | Per 100,000 page views |
|---|---|
| Queue pull | 100,000 messages = 300,000 Queue operations ($0.12 on Workers Paid after the 1M monthly operations included; the Free plan includes 10,000 operations a day, about 3,300 messages) |
| Direct push | 100,000 POSTs to Canonry, plus the CPU to sign and send each one (Workers Paid includes 30M CPU-ms a month) |
| Canonry inbound | about 1-2 KB per event, so roughly 100-200 MB |

Queue pull drains for up to 4 minutes per sync (`CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS`), AI and bot traffic included. If `traffic.source.queue-backlog` reports more than 1,000 messages left after syncs, shorten the interval, raise the time limit or switch to direct push, or the backlog grows until Queue retention drops messages. Each sync records why it stopped (`cnry runs <project> --kind traffic-sync --format json`, `syncSummary.stopReason`), and the doctor names that cause. Direct push is limited to 6,000 events per minute per source.

Canonry stores page views only for AI-touched visitors (AI visitor journeys, capped per visitor per day). Other page views count toward unknown traffic and the capped sample tail; Queue pull also keeps a 14-day delivery receipt per message for replay safety.

The page-view Worker reports a version ending in `+page-views`. `canonry doctor` warns until the deployed Worker reports it, and journey reads list the source in `partialSources` until then.

---

## Step 4 — Deploy the Worker

```bash
cd canonry-cloudflare-<project>
npx wrangler deploy
```

Deploying does **not** attach a route. The Worker is inert until Step 5.

---

## Step 5 — Routes

Two routes are needed: one that runs the Worker, one that keeps it off your static assets.

### The trap

The Worker's own **Domains and Routes** tab can only attach routes **to that Worker**. There is no way to create a route with no Worker from that screen, so adding your asset path there does the opposite of what you want — it routes assets *into* the Worker and doubles the load.

Asset exclusion is a **zone-level** operation: `dash.cloudflare.com` → your zone → **Workers Routes**, or the API below.

### Via API

```bash
ZONE=<zone-id>
TOKEN=$(cat ~/.canonry/cf-token)

# List what exists
curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api.cloudflare.com/client/v4/zones/$ZONE/workers/routes" | jq '.result[]'

# Catch-all -> the Worker, with fail-open ON
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  --data '{"pattern":"example.com/*","script":"canonry-traffic-<source-id>","request_limit_fail_open":true}' \
  "https://api.cloudflare.com/client/v4/zones/$ZONE/workers/routes"

# Assets -> NO worker. Omitting "script" is what disables it.
curl -s -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  --data '{"pattern":"example.com/_nuxt/*"}' \
  "https://api.cloudflare.com/client/v4/zones/$ZONE/workers/routes"
```

Cloudflare applies the **most specific** matching route, so the asset route wins on those paths.

Common asset prefixes: `/_nuxt/*` (Nuxt), `/_next/*` (Next.js), `/assets/*`, `/static/*`, `/build/*`.

### Fail open is not the default

`request_limit_fail_open` defaults to **`false`**, and it is set **per route**. Left off, a Worker error or an exhausted request allowance returns 5xx for every request on that route — the entire site, since this is a catch-all.

Verify explicitly:

```bash
curl -s -H "Authorization: Bearer $TOKEN" \
  "https://api.cloudflare.com/client/v4/zones/$ZONE/workers/routes" \
  | jq '.result[] | {pattern, script, request_limit_fail_open}'
```

---

## Step 6 — Activate and schedule

```bash
canonry traffic activate <project> --source <source-id>
canonry schedule set <project> --kind traffic-sync --cron "*/15 * * * *" --source <source-id>
```

Connecting Queue pull as the active source creates or repoints the project's `traffic-sync` schedule. If Canonry staged the source, activate it first. Use `schedule set` to change the cadence. Direct push needs no schedule.

New schedules run every 30 minutes. The example shortens that to 15 minutes if a backlog builds. Keep enough time for retries before messages expire from the queue.

---

## Step 7 — Verify

```bash
canonry traffic sync <project> --source <source-id>
canonry doctor --project <project> --check 'traffic.*'
```

A healthy first sync:

```
Pulled events:    42
Crawler hits:     38  (12 hourly buckets)
AI referral hits: 0
Unknown hits:     4
```

`Unknown` includes any requests Canonry could not classify. A request in this group could come from a browser or an unidentified bot.

Confirm the site is unaffected:

```bash
for p in / /about /some/product; do
  curl -s -o /dev/null -w "$p %{http_code}\n" "https://example.com$p"
done
```

`traffic.source.recent-data` fails and `traffic.source.sync-lag` warns until the first successful sync carries data. Both clear on their own.

---

## Troubleshooting

| Symptom | Cause |
|---|---|
| `Authentication error` on a Workers API call | Token lacks that permission, or the edit has not propagated yet. Wait ~30s and retry. |
| Route added but no events | Route attached to the Worker's Domains tab only, or the Worker was never deployed. |
| Site returns 5xx after attaching | `request_limit_fail_open` is `false`. Set it to `true`. |
| Worker invocations far above expectations | No asset-exclusion route. Check for `/_nuxt/*`, `/_next/*`, `/assets/*`. |
| `queues consumer http add` fails | Token needs Queues: Edit at account scope. |
| Events pulled but all `Unknown` | Normal. Crawler and AI-referral classification needs actual bot traffic. |

---

## See also

- `skills/canonry/references/server-side-traffic.md` — adapter internals, direct-push mode, classification rules
- `docs/data-model.md` — where rollups land
