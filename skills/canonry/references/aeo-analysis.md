# AEO Analysis: Interpreting Canonry Results

Canonry tracks two independent signals per (query × provider): **mention** (the brand is named in the AI answer text, `answerMentioned`) and **citation** (the domain appears in the grounding sources, `cited`/`citedDomains`). **Mention is the primary read; citation is secondary.** Never compute one from the other, and never coerce `answerMentioned` null → false — null means "not checked," not "not mentioned."

## What Mention Means

A "mentioned" query means the client's brand was NAMED in the AI provider's answer text when that query was asked — the model said the brand out loud in its prose. This is the primary gauge of AI visibility: it is what the user actually reads. It does NOT mean:
- The AI recommended them positively (it may name them neutrally or unfavorably)
- The brand was the headline answer
- It will persist on the next sweep

An answer can name a different company with the same name. On a Simple project, a `wrong-subject` verdict in `mentionIdentity` makes `answerMentioned` false. On an Advanced portfolio, `wrongSubjectTargetKeys` lists the Properties excluded from that answer’s mention counts. The portfolio brand has its own `answerMentioned` value. Treat `null` as unchecked and leave it out of the denominator.

**Mention share** is the competitive read: of all brand names appearing across the answer set (the project plus tracked competitors), the fraction that were the project = AI share-of-voice. A competitor taking mention share on a query you used to own is the highest-signal regression. A competitor is named by its domain label (3+ letters or digits) plus its curated aliases and the names Canonry detected from the stored answers themselves (`autoAliases`); when answers call a competitor something its domain does not say ("TuneSpoke" for `spoketuneworks.example`), check `cnry competitor aliases detect <project>`, or the share overstates the project. Names it lists only for review mix the competitor's real names with partners, rivals, places and services: confirm in the answers that a name refers to that competitor, then add it with `cnry competitor aliases <project> <domain> --add <name>`. Never `--set` from the review list: it replaces the curated list.

### First diagnostic read (mention-first)

```bash
cnry get <project> mentionCoverage.populations --format json
cnry get <project> scores.mentionShare --format json
cnry analytics <project> --feature gaps --format json
```

Select the population by `queryClass`. Its `mentionCoverage` and
`citationCoverage` each contain a numerator, denominator, and rate. Use the
reported scope for mention share.

For a competitor trend, use `cnry competitor landscape <project> --query-class non-brand --window 30d --format json`. Match each brand by domain across `trend.points`. Break the line at a null share or when the next check has `comparableToPrevious: false`. Quote the top-level share for the period. Averaging check percentages would give low-volume checks too much weight.

## What Citation Means

A "cited" query means the client's domain appeared in an AI provider's grounding sources when that query was asked — the structured source list, not the prose. It is the **secondary** signal. It does NOT mean:
- The AI recommended them positively
- The citation is prominent
- It will persist on the next sweep
- That the brand was also mentioned in the answer text (citation and mention are independent — a model can cite the domain without naming the brand, and vice versa)

A "not-cited" query means the AI answered without grounding on the client's domain.

A citation is `not-measured` when the adapter captures no structured sources, as with Local chat completions. Cited rates exclude these answers. Their mention measurements remain available.

## Reading Evidence Output

`cnry citations visibility <project>` renders a two-glyph cell per (query × engine): citation first, mention second. Uppercase = present, lowercase = absent, `·` = citation not measured (the engine returns no sources), `–` = no snapshot. **C/c = cited** (secondary), **M/m = mentioned** (primary). The legend prints above the table; keep it when you quote the table, and never collapse the two signals into one cell. Lead your interpretation with the mention glyph.

```
(cell = [citation][mention];  C=cited c=not ·=not measured, M=mentioned m=not, –=no data)
Query                      gemini  local  openai  Cite  Ment
AEO Agency NYC             CM      ·M     CM      2/2   3/3   ← mentioned AND cited: branded/direct match, fully visible
best plumber brooklyn      cM      ·M     cM      0/2   3/3   ← mentioned but NOT cited: named in the answer, domain not in sources (mention win, citation gap)
ai seo tools               Cm      ·m     cm      1/2   0/3   ← cited but NOT mentioned: domain grounded, brand never named (citation without share of voice)
how to fix a leaky faucet  cm      ·m     cm      0/2   0/3   ← neither: informational gap, no page for this topic
```

