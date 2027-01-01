# Historical Competitor Landscape

Canonry derives the competitor landscape from stored answer and source evidence. The read never starts discovery, calls an answer engine, or writes data.

```text
completed/partial answer-visibility snapshots
                 +
project pins + frozen market competitors + stored classifications
                 |
                 v
        windowed historical landscape
                 |
       +---------+----------+
       |                    |
 pinned competitors      observed competitors
 always visible          ranked by mentions,
 and shown first         then citations
```

## Reading the result

- `project` is the tracked brand.
- `pinned` contains user-managed competitors. Pins remain visible with zero observations.
- `observed` contains stored direct-competitor identities that were mentioned or cited in the selected window.
- `otherSources` contains cited aggregators, editorial sites, unknown domains, and other non-competitive surfaces. These rows do not enter share of voice.
- Mention share is `row mention credits / (project + selected competitor mention credits)`, expressed as percentage points from 0 to 100. Each answer gives a brand at most one mention credit.
- `basis` is `tracked` when any pin is configured. Only pins enter that denominator. Observed rows remain visible with null shares. Without pins, `basis` is `observed` if the selected history contains classified competitor evidence; otherwise it is null.
- Observed comparisons require at least **3 direct competitors, each mentioned in at least 3 distinct answers**. Each candidate must meet the answer floor before entering the denominator. This publication floor rejects a lone alternative and one-answer lists; it is not a statistical confidence claim. Evaluate it separately after class, market, provider, model, location, run, and window filters, before display caps.
- `availability` is `measured` or `not-measured`, with a machine-readable `reason`. No comparison set, an unsplit class, insufficient observed evidence, no answers, and no brand mentions all produce null percentages. Failed reads remain HTTP errors and render as `unavailable`.
- `comparison` publishes the complete selected domain/count set even when display rows are capped. `evidence.mentionCredits` is the project count plus that set's mention counts. CLI and dashboard label each percentage with its basis and query class. Include both labels when preparing a report from these reads.
- `observedNames` lists raw provider recommendations and answer counts, including unknown names and platforms. They are observations, never rate inputs. Only stored direct-competitor classifications and frozen identities supply candidates. The shared exact brand matcher recounts their presence from answer text. Domain normalization deduplicates identities, and repeated names or domain aliases within an answer earn one credit. No suffix-stripping, fuzzy identity guesses, new classification calls, or provider requests occur during the read.
- Share of voice needs one query class behind it. `queryClass=all`, and omitting the parameter, pool branded and non-brand queries, and a brand wins its own branded queries by definition. Pooled readings return `shareOfVoice: null` on every row and publish the counts instead. Request `queryClass=branded` or `queryClass=non-brand` for a ratio. A project with no brand name or alias cannot split the classes, so a class-scoped read on one is refused rather than answered with an empty landscape.
- Citation count is independent from mention count. Each answer gives a domain at most one citation credit.
- `latestCheck` names the newest check counted: when it started and all its runs, one for each location. Pass its `runIds` to `runId`, separated by commas, to read that check alone. A run of chosen queries appears here only until the project has a whole check.
- `namedInstead` appears when you ask for one competitor. It lists every query with an answer that named that competitor and not the project, and the engines that did, by the same matches as `mentionCount`. The answers are searched for the competitors of the scope you read, so any other domain returns 404, never an empty list.

Observed competitors sort by mention count, then citation count. Other sources sort by citation count. The server returns at most 100 observed rows and 100 other-source rows and sets `truncated`. Pinned rows are never capped. Each row includes at most three stored sample URLs.

## Share of voice over time

Open **AI Visibility → View competitors** to compare saved checks. The chart shows each brand’s share of mentions at each check. The table shows its share across the entire period. A single check gives you a snapshot. You need at least two comparable checks to see a trend.

For example, the fictional Summit Roofing project earned 14 of 34 brand mentions (41.2%) in its latest non-brand check. Across five checks in 30 days it earned 53 of 162 (32.7%). Checks with more mentions contribute more to the period total.

To read the same figures with the CLI, request one query class and a window.

```bash
cnry competitor landscape <project> --query-class non-brand --window 30d --format json
```

The API, CLI JSON and JSONL, and `canonry_competitor_landscape` return the same optional `trend` object. Choose one query class and a period with at least one whole sweep and a measured comparison. Spot checks count toward period totals but have no chart points. Requests for a specific run or only answers that omit your brand leave the trend out.

For Advanced portfolios, use the default all-markets view or select a group. The explicit `scope=project` override can classify a query differently from its saved assignment, so the server omits the trend when that override includes plan runs.

