---
name: ai-traffic-tracking
description: "Crawled, read, clicked, came back, converted: which instrument measures each step, the checks to run before reporting a zero, attribution limits, and user stories such as whether anyone from AI search bought or booked. Read when asked about AI traffic, returning AI visitors, conversions, or broken tracking."
---

<!-- Generated from skills/canonry/references/ai-traffic-tracking.md by pnpm guide:sync. Do not edit. -->

# Tracking AI traffic to visits and conversions

Read this before you answer whether AI search sent visitors, whether those
visitors came back, or whether they bought, booked or became leads. Read it too
when someone says "our tracking is broken" or "AI referrals dropped".

Everything here is a stored read unless it says otherwise. Changing a setting,
connecting a source, a backfill or a GA sync each need approval for that exact
action.

## The funnel and what measures each step

An assistant can read a site without sending it a visit. Each instrument
measures a different population. Report every step separately; never pool them.

| Step | What it is | Instrument | Read with |
|---|---|---|---|
| Crawled | AI and search bots fetch pages to index them | Server-side traffic, `crawler` | `cnry traffic events <p> --kind crawler` (`canonry_traffic_events`) |
| Read for a user | An assistant fetches a page live while answering someone (ChatGPT-User, Claude-User, Perplexity-User) | Server-side traffic, `ai-user-fetch` | `cnry traffic events <p> --kind ai-user-fetch` |
| Clicked | An arrival carries an AI referrer or campaign identifier | Server-side `ai-referral` hits, GA4 AI sessions, and a connected web analytics provider's AI-referral counts (Amplitude: page views) | `cnry traffic events <p> --kind ai-referral`; `cnry ga ai-referral-daily <p>` (`canonry_ga_ai_referral_daily`); `cnry web-analytics ai-referrals <p>` (`canonry_web_analytics_ai_referrals`) |
| Came back | Later visits linked by the configured journey identifier | AI visitor journeys (server logs) | `cnry journeys summary\|list\|show <p>` (`canonry_journeys_summary`, `canonry_journeys_list`, `canonry_journey_get`) |
| Converted | Lead, booking or purchase | GA4 key events plus `measurement.leadEventNames` | `cnry ga measurement-analysis <p> --window 90d --host-scope all` (`canonry_ga_measurement_analysis`) |

For the first three steps per page, beside the sweep answers that cite each
page, read `cnry traffic pages <p> --since <date> --format json`
(`canonry_traffic_pages`). It is one call over one window, and each step keeps
its own column: AI crawler hits (search engines and redirect hops apart), AI
user fetches, AI referral arrivals, and cited answers split non-brand, branded
and unclassified.

Server-side hits are requests, GA4 counts sessions and a web analytics
provider counts in its own `countUnit` (Amplitude: page views), and each
instrument misses some visits the others see, so they never match exactly. Compare
their trend, not their totals. Server-side arrivals stored before Canonry
7.87.2 also counted a visitor's later pages, assets and API calls that carried
the landing page's utm, about one per minute of the visit, so those hours can
read several times high and cannot be corrected. Never read a trend across
that upgrade; for earlier hours quote GA4, or AI visitor journeys where they
exist. `aiReferralCountingChangedAt` on the traffic events series and on
traffic analytics says when the older count ended; the fitted referral trend
starts after it, and referral changes are null while the prior window
reaches back before it. On Cloudflare and Cloud Run sources a one-time
recount rebuilds the older hours that AI visitor journeys cover, so the mark
moves back to where journeys began. GA4's daily AI series carries its own
fitted `trend`, which can span the whole window. For the long view, read GA4
`months` and `monthlyTrend` and server-side `--granularity month`; never chart
a month listed in `partialBuckets`, or one whose GA4 `complete` is false, as a
full reading. A GA4 month with `sessions: null` was never fetched by the AI
sync; it is not a month without AI visits.