`Cite` counts the engines that cited the query out of those whose sources were checked (`·` when none were); `Ment` counts the engines that mentioned it. Above the table, `Cited in sources: X/Y engines` and `Mentioned in answers: X/Y engines` report each signal independently — a query can be one, both, or neither.

`cnry evidence <project>` is the per-query citation history instead: one line per query with its latest citation (`✓ cited`, `✗ not-cited` or `· not measured (no sources)`, plus a transition such as `(lost)`), then `Cited: X / Y` over the queries whose latest answers carried sources and `Not measured: N`. It prints no mention line; read mention from its `--format json` (each run's `mentionState` and `mentionTransition`) or from `cnry citations visibility`.

### Which threads and pages engines cite

`cnry citations urls <project>` lists every cited page once, across the sweeps in the window: how many answers cite it, how many of those mention the brand (`answersMentionUnchecked` were never checked, never "not mentioned"), the engines and queries behind it, and its first and last sweep. Links are compared one way (https, no `www.`, no `utm_*` parameters, a Reddit thread by its id), so a thread cited with and without its title slug is one row.

- `--category own` shows pages on project domains and pages under the current `ownedUrlPrefixes`. A GitHub repository can count without other repositories on that host. Changing a prefix leaves the citation state of stored answers unchanged until an operator runs the backfill.
- `--category forum,social,video` keeps discussion threads and posts, the places a person can reply.
- `--new-in-latest` keeps pages the latest sweep cited for the first time. "First" means within the window; the default window is `all`. It needs an earlier sweep that captured pages: answers stored before page capture (August 2026) are left out and counted in `answersPagesNotCaptured`.
- `--query "<text>"` reads one query by its exact text, whatever the case (`cnry query list <project>` shows the text). Every count and date is then that query's own: `answerTotal` is how many of its answers have captured pages. Zero means none is counted, never that its answers cite nothing. A text that is no query is refused, so a typo cannot read as an empty result. The same flag works on `cnry citations social`.
- Reading a cited thread itself is a separate step: Canonry stores the link, not the thread's text.

### Which social posts engines cite, and whose they are

`cnry citations social <project>` is the same read for social links only, with what a person needs to act on each one: the platform, the kind of link (`thread`, `video`, `post`, `community`, `account` or `page`), the title, the community or channel, and the owner. `byPlatform`, `byOwner` and `groups` count an answer once per entry, so their answers can add up to more than `answersCitingSocial`: an answer that cites a video and a thread counts under both platforms. Never add them up for a total; `answersCitingSocial` of `answerTotal` is the total. `groups` ranks the communities and channels behind the rows.

- **Owner** is `own` or `competitor` only when a source owner covers the link. `other` means the link names its community or channel and nobody claimed it. `unknown` means nothing says whose it is yet: a YouTube video link carries no channel until its details are looked up. Never read `unknown` as "not ours".
- **Assign owners** with `cnry source-owners set <project> <pattern> --owner own` or `--owner competitor --competitor <domain>`. A pattern is a channel, community or profile on a social platform, or one video or thread link (`youtube.com/@handle`, `reddit.com/r/name`, `linkedin.com/company/name`); the longest pattern covering a link wins. A link on any other site and a whole platform are refused. A competitor must already be tracked.
- **A competitor with no source owner cannot show up as `competitor`.** `competitorsWithoutSourceOwner` lists the tracked competitors with no source owner in force. Their posts read `other` or `unknown`, so an `--owner competitor` read that leaves one of them out says nothing about whether it is cited. Read the `other` rows and `groups` for its channels, then assign them.
- **A stale source owner decides nothing.** When a competitor is removed from tracking, its source owners stay on record, marked `stale` in `cnry source-owners list` and counted in `staleSourceOwners`. They apply again once the competitor is tracked again. Remove one with `cnry source-owners remove`, or set its pattern to another owner.
- **YouTube titles and channels** come from `cnry citations social-lookup <project>`: one request to YouTube's public video record per cited video, stored once. It spends no provider quota but it is an outbound call and a write, so ask before running it. `lookupPending` counts the owner-unknown videos a lookup would fill. Removed and private videos are stored as unavailable and not asked again; `lookupUnavailable` counts those whose owner is still unknown. `--retry-unavailable` asks about the stored ones again, after the videos with no record. A request YouTube refuses for a reason that is not about the video counts as failed, stores nothing and is asked again next time.
- **A short link is not a post.** `t.co` and `lnkd.in` links redirect to another site, so they are cited pages (`cnry citations urls`), never an X or LinkedIn post here.
- **Titles elsewhere** come from the answer's own source list (`titleSource: "answer-source"`) or, for a Reddit thread, from the words in its link (`"link"`). `title: null` means none was stored: never invent one.
- Filter with `--platform`, `--owner`, `--competitor`, `--provider`, `--query-class`, `--query`, `--window` and `--new-in-latest`. `ownerUnknown`, `lookupPending` and `lookupUnavailable` are counted before the owner filter, so a filtered read still says how much is unassigned.

### Query Categories

**Branded/direct queries** (e.g., "[business name] [city]"):
- If mentioned: good — the engine names you for your own core queries (and check the citation as the secondary confirmation)
- If not mentioned, read the exact answer and check the project's recorded brand names. Use separate site and search evidence to investigate possible causes.

**Competitive queries** (e.g., "best [service] [city]"):
- If not mentioned: check who IS mentioned (mention share) — competitor analysis needed. Then check who is cited as the secondary lens.
- Harder wins; require established authority and trust signals

**Informational/how-to queries** (e.g., "how to [do X]"):
- If not mentioned (and not cited): almost always a content gap — no page targeting this topic, or it's not indexed
- High-leverage — informational content positions a site as authoritative to AI models, earning the mention first and the citation second

## Using Analytics

### Mention + Citation Rate Trends (`--feature metrics`)
`BrandMetricsDto` returns both `mentionTrend` (primary) and `trend` (the citation trend, secondary) over time across providers. Read mention first. Use to identify:
- Improving or declining mention trends (does the engine name you more or less often?), then citation trends
- Provider-specific performance differences
- Impact of content/indexing changes over time

**Query normalization:** When new queries are added to a project mid-history, canonry automatically normalizes each time bucket to only include queries that existed before that bucket started. This prevents newly-added (typically not-yet-mentioned/uncited) queries from creating a false drop in the rate trend. The chart displays dashed vertical annotation lines at points where queries were added (e.g. "+3 q"), and each bucket's tooltip shows the query count ("q") used for that bucket's calculation.

### Gap Analysis (`--feature gaps`)
`GapAnalysisDto` returns mention buckets — `mentionedQueries[]`, `mentionGap[]` (a competitor is mentioned but you're not), `notMentioned[]` (nobody named) — alongside the cited buckets (`cited[]`, `gap[]`, `uncited[]`, and `citationNotMeasured[]` for queries whose engines return no sources, which are in none of the other three). Read the mention buckets first. Priorities:
- **`mentionGap[]` queries** are highest priority — competitors are taking mention share (AI share-of-voice) you're not winning
- **`notMentioned[]` queries** may need content or may be too broad
- The cited `gap[]` / `uncited[]` buckets are the secondary lens on the same queries

### Source Breakdown (`--feature sources`)
Shows which source categories AI models cite for your queries. Helps identify:
- Whether competitors dominate specific categories
- Content format opportunities (FAQ, how-to, comparison pages)

Both `canonry_analytics_sources` and `canonry_competitor_landscape` keep all eligible history when you pass only a query class. Use `runId: "latest"` to select one sweep. For source rankings, pass `nextOffset` back as `offset` with the same filters. Each rank and share uses all matching answers across pages.

For "what share of answers cite a forum (or a video, or a social post)", read `byCategory` from `cnry sources <project> --format json` or `canonry_analytics_sources`. It counts answers, once per category an answer cites, with `answerShare` over the answers whose sources were checked, overall (`ranked.byCategory`) and per engine (`byProvider.<engine>.byCategory`). Quote it with its `answerTotal`. Scope it with `--query-class non-brand` and `--last-sweeps N`; never pool branded and non-brand answers into one share. The rows overlap (one answer can cite a forum and a video), so do not add them up.

### Rates by query topic (`visibility-stats --by topic`)
When the operator has grouped queries into topics (`cnry topics list`), `cnry visibility-stats <project> --by topic` (MCP: `canonry_visibility_stats` with `groupBy: "topic"`) gives one row per topic plus Unassigned, each with per-engine counts. Read it like any other rate:
- Mention (`mentioned` of `checked`) and citation (`cited` of `citationMeasured`) stay separate, each with its own denominator.
- The rows cover ONE class: non-brand by default; ask for `--query-class branded` separately. `otherClassQueryCount` says how many of a topic's queries were left out on purpose.
- Membership is current: a topic's figure for an old month is how the queries in it NOW performed then. Say so when you compare periods, and do not present a move of queries between topics as a change in performance.
- A topic holds few queries, so its rates rest on few answers. Quote the counts with the rate, and use `visibility-compare` for any month-over-month claim.

### Winnability gate + briefs (`canonry content targets|map|brief`)
Every content target carries a deterministic `winnabilityClass`: **ownable** (worth writing for) or **ceded** (the cited surface is dominated by aggregators/OTAs or editorial media, a head term first-party content cannot realistically win). It is derived (no LLM) by classifying each cited domain through the shared surface classifier (own > tracked competitor > stored discovery class > static allow-list), so well-known aggregators/editorial cede immediately, no discovery run required. **`canonry discover run`** improves recall for niche domains the allow-list misses; a target only fails open to `ownable` when none of its cited surface is recognized. `canonry doctor --project <project> --check content.winnability.coverage` reports recognized-coverage of the cited surface and, when the project has no ICP, nudges you to set one (discovery needs it). It is advice, not an instrument fault: it shows in `canonry doctor` and never sends a health alert.
- `canonry content targets <project> --ownable` — the winnable shortlist (ownable rows sort first by default).
- `canonry content map <project>` — the winnability map: which cited surfaces are ceded vs the ranked ownable targets.
- `canonry content brief <project> <targetRef>` — synthesize a structured brief (angle, why-winnable, schema hookup) for an **ownable** target. Ceded targets are rejected — don't chase them.
Recommend briefs only for ownable targets; for ceded head terms, advise earning placement on the aggregator/editorial surface instead of writing a competing page.

## Diagnosing Mention + Citation Gaps

### Step 0: Read the mention signal first
Read both signals in `cnry analytics <project> --feature gaps`. The `notMentioned[]` and `mentionGap[]` buckets use answer text. The `gap[]` and `uncited[]` buckets use citations. Report `answerMentioned = null` as unavailable.

`cnry health <project>` shows mention and citation rates with separate denominators. `cnry health <project> --history` shows both signals over time.

### Who appears in answers to a set of queries

Use `canonry_answer_mentions` with `queryClass` and `queryContains`. For each
tracked brand, report `mentionCount` out of its own `answerCount`. Use `brand`
to check an untracked name. Extracted names can overlap tracked identities
and miss names in prose. Never add those counts together.

### Stored competitor suggestions

`competitor suggest` and the competitor suggestions API read stored answer and
citation evidence only. They do not run a provider sweep. Treat `namingAnswers`
and `citingAnswers` as separate answer counts, and use `pairedAnswers`
only when the name and source occur in the same answer. Probe and non-terminal
runs are reported as excluded evidence and do not enter candidate counts. An
exact suggestion read refuses with `VALIDATION_ERROR` above 10,000 eligible
answer rows instead of sampling; narrow the window or select one Advanced
market with `groupKey`.

Suggestions preserve the selected query class and Advanced market scope. Keep
branded and non-brand results separate; never pool their shares into one
percentage. Review `unresolvedNames` and answer samples before adding an alias
because a recommended name can be a partner, place, service, or unrelated
entity.

### Step 1: Check indexing
Read stored indexing evidence as one possible explanation for a change in visibility.
```bash
cnry google coverage <project>
```
For a key page, read its stored inspection with `cnry google inspections <project> --url <url>`. Report the inspection date. Use the [indexing workflow](indexing.md) for an approved submission.

### Step 2: Check if content exists
Is there a page on the site targeting that query? If not, that's the gap — not a canonry or provider issue.

### Step 3: Check competitors
For competitive queries, if others are mentioned/cited and the client isn't (check mention share first, cited domains second):
- Do competitors have more specific, dedicated pages?
- Do they have stronger schema/structured data?
- Are they more established in the index?

Take a `runId` from `cnry evidence <project> --format json` (it lists each query's runs and their citation states) and run `cnry run show <run-id> --format json`. Its snapshots carry the evidence: use `citedDomains` and `citedUrls` for citation evidence, and the answer text with Canonry's shared matcher for mention evidence. `competitorOverlap` is a legacy mixed field and must not be treated as either metric by itself.

### Step 4: Check across providers
Gemini, OpenAI, Claude, and Perplexity may behave differently. One citing a domain while another doesn't is normal — each has its own knowledge base and update schedule.

### Step 5: Check analytics trends
```bash
cnry analytics <project> --feature metrics --window 30d
```
Read the mention and citation trends. Use `--feature gaps` for the latest eligible sweep. Its window controls the consistency history.

### Step 6: Check GA4 traffic for impact
A lost mention (or lost citation) isn't always a lost user. Before declaring a regression real, confirm whether AI-referral traffic actually fell on the same window:
```bash
cnry ga status <project>                          # confirm lastSyncedAt is recent; re-sync if stale
cnry ga ai-referral-daily <project> --format json
                                                      # AI sessions per day and per source, deduplicated across
                                                      # attribution dimensions; totals match `cnry ga traffic`
cnry ga attribution <project> --trend             # 7d/30d direction per channel + biggest mover
```
Compare the same date range in both instruments. If AI sessions also fell, read `aiReferrals[]` from `cnry ga traffic` to find the sources with fewer sessions. A sweep and GA4 measure different populations. Their changes do not establish what caused the traffic change.

## Trend Interpretation

Read transitions on the mention signal first (primary), then the citation signal (secondary). They move independently — a query can gain the mention while losing the citation.

**Stable mentioned** — the engine keeps naming you; monitor for regressions, no action needed. (Track the cited state as the secondary confirmation.)

**New mention** (was not-mentioned, now mentioned) — primary win. Correlate with what changed: new content, indexing, schema update. A **new citation** (domain newly in sources) is a secondary win on the same query.

**Regression** — investigate immediately, leading with a **lost mention** (was mentioned, now not). A lost citation while the mention holds is the secondary, lower-tier regression. Either way:
- Did a competitor take the mention share (`mentionGap[]`)?
- Did a competitor page launch?
- Did the page get deindexed or go down?
- Did the model update?
- Check `cnry google deindexed <project>` for index losses

**Fluctuation** (mentioned/cited in some runs, not others) — normal for competitive queries. Track the trend over 5+ runs before drawing conclusions. AI answers are non-deterministic.

## Change since the previous sweep

To answer "did it move since the last sweep?", read `populations[].comparison` from `cnry measurement-plan visibility <project> --format json` (MCP: `canonry_visibility_report`). Simple and Advanced projects return it the same way.

- Every query class population carries its own comparison. Never pool branded and non-brand changes.
- `comparison` is absent when the previous sweep cannot be read. Absent is not zero change: say the change is unavailable.
- `state: available`: quote each metric's `delta` (current rate minus the previous rate) with both rates' numerators and denominators and the `previousRun` date. The previous sweep can predate the report's date window.
- To name the queries behind the change, read `queriesLost` and `queriesGained` beside the deltas, then ask for the same report with `"change": "lost"` or `"gained"` (`echo '{"change":"lost"}' | cnry measurement-plan visibility <project> - --format json`). Each row's `changes` counts the answers that stopped or started naming (`mentionsLost`, `mentionsGained`) or citing (`citationsLost`, `citationsGained`) the brand, or a Property in an Advanced project. One query can be in both lists.
- `state: unavailable`: report its `reason` (`no-previous-run`, `partial-run`, `scoped-run`, `definition-changed`, `model-changed`, `legacy-unknown`, `no-selected-run`). An unavailable reason is not zero change; never subtract rates by hand to fill it.
- On a Simple project, read `matchedChange` beside it, the change the dashboard shows. It counts only the answers both checks have (same query, engine and place), so an added query does not hide it. Quote `previous` and `current` of `total` with the `previousRun` date. When `sameModels` is false, an engine answered with another model: say so, and do not call the change a gain or a loss.
- A metric inside an available comparison can still be unavailable (`current-unavailable`, `previous-unavailable`, `not-applicable`). Treat it the same way.

## What to Recommend

### Low overall mention rate (< 50%)
Mention rate is the primary KPI — fix this before cited rate.
1. Audit Google index coverage with `cnry google coverage <project>`.
2. Submit the sitemap with `cnry google submit-sitemap <project> --configured`. Use the Google Indexing API for eligible job and livestream pages.
3. Submit the sitemap with `cnry bing submit-sitemap <project> <url>`.
4. Check core pages for schema (LocalBusiness / Organization / FAQPage) so the brand name is unambiguous
5. Map `notMentioned[]` / `mentionGap[]` queries to pages — which have no corresponding page, and who is named instead?

A low cited rate while the mention rate holds is the secondary problem: the engine names you but grounds on other sources — pursue the citation (schema, llms.txt, indexing) after the mention is secured.

### Branded terms not mentioned
Red flag — the engine won't even say your name. Check (the lost citation for your own name is the secondary signal here):
- Is the homepage indexed?
- Does `llms.txt` exist and list the business clearly?
- Does schema include the exact brand name in `name` field?
- Is a brand alias missing? (`spec.aliases` widens the `answerMentioned` detector for another name the brand goes by, such as a product or former name. Case, spacing and punctuation variants like "Acme Cloud" vs "AcmeCloud" already match. One exception: a name shorter than 4 letters at the end of a hyphenated word counts only in capitals, so "follow-UPS" names UPS and "follow-ups" does not.)

### Informational terms not mentioned
Content strategy play:
- Does a page targeting this topic exist? If not, create it — give the engine a reason to name you.
- Is it indexed? If not, submit it.
- Is it structured for AI extraction? (FAQ schema, clear H2s, definition-style answers)

### Provider variance (mentioned/cited on one, not others)
Expected — each provider has independent knowledge. Focus on the ones that matter most for the client's audience. Don't over-optimize for one provider at the expense of others.

## The AEO Timeline Reality

- Site changes → weeks/months to appear in sweeps (or never)
- Google indexing → 24–72h with Indexing API, longer organic
- Bing indexing → hours with IndexNow, days without
- Model training updates → unknown schedule, outside our control

**Never say:** "Deploy this and re-run canonry to see if it worked."
**Always say:** "This positions the site correctly. Canonry will tell us if/when that pays off."

## Sentiment

Sentiment is a branded figure: read `canonry sentiment <project> --query-class branded
--format json` for the favorable share. Non-brand answers name the brand almost only to
recommend it, so read them as exceptions with `canonry sentiment evidence <project>
--query-class non-brand --outcome mixed,unfavorable`. Favorable is favorable /
(favorable + mixed + unfavorable); never pool the classes. Missing mentions, factual statements, and
unknown judgments stay outside this denominator, so sentiment cannot replace
mention coverage. Zero judged answers are unavailable. Inspect the returned
coverage, frozen scope, and per-query source evidence before interpreting a score.
The feature is default-off, has no theme setup, and has not passed independent
human evaluation for either query class. Native Aero reads these scores but
cannot enable sentiment or submit a backfill; client reports do not consume them.

Competitor impact previews use the latest stored landscape and its exact run
IDs, query population and tracked basis. Compare project and competitor mention
counts before comparing percentages. A competitor change restates every stored
period; an apply-mode add may move again after alias detection. Use an explicit
preview before a separate curated write, and do not substitute its result for
the overview card's separate instrument.
