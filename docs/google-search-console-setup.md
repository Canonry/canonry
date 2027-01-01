# Google Search Console Setup

Canonry integrates with Google Search Console (GSC) via **OAuth 2.0** to pull search performance data, inspect URL indexing status, and submit pages for indexing. [Google Analytics](google-analytics-setup.md) is a separate connection. It uses the same one-click Google sign-in, your own Google app or a service account.

You can complete the entire setup via the **web dashboard** or the **CLI** — both are documented below.

---

## Quick path: sign in with Google

Canonry has its own Google app, so you need no Google Cloud project. Choose **Sign in with Google** in project setup, **Project settings → Connections**, **Settings → Data sources**, or your project’s empty **Search engines** report. To have an AI agent do it, copy the prompt shown there. In setup and the report, it is under **Use your AI agent or your own Google Cloud project**. From the CLI, run `canonry google connect <project>`, with `--type ga4` for Analytics.

**More websites, one Google account.** Once one website is connected, other projects show **Use the same Google account** beside Search Console and Google Analytics, in setup and in Settings. Choose it, then pick the property: there is no new sign-in. Canonry stores no email address, so it names the account by the websites that use it. Each website keeps its own connection, so disconnecting one leaves the others working. Removing Canonry in your Google account ends all of them. This needs an administrator. From the CLI:

```bash
canonry google sign-ins <project>
canonry google connect <project> --from-project <other-project>
```

Add `--type ga4` for Analytics.

One-click sign-in works where Canonry is open at an `https` address, or at `http://localhost` on the computer that runs it. At an `https` address, a page first names your server, so you can check that it is yours.