Since Canonry 7.104.0, Claude-SearchBot (Anthropic's search indexing) is its
own crawler, and any other Claude bot no rule names is listed as an
unrecognized agent; before, both counted as ClaudeBot (training). The upgrade
moved stored hours by each hourly row's one sampled user agent, so an hour in
which two of these bots read the same page stayed whole under one of them, and
some hours of other Claude bots stay under ClaudeBot: compare ClaudeBot and
Claude-SearchBot only from the upgrade on.

Since Canonry 7.104.0, browser agents acting for a person (Claude-Agent,
Google-Agent) count only their page loads as `ai-user-fetch` hits, one per page
as a fetcher such as Claude-User counts. The files, data calls, prefetches and
beacons their pages load, and their actions such as form posts, are counted
apart (`aiUserFetchBrowserNonPageHits` on a sync result; the server log records
it for scheduled syncs and backfills). Their agent journeys keep page loads,
actions and failed requests. Hours stored before were counted differently.
Google-Agent counted every request. Claude-Agent, an unrecognized agent before
7.104.0, counted its GET and HEAD requests for anything but a static file; the
upgrade moves those hours into the AI user fetch counts. Both read high, while
visits the older trust rules sent whole to the likely fake counts read low.
`aiUserFetchCountingChangedAt` on traffic events and analytics names when a
source's count changed; the server-fitted `aiUserFetchHits` trend and the
analytics change already leave earlier hours out. Compare browser-agent counts
only from that point on.

Grok Bot follows the same browser counting rules. It can present as Chrome.
In `traffic pages --engine grok`, report `traffic.webBotAuthCoverage` with
verified fetches. Empty counts stay null unless one source spans the window.
Even with `full` coverage, unsigned visits may be missing. Look for
`web-bot-auth` in the request's `trustReasons`.
Keep these signed agent requests separate from xAI crawls and human referrals.

## Check the instrument before you report a zero

A zero means nothing until you know the instrument could have seen it. Work
through these in order and say which one applies.

1. **Is the conversion tracked at all?** Canonry counts the configured
   `measurement.leadEventNames` plus the events the GA4 property marks as key
   events, except funnel and engagement steps such as `view_item` or
   `add_to_cart` (listed in `leads.countedEvents.ignoredKeyEvents`). Read `leads.countedEvents` and `leads.events` in
   `cnry ga measurement-analysis <p> --format json` to see which events count
   and each one's total; an event with `measured: false` has not been fetched
   yet, so it is unknown, not zero. If every counted event is zero across every
   channel, not only AI, or GA4 lists no key events, the instrument is blind: report
   "conversions are not measured", never "AI drove no conversions". Adding an
   event the property does not mark as a key event is a setting change
   (`cnry project update <p> --add-lead-event <name>`) and needs approval; the
   next GA sync then refreshes the full window.
2. **Does GA4 receive the event?** Read the stored GTM snapshot
   (`cnry gtm snapshots <p>`, then `cnry gtm snapshot <p> <id>`;
   `canonry_gtm_snapshot_get`). If the booking or purchase trigger fires only
   Google Ads tags (`awct`) and no GA4 event tag, GA4 records no conversions.
   The fix is a GA4 Event tag on the same trigger, made by someone with
   publish rights in the site's GTM container. Canonry's GTM access is
   read-only.
3. **Do two instruments agree?** Compare Canonry's GA4 AI sessions with GA4's
   own `AI Assistant` channel (`cnry ga acquisition <p> --window 30d
   --group-by channel`), and with server-side `ai-referral` hits. Use agreement
   as corroboration and review each source's coverage. GA4 may file
   AI shopping links under another channel when they carry a different
   `utm_medium` (for example `feed`); the source still reads `chatgpt.com`.
4. **Paid or organic?** An AI-referral spike can be an ads test. GA4 rows carry
   `trafficClass`, and server-side referrals split paid from organic. Never
   compare a paid month with organic months, and say "the ads ended" rather
   than "AI traffic dropped" when the paid line is what fell.
5. **Is the source reading the right site?** Confirm the traffic source's
   service or host actually serves the domain (for example, check which backend
   a load balancer routes the domain to) before you claim a wiring gap.
6. **Is the source partial?**
   - The default Cloudflare Worker filters traffic for AI, bot, and unrecognized agent signals.
     To record ordinary browser page views for journeys, reconnect with `--forward-page-views` and redeploy the Worker.
     Journey reads list sources with partial coverage in `partialSources`.
   - The WordPress logger runs inside WordPress, so it cannot see page views a
     cache serves before WordPress runs.
   - Vercel logs carry no IP, so journey keys use the user agent only
     (`keyBasis`), and one key can be everyone on a device and browser
     version. Visitor and return figures leave those keys out; with only
     those, `aiVisitors` and the return figures are null: not measurable,
     never zero. `aiVisits` still counts every AI-referred visit.
   - A hosted checkout or booking engine on another domain is outside the
     site's server logs.
7. **Is a Queue backlog hiding recent traffic?** For Cloudflare Queue pull,
   read `cnry traffic status <p>` and the last sync's `syncSummary`
   (`cnry runs <p> --kind traffic-sync --format json`) before quoting recent
   days. Recent days look low while a backlog drains.
8. **Is it noise?** Scanners using AI agent names are mostly filtered already:
   requests judged likely fake (credential, config or admin paths, other
   requests from an IP that asked for one within 10 minutes, or a user agent
   unlike OpenAI's or Mistral's published string) are left out of AI user
   fetch hits and counted as
   `totals24h.aiUserFetchLikelyFakeHits`. Browser agents load
   pages like a browser, so the settings files and sign-in endpoints a web
   app's pages load by themselves are not probes for them. `cnry traffic
   samples <p> --kind ai-user-fetch` shows each sample's `trust` and
   `trustReasons`, and for browser agents its `requestKind`; text output
   marks the requests that were not counted `not counted`. Quote `verified`
   and `likely_real` requests and pages that returned 200, for browser agents
   only `requestKind: page` samples; treat `unknown` as unconfirmed.

## What attribution can and cannot say

- GA4 credits a conversion to the session it happened in. A person who first
  came from ChatGPT and books days later from Google counts as Google. Journeys
  keep the earlier AI touch for 30 days, but they see a conversion only when
  its page (for example a booking confirmation URL) appears in the server logs.
- A return from an outside payment or booking step can take the credit in GA4
  unless that domain is listed under unwanted referrals in the GA4 web stream
  settings. That is a GA4 admin change for the site owner.
- A visitor key is a keyed hash of IP and user agent, scoped to the project.
  Never print or ask for visitor IPs.
- Since iOS 26, Safari freezes the OS version in its user agent; device labels
  use Safari's own version instead, so treat the iOS version as approximate.

## User stories

**"Did anyone from AI search buy, book or become a lead?"**
1. Run the instrument checks above, steps 1 and 2 first.
2. If conversions are measured: `cnry ga measurement-analysis <p> --window 90d
   --host-scope all` and read `leads.aiEngines` per engine and period. Quote
   event counts with their sessions; the lead rate is null when the evidence is
   mixed.
3. Add journeys for the cross-session view: `cnry journeys list <p> --returned
   true`, then `show` for visitors whose later visits reach a conversion page.
4. Say what is unmeasured. Example: "ChatGPT sent 120 sessions in 30 days.
   Bookings are not sent to GA4, so we cannot say how many booked."

**"A customer says they found us through ChatGPT. Can we trace them?"**
1. Get the date and time of their purchase, booking or form, and the device if
   known.
2. `cnry journeys list <p> --engine ChatGPT --since <a few days before>` and
   `cnry journeys show <p> <visitor-key>` for visitors active near that time.
3. Treat the request sequence as a possible match. Canonry groups requests by IP and user agent where available. Reading a provider's raw logs requires approval for the live read.

**"AI referrals dropped. Is our tracking broken?"**
1. Pull the monthly series from both instruments (server-side `ai-referral` and
   GA4 AI sessions) and split paid from organic.
2. If both fell together, check coverage on both sources. Review ad activity, citation and mention evidence, and site changes.
3. If only one fell, check that instrument: sync errors and stop reasons
   (`cnry traffic status`, `cnry runs <p> --kind traffic-sync`), the GA4 tag,
   or the source's service or host.

**"Which of our pages does AI read?"**
`cnry traffic events <p> --kind ai-user-fetch --group-by agent,path,status --since <date>`
totals each assistant's fetches per page over the whole window. Keep status 200
and leave out `robots.txt`. These are the pages assistants open while answering
people, even when nobody clicks. For one page, add `--path /faq`; to count
verified fetches only, read the rows and follow `eventRows.nextCursor`.

**"What did an agent do on our site?"**
Read `cnry traffic agent-journeys <p> --since <date> --until <date>`, then
`cnry traffic agent-journey <p> <id>` with the same selectors. MCP equivalents
are `canonry_traffic_agent_journeys` and `canonry_traffic_agent_journey`.
Report the recorded request sequence and HTTP errors. Separate trust (each
sequence's `trustLevels`; `--trust verified|likely_real|unknown`) from request
correlation. Grouping by IP and user agent is inferred. Requests missing either
stay unlinked. Likely fake requests are counted in `coverage.likelyFakeRequests`,
never listed; the count is null with a Property filter. Preserve source gaps and daily caps. For an Advanced
Property, use `--target-key` and report current-plan URL attribution and revision.
Do not infer clicks, a user's prompt, business outcomes or off-site browsing.

**"Do AI visitors come back?"**
`cnry journeys summary <p>`: `returnRate`, `returnedVia` and
`medianDaysToReturn`, counted over visitors matched by IP and user agent.
Report `keyBasis` and `partialSources` with the numbers. Null visitor figures
mean only user-agent matches were seen: say "not measurable", never zero.

## Reporting language

- Lead with the step, count, and window. For example, "In 30 days we recorded 300 verified assistant fetches and 10 AI referral arrivals. Conversion data is unavailable."
- Keep crawled, read, clicked, came back and converted as separate numbers.
- Name the blind spot whenever a number is zero or low because an instrument
  cannot see it.
