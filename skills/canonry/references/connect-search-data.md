# Connect Search Console, Analytics and SEO rankings

Use this workflow in three cases:

- A person wants to connect Search Console, Google Analytics or an SEO provider.
- One of these connections stopped.
- A person has no ideas for queries. The searches that people type into Google are a good source.

[The public guide](https://docs.canonry.ai/guides/connect-search-data) has the same steps for the person, with a link to each Google page.

## Rules

1. The person does each step on a Google or DataForSEO page.
2. The person enters each credential in the dashboard, in their own terminal or in their own editor. Never ask for a client secret, an API password or a sign-in code in chat. Never put one in a command that you run or in a tool argument. Never open `config.yaml`, because it holds every credential.
3. Before each part, ask for approval one time. Name what you will read, save and start, and what it costs. An approval does not cover the next part.
4. Never disconnect to repair a connection. A new sign-in keeps the property and its history. `cnry google disconnect` and `cnry ga disconnect` remove the property, and its history returns only when somebody selects that property again.
5. Never replace a saved property without approval. A different property puts the saved history away for every project that shares the connection. The history returns only when somebody selects the first property again.
6. Give one step at a time, with its link. Make sure that it worked before you give the next step.

## 1. Look at what is there

These reads are stored. They do not call Google and they cost nothing.

| Question | CLI, with `--format json` | MCP tool |
|---|---|---|
| Does Canonry have a Google app? | `cnry settings`: `google.configured` (long output) | `canonry_settings_get` |
| Which connections and properties are saved? | `cnry google status <project>` | `canonry_google_connections_list` |
| Did the last syncs work? | `cnry runs <project> --limit 10`: `kind`, `status`, `error` | `canonry_runs_list` |
| When was the last Analytics sync? | `cnry ga status <project>` | `canonry_ga_status` |
| How new is the search data? | `cnry google query-totals <project> --limit 1`: `window.latestDataDate` | `canonry_gsc_query_totals` |
| Which refreshes are scheduled? | `cnry schedule list <project>` | `canonry_schedules_list` |
| Is an SEO source ready? | `cnry seo context <project>`: `available`, `reason` | `canonry_seo_context` |

Start at the first part that is missing. Skip each part that works. A `doctor` schedule is a health check of Canonry, not a data refresh.

When Google ends a connection, these reads still show it as saved. If a sync failed, or the person says that the data stopped, ask for approval to test at Google:

```bash
cnry doctor --project <project> --check 'google.auth.*' --check 'ga.*' --format json
```

The MCP tool is `canonry_doctor`. Exit code 1 means that a check found a problem. Each check names its repair.

If a tool in this workflow is missing and your catalog is not fixed, load its toolkit with `canonry_load_toolkit`: `gsc`, `ga`, `seo`, `setup` or `monitoring`.

## 2. Google app

If `google.configured` is `true`, skip this part. Canonry signs in through a Google app that the person owns. One app covers all projects.

Three questions decide the type of app, so ask them first:

1. Which Google account opens Search Console, and which one opens Analytics?
2. Who signs in with them?
3. Does the person also want Business Profile, Google Ads or Tag Manager?

| Answer | App |
|---|---|
| One account opens both, the person signs in with it, and nothing else is needed | Personal, made with that account: [one Google page](https://console.cloud.google.com/auth/overview/personal?clientType=web) |
| A client or a colleague signs in, or there are two accounts | External, then published |
| Everybody who signs in is in one Google Workspace | Internal |
| Business Profile, Google Ads or Tag Manager is needed | External or Internal, in the Google Cloud project that has those APIs |

Google cannot change a personal app to a different type later. For Business Profile, Google Ads or Tag Manager, read [google-business-profile.md](google-business-profile.md) or [google-marketing.md](google-marketing.md) first. They have more steps at Google.

The person does these steps:

1. Make the app as a **Web application**, with this authorized redirect URI: `http://localhost:4100/api/v1/google/callback`. Use `localhost`, also when Canonry shows `127.0.0.1`. If the port is different, change it. For a server with a public address, use that address with the same path.
2. Save the client ID and the client secret in the dashboard before they close the Google page. Google shows the secret one time only. The place is **Settings**, in the Google section.
3. If the app is External, choose **Publish app** before the first sign-in. While the status is **Testing**, Google ends each connection after seven days.
4. In the project of the app, enable the APIs with [this link](https://console.cloud.google.com/flows/enableapi?apiid=searchconsole.googleapis.com,analyticsdata.googleapis.com,analyticsadmin.googleapis.com). Google names the project of a personal app `personal-mode-app` by default. Then wait five minutes.

If there is no dashboard, the person runs this command in their own terminal in place of step 2:

```bash
read -rs SECRET && cnry settings google --client-id "<client ID>" --client-secret "$SECRET" --target server
```

It waits for the secret. The person pastes the secret and presses Enter. The secret does not appear on the screen or in the shell history.

There is no MCP tool for this, because agents do not handle credentials. Read `google.configured` again to make sure that the app is saved.

## 3. Search Console

First, tell the person what Google asks for: permission to view and manage Search Console, and to submit pages. Canonry reads. It submits a sitemap or a page only when somebody asks for it.

1. Make a sign-in link: `cnry google connect <project> --format json` (`canonry_gsc_connect`). Give `authUrl` to the person. It works one time, for 15 minutes. If it returns to `localhost`, the person must open it on the computer that runs Canonry.
2. Wait until the person tells you that the page shows `Connected successfully!`. If Google shows a checkbox for each permission, they must select all of them.
3. List the properties: `cnry google properties <project> --format json` (`canonry_gsc_properties`).
4. Recommend one property. If the list has `sc-domain:` with the domain of the project, recommend that one. It covers every subdomain, and both `http` and `https`.
5. After the person approves the property, save it: `cnry google set-property <project> <property>` (`canonry_gsc_set_property`). Copy it exactly from the list, because Canonry saves a wrong one without an error.
6. Load up to 16 months of history: `cnry google sync <project> --full --wait` (`canonry_gsc_sync` with `full: true`). Then Canonry also reads the sitemap and asks Google which of its pages are indexed. Both are free. When you ask for approval, name both.
7. Read the result: `cnry google query-totals <project> --window 90d --limit 20`. Tell the person the newest date in the data. Google publishes the last days late.

If the list is empty, run `cnry doctor --project <project> --check google.auth.scopes`. It shows if a permission is missing. If no property matches the domain of the project, stop. The person must [add the site to Search Console](https://support.google.com/webmasters/answer/34592), or sign in with a different account.

If step 7 shows no searches, the property is probably new. Its first data appears after a few days.

## 4. Google Analytics

Analytics uses the same Google app and needs its own sign-in. Google asks for permission to view the data.

1. Make a sign-in link: `cnry google connect <project> --type ga4 --format json` (`canonry_ga_oauth_start`). Give `authUrl` to the person.
2. List the properties: `cnry ga properties <project> --format json` (`canonry_ga_properties`).
3. After the person approves the property, save it: `cnry ga connect <project> --property-id <number>` (`canonry_ga_connect`). The ID is a number, not the measurement ID that starts with `G-`.
4. Load the data: `cnry ga sync <project> --days 90` (`canonry_ga_sync`). The first load also reads 180 days of traffic sources and key events.
5. Read the result: `cnry ga overview <project> --window 90d` (`canonry_ga_overview`).

## 5. Daily refresh

Canonry does not refresh this data without a schedule. Propose one schedule for all connected sources, and name the hour and the time zone:

```bash
cnry schedule set <project> --kind data-refresh --every-days 1 --start-date <today> --at 06:00 --timezone <zone> --create-only
```

The MCP tool is `canonry_schedule_set`, with `recurrence: { everyDays: 1, startDate, time }` and `expectedUpdatedAt: null`. Both forms refuse to replace a schedule that is already there. If one is there, show it and ask what to change.

If the computer sleeps or Canonry is off at that hour, the refresh starts when it is back. Do not use a preset such as `daily@6`, because it skips a refresh while the computer sleeps.

A schedule is approval for recurring work. This one costs nothing: it starts no check and no SEO refresh.

## 6. Searches into queries

If Canonry cannot suggest queries, this part is also the way forward.

1. Read the saved searches: `cnry google query-totals <project> --window 90d --limit 100 --format json`. Read the tracked queries: `cnry query list <project> --format json`.
2. Read `mode` from `cnry run preview <project> --format json` (`canonry_run_preview`), which is free. If it is `advanced`, obey the paragraph about Advanced portfolios below in place of step 6.
3. Choose the searches that show what a buyer needs. Leave out a search that has the brand name, and one that a tracked query already covers.
4. Write each one as a question that an AI assistant can answer with names of businesses. Keep the service and the condition from the search. If the business serves one area, add that area to each question. If you do not know the area, ask.
5. Show a table with the search, its clicks and impressions, and the query that you propose. The person chooses which ones and how many. Each check asks every query on every engine, and a paid engine charges for each answer. Clicks show interest in Google, not how frequently people ask an AI assistant.
6. Add the approved queries: `cnry query add <project> "<query>" "<query>"` (`canonry_queries_add`). The result shows the class of each query. A `branded` one has the brand name in it.
7. Preview the next check: `cnry run preview <project> --format json`. Tell the person the engines and `requestCount`. If `blockedReason` is `no-provider`, the person must connect an answer engine first, under **Settings**. [Providers](https://docs.canonry.ai/providers) has the steps.
8. Start the check only after a new approval, because a paid engine charges for it: `cnry run <project> --wait` (`canonry_run_trigger`).

An Advanced portfolio measures only assigned queries, so `query add` is not sufficient there. The person assigns queries in the dashboard, under **Queries**, with **Add query**. As an alternative, use `canonry_query_tracking_workspace`, `canonry_query_tracking_preview` and `canonry_query_tracking_commit`, and get approval for the exact preview.

## 7. SEO provider (optional)

Search Console covers only the site of the person. An SEO provider estimates how many people search for a term and where other sites rank. DataForSEO is a paid service that charges the person directly. If the person does not need those answers, do not propose it.

The person makes [the account](https://app.dataforseo.com/register), completes its verification, and copies the API login and the API password from **API Access**. Then the person adds the `seo` block to `~/.canonry/config.yaml`. If `CANONRY_CONFIG_DIR` is set, the file is in that folder. [The guide has the block](https://docs.canonry.ai/guides/connect-search-data#9-add-seo-rankings-optional), with the limits for one refresh, one day and one month. Tell the person to copy the file first, because a mistake in the block stops every `cnry` command.

Then do these steps:

1. Make sure that `cnry seo context <project> --format json` shows `available: true`. A restart is not necessary. Then tell the person to delete the copy, because it holds every credential.
2. Look for a saved profile: `cnry seo profile list <project>` (`canonry_seo_profiles`). `seo profile set` replaces a profile that has the same ID.
3. After approval, save a profile: `cnry seo profile set <project> <profile-id> --file profile.json` (`canonry_seo_profile_set`). The guide has an example file. This costs nothing now, but a `seo-sync` schedule refreshes every saved profile. An Advanced portfolio needs its exact scope and `expectedPlanRevision` from `seo context`.
4. Count the work, which is free: `cnry seo refresh-intent <project> <profile-id> --format json` (`canonry_seo_refresh_intent`). It returns `taskCount` and a token, but not the price.
5. Ask for approval. Name the profile, `taskCount` and the limit for one refresh. No command shows this limit, so ask the person which limit they set in the block. Canonry refuses a refresh that can go over it.
6. After approval, do step 4 again, because a token is valid for five minutes. Then start the refresh: `cnry seo sync <project> --intent-token <token> --idempotency-key <key> --format json` (`canonry_seo_sync`, where the token is `quoteToken`). The key is a name that you choose.
7. Read the run until it is complete: `cnry seo run show <project> <run-id>` (`canonry_seo_run`). Do not stop Canonry before that. Then read `cnry seo ranked-keywords <project>` (`canonry_seo_ranked_keywords`). The volumes and the traffic are estimates.

If you do not know whether the refresh started, send the same token and key again. That cannot start a second one. If the refresh failed, repair the cause and ask again. Then use a new token and a new key.

The rankings also show new searches. If `trackedInAiVisibility` is `false`, no query covers that search, so you can propose it as in part 6.

A `seo-sync` schedule spends money each time. If the person does not ask for a cadence, do not propose one.

## When something fails

| What you see | Cause | Repair |
|---|---|---|
| `Google OAuth is not configured` | Canonry has no Google app, or the command did not have `--target server` | Part 2, step 2 |
| `redirect_uri_mismatch` at Google | The app does not have the address of Canonry | `cnry doctor --project <project> --check google.auth.redirect-uri` shows it. The person adds it to the app |
| `client_user_mismatch` at Google | A personal app accepts only the account that made it | Sign in with that account, or make an External app |
| `Google hasn’t verified this app` at Google | An External app asks for Analytics, and Google did not review it | Normal for an app that the person made. They choose **Advanced**, then **Go to** and its name |
| `Invalid or tampered state parameter`, or `OAuth state is unknown, expired, already used` | The link is old or used | Make a new link |
| `API is not enabled` | The Google API in the message is off | Give the person the link in the message. They choose **Enable** and wait five minutes. Then try again |
| `Google refused access` or `rejected by Google (403)` | The account cannot open the property | The person opens the property at Google with the same account |
| `User does not have sufficient permission for site` | The account cannot open the site in Search Console | A new sign-in link. The person signs in with an account that can open the site |
| `Google sign-in ended` or `invalid_grant` | Google ended the connection | A new sign-in link, then `cnry google sync <project> --wait` or `cnry ga sync <project>`. Each one loads the last 30 days. The property and the schedule stay |
| `stored Google credentials are no longer valid` or `invalid_client` | The Google app in Canonry changed, or its secret is wrong | Part 2, step 2. Then a new sign-in link |
| The connection stops every seven days | The External app has the status **Testing** | The person publishes the app, then signs in again |
| `from the project that made the connection`, or `owned by a different project` | Projects with the same domain share one connection. Only the project that made it can connect again | Ask the person which project made it. Then make the sign-in link for that project |
| Every command stops with an error after the `seo` block, such as `CONFIG_INVALID` | The block has a mistake | The person puts the copy of the file back. Do not try again before that |
| `The SEO provider could not complete this task.` in `seo run show` | DataForSEO refused the login, or the account is not verified or has no credit | The person compares the login with **API Access**, and looks at the balance |
| `This idempotency key belongs to a different SEO refresh.` | A refresh used this key before | Read `cnry seo runs <project>`. If that refresh is the one that you want, do not start another. For a new one that the person approved, choose a new key |

If a sync fails or is cancelled, `--wait` ends with the reason. Without `--wait`, read it with `cnry run show <run-id>` (`canonry_run_get`). Repair the cause before you ask to try again.

## Done

Tell the person:

- which properties are connected, and the newest date in the data
- when the next refresh is, or that there is none
- which queries you added, and when a check asks them, or that no check is planned
- what you did not do, such as an SEO source that they did not want