Every point uses the same competitors as the period total. Without tracked competitors, the server selects observed rivals across the entire period. Changing the period can change which rivals qualify and the shares shown for a given date.

- Read `trend.points` from oldest to newest. Each point identifies the check by `runId` and `createdAt`. Simple sweeps that checked several locations at once combine their counts in one point. Its `runIds` lists contributing runs, starting with the representative `runId`. Match brands by `domain`.
- Each brand’s `mentionCount` uses the point’s `mentionCredits` as its base. `shareOfVoice` is a percentage from 0 to 100. A null share leaves a gap. Zero means the brand earned no mentions while other brands did.
- Connect a point to its predecessor only when `comparableToPrevious` is true. Model changes, a different set of queries or incomplete checks can break the line.
- The trend shows up to 50 whole sweeps, 100 competitors alongside the project and 50 run IDs per sweep. `trend.truncated` indicates that a limit left something out. All eligible competitors and locations still count toward each point’s base. Use the top-level rows for period totals.

## Existing projects

Existing competitors remain pinned. Saved sweeps supply historical mentions and citations without new provider requests or changes to provider settings.
The dashboard defaults to 30 days. The All window includes older evidence.

Simple Embed shows mention share across all queries in the selected period. Each brand counts once per saved answer. The denominator includes the project and all detected competitors, including those below the display limit. This read leaves pins unchanged.

Known direct competitors appear under Observed when the selected history contains matching mentions or citations.
Unknown domains remain under Other cited sources until discovery classifies them or an operator pins them. Raw recommended names remain under Names observed in answers. Names alone cannot establish a comparison set.
Ordinary visibility sweeps capture answers and sources, but do not classify unknown domains or create pins.

Missing historical answers and URLs remain unavailable. Stored domain citations still count, even without a stored URL.
Simple observations without usable query text remain in All, but do not enter either explicit query-class filter.
Advanced Measurement retains the query classes from its frozen Target assignments.

## Retroactive pins

Adding a Simple-project competitor changes the identity set used by the next read. Canonry immediately re-evaluates the selected historical window against already stored answer text and source URLs. It does not rerun old prompts and does not rewrite old snapshots.

This means a newly pinned brand can acquire historical mentions and citations when the old evidence contains a matching brand alias or domain. Evidence that was never captured cannot be reconstructed.

Curated competitor aliases (`canonry competitor aliases`, `PUT /projects/{name}/competitors/{domain}/aliases`, or `{ domain, aliases }` in a config spec) work the same way: a Simple pin matches its domain label, its written host, and its curated aliases (each 3 or more letters or digits) against stored answer text at read time, so setting "TuneSpoke" on `spoketuneworks.example` re-credits the selected history immediately. Aliases are never generated from the domain label. What a page calls a competitor is separate and changes no count: the name saved for it (its label or an alias in the published Advanced plan, else its first alias on the project), else the name AI answers use for it, else its full address. Two competitors that would share a name, and one that would have the project's own, show their addresses. A name typed in an Advanced draft appears once the draft is published.

Answer-derived auto aliases (`autoAliases`) are matched the same way. Canonry detects them from the project's own stored answers, never from a competitor's website. The local server queues a detection pass after every completed or partial sweep (probes excluded), when a competitor is added (REST, apply or discovery promote), when a name is unblocked and when a market pin write changes the pins; a curated alias edit, a competitor removal, a block and a project edit queue none. What it does follows the project's `competitorAutoAliases` setting: `preview`, the default for every project, scores the answers and logs what it would add or remove but stores nothing; `apply` stores the names; `off` skips the pass. `canonry competitor aliases detect <project> --apply` stores one pass in any mode. Switching to `preview` or `off` never deletes names already stored.