The sign-in passes through `connect.canonry.ai`, which holds the secret of Canonry's Google app. It hands Google's tokens to your server and does not save them. Its host, Google Cloud, keeps performance records of some requests for up to 30 days, without tokens. The [privacy page](https://canonry.ai/privacy) has the details. Your server asks it for a new token about once an hour of use. Your Search Console and Analytics data goes from Google straight to your server. To turn this off, set `CANONRY_GOOGLE_SIGN_IN_SERVICE=off` in the server's environment.

The same sign-in connects [Google Analytics](google-analytics-setup.md), each with its own approval. It can only read. Use your own Google app, set up in the steps below, when you want to:

- submit sitemaps or request indexing
- connect Google Business Profile, Google Ads or Tag Manager
- open Canonry over plain `http` from another computer
- have no Canonry server in the sign-in

An app saved in Settings is used for every new sign-in. A project that already used the built-in sign-in keeps it, and still syncs, until you connect it again. `canonry google status <project>` shows which one a project uses.

---

## Prerequisites for your own Google app

- A Google Cloud project
- A site verified in [Google Search Console](https://search.google.com/search-console)
- The **Search Console API** and **Web Search Indexing API** enabled in your GCP project

---

## Step 1 — Enable the Required APIs

Two APIs are needed:

1. **Search Console API** — for search analytics, URL inspection, and coverage data
2. **Web Search Indexing API** — for submitting URLs for indexing

In Google Cloud Console:

1. Navigate to **APIs & Services → Library**
2. Search for **Google Search Console API** → click **Enable**
3. Search for **Web Search Indexing API** → click **Enable**

Or go directly:
```
https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=YOUR_PROJECT_ID
https://console.developers.google.com/apis/api/indexing.googleapis.com/overview?project=YOUR_PROJECT_ID
```

> **Note:** The Indexing API is only required if you plan to use the request-indexing feature. All other GSC features work with just the Search Console API.

---

## Step 2 — Create OAuth Client Credentials

1. In Google Cloud Console: **APIs & Services → Credentials → Create Credentials → OAuth client ID**
2. Application type: **Web application**
3. Name: anything (e.g. `canonry`)
4. Under **Authorized redirect URIs**, add the callback URL(s) — see below
5. Click **Create**
6. Copy the **Client ID** and **Client Secret**

> If you haven't configured the OAuth consent screen yet, Google will prompt you. For personal use, set it to **External** with **Testing** status and add your Google account as a test user.

### Which redirect URIs to register

Canonry has two callback paths depending on your setup:

**Option A — Shared callback (recommended).** Local `canonry serve` installs automatically use the local shared callback from `apiUrl` / the serve port. If you configure a `publicUrl` in your canonry server config or pass `--public-url` when connecting, canonry uses that same shared-callback shape for all projects:

```
http://localhost:4100/api/v1/google/callback
```

Register this one URI and you're done. For a custom host, replace `localhost:4100` with your server address.

**Option B — Per-project callbacks (auto-detect fallback).** If canonry cannot resolve a shared callback from `publicUrl` or a local loopback `apiUrl`, it generates a per-project redirect URI based on the request headers:

```
http://localhost:4100/api/v1/projects/<project-name>/google/callback
```

This means you'd need to register a separate redirect URI for **each project** you connect. To avoid this, use Option A by setting a public URL (see Step 3 below).

> **Tip:** If Google rejects the connection with a `redirect_uri_mismatch` error, the error page shows the exact URI to add to your OAuth client's authorized redirect URIs.

---

## Step 3 — Configure Canonry with OAuth Credentials

This is a one-time setup that tells canonry your Google OAuth app credentials.

### Web UI

1. Go to **Settings** (gear icon in the sidebar)
2. Open **Data sources → Your own Google app**
3. Enter your **Client ID** and **Client secret**
4. Click **Save Google OAuth app**

The row shows **Configured** once saved. The same form is in project setup, under **Use your AI agent or your own Google Cloud project**.

### CLI

**During `canonry init`:**
```bash
canonry init --google-client-id <CLIENT_ID> --google-client-secret <CLIENT_SECRET>
```

**After initial setup:**
```bash
canonry settings google --client-id <CLIENT_ID> --client-secret <CLIENT_SECRET>
```

**Environment variables (CI/Docker):**
```bash
export GOOGLE_CLIENT_ID=your-client-id
export GOOGLE_CLIENT_SECRET=your-client-secret
canonry bootstrap
```

---

## Step 4 — Connect GSC to a Project

### MCP

1. Call `canonry_gsc_connect` with the project name and open the returned
   `authUrl` in your browser to grant Google access. Without a saved Google app
   this is the [built-in sign-in](#quick-path-sign-in-with-google).
2. With an instance administrator credential, call `canonry_gsc_properties`.
   Pass the exact `siteUrl` you want to `canonry_gsc_set_property`.
3. Check the saved selection with `canonry_google_connections_list`.
4. Fill the stored data with `canonry_gsc_sync`. The first sync reads the 16
   months Search Console keeps, and `full: true` reads them again later. `days`
   (1 to 180) reads a shorter window. It waits for the sync and returns what it
   stored (`syncSummary`).

Projects with the same connection domain share their selected property. Selecting a different property or disconnecting puts the previous property's stored Search Console data away for all of them, and selecting that property again brings it back. The next sync fills the data for the selected property, including days missed while it was away (Google keeps 16 months). Moving a very large property's data (over a million rows) can pause the server for a minute or more. Wait for active syncs and sitemap inspections to finish before switching.

### Web UI

1. Open **Project settings → Connections** and expand **Google Search Console**
2. Choose **Sign in with Google**. A popup opens with the Google OAuth consent screen.
3. Sign in and grant access. The popup closes automatically.
4. Check the suggested property, then choose **Connect and sync**

The reports are in **Search engines → Google**. In **Performance**, choose **Custom** to set a date range and select **Apply dates**. Clearing table filters keeps that range. Open **AI performance** beside Performance to compare AI clicks and impressions with all traffic.

> If the popup is blocked by your browser, canonry falls back to a full-page redirect. Allow popups for your canonry server URL for the smoothest experience.

### CLI

```bash
canonry google connect <project>
```

This opens your browser to the Google OAuth consent screen. After granting access, canonry stores the tokens and you're ready to go.

If running canonry on a remote server with a different public URL:
```bash
canonry google connect <project> --public-url https://your-server.com
```

---

## Step 5 — Set Your GSC Property

Select a website for scheduled sync and indexing. For a social or video profile, go to [Live and platform reports](#live-and-platform-reports) and use its ID for that report only.

### Web UI

1. Open **Project settings → Connections**, expand **Google Search Console** and choose **Change property**. **Search engines → Google → Setup → Property** has the same choice.
2. Select the website.
3. Save it. Switching websites puts the previous website's saved history away for projects sharing that connection. It returns when you select that website again.

### CLI

```bash
# List available properties
canonry google properties <project>

# Set the one you want
canonry google set-property <project> https://example.com/
```

> Properties in GSC are typically `https://example.com/` (URL prefix) or `sc-domain:example.com` (domain property). Some accounts also surface a numeric property ID (e.g. `364127269`); canonry passes any of these formats straight through to the GSC API. Use whichever matches your verified property.

---

## Step 6 — Configure Sitemaps (Optional)

`list-sitemaps` reads the sitemap registrations already in Google Search Console.
`set-sitemap` only stores Canonry's local default for later inspection or
`--configured` submission. `submit-sitemap` asks Google to submit or resubmit
one or more sitemap URLs for refetching.

### Web UI

Open **Search engines → Google → Sitemaps** and choose **Set as default** on a sitemap's row.

### CLI

```bash
# Auto-discover from GSC + robots.txt
canonry google discover-sitemaps <project> --wait

# Or save Canonry's local default (this does not submit it to Google)
canonry google set-sitemap <project> https://example.com/sitemap.xml

# List sitemap registrations currently in Google Search Console
canonry google list-sitemaps <project>

# Submit one or more sitemap URLs to Google for refetching
canonry google submit-sitemap <project> https://example.com/sitemap.xml https://example.com/news-sitemap.xml

# Resubmit Canonry's saved default, or prefer sitemap indexes (fallback: top-level files)
canonry google submit-sitemap <project> --configured
canonry google submit-sitemap <project> --all

# Submit every standalone top-level sitemap and every child listed by each sitemap index
# (parent index URLs are not redundantly submitted)
canonry google submit-sitemap <project> --all-files
```

Google accepting a sitemap requests a refetch; it does not guarantee that its
URLs will be indexed. Existing read-only OAuth connections must disconnect and
reconnect to grant the full `webmasters` scope required for sitemap submission.
Use `--all` for the normal large-property case; `--all-files` can submit many
more files and Canonry batches them in groups of 50.

---

## Usage

### AI performance

Open **Search engines → Google → AI performance** to see how your website does in Google's AI features.
Select clicks, impressions or click-through rate (CTR) to change the chart. The table lists pages, countries or devices.
Choose the last 7, 30 or 90 days, everything since May 18, 2026, or your own dates.

Each Search Console update saves this report day by day, by page, country and device, so opening it does not call Google.
Everyone who can see the project can open it. It covers three search types:

- **Web**: AI Overviews and AI Mode together.
- **Multimodal search**: Google Lens and Circle to Search.
- **Discover**, which has no devices.

**Overall traffic** shows all traffic of the same search type. It already includes AI, so do not add the two.
The shares compare AI clicks or impressions with that total for the same property and dates.
Google never says which searches led to its AI features, and gives them no position.
Pages can add up to more than the total: when Google shows two of your pages at once, each counts, and the property counts once.

Google's AI figures begin on May 18, 2026, and your report on the first day Google showed your site, if that is later.
The first update that saves the report reads every day and takes longer.
Later updates read the days that are new or that Google corrected. Add `--full` to read them all again.
`canonry google sync <project> --wait` starts one now. Until it has run, administrators see the report live from Google.

**Overview → Impressions** shows the AI impressions in web search under the site's own, with their line and change.
`canonry google performance-daily <project>` prints them too, and the API returns them as `generativeAi`.

```bash
# Pages in AI Overviews and AI Mode over the last 30 days, with totals and shares
canonry google ai-performance <project> --window 30d

# Countries in Discover over every saved day
canonry google ai-performance <project> --type discover --dimension country
```

The API is `GET /api/v1/projects/{name}/google/gsc/ai-performance` and the MCP tool is `canonry_gsc_ai_performance`.
`startDate` and `endDate` in the answer are the days it covers, and `saved` is every day there is.
When `saved` is null, no update has read the report. That is not a zero.

### Live and platform reports

An administrator can also read a report from Google at that moment. The page then says **Live**.
Use it for what an update does not save:

- A verified YouTube, Instagram, TikTok or X profile, from the property menu.
- The pages, countries and devices of the News tab, Google News, image and video search.
- The pages, countries and devices of any traffic before May 18, 2026.

If your connected website and a verified platform profile are available, open **Compare properties** below the chart.
Choose **Compare** beside the connected website or a profile.
Canonry requests that property's total for the same dates, scope and search type.
Google measures how that profile appears on Google surfaces. The platform's own views and engagement are separate.

An instance administrator or a full-instance wildcard key can run this live report using the existing Search Console authorization. The report uses finalized data for inclusive Pacific dates. It leaves website sync, sitemaps and saved performance history unchanged. You can read a platform after OAuth even if you have yet to select a website.

```bash
# Show the AI dashboard with a breakdown by page
canonry google report <project> --start 2026-11-01 --end 2026-11-30 --dashboard --dimension page

# Copy the exact siteUrl from the list, including the sc-creator-profile: prefix
canonry google properties <project> --format json
canonry google report <project> --site-url 'sc-creator-profile:tiktok.com/user/xyz' \
  --start 2026-11-01 --end 2026-11-30 --type discover --dimension total
```

- The CLI defaults to `generativeAi`, `web` and daily rows. Google reports clicks, impressions and CTR for AI features in Search (AI Overviews and AI Mode together), multimodal Search (`webMultimodal`) and Discover (`discover`). AI data begins May 18, 2026. Platform history begins at verification.
- Use `--scope overall` for all traffic on the selected surface. Overall already includes AI. It also supports the News tab (`news`), Google News (`googleNews`), image and video search.
- Group by date, page, country or device where available. Discover omits device. AI, Discover and Google News omit queries and position. Multimodal Search also omits queries. For a total, request `--dimension total` directly. Google may return only top rows or no rows at all.
- The API is `GET /api/v1/projects/{name}/google/gsc/report`. The MCP tool is `canonry_gsc_report`. Both take `startDate`, `endDate` and optional `siteUrl`, `scope`, `type`, `dimension`, `view`, `limit` and `offset`. Use `nextOffset` for the next page. A null value ends the report.
- Use `--dashboard` in the CLI or `view=dashboard` in the API and MCP for up to 1,000 days. Canonry requests up to four reports from Google. The `dashboard` object contains full-period totals, daily results, overall totals and AI shares. Pagination applies only to `rows`. CTR and shares are fractions. A null share means that a comparison is unavailable.

See Google's [Search Analytics reference](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) and [platform property guide](https://developers.google.com/search/blog/2026/12/search-console-api-ai-platforms).

### Web UI

**Search engines → Google** in each project provides:

- **Connection status** — shows whether GSC is connected and which property is selected
- **Search performance table** — date, query, page, clicks, impressions, CTR, and position
- **Index coverage summary** — breakdown of indexed, not indexed, and deindexed pages. Bulk indexing uses the project-wide list of unindexed URLs on the main host, even under table filters. When HTTP and HTTPS inspections exist for the same page, coverage and bulk indexing both prefer HTTPS.
- **URL inspection** — inspect individual URLs and view inspection history
- **Request indexing** — submit URLs to Google directly from the UI

### CLI

A sync goes back to the last day it collected when that is more than 30 days
ago, so days missed while disconnected are filled. It reads about a month at a
time: from that day on to today, then further back. A long sync that stops part
way therefore leaves no gap in the stored days. Each report for a month can hold
up to 1,000,000 rows. Over that limit the read fails before replacing that
dataset. Retry with fewer days, such as `--days 7`, which also reads fewer days
at a time.

For a separate Search Console cadence, use `canonry schedule set <project> --kind gsc-sync --preset daily`. While enabled, it takes over the Search Console sync from the combined `data-refresh`.

```bash
# Sync search analytics data (default: last 30 days)
canonry google sync <project>
canonry google sync <project> --days 90 --full --wait

# Search performance data (one page, ordered by clicks descending)
canonry google performance <project>
canonry google performance <project> --days 30 --keyword "best widgets"
canonry google performance <project> --start 2026-06-01 --end 2026-06-30 --order-by date
canonry google performance <project> --limit 2000 --offset 2000

# Top pages ranked by clicks (aggregated in SQL, one row per page)
canonry google top-pages <project>
canonry google top-pages <project> --start 2026-06-01 --end 2026-06-30 --limit 20

# Google AI, Discover, News, image and video impressions per month, or per day.
# Each sync stores them. The first one reads back 16 months (AI: to May 18, 2026,
# when Google's AI data starts), and Canonry keeps the days after Google drops them.
# IMPR/DAY and CHANGE compare months of different length and partly read months.
# For countries, devices and the share of all traffic, use ai-performance above.
canonry google surfaces <project>
canonry google surfaces <project> --start 2026-11-01 --daily

# The same AI impressions per page, one month beside the month before.
# --sort lost puts the pages that lost the most per day first.
canonry google ai-pages <project> --sort lost
canonry google ai-pages <project> --month 2026-11

# Totals per search query for a window (one row per query, clicks desc).
# `position` is weighted by impressions and `days` counts the dates the query
# appeared. These are the queries Google names; Google leaves rare queries
# out, so the rows do not add up to the property total (use performance-daily).
# The JSON `window.earliestDataDate` is the first stored per-query day: a window
# that starts before it is only partly covered, not a low-traffic period.
canonry google query-totals <project> --start 2026-06-01 --end 2026-06-30
canonry google query-totals <project> --window 90d --limit 500 --offset 500

# Which page Google showed for which search, one row per query and page.
# A search that showed two pages is in both rows, so never add them up.
canonry google query-pages <project> --page /pricing --position beyond-10

# Index coverage summary
canonry google coverage <project>
canonry google coverage-history <project>

# Inspect a specific URL
canonry google inspect <project> https://example.com/page

# Bulk inspect all sitemap URLs
canonry google inspect-sitemap <project> --wait

# View inspection history
canonry google inspections <project>
canonry google inspections <project> --url https://example.com/page

# Structured data problems Google names, with the pages they affect
canonry google rich-result-issues <project>

# Find deindexed pages
canonry google deindexed <project>

# Submit URLs for indexing
canonry google request-indexing <project> https://example.com/new-page
canonry google request-indexing <project> --all-unindexed

# Connection management
canonry google status <project>
canonry google disconnect <project>
```

---

## Troubleshooting

### `Google connection is incomplete — please reconnect`

The OAuth tokens are missing or expired beyond recovery.

**UI:** In **Project settings → Connections**, expand **Google Search Console**, click **Disconnect**, then **Sign in with Google** again.

**CLI:**
```bash
canonry google disconnect <project>
canonry google connect <project>
```

### `The Google sign-in ended`

Google ended the connection. Run the command from the message: `canonry google connect <project>`. Canonry keeps the saved history and the property.

Projects with the same domain share one connection. If the message says that another project made the connection, run the command with the name of that project.

### `The stored Google credentials are no longer valid`

Google refused the Google app that is saved in Canonry. The app changed, or its client secret is wrong.

1. Save the correct client ID and secret, as in [Step 3](#step-3--configure-canonry-with-oauth-credentials).
2. Run the command from the message: `canonry google connect <project>`.

### The connection stops after seven days

Your Google app is External and its status is **Testing**. Google ends each connection to such an app after seven days.

1. Open [Audience](https://console.cloud.google.com/auth/audience) and choose **Publish app**.
2. Connect again with `canonry google connect <project>`.

### `redirect_uri_mismatch` error during OAuth

Google rejected the callback because the redirect URI isn't registered. The error page shows the exact URI that was used.

**Fix:** Go to [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials), click your OAuth client, and add the URI shown in the error to **Authorized redirect URIs**.

### `Token exchange failed (400)`

The OAuth callback failed. Common causes:
- The redirect URI in your Google Cloud Console doesn't match the canonry server URL
- The authorization code expired (they're single-use and expire in minutes)
- Try connecting again — the code is generated fresh each time

### `Search Console API not enabled` — connection succeeds, then every call returns 403

**Symptom:** the OAuth flow completes and the connection is stored, but opening the
project immediately shows an **"Action needed — Enable the Search Console API"**
banner (and, in the CLI, a `FORBIDDEN` with the message below). The first live call
canonry makes — listing your Search Console properties — returns 403.

**Cause:** when you use **your own** Google OAuth client, granting OAuth consent is
**not** enough — the **Search Console API must also be enabled on that OAuth client's
Google Cloud project.** OAuth authorizes the *account*; enabling the API authorizes the
*project* to call it. They are separate steps, and the second is easy to miss.

**Fix:** enable both APIs on the GCP project that owns your OAuth client, wait ~2–5
minutes for the change to propagate, then retry:

- **Search Console API** — required for all GSC features:
  ```
  https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=YOUR_PROJECT_ID
  ```
- **Web Search Indexing API** — required only for the request-indexing feature:
  ```
  https://console.developers.google.com/apis/api/indexing.googleapis.com/overview?project=YOUR_PROJECT_ID
  ```

The dashboard banner, the CLI message and `canonry doctor` link straight to the enable
page, with your project number already filled in. The 403 does **not** log you out — a Google permission error is not
a canonry session error, so your dashboard session stays valid while you fix it.

### `Indexing API returned 403`

Either:
- The Web Search Indexing API isn't enabled in your GCP project
- The OAuth scopes don't include indexing — disconnect and reconnect to re-authorize

### `No properties found`

Your Google account doesn't have any verified properties in Search Console, or you authorized with the wrong account. Verify your site at [Google Search Console](https://search.google.com/search-console).

### `GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be set`

Both values are required.

**UI:** Go to **Settings → Data sources → Your own Google app** and fill in both fields.

**CLI:**
```bash
canonry settings google --client-id <ID> --client-secret <SECRET>
```

### Popup blocked during OAuth (UI)

Some browsers block the OAuth popup. Either:
- Allow popups for your canonry server URL and try again
- Canonry will automatically fall back to a full-page redirect if the popup can't open
