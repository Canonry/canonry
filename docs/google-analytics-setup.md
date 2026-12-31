# Google Analytics 4 Setup

Canonry can read a Google Analytics 4 property through Google OAuth or a service account.

## Connect with MCP and Google OAuth

Use a write-capable MCP connection and an instance administrator key. At localhost or an HTTPS installation, Canonry's built-in Google app can authorize read-only Analytics access without a Google Cloud project of your own. A configured own app still takes precedence.

1. Call `canonry_ga_oauth_start` with the project name. Open the returned
   `authUrl` in your browser and grant access.
2. With an instance administrator credential, call `canonry_ga_properties`
   to list the GA4 properties your Google account can access.
3. Pass the selected numeric `propertyId` to `canonry_ga_connect`. It verifies
   access with Google. Read `canonry_ga_status` to confirm the effective
   property. A project with a service account uses that account first.

Before changing or disconnecting a shared property, read `revision` from `canonry_ga_status` or `cnry ga status <project> --format json`. Pass it as `expectedRevision` to `canonry_ga_connect` or `canonry_ga_disconnect`, or as `--expected-revision` to `cnry ga connect` or `cnry ga disconnect`. The dashboard sends it automatically. If the connection or the affected projects change, refresh status and review them again.

## Connect in the dashboard

1. Open **Project settings → Connections** and expand **Google Analytics**. Project setup, **Activity** and **Settings → Data sources** have the same sign-in. With several projects, Settings asks which one.
2. Choose **Sign in with Google** and consent to read-only access. If another website here is already connected, you can choose **Use the same Google account** instead. Only an instance administrator can sign in.
3. Your properties load after you sign in. Check the suggested property, then choose **Connect and sync**. Projects on the same domain share this Google connection. A project service account takes precedence.

Later updates follow the **Data updates** schedule in **Project settings → Schedule and alerts**. To update at once, choose **Sync now** in Settings.

The connected row has **Events that count as leads**, **Change property** and **Disconnect**.

Saved reports belong to their property. They are kept when you change the property or disconnect, and return when you connect that property again. Disconnecting removes this project’s service account and, when this project made it, the domain’s shared GA4 sign-in. That disconnects every other project on the domain, so check them before confirming.

