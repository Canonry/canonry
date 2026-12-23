# Connect Search Console, Analytics and SEO rankings

Search Console shows the Google searches that bring people to your site. Analytics shows what those people do next. This guide connects both to Canonry and refreshes them each day. Then it turns real searches into queries that Canonry tracks in AI answers. The last step adds SEO rankings from a paid provider, and is optional.

Canonry reads the data from Google directly and stores it in its own database. The Search Console API is [free of charge](https://developers.google.com/webmaster-tools/pricing).

## What you need

- Canonry, with a project. [Installation](../site/quickstart.md) has the steps. The examples use a project named `acme`.
- A Google account that can open your site in [Search Console](https://search.google.com/search-console) and in [Google Analytics](https://analytics.google.com/).

If your site is not in Search Console, [add it there first](https://support.google.com/webmasters/answer/34592). Google starts to collect data at that moment. The first data appears after a few days.

## 1. Make your Google app

Canonry signs in to Google through a small app that you own. Google calls it an OAuth client. You make it one time, and all of your projects use it.

1. Open [Google's personal app page](https://console.cloud.google.com/auth/overview/personal?clientType=web) with the Google account that can open your site.
2. Choose **Create a new project**.
3. For the application type, choose **Web application**.
4. Add this authorized redirect URI:

   ```text
   http://localhost:4100/api/v1/google/callback
   ```

5. Accept the terms. The checkbox for an AI-powered agent is optional, and Canonry works without it.
6. Choose **Continue**.
7. Copy the **Client ID** and the **Client secret**. Google shows the full secret one time only.

This address is also right if your browser shows `127.0.0.1`. If Canonry uses a different port or a public address, see [Which redirect URIs to register](../google-search-console-setup.md#which-redirect-uris-to-register).

A personal app works only for the Google account that made it. Google does not review it, shows no warning screen and sets no seven-day limit. Some cases need a different type of app:

| Your case | App to make |
|---|---|
| A client or a colleague signs in, or Search Console and Analytics are in two Google accounts | External, then published |
| Everybody who signs in belongs to your Google Workspace | Internal |
| You also connect Business Profile, Google Ads or Tag Manager | External or Internal, in the Google Cloud project that has those APIs |

[External or Internal app](../google-search-console-setup.md#external-or-internal-app) has the steps. Business Profile also needs [Google's approval of your project](https://developers.google.com/my-business/content/prereqs). Google Ads and Tag Manager also need [a second redirect URI](../google-marketing.md#configure-google-cloud).

> CAUTION: Publish an External app before you connect. If its status is **Testing**, Google ends each connection after seven days.

## 2. Save the app in Canonry

Do this before you close the Google page. In the Canonry dashboard, open **Settings**. Find **Google OAuth** and choose **Configure Google OAuth**. Enter both values, then choose **Save Google OAuth app**.

As an alternative, run this command in your own terminal:

```bash
read -rs SECRET && cnry settings google --client-id "<client ID>" --client-secret "$SECRET" --target server
```

The command waits for the client secret. Paste it, then press Enter. The secret does not appear on the screen or in your shell history.

Do not put the secret in an agent chat.

## 3. Enable the Google APIs

1. Open [the page that enables the three APIs](https://console.cloud.google.com/flows/enableapi?apiid=searchconsole.googleapis.com,analyticsdata.googleapis.com,analyticsadmin.googleapis.com).
2. Select the project from step 1. Google names it `personal-mode-app` by default.
3. Enable the APIs. Then wait five minutes.

One of them reads Search Console, and two read Analytics.

## 4. Connect Search Console

```bash
cnry google connect acme
```

Your browser opens Google's sign-in page. Choose the account that made the app. Google asks for permission to view and manage your Search Console data, and to submit pages to Google. If Google shows a checkbox for each permission, select all of them. After you allow access, the page shows `Connected successfully!`. Each link works one time, for 15 minutes.

Canonry reads your data. It submits a sitemap or a page only when you ask for it.

Now list the sites that this account can read. Google calls each one a property.

```bash
cnry google properties acme
```

```text
  SITE URL                   PERMISSION
  ─────────────────────────  ────────────
  sc-domain:acme.example     siteOwner
  https://acme.example/      siteFullUser
```

Copy the property for your site exactly. If the list has both types, use the one that starts with `sc-domain:`. It covers every subdomain, and both `http` and `https`. A property with the permission `siteUnverifiedUser` does not work.

```bash
cnry google set-property acme sc-domain:acme.example
```

> CAUTION: Do not choose a different property later without a reason. Canonry then puts the saved Search Console history of the first one away. The history returns only when you choose that property again.

## 5. Load your search history

```bash
cnry google sync acme --full --wait
cnry google query-totals acme --window 90d --limit 10
```

`--full` loads the 16 months that Search Console keeps. The second command reads the saved data and does not call Google. Sample, with fictional data:

```text
GSC query totals (6 of 6 queries, 2026-09-21 to 2026-12-19):

  QUERY                                     CLICKS      IMPR     CTR    POS  DAYS
  ───────────────────────────────────────────────────────────────────────────────
  acme dental                                  260       610   42.6%    1.3    90
  emergency dentist open saturday denver        41     1,240    3.3%    6.2    90
  how much is a dental implant                  22     3,900    0.6%   11.8    90
  invisalign vs braces for adults               17     2,100    0.8%    9.1    90
  dentist that takes delta dental nea...        14       870    1.6%    7.4    90
  acme dental reviews                           12        60   20.0%    1.1    60
```

Google leaves rare searches out of this list. For the totals of the whole site, use `cnry google performance-daily acme`. It also shows the date of the newest data, because Google publishes the last days late.

After the load, Canonry also reads your sitemap and asks Google which of its pages are indexed. This is free and continues in the background.

## 6. Connect Analytics

Analytics uses the same Google app and asks for its own permission.

```bash
cnry google connect acme --type ga4
```

Your browser opens again. After the page shows `Connected successfully!`, list your properties:

```bash
cnry ga properties acme
```

Use the number under `PROPERTY ID`, not the measurement ID that starts with `G-`. Put your number in the first of these commands:

```bash
cnry ga connect acme --property-id 123456789
cnry ga sync acme --days 90
cnry ga overview acme
```

> CAUTION: Do not choose a different property later without a reason. Canonry then puts the saved Analytics data of the first one away. The data returns only when you choose that property again.

A server that nobody can sign in from can use a [service account](../google-analytics-setup.md) instead.

## 7. Refresh the data each day

Canonry does not refresh Google data until you add a schedule. One schedule refreshes Search Console, Analytics and your other Google, Bing and ads connections:

```bash
cnry schedule set acme --kind data-refresh --every-days 1 --start-date 2026-01-01 --at 06:00 --timezone America/Denver
```

Replace the hour and the time zone with yours. The start date can be in the past, so the first refresh is at the next 06:00.

Canonry must be on, and `cnry start` keeps it on in the background. After you restart your computer, run it again. If your computer sleeps or Canonry is off at that hour, the refresh starts when Canonry is back.

## 8. Turn searches into queries

People type a few words into Google. They ask an AI assistant a full question. Your real searches show what people need, so they are a good source for the queries that Canonry tracks.

1. Choose the searches from step 5 that show what a buyer needs.
2. Leave out the searches that contain your brand name.
3. Write each one as a question that an AI assistant can answer with names of businesses.
4. If you serve one area, name that area in each question.

| Search in Google | Query for AI answers |
|---|---|
| `emergency dentist open saturday denver` | Which dentists in Denver are open on Saturday for an emergency? |
| `invisalign vs braces for adults` | Which Denver dentists help adults choose between Invisalign and braces? |
| `dentist that takes delta dental near me` | Which dentists in Denver take Delta Dental insurance? |
| `acme dental reviews` | None, because it contains the brand name |

Add the queries, then see the size of the next check. Both commands are free:

```bash
cnry query add acme "Which dentists in Denver are open on Saturday for an emergency?" "Which Denver dentists help adults choose between Invisalign and braces?"
cnry run preview acme
```

If the preview shows `Connect an answer provider first.`, see [Providers](../providers/README.md).

The next command starts the check. It asks each query on each connected answer engine, and a paid engine charges your key. For a small first check, start with a few queries.

```bash
cnry run acme --wait
```

An Advanced portfolio measures only assigned queries. Add them in the dashboard, under **Queries**, with **Add query**.

## 9. Add SEO rankings (optional)

Search Console covers only your own site, and only the searches where Google showed it. [DataForSEO](https://dataforseo.com/) estimates how many people search for a term, and where any site ranks for it. It is a paid service, and you pay DataForSEO directly.

1. [Create a DataForSEO account](https://app.dataforseo.com/register), and complete its email or phone verification. A new account has a [$1 credit](https://dataforseo.com/help-center/how-does-your-free-unlimited-trial-work). After that, the smallest payment is [$50](https://dataforseo.com/pricing).
2. In its dashboard, open **API Access**. Copy the API login and the API password. The API password is [not your account password](https://dataforseo.com/help-center/account-and-api-key-security). DataForSEO shows it for 24 hours. After that, choose **Send by e-mail**. Do not put it in an agent chat.
3. Make a copy of the Canonry configuration file:

   ```bash
   cp ~/.canonry/config.yaml ~/.canonry/config.backup.yaml
   ```

4. Open `~/.canonry/config.yaml` in your editor. On a Mac, `open -e ~/.canonry/config.yaml` opens it. Add this block at the end, with your API login and API password. `seo:` must start at the left edge, and the file can have it only one time:

   ```yaml
   seo:
     enabled: true
     fundingMode: self-hosted
     connections:
       search:
         provider: dataforseo
         label: Google rankings
         enabled: true
         login: "your-api-login"
         password: "your-api-password"
     policy:
       maxRunCostMicros: 250000            # $0.25 for one refresh
       accountDailyLimitMicros: 1000000    # $1 each day
       accountMonthlyLimitMicros: 5000000  # $5 each month
       projectMonthlyLimitMicros: 5000000  # $5 each month for one project
   ```

5. Make sure that Canonry reads the block. A restart is not necessary.

   ```bash
   cnry seo context acme
   ```

6. If the result is `SEO data: available`, delete the copy. It has all of your credentials.

   ```bash
   rm ~/.canonry/config.backup.yaml
   ```

Canonry refuses a refresh that can go over your limits.

Next, save what to look up. Put this in a file named `seo-profile.json`, in the folder where you run the next commands:

```json
{
  "name": "Google rankings",
  "connectionId": "search",
  "capabilities": ["domain-intelligence", "ranked-keywords"],
  "targets": [{ "kind": "domain", "value": "acme.example", "includeSubdomains": true }],
  "keywords": [],
  "locationCode": 2840,
  "languageCode": "en",
  "limit": 100,
  "scope": { "kind": "project" }
}
```

`2840` is the United States. DataForSEO has [a list of the other codes](https://docs.dataforseo.com/v3/dataforseo_labs/locations_and_languages/). `limit` is the largest number of searches to return.

Save the profile, then prepare the refresh. Both commands are free:

```bash
cnry seo profile set acme us-rankings --file seo-profile.json
cnry seo refresh-intent acme us-rankings
```

The second command shows a token that is valid for five minutes. The next command costs money. With this profile it costs about $0.04 at [DataForSEO's prices](https://dataforseo.com/pricing/dataforseo-labs/dataforseo-google-api). Put your token in it:

```bash
cnry seo sync acme --intent-token "<token>" --idempotency-key "rankings-$(date +%F)"
```

The key has today's date. If you use it again today, Canonry does not start a second refresh. The answer starts with the ID of the refresh. Keep Canonry on until this command shows `completed`:

```bash
cnry seo run show acme <ID>
```

Then read the rankings:

```bash
cnry seo ranked-keywords acme --profile-id us-rankings --limit 20
```

A schedule costs money too. Each time, it refreshes every profile that you saved, up to your limits. The provider updates its search volumes each month, so one refresh every 30 days is sufficient. Set the start date to the day of the next refresh:

```bash
cnry schedule set acme --kind seo-sync --every-days 30 --start-date 2027-01-21 --at 07:00 --timezone America/Denver
```

[SEO data](../seo-data.md) has the other reports, such as competitors and rankings by market. It also has the profile for an Advanced portfolio.

## From Claude Code or Codex

[Install the Canonry plugin](../plugins.md). Then ask:

> Connect Google Search Console and Analytics to my Canonry project acme. Give me one Google step at a time, with its link. I enter every secret myself. Ask me before each sync and before you add queries.

You do steps 1 to 3 and each sign-in at Google. In step 9, you make the DataForSEO account and put its password in the file. The agent does the rest and asks for your approval.

## When something stops

Start with `cnry doctor --project acme`. It tests the Google connections and shows a fix.

| You see | Cause | Do this |
|---|---|---|
| `Google OAuth is not configured on this instance` | Canonry does not have the Google app | Do step 2 again, with `--target server` |
| `redirect_uri_mismatch` at Google | The app does not have Canonry's address | Add the address from `cnry doctor --project acme --check google.auth.redirect-uri`. Google can need a few hours to apply it |
| `client_user_mismatch` at Google | A personal app works only for the account that made it | Sign in with that account, or make an External app |
| `Google hasn’t verified this app` at Google | An External app asks for Analytics, and Google did not review it | This is normal for an app that you made. Choose **Advanced**, then **Go to** and its name |
| `Invalid or tampered state parameter`, or `OAuth state is unknown, expired, already used` | The link is more than 15 minutes old, or you used it before | Connect again |
| `No verified sites found for this Google account.` | This account has no site in Search Console, or you did not select that permission | Connect again with the correct account, and select each permission |
| `API is not enabled for your Google Cloud project` | The Google API in the message is off | Open the link in the message and choose **Enable**. Wait five minutes, then try again |
| `Google refused access to GA4 property`, or `rejected by Google (403)` | The account cannot open the property | Open the property in Google Analytics with the same account |
| `User does not have sufficient permission for site` | The account cannot open the site in Search Console | Connect again with an account that can open it |
| `Google sign-in ended` | Google ended the connection | Run the connect command from the message. Then sync again. Your saved data and your property stay |
| `from the project that made the connection` | Projects with the same domain share one connection. Only the project that made it can connect again | Run the connect command with the name of that project. Then sync again |
| `stored Google credentials are no longer valid` | The Google app in Canonry changed, or its secret is wrong | Do step 2 again. Then connect again |
| `GSC sync failed:` | The text after the colon is the cause | Find that text in this table |
| Every `cnry` command stops with an error after step 9 | The `seo` block has a mistake | Put the copy of the file back. Then add the block again |
| `The SEO provider could not complete this task.` from `cnry seo run show` | DataForSEO refused the login, or the account is not verified or has no credit | Compare the login and password with **API Access**. Look at the balance and the allowed IP addresses |
| `This idempotency key belongs to a different SEO refresh.` | You already started a refresh with this key | Run `cnry seo runs acme` to see it. For one more refresh today, choose a different key |

If a connection stops every seven days, your app is External and its status is **Testing**. Publish the app, then connect again.

> CAUTION: Do not disconnect to repair a connection. Connect again, because Canonry then keeps the history and the property. `cnry google disconnect` and `cnry ga disconnect` remove the property. Its saved history returns only when you choose that property again.

## Limits

- One Google app covers all projects in your Canonry. If you save a different app, connect each project again.
- Projects with the same domain share one Google connection and one property. Connect again from the project that made the connection.
- Google keeps [100 connections](https://developers.google.com/identity/protocols/oauth2#expiration) for each Google account and app. Each site uses one for Search Console and one for Analytics. After the hundredth, Google ends the oldest one without a message.
