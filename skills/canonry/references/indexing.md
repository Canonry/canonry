# Indexing Workflows for AEO

Use stored inspection evidence to find search indexing gaps. Google and Bing inspection results describe their own indexes.

Obtain approval for the exact site, URLs, and action before starting a live inspection, sync, crawl request, or sitemap submission.

## Priority Order

1. **Sitemap submission** — general-site discovery signal; submit on setup and resubmit after material sitemap changes
2. **Bing WMT + IndexNow** — crawl notification path for Bing-backed surfaces
3. **Google Indexing API** — only for eligible JobPosting and livestream BroadcastEvent pages

---

## Google Search Console

### Check coverage
```bash
cnry google coverage <project>
```

Statuses to act on:
- `URL is unknown to Google` → check that the sitemap lists the URL and that Google can access the page.
- `Discovered - currently not indexed` → review crawl access, internal links, and the sitemap.
- `indexed` → the inspection confirms indexing for that URL.

### Sync GSC data
```bash
cnry google sync <project>                    # incremental sync
cnry google sync <project> --full --wait      # full re-sync
```

MCP: `canonry_gsc_sync` (gsc toolkit) runs the same sync and waits for it:
`days` (1 to 180) or `full: true`. It returns what the sync stored.

### Check search performance
```bash
cnry google performance <project>                        # top rows by clicks
cnry google performance <project> --days 90 --keyword "term"
cnry google performance <project> --start 2026-06-01 --end 2026-06-30 --order-by date
cnry google query-totals <project> --window 30d        # one row per named query (not a property total)
```

### Read performance in Google's AI features

Every sync saves how the website does in AI Overviews and AI Mode, Lens and Circle to Search, and Discover. Read it without a request to Google:

```bash
cnry google ai-performance <project> --window 30d                           # pages in AI Overviews and AI Mode
cnry google ai-performance <project> --type discover --dimension country    # another search type and breakdown
```

For MCP, call `canonry_gsc_ai_performance`. Use the period totals and daily results in `dashboard`. Only the breakdown in `rows` uses pagination.
Overall includes AI. Use `clickShare` and `impressionShare` for the AI fractions of overall traffic. Leave unavailable shares blank.
`saved: null` means that no sync has read the report, not zero. Run `cnry google sync <project> --wait`.
To compare months, use `cnry google surfaces <project>` (`canonry_gsc_surfaces`), and for the pages that lost the most, `cnry google ai-pages <project> --sort lost` (`canonry_gsc_ai_pages`).

For what a sync does not save, an administrator can ask Google live: `cnry google report <project> --start 2026-11-01 --end 2026-11-30 --dashboard --dimension page`, or `canonry_gsc_report` with `view: "dashboard"`.
For a social or video profile, pass the exact `sc-creator-profile:` ID from `cnry google properties` as `--site-url`.
Keep the website selected for sync. For Google's total alone, use `--dimension total` without `--dashboard`.
Never infer AI queries, average position, mentions or citations from these clicks and impressions.

### Discover and inspect sitemaps
```bash
cnry google discover-sitemaps <project> --wait   # select a submitted GSC sitemap and queue inspection
cnry google list-sitemaps <project>               # list submitted sitemaps
cnry google inspect-sitemap <project> --wait      # bulk inspect all sitemap URLs
```

### Submit or resubmit sitemaps
```bash
cnry google submit-sitemap <project> https://example.com/sitemap.xml
cnry google submit-sitemap <project> --configured  # Canonry's saved default
cnry google submit-sitemap <project> --all         # prefer sitemap indexes (fallback: top-level files)
cnry google submit-sitemap <project> --all-files   # include top-level files and index children (batched by 50)
```

An accepted submission asks Google to refetch the sitemap; it does not guarantee
that any URL will be indexed. Existing read-only GSC connections must reconnect
once to grant the full `webmasters` scope required for sitemap submission.

### Inspect individual URLs
```bash
cnry google inspect <project> <url>              # inspect specific URL
cnry google inspections <project>                # inspection history
cnry google inspections <project> --url <url>    # filter by URL
cnry google rich-result-issues <project>         # structured data problems Google names
cnry google deindexed <project>                  # pages that lost indexing
```

### Submit URLs to Google Indexing API
```bash
# An eligible URL
cnry google request-indexing <project> <url>
```

**Requirements:**
- Your own Google app, saved in Settings, and the project connected with it. Canonry's built-in Google sign-in is read-only and cannot request indexing or submit sitemaps. `cnry google status <project>` shows "Sign-in: built in, read-only" for it
- "Web Search Indexing API" enabled in that app's Google Cloud project
- OAuth connection set up in canonry (`cnry settings` shows Google connection)
- The URL has eligible `JobPosting` or livestream `BroadcastEvent` structured data

The bulk `--all-unindexed` flag uses stored inspection results on the project domain. If every selected URL qualifies, you can use the bulk command. Check coverage again after submission.

---

## Bing Webmaster Tools

### One-time setup

`canonry_bing_sign_in` (CLI: `cnry bing connect <project> --sign-in`) returns an
address for the operator to open. It needs no key and no setup, and it only reads.
If `canonry_bing_status` then shows no site, select one with `canonry_bing_set_site`.