A name is applied only when the answers tie it to the competitor's site (a provider citation anchoring the name to a page on the domain, a named link, or `Name (domain)`) in at least 2 answers from 2 sweeps, at least 3 answers name it, at least 10% of those cite the site, the site is cited at least 3 times as often when the name appears as when it does not (lift), at least 75% of them write it capitalized as a name, it reads as a business name of at least 4 letters or digits and is not written as a place ("Larkfield, CO", "Oakvale County", "Metro Larkfield", "West LA"), this competitor holds at least twice the pairings of any other tracked competitor in the answers that measure it, and the name visibly belongs to the domain. That tie holds when consecutive words of the name spell the domain label ("Spoke Garage Bikes" for `spokegarage.example`); when a name of two or more words opens the label whole, at its start or right after a lead word such as "my", "the", "get" or "try", and covers at least half of it ("SpokeIQ" for `myspokeiq.example`); when two or more of its words sit back to back in the label from that opening and cover at least half of it, one of them 4 or more letters long and inside fewer than two tracked identity labels (the project's and every competitor's), so a shared industry word such as "roofing" proves nothing ("TuneSpoke" for `spoketuneworks.example`); or when a name of two or more words is an in-order abbreviation of the label that opens like it, with the same first 4 letters or a first word of 3 or more letters the label starts with ("FoamSeal" for `foamandsealworks.example`). One shared word is not enough unless it is the whole label, because a city or a neighbouring business often shares one word with it. An answer counts as naming a candidate only outside the competitor's longer names (its domain label, curated aliases and longer stored names, and for a competitor only a market pins, its plan label and aliases), so "Lark Bay" gets no credit from answers that write only "Lark Bay Suites". New names fill the 10-name cap strongest evidence first, and a name built on an accepted shorter one is dropped. A name that passes everything except the tie to the domain, or that has only 3 letters, is listed for review and never applied. Review names are checked at the 3-character floor against the project's names and hosts, other competitors' domain labels, hosts and curated aliases, market pins of another domain, blocks, and the competitor's own names and planned auto names. Unlike applied names, they are not checked against other competitors' auto-detected names, so a name another competitor already stores can still be listed.

A stored name stays until it is blocked; claimed by identity (the competitor's own curated aliases or domain label already cover it, or it overlaps the project's names or hosts, another competitor's domain label, host or curated alias, a market pin of another domain, or, after an identity change, another competitor's stored auto name that resolves first (tracked competitors before market-only ones, each in domain order)); replaced by an accepted shorter name it is built on; or contradicted by the scanned answers: named in 3 or more with precision under 5%, lift under 1.5 or name casing under half, another tracked competitor now pairing it in at least 2 answers and at least twice as often as this one, or no tie to the domain label left. The dashboard labels these names "auto"; `canonry competitor aliases <project> <domain> --block <name>` removes one and keeps it out, also after the competitor is removed and added again. Curated aliases always win a conflict, and so do the plan label and aliases a market pin gives a competitor, in the active revision, a pending draft, or an earlier revision the project's runs were measured under. The names of a competitor's own active or draft pin already cover a new name built on them ("Velo Hub Springfield" under the pin "Velo Hub"), so detection does not learn it, and a name that pin carries cannot be blocked, because the pin keeps counting it. A competitor an Advanced market pins without being a project competitor is detected from that market's answers only; its plan label and aliases are its curated names, and its learned names apply wherever a run's plan revision pins it (including runs measured before a newer revision dropped the pin), never in other markets and never as a project pin. A names change does not break the AI Visibility comparison with the previous sweep, but it restates the competitor counts of every period (see `competitorIdentityChangedAt` below).

## Simple and Advanced Measurement

| Surface | Pin source | Historical scope | Write behavior |
| --- | --- | --- | --- |
| Simple | Project competitors (with curated and auto-detected aliases) | Project answer-visibility snapshots | `competitor add/remove` updates the project pin set; `competitor aliases` updates the names a pin matches. |
| Advanced market | Project pins plus that market's frozen competitors, with names learned for a market-only competitor | Usage edges and query classes frozen into each contributing run revision | A pin updates a draft. A pin by domain alone copies a tracked competitor's curated aliases only. Its auto-detected names, and a market-only competitor's learned names, are layered onto the pin when answers are read, never frozen into a revision, so a later block can still take them back. A pin's names and a tracked competitor's names never overlap, in either direction, so one answer never counts for both; that includes the pins of an earlier revision the project's runs were measured under, since those runs are still scored with them, and a learned name is dropped rather than overlap any pin of another domain. A pin on a tracked competitor's host, or under it, is that competitor and counts once. A published draft becomes active measurement configuration. |
| Advanced all markets | Union of project pins and every market's identities | Raw in-scope evidence across all markets | Read-only because there is no single target market. Percentages are recomputed from raw evidence, never averaged from market percentages. |

