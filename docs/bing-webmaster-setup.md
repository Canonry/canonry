# Bing Webmaster Tools Setup

Canonry connects to Bing Webmaster Tools (WMT) with an API key or with a sign-in. It pulls URL coverage, indexing status, search performance, crawl stats, sitemaps, site settings and keyword search volume, and it submits pages for indexing.

| | One-click sign-in | API key | Your own OAuth client |
|---|---|---|---|
| Setup | None | You copy one key. | You register one client for the instance. |
| Reads Bing data | Yes | Yes | Yes |
| Submits pages and sitemaps | No | Yes | Yes |

All three work in the dashboard, the CLI and MCP.

---

## Quick path: sign in to Bing

Choose **Sign in to Bing** in project setup, **Project settings → Connections**, **Settings → Data sources** or your project's empty **Search engines → Bing** report. The first sync starts by itself. If Canonry cannot tell which site is yours, choose it from the list. To have an AI agent do it, copy the prompt shown there. In setup and the report, it is under **Use your AI agent, an API key or your own OAuth client**. From the CLI, run `canonry bing connect <project> --sign-in`.

Your site must be [verified in Bing](#step-1--verify-your-site-in-bing-webmaster-tools).

It works where Canonry is open at an `https` address, or at `http://localhost` on the computer that runs it. At an `https` address, a page first names your server, so you can check that it is yours.

The sign-in passes through `connect.canonry.ai`, which holds the secret of Canonry's Bing app. It hands Bing's tokens to your server and does not save them. The [privacy page](https://canonry.ai/privacy) has the details. Your server asks it for a new token about once an hour of use. Your Bing data goes from Bing straight to your server. To turn this off, set `CANONRY_GOOGLE_SIGN_IN_SERVICE=off` in the server's environment.

An OAuth client saved in Settings is used for every new sign-in. A project that already used the built-in sign-in keeps it until you connect it again.

---

## Prerequisites for an API key or your own OAuth client

- A [Bing Webmaster Tools](https://www.bing.com/webmasters/) account
- Your site verified in Bing WMT
- An API key from your Bing WMT account, or an [OAuth client](#sign-in-with-your-own-oauth-client)

---

## Step 1 — Verify Your Site in Bing Webmaster Tools

If your site isn't already verified:

1. Go to [Bing Webmaster Tools](https://www.bing.com/webmasters/)
2. Sign in with your Microsoft account
3. Click **Add a Site** and enter your domain
4. Choose a verification method:
   - **Auto-verify via Google Search Console** (fastest — imports your GSC-verified sites)
   - **CNAME record** — add a DNS record
   - **XML file** — upload a verification file to your site root
   - **Meta tag** — add a meta tag to your homepage
5. Complete verification

> **Tip:** If you've already verified your site in Google Search Console, Bing can import it automatically — this is the fastest path.

---

## Step 2 — Get Your API Key

1. In Bing Webmaster Tools, click the **gear icon** (Settings) in the top navigation
2. Go to **API Access**
3. Copy the **API Key**

The API key grants access to all sites verified under your Bing WMT account.

---

## Step 3 — Configure the API Key in Canonry

This is a one-time setup that stores your Bing API key so canonry can authenticate with the Bing WMT API.

### Web UI

1. Go to **Settings** (gear icon in the sidebar)
2. Open **Data sources → Shared Bing API key**
3. Enter your key and click **Save Bing API key**

The row shows **Configured** when the key is saved.

### CLI

```bash
canonry bing connect <project> --api-key <YOUR_API_KEY>
```

An install administrator can save the key for the instance with `canonry settings bing --api-key <YOUR_API_KEY>`. Then pass `--use-saved-key` to use it.

---

## Step 4 — Connect Bing to a Project and Set Your Site

### MCP

1. Read `canonry_bing_status` with the project name.
2. If disconnected, call `canonry_bing_connect` with the project name. It uses the saved key and returns the account’s sites. On an existing connection, `canonry_bing_sites` retrieves the list from Bing.
3. Call `canonry_bing_set_site` with the owning project and the approved `siteUrl`. Using the saved key and listing account sites require install administrator access. A project writer can select its exclusive canonical site. Match its scheme, host (including `www`), port and path. A bare hostname uses its HTTPS root.

Saved Bing measurements belong to one site. Disconnecting or selecting another site puts them away, and selecting the first site again brings them back. To replace an API key, connect again with the new key. You do not need to disconnect first. Wait for any active Bing sync or inspection to finish before switching or disconnecting. An administrator must authorize or remove a connection whose credentials are shared across projects.

### Web UI

1. In project setup, **Project settings → Connections** or **Settings → Data sources**, find Bing Webmaster Tools
2. Open the line that ends in **an API key or your own OAuth client** and click **Use a key**
3. Enter a key, or leave it blank to use the one in Settings
4. Choose your site and click **Connect and sync**

### CLI

```bash
# Connect (if not done in Step 3)
canonry bing connect <project> --api-key <YOUR_API_KEY>

# List all verified sites
canonry bing sites <project>

# Set the one you want
canonry bing set-site <project> https://example.com/
```

> The site URL must exactly match what's verified in Bing WMT (including trailing slash if present).

---

## Sign In with Your Own OAuth Client

Use this instead of the one-click sign-in when you also want to submit URLs and sitemaps, or when no Canonry server may take part. A person approves the access to Bing in the browser. Canonry then renews the access itself, until that person revokes it. Bing accepts a Microsoft, Google or Facebook account.

Do steps 1 to 3 one time for each Canonry instance. Do step 4 for each project.

### 1. Find the Redirect URI

After the sign-in, Bing sends the browser to the Redirect URI of your instance. The dashboard shows it under **Your own OAuth client**. Or run this command:

```bash
canonry settings
```

The `Bing Webmaster Tools` part of the output shows it:

- On your own computer, it is `http://canonry.localhost:4100/api/v1/bing/callback`. Bing refuses an address with `localhost` or `127.0.0.1`. Browsers open `canonry.localhost` on your own computer too.
- On a server, it starts with the `publicUrl` from `config.yaml`, for example `https://canonry.example.com/api/v1/bing/callback`.

If the Redirect URI is `unknown`, set `publicUrl` in `config.yaml` to the address that people open Canonry at. Then restart Canonry.

### 2. Register an OAuth client in Bing

1. Go to [Bing Webmaster Tools](https://www.bing.com/webmasters/) and sign in.
2. Click the **gear icon** (Settings). Then select **API Access**.
3. If Bing shows its terms, read and accept them.
4. Select **OAuth Client**.
5. Enter a name and the Redirect URI from step 1.
6. Copy the client ID and the client secret.

The two addresses must be exactly the same. One OAuth client has one Redirect URI. If you have two Canonry instances, register two clients.

### 3. Save the client in Canonry

An install administrator saves it under **Your own OAuth client** in the dashboard, or runs this command:

```bash
canonry settings bing --client-id <CLIENT_ID> --client-secret <CLIENT_SECRET>
```

You do not have to restart Canonry. Canonry keeps the client in `config.yaml` and never shows the secret.

### 4. Sign in

1. Get the address of the sign-in:
   - **Dashboard:** choose **Sign in to Bing**.
   - **CLI:** run `canonry bing connect <project> --sign-in`.
   - **MCP:** call `canonry_bing_sign_in` with the project name.
2. Open the address in your browser. It is valid for 15 minutes.
3. Sign in with an account that has the site. Then approve the access.
4. Read the page that opens. It shows the site that Canonry reads.

If the project already uses a site that this account does not have, the page tells you. The old connection then stays. Sign in with the account that has the site, or disconnect first to start over.

Bing asks you to let Canonry view and manage your sites. Canonry needs both, because it also submits URLs and sitemaps.

Canonry selects the site in this order:

1. The site that the project already uses.
2. The verified site with the exact address of the project.
3. The only verified site on the host of the project. This applies only when an administrator started the sign-in.

If the page says that no site is selected, select one:

```bash
canonry bing sites <project>
canonry bing set-site <project> https://example.com/
```

A sign-in replaces the API key of the connection. An API key replaces the sign-in. The saved data and the selected site stay.

Projects with the same domain share one connection, and an administrator must connect them. The connection belongs to the project that connected it. Only that project can sign in again. If that project was deleted or has another domain now, an administrator can connect from any project with the domain.

---

## Usage

### Web UI

**Search engines → Bing** in your project shows Bing Webmaster data including:

- **Connection status** — whether Bing is connected and which site is selected
- **Coverage summary** — percentage indexed, with breakdown of indexed / not indexed / unknown URLs
- **Last inspection timestamp**
- **URL inspection** — inspect individual URLs

### CLI

```bash
# Connection status
canonry bing status <project>

# URL coverage summary (indexed / not indexed / unknown)
canonry bing coverage <project>

# Stored query rows, one per query per week (impressions, clicks, CTR)
canonry bing performance <project>

# Inspect a specific URL
canonry bing inspect <project> https://example.com/page

# View all inspected URLs
canonry bing inspections <project>

# Submit a single URL for indexing
canonry bing request-indexing <project> https://example.com/new-page

# Submit all unindexed URLs
canonry bing request-indexing <project> --all-unindexed

# Disconnect (saved history returns when you select the site again)
canonry bing disconnect <project>
```

### Stored Bing data

`canonry bing sync <project>` reads and stores Bing Webmaster Tools data. The combined `data-refresh` runs both the data sync and the sitemap inspection by default. In **Settings → Scheduled runs**, set a dedicated schedule for either job. Use `--kind bing-sync` for data or `--kind bing-inspect-sitemap` for coverage with `canonry schedule set`.

An enabled dedicated schedule takes that job out of the combined refresh, even when it runs at a different time. Pause or remove it to return the job to the next enabled `data-refresh`.

| Read | What it holds | Source method |
|------|---------------|---------------|
| `canonry bing traffic` | Daily site clicks and impressions. This is the Bing site total. | `GetRankAndTrafficStats` |
| `canonry bing queries` | Clicks, impressions and position per query, one row per week | `GetQueryStats` |
| `canonry bing pages` | The same per page URL | `GetPageStats` |
| `canonry bing crawl-stats` | Daily Bingbot crawl counts, HTTP status counts, robots.txt blocks, pages in index | `GetCrawlStats` |
| `canonry bing sitemaps` | Sitemaps Bing has, with status, URL count and last crawl; child sitemaps under their index | `GetFeeds`, `GetFeedDetails` |
| `canonry bing submit-sitemap` | Ask Bing to read a sitemap: adds a new one, rereads a listed one. It shows in the list after the next sync | `SubmitFeed` |
| `canonry bing site` | URL and content submission quotas left, crawl settings, crawl issues, blocked URLs, page preview blocks, sitelink blocks, URL parameters, geo-targeting, Fetch as Bingbot history, connected pages, user roles | 12 `Get*` settings methods |
| `canonry bing keyword-demand` | Weekly Bing search volume for each tracked query, in the project's country and language | `GetKeywordStats` |

Bing only keeps about six months of history. Canonry keeps every day and week it has read, so history builds up beyond Bing's window from the first sync.

Bing shows only today's links to your site. Each sync saves them, so `canonry bing link-history` can tell which links are new and which are gone. Links to a page are read again when their number changes, or after a week. Bing lists a sample and often none for smaller sites, so check the linking page before you act on a lost link.

The sync starts at most one request every two seconds per Bing account, on the same clock as the URL inspection sweep. If Bing still throttles after the client's retries, work stops until the account cooldown expires (at least ten minutes, or longer when Bing requests it). Saved data stays visible. A run with failures is `partial` when another section succeeded, and `failed` when none did, or when the Bing connection ended during the run. A section succeeds when none of its reads fail and Bing answers at least one, even with an empty list. A section with nothing to ask Bing, such as keyword demand when no tracked query is due, is not attempted, so it is no success. Local logs distinguish the section that failed from sections deferred by the cooldown and record retry timing. Connected pages and user roles need the site owner's account. With another account, they are stored as `unauthorized`, which counts neither as a failure nor as an answer.

Bing jobs on one Bing account run one at a time, in a queue shared by every project on that account: a waiting data sync starts before a waiting coverage sweep, and a job that finds the account in a throttle cooldown waits it out (up to eleven minutes) before it starts. The run stays `queued` while it waits.

Canonry knows the account of a sign-in from the sites that Bing lists for it. If the account has no site, that sign-in counts as an account of its own.

Coverage sweeps check at most 20 pages per run: never-measured URLs first, then the oldest saved inspections. The rest of the sitemap rotates in on later runs, so a 200-page sitemap is fully re-checked about every ten days of daily runs. Bing answers ten page checks per clock minute for the whole account, so all clients that use the account share those ten. Microsoft does not document this limit; it was measured from August 2026 on. A sweep starts at most nine a minute, so a full batch takes a little over two minutes, and a check Bing still refuses is retried when the next minute starts. A run that checks its whole batch is `completed`. A sweep cut short (a page that failed, or an account throttle that stopped it) is `partial`, with the number of its batch's pages left unchecked. Sweeps still stop immediately after the client exhausts an account throttle. Successful measurements are kept even when later pages fail. A sweep that measures nothing leaves the previous coverage snapshot unchanged.

Outcome telemetry distinguishes a Webmaster `data-refresh`, sitemap `url-coverage`, and individual `url-inspection`. Coverage counts report `urls` successfully measured, `attempts` (URL inspections, excluding their client retries), `failures` among those attempts, and `skipped` pages not attempted (left for later runs by the 20-page batch, or by an early stop). `diagnostics.remainingWork` includes both failed and unattempted URLs. For a data refresh these same work counts refer to its eight sections: `skipped` counts the ones deferred by the cooldown or with nothing to ask Bing, and `remainingWork` is the number still incomplete. Older releases counted a section with nothing to ask as an attempt, and reported coverage `skipped` for the cap alone, so do not infer their remaining workload from that field. Exact URLs, queries and error details stay in local logs; telemetry carries only counts, status, retry buckets and an anonymous operation ID.

### Live reads

These ask Bing directly each time they run:

```bash
canonry bing query-pages <project> "<query>"          # pages that showed for a query, per week
canonry bing page-queries <project> <page-url>        # queries a page showed for, per week
canonry bing query-history <project> "<query>"        # one query per day (add --page <url> for weekly rows with position)
canonry bing url-traffic <project> <url> --children   # clicks and impressions for a URL and the URLs under it
canonry bing url-children <project> <url>             # index details for the URLs under a directory
canonry bing links <project> [--url <page-url>]       # inbound links (Bing often returns none for smaller sites)
canonry bing link-history <project> [--status lost]    # saved links, with when each appeared and was lost
canonry bing fetched-urls <project>                   # Fetch as Bingbot history
canonry bing keywords <project> "<keyword>"           # any keyword's Bing volume, weekly history and related keywords
```

### What Bing's API does not expose

The **AI Performance** report in Bing Webmaster Tools is not in Bing's API. That includes Copilot citations, grounding queries, intents, citation share and Topics Portfolio. Canonry cannot read it until Microsoft adds it.

---

## IndexNow (Optional)

IndexNow sends an instant crawl signal to Bing: "these URLs changed, re-crawl them now." Without it, Bing discovers pages on its own schedule (days to weeks). With IndexNow, typically hours.

### Setup

1. Generate a key (any unique string, e.g. a UUID)
2. Host a key file at your site root:
   ```
   https://example.com/<key>.txt
   ```
   File content: just the key string, nothing else.

3. Submit URLs:
   ```bash
   curl -X POST "https://www.bing.com/indexnow" \
     -H "Content-Type: application/json; charset=utf-8" \
     -d '{
       "host": "example.com",
       "key": "<key>",
       "keyLocation": "https://example.com/<key>.txt",
       "urlList": [
         "https://example.com/",
         "https://example.com/page-1"
       ]
     }'
   ```

Expected response: `202 Accepted`

> **Note:** IndexNow only covers Bing (and Yandex). It does NOT affect Google, ChatGPT, Claude, or Gemini.

---

## Submission Limits

Bing WMT enforces these limits on URL submissions via the API:

- **Batch limit:** 500 URLs per request
- **Daily limit:** set per site by Bing, and usually far below the documented 10,000. A site often gets 100 a day.

`canonry bing request-indexing` reads the site's remaining quota (`GetUrlSubmissionQuota`) before it submits anything. It sends only what Bing will accept. The other URLs come back as per-URL errors that give the reason, and the response includes `quota`. Each URL carries `sent`: `false` for one Canonry held back or Bing throttled, which you can ask for again without submitting it twice. To check the quota at any time, run `canonry bing site <project> --kind url-submission-quota`.

---

## Troubleshooting

### `No Bing connection found`

You haven't connected Bing to this project yet.

**UI:** Choose **Sign in to Bing** in **Project settings → Connections** or **Settings → Data sources**.

**CLI:**
```bash
canonry bing connect <project> --sign-in
```

### `Bing API returned 401 Unauthorized`

Your API key is invalid or expired. Get a fresh key from Bing WMT → Settings → API Access.

**UI:** Go to **Settings → Data sources** and update the **Shared Bing API key**.

**CLI:**
```bash
canonry bing disconnect <project>
canonry bing connect <project> --api-key <NEW_KEY>
```

### The browser cannot open `canonry.localhost`

Safari before macOS 26 cannot open this address after the sign-in. In the address bar, change `canonry.localhost` to `localhost`. Do not change the other parts of the address. Then load the page. The code from Bing is valid for 5 minutes.

You can also start again and open the address in Chrome, Edge or Firefox.

### Bing refuses the Redirect URI

The address in Bing is not exactly the same as the Redirect URI of your instance. `canonry settings` shows the correct address. Compare the scheme, the host, the port and the path. If they are different, register an OAuth client with the correct address. Then save its client ID and client secret.

### `The Bing sign-in ended`

The person revoked the access, or the OAuth client of the instance changed. Canonry keeps the saved data and the selected site. Sign in again:

```bash
canonry bing connect <project> --sign-in
```

If the message tells you to reconnect from the project that made the connection, run this command for that project. It has the same domain.

### `Bing refused this instance's OAuth client`

The client ID or the client secret is not correct. Compare them with Bing WMT → Settings → API Access. Then save them again:

```bash
canonry settings bing --client-id <CLIENT_ID> --client-secret <CLIENT_SECRET>
```

### `No site URL configured`

After connecting, you must select which site to use.

**UI:** In **Project settings → Connections**, expand **Bing Webmaster Tools** and choose your site.

**CLI:**
```bash
canonry bing sites <project>           # see available sites
canonry bing set-site <project> <url>  # set the active site
```

### `Site not found` or empty sites list

Your site may not be verified in Bing WMT, or the API key or the sign-in belongs to a different account. Check at [Bing Webmaster Tools](https://www.bing.com/webmasters/).

### Coverage shows mostly "Unknown"

This is normal for first-time setup. Bing hasn't inspected most URLs yet. Run inspections to populate coverage data:

**UI:** Use the URL inspection in **Search engines → Bing** to inspect key URLs.

**CLI:**
```bash
canonry bing inspect <project> https://example.com/important-page
```

Or submit URLs for indexing to prompt Bing to crawl them:
```bash
canonry bing request-indexing <project> --all-unindexed
```