To submit URLs or sitemaps, connect with an API key or the instance's own OAuth
client (see `canonry-cli.md`). An administrator can use `canonry_bing_connect` with
the key saved in Canonry Settings. From the CLI, run these commands.

```bash
cnry bing connect <project> --use-saved-key
cnry bing set-site <project> https://example.com/
```

Get API key from: https://www.bing.com/webmasters/ → Settings → API Access

### Check connection and coverage
```bash
cnry bing status <project>
cnry bing coverage <project>
cnry bing performance <project>
```

### Inspect URLs
```bash
cnry bing inspect <project> <url>
cnry bing inspections <project>
```

### Inspect every URL in your sitemap
```bash
cnry bing inspect-sitemap <project>                       # default https://<domain>/sitemap.xml
cnry bing inspect-sitemap <project> --sitemap-url <url>   # explicit sitemap or sitemap index
cnry bing inspect-sitemap <project> --wait                # block until the run finishes
```
Bing has no native sitemap inspection API — this command fetches the sitemap, diffs against the tracked URL set, then calls `GetUrlInfo` for each discovered URL so coverage reflects the full sitemap rather than only previously inspected pages.

### Submit URLs for indexing
```bash
cnry bing request-indexing <project> <url>
cnry bing request-indexing <project> --all-unindexed
```

### Submit or resubmit a sitemap

```bash
cnry bing submit-sitemap <project> https://example.com/sitemap.xml
```

An accepted submission asks Bing to read the sitemap. The stored sitemap list updates after Bing reads it and Canonry syncs again.

### IndexNow
IndexNow tells the search engines that use it (Bing among them; Google does not take part) that pages are new or changed. They still decide when to crawl and index them. It is free and needs no account: the site proves it owns a host by serving its key.

**1. Serve the key file.** Pick a key of 8 to 128 letters, digits and dashes and serve it, alone, as plain text at `https://<host>/<key>.txt` (or at another URL on the same host, saved with `--key-location`). www and the bare domain are two hosts: each one you submit for needs its file.

**2. Save the key and check the file:**
```bash
cnry indexnow set-key <project> <key>
cnry doctor --project <project> --check indexnow.key-file
```
Canonry keeps the key in `config.yaml` and shows it masked everywhere else.

**3. Preview, then send:**
```bash
cnry indexnow submit <project> https://example.com/new-page https://example.com/updated-page --dry-run
cnry indexnow submit <project> --sitemap --since 2026-12-01 --dry-run --format json
# After approval of every URL in hosts[].urls
cnry indexnow submit <project> --sitemap --since 2026-12-01 --approval-digest <approvalDigest>
```
The dry run checks each host's key file and lists what would be sent, without sending or recording anything. URLs off the project's domains are refused, and a host whose key file fails is not sent. A custom key covers only its directory and descendants on its host. Over MCP, call `canonry_indexnow_submit` with `dryRun: true`, then obtain approval for the full list in `hosts[].urls`. Send the exact approved URLs explicitly, or repeat the sitemap options with the returned `approvalDigest` and omit `dryRun`. If the selection changes, preview again and request fresh approval. Never approve a truncated list.

**4. Read the record:** `cnry indexnow submissions <project>` lists each request with its time, host, URL count and IndexNow's HTTP status. `200` means accepted; `202` means received while IndexNow checks the key file, which is normal for a new key; `403` or `422` means the key file or a URL needs fixing; `429` means too many requests. Exit `1` means fix something first; exit `2` means IndexNow was busy or unreachable, so try again later.

---

## When to Use What

| Goal | Tool |
|---|---|
| Notify Google about an eligible job or livestream page | Google Indexing API |
| Notify participating search engines of changed URLs | `cnry indexnow submit <project> <url>...` (preview with `--dry-run`) |
| Audit what Google currently knows | `cnry google coverage <project>` |
| Audit what Bing currently knows | `cnry bing coverage <project>` |
| Fast crawl of new/updated pages on Bing | `cnry indexnow submit <project> --sitemap --since <date> --dry-run --format json` then send the approved URLs |
| Ask Google to refetch changed sitemaps | `cnry google submit-sitemap <project> --all` |
| Ongoing Google crawl health | `cnry google sync` (MCP: `canonry_gsc_sync`) + `cnry google performance` |
| Ongoing Bing crawl health | Bing WMT sitemap + `cnry bing performance` |
| Find deindexed pages | `cnry google deindexed <project>` |

---

## General Workflow for New Client Pages

1. `cnry google submit-sitemap <project> --configured` — submit the saved sitemap
2. Read `cnry google coverage <project>` to identify unindexed pages.
3. For each eligible job or livestream page, run `cnry google request-indexing <project> <url>`.
4. Submit the sitemap with `cnry bing submit-sitemap <project> <url>`.
5. Notify Bing about changed URLs with `cnry indexnow submit <project> <url>...` (or `cnry bing request-indexing <project> <url>`, which spends the site's Bing quota).
6. Check coverage again before interpreting changes in search visibility.