Every landscape response carries `competitorIdentityChangedAt`: the newest change to the names any pin matches by (null if never). That is a change to a tracked competitor's curated or stored auto-detected names (a block counts only when it removes a stored name; an unblock only when it releases a learned market name); a detection pass that stores or removes a market-only competitor's learned names; a write that claims, releases or drops a market-only competitor's learned names (a project edit, an apply, a competitor add, alias edit, block, unblock or removal, a discovery promote, or a market pin write; all from the audit trail); and a published revision that renames a market pin the previous revision already had (from the revisions themselves). Adding or removing a competitor or a pin is a names change only when it moves a stored or learned name. Because the landscape matches by the names the project has now, that change restated every period, including ones already reported; a figure quoted before that time may differ from the same period read after it. Project-frame `visibility-compare` and the analytics metrics carry the same field, but their share of voice and mention share read only tracked competitors' names, so a pin or learned-name change moves the time without changing those figures. A scoped `visibility-compare` (a group, market or property scope, or a `marketKey`) reads frozen plan history and has no such field.

Every landscape, project-frame comparison, and analytics metrics response also carries `competitorSetChangedAt`, the newest non-empty tracked competitor add, removal, replacement, or discovery promotion. Older replacement audit rows without `added` and `removed` arrays count conservatively. An identical replacement carries empty arrays and does not move the marker. Landscape responses include the optional server-computed `competitorListRestated` flag. It is true only when either change marker is newer than the oldest counted run after every requested window, run, provider, model, group, location, query-class, and probe filter has been applied. The CLI uses this exact flag and makes no second run-list request. The field is absent on scoped comparisons, which read frozen plan history. The human CLI prints `Competitor list changed <timestamp>: earlier periods were restated` when the flag is true.

The tracked set marker covers the project tracked competitor set and its audit history. Changes to an Advanced market's frozen pin set are excluded because those changes belong to the market revision boundary. Deleting and later re-adding a domain creates a new set change; the marker has no historical backfill and its interpretation after that reset follows the stored audit history.

Draft-only market pins appear in `marketState.draft.pendingCompetitorDomains`.
Project pins and active or pending-draft market competitors express current operator intent. They reinterpret selected stored history.
Historical-only identities and aliases match only answers from runs that used their frozen revision.
All-markets scope combines aliases when multiple markets name the same registrable domain.

## API, CLI, and MCP

Stored read:

```http
GET /api/v1/projects/{name}/analytics/competitors
  ?window=7d|30d|90d|all
  &groupKey={advanced-market-key}
  &scope=all-markets
  &provider={provider}
  &model={exact-requested-model-id}
  &groupBy=model
  &queryClass=all|branded|non-brand
  &location={label}
  &runId={id}[,{id}...]
  &namedInstead={competitor-domain}
```

`location` ignores case. An answer belongs to the location it was asked for, including from an engine that ignored it. An unknown `runId` returns 404, and so does a `namedInstead` that is no competitor in that scope.

`groupKey` and `scope=all-markets` are mutually exclusive. An Advanced scope requires an active version 2 measurement plan.
For a competitive percentage, explicitly select `queryClass=non-brand`, CLI `--query-class non-brand`, or MCP `queryClass: "non-brand"`. The default is `all`, which returns pooled counts and null shares.

```bash
canonry competitor landscape <project> --window 30d --query-class non-brand
canonry competitor landscape <project> --group-key north --query-class non-brand
canonry competitor landscape <project> --scope all-markets --query-class non-brand --format json
canonry competitor landscape <project> --run-id latest --query-class non-brand --named-instead rival.example
```

The read-only MCP equivalent is `canonry_competitor_landscape`. Advanced market pinning uses the revision-guarded draft action endpoint. MCP agents can use the generic measurement-draft action workflow.

## Stored competitor suggestions

`GET /api/v1/projects/{name}/competitor-suggestions` ranks possible direct competitors from stored answer text and source lists. It defaults to the 30-day window, a three-answer naming floor, and non-brand queries when the project has a usable brand identity. A Simple project without a usable brand alias falls back to `queryClass=all`; an explicit branded or non-brand filter then returns a validation error. Advanced projects default to all markets and use frozen assignment classes, including when the project has no usable brand alias. `groupKey` selects one market.

```bash
canonry competitor suggest <project> --window 30d --min-answers 3 --query-class non-brand --format json
```

The result keeps naming and citation counts separate, pairs a name with a domain only through the canonical answer matcher and stored answer anchors, excludes cited-only domains, own sites, listing and marketplace surfaces, probes, and failed runs, and includes at most three sample URLs per candidate. `candidates[].status` is `suggested`, `tracked`, or `excluded`; `reason` explains an excluded candidate. `evidence`, `runIds`, `countUnits`, and `truncated` describe the denominator. This read performs no provider, classifier, discovery, or write operation. The exact read refuses with `VALIDATION_ERROR` when the eligible population exceeds 10,000 answer rows instead of sampling; narrow `--window` or use `--group-key` for one Advanced market. The MCP equivalent is `canonry_competitors_suggest`.