The broker at `connect.canonry.ai` exchanges and refreshes the tokens without storing them. The tokens and Google reports are stored on your Canonry install; reports go directly from Google. See [privacy](https://canonry.ai/privacy). You can still configure your own app, or connect a service account as below. Plain HTTP on a remote host requires an own OAuth app.

The steps below cover the service account option in the dashboard and the CLI.

---

## Prerequisites

- A Google Cloud project (the same one you use for Google Search Console is fine)
- Admin access to your GA4 property
- The **Google Analytics Data API** enabled in your GCP project

---

## Step 1 — Enable the Google Analytics Data API

This is the most commonly missed step. The GA4 Data API must be explicitly enabled in your GCP project.

1. Open [Google Cloud Console](https://console.cloud.google.com) and select your project
2. Navigate to **APIs & Services → Library**
3. Search for **Google Analytics Data API**
4. Click **Enable**

Or go directly:
```
https://console.developers.google.com/apis/api/analyticsdata.googleapis.com/overview?project=YOUR_PROJECT_ID
```

> **Note:** If this API is off, the connection fails, also when the credentials and the property access are correct. The message names the API and has the link to enable it.

---

## Step 2 — Create a Service Account

1. In Google Cloud Console: **IAM & Admin → Service Accounts → Create Service Account**
2. Name it anything (e.g. `canonry-ga4`)
3. **Skip** the optional GCP role grant — GA4 access is set in GA itself, not here
4. Click **Done**
5. Open the service account → **Keys → Add Key → Create new key → JSON**
6. Download the `.json` key file

---

## Step 3 — Grant Property Access in GA4

The service account needs **Viewer** (or higher) access to your GA4 property.

1. Go to [Google Analytics](https://analytics.google.com)
2. Admin → **Property Access Management** (in the Property column)
3. Click **+** → **Add users**
4. Enter the service account email (e.g. `canonry-ga4@your-project.iam.gserviceaccount.com`)
5. Role: **Viewer** → Save

> Access propagates within a few seconds to a minute.

---

## Step 4 — Find Your GA4 Property ID

1. GA4 Admin → **Property Settings**
2. Copy the **Property ID** (a plain number, e.g. `123456789`)

> This is **not** the Measurement ID (which starts with `G-`).

---

## Step 5 — Connect via Canonry

### Web UI

1. In **Project settings → Connections**, expand **Google Analytics**, open **Use your own Google Cloud project** and choose **Add key file**. Project setup, **Activity** and **Settings → Data sources** have the same form.
2. Enter your **Analytics property ID** (the numeric ID from Step 4)
3. Click **Upload .json key file** and select the service account key file you downloaded in Step 2
4. Click **Connect Analytics**

Canonry verifies access and starts the first sync. The reports are in **Activity**. If you have several analytics sources, pick Google Analytics 4 there.

### CLI

```bash
canonry ga connect <project> --property-id <id> --key-file ./canonry-ga4.json
```

Example:
```bash
canonry ga connect ainyc --property-id 527609434 --key-file ./canonry-ga4.json
```

Canonry will verify the credentials by making a test API call. On success:
```
GA4 connected for project "ainyc" (property 527609434).
```

---

## Usage

### Web UI

Open **Activity** in your project to see the following reports.

- **Visitors**: visits, visits from search and from AI assistants, engaged visits and key events for 7, 30, 90 or 180 days, compared with the previous period of the same length. Pick a figure to chart it by day. Below it: channels, AI assistants and the pages AI visitors land on.
- **Google organic search traffic**: open **Organic search** under Channels. This is GA4’s "Google organic search traffic: Landing page + query string" report (clicks, impressions, CTR, average position and active users per landing page, with GA4’s own Total row) for the last 7, 28, 90 or 180 days. Needs the property’s Search Console link; see [Search Console landing pages](#search-console-landing-pages).
- **Pages**: page views, average time and pages per visit, then every page with its own figures.
- **Social**: visits by platform, from ads or not, with conversions where they are measured.

The property, the events that count as leads and **Disconnect** are in **Project settings → Connections**. Disconnect keeps the property’s stored data, and it returns when you connect that property again.

### CLI

```bash
# Sync last 30 days of traffic data
canonry ga sync ainyc

# Read six months against the previous six months
canonry ga overview ainyc --window 180d

# Refresh six months of traffic details
canonry ga sync ainyc --days 180

# Show top landing pages by sessions
canonry ga traffic ainyc

# Show landing page coverage with index + citation overlay
canonry ga coverage ainyc

# GA4's Search Console landing-page report (7d, 28d, 90d or 180d; 28d is GA4's default)
canonry ga search-landing-pages my-project --window 28d

# Refresh only that report
canonry ga sync my-project --only search-landing

# Connection status
canonry ga status ainyc

# Disconnect. A Google sign-in that another project with the same domain made stays
canonry ga disconnect ainyc
```

### Schedule a GA4 sync

Set a dedicated schedule with `canonry schedule set <project> --kind ga-sync --preset daily`. While enabled, it takes over the GA4 sync from the combined `data-refresh`.

### Search Console landing pages

`canonry ga search-landing-pages` and the dashboard's **Google organic search traffic** table show GA4's own "Google organic search traffic: Landing page + query string" report (Reports, Library, Search Console collection). GA4 only has these figures once the property is linked to Search Console:

1. In GA4, open **Admin, Product links, Search Console links** and link the Search Console property for the site, choosing the web data stream.
2. Run `canonry ga sync <project>` (or `--only search-landing`). GA syncs, including scheduled data refreshes, fetch missing or stale report windows. Matching snapshots less than one hour old are reused.

What to expect:

- When GA4 returns a shorter page than requested, sync continues until it reaches the reported row count or a limit. A repeated page that leaves fewer distinct rows than GA4 reported marks the window as capped.
- Sync reuses complete snapshots only when the GA4 property, reporting time zone, exact dates and report definition match. A failed attempt is retried. Extending to 180 days fetches GA4's full 180-day report: distinct active users cannot be added from shorter windows. Reused snapshots keep their original sync time.
- Each window (7, 28, 90 or 180 days) ends **yesterday in the GA4 property's time zone**, exactly like GA4's own "Last N days" ranges, so the 28-day window matches the report GA4 opens on.
- The **Total** row is GA4's own total for every page, not a sum of the rows listed.
- **Active users** is GA4's plain Active users metric from the same report, which is what GA4 shows in this column (it is not limited to Google organic sessions).
- Search Console data reaches GA4 about **48 hours late**, so the last days of each window are thin, the same as in GA4.
- These figures come through GA4's Search Console link, so they can differ from Canonry's own Search Console sync (`canonry google performance`) for the same days.
- At most 10,000 landing pages are stored per window, the ones with the most clicks, then impressions; the read says when GA4 reported more.

---

## Troubleshooting

### Google organic search traffic reads `unavailable`

GA4 refused the Search Console metrics for the property, which is what a property **without a Search Console link** is expected to do (the exact response from an unlinked property has not been captured yet). Google's message is shown with the status. Link Search Console as described in [Search Console landing pages](#search-console-landing-pages), then run `canonry ga sync <project> --only search-landing`. A failed or refused refresh never fails the GA sync and keeps the last good snapshot of the same GA4 property, which still shows its own dates. A snapshot from a property the project was connected to before is never shown: `canonry ga connect` with a different property puts it away, and until the next sync the report reads as never synced.

### `The Google Analytics Data API is not enabled`, or `The Google Analytics Admin API is not enabled`

The API in the message is off in your Google Cloud project. The Data API reads the reports. The Admin API reads the list of properties.

1. Open the link in the message. It opens the page of that API in the correct project.
2. Choose **Enable**.
3. Wait five minutes, then try again.

If you use Google sign-in, enable [both APIs](https://console.cloud.google.com/flows/enableapi?apiid=analyticsdata.googleapis.com,analyticsadmin.googleapis.com) at the same time.

### `GA4 API authentication failed — check service account permissions`

Either:
- The service account hasn't been added to the GA4 property (Step 3)
- The wrong property ID was used (Step 4)
- Access hasn't propagated yet — wait 1–2 minutes and retry

### `Google refused access to GA4 property`, or `rejected by Google (403)`

The Google account or the service account cannot open the property. To make sure, open the property in Google Analytics with the same Google account. For a service account, do [Step 3](#step-3--grant-property-access-in-ga4) again.

### `The Google sign-in ended`

Google ended the connection. Run the command from the message: `canonry google connect <project> --type ga4`. Canonry keeps the saved data and the property.

Projects with the same domain share one connection. If the message says that another project made the connection, run the command with the name of that project.

If this occurs every seven days, your Google app is External and its status is **Testing**. [Publish the app](google-search-console-setup.md#the-connection-stops-after-seven-days).

> CAUTION: Do not disconnect to repair a connection. Connect again. A disconnect removes the property for every project that uses the connection, and their saved data returns only when the property is selected again.

### `The stored Google credentials are no longer valid`

Google refused the Google app that is saved in Canonry. Do [the steps for Search Console](google-search-console-setup.md#the-stored-google-credentials-are-no-longer-valid), and add `--type ga4` to the connect command.

### `Failed to get access token`

The JSON key file is invalid or the private key is corrupted. Download a fresh key from the GCP service account console.

### `JSON file is missing required fields: client_email and private_key`

You uploaded the wrong type of credential file. Make sure you downloaded a **service account key** (IAM & Admin → Service Accounts → Keys), not an OAuth client JSON.

### `No GA4 connection found`

You haven't connected GA4 to this project yet.

**UI:** Open **Project settings → Connections**, expand **Google Analytics** and choose a connection method.

**CLI:** Run `canonry ga connect` with your property ID and key file.

### Stored acquisition detail

`canonry ga acquisition <project>` exposes stored GA4 sessions by date, channel,
source, medium, host and normalized landing page. Tracking-only query variants
merge; meaningful query parameters stay distinct. Grouping and filtered totals
run in SQL, with bounded pagination afterward. This read never calls Google.
A never-synced project returns an empty result; a failed sync keeps old rows and
reports its stored error. Coverage and sync timestamps describe stored evidence.
Rows have no GA property identity, so connecting the project to another GA4
property, or disconnecting it, puts them away with the rest of its GA data. They
return when you connect the first property again; until then the next sync fills
them from the property it uses now. GA4 can threshold or fold
long tails into `(other)`; these are reported sessions, not a reconciliation
with other GA totals.

GA4 syncs reuse previously fetched daily data when you widen the range. They fetch missing dates, refresh the latest two weeks for late updates, and reconcile older dates monthly. After time away, the first sync also fetches the days it missed, up to 180 days back. It saves its own days first, then fetches the missed ones week by week. If Google Analytics fails on a week, the sync still completes and says where it stopped, and the next sync goes on from there. Unique-user totals and rates still come from GA4 reports for each complete window. The first sync after upgrading fetches its own days in full. Earlier days count as fetched where landing pages were already stored around them.