## Optional model comparison for agents

The default landscape combines the selected observations. The optional `groupBy=model` parameter also returns a `modelComparison` object.
This read-only feature is available through the API, CLI, and MCP. It does not change the web interface or start a sweep.

Each group contains observations for one provider and one exact requested model ID.
The `basis` field is `requested-model`. A null `model` identifies historical observations without a recorded requested model.
Canonry does not substitute the current model or an upstream-reported model for missing requested identity.

The separate `servedModels` field records upstream-reported identity as `known`, `unknown`, or `mixed`.
A mixed group retains every disclosed model and indicates whether some observations lack served identity.
The requested model and served model are different evidence fields, even when their values match.

Each group includes the project, pinned competitors, observed competitors, other cited sources, and evidence counts.
Mentions, citations, and share of voice use only the observations in that group.
The `snapshotCount`, answer-text count, and source count disclose the sample behind each group.
The default combined fields remain available in the same response.

These groups are not a matched-query or equal-weight comparison. Different models can have different questions, dates, locations, and sample counts.
A difference in share of voice does not establish that one model performs better.
The same stored-evidence and missing-source limits apply to each group.

The server sorts groups by provider and requested model ID. It returns at most 50 groups.
`totalGroups` records the full group count. `modelComparison.truncated` identifies omitted groups.
Each group retains every pin and at most 100 observed competitors and 100 other sources.
A group-level `truncated` field identifies omitted rows. Row caps do not change the denominators.

An exact `model` filter requires `provider`. This filter does not require `groupBy=model`.
Model comparison works for Simple projects, one Advanced market, and Advanced all-markets scope.
Existing query-class, location, run, and window filters still apply. Advanced reads retain their frozen Property, Target, and market scope.
The feature does not create model-specific pins or change sweep selection.

```bash
canonry competitor landscape <project> --by-model --query-class non-brand --format json
canonry competitor landscape <project> --by-model --provider gemini --model gemini-3-flash-preview --window 30d --query-class non-brand
canonry competitor landscape <project> --group-key north --by-model --query-class non-brand --format jsonl
canonry competitor landscape <project> --scope all-markets --by-model --provider openai --query-class non-brand --format json
```

The CLI maps `--by-model` to `groupBy=model`. Text output shows each group with separate requested and served identities, counts, and share of voice.
Both JSON formats preserve the complete response. JSONL emits one compact document, not one line per model.

Built-in Aero can shorten large tool messages. It marks omitted rows with `__truncated` and omission counts.
The full structured response remains in the tool result's `details` field.

The existing `canonry_competitor_landscape` MCP tool accepts the same fields:

```json
{
  "project": "acme",
  "scope": "all-markets",
  "groupBy": "model",
  "provider": "gemini",
  "model": "gemini-3-flash-preview",
  "queryClass": "non-brand",
  "window": "30d"
}
```

## Evidence boundary

Only `completed` and `partial` answer-visibility runs contribute. Probe and non-terminal results are excluded and counted separately in the response. Results without answer text cannot enter the mention denominator. Incomplete source captures can prove a citation that was captured, but they cannot prove a domain was not cited.

The web table displays stored sample URLs for the selected window. It does not link a historical row to the latest-only evidence table. That link presents old evidence as current.

## Shared readers

`visibility-stats --share-of-voice` uses this landscape reader and comparison policy. Its existing run windows still apply. Simple visibility stats retain the current tracked-query basket. Advanced portfolio stats select all markets through frozen execution/Target assignments. Their query classes remain fixed even when query text suggests another class. Branded and non-brand shares retain separate denominators. Overview and trend mention-share instruments retain their explicitly tracked comparison sets.

## Previewing competitor changes

`POST /api/v1/projects/{name}/competitor-changes/preview` uses this landscape
reader for both stored identity and a proposed add, remove, replacement or alias
change. It selects the latest eligible sweep, non-brand answers (pooled only
when a Simple project has no usable brand), and all Advanced markets. The
response names the run IDs, counts and competitor basis alongside percentages.
Learned market names are recalculated against the hypothetical identity, just
as they are after a real write. Nothing is persisted by the preview.

The estimate is for one stored sweep; the eventual identity change restates
all stored periods. Automatic alias detection can move an apply-mode add again.
This instrument can differ from the overview card's population. Block/unblock,
market pins, project identity edits, apply and discovery promotion are outside
this preview endpoint.
