
// JSON string/null tuples preserve arity, delimiters and field order.
type AnswerKey = seq<Option<string>>
datatype AnswerRow = AnswerRow(query: string, provider: string, location: Nullish<string>,
  cited: Option<bool>, citationUrl: Option<string>, snippet: Option<string>, runId: Option<string>)
datatype SweepId = SweepId(runId: string, location: Nullish<string>)
datatype Baseline = Baseline(queries: map<AnswerKey, bool>, pairs: map<AnswerKey, bool>,
                            urls: map<AnswerKey, Option<string>>, sweeps: map<AnswerKey, Option<string>>,
                            citedQueries: set<string>, citedPairs: set<AnswerKey>)
datatype GainRow = GainRow(query: string, provider: string, url: Option<string>, snippet: Option<string>, run: string)
datatype LossRow = LossRow(query: string, provider: string, url: Option<string>, oldRun: string, run: string)
datatype StartedRow = StartedRow(query: string, provider: string, url: Option<string>, run: string)
datatype Events = Events(seen: set<AnswerKey>, changed: set<AnswerKey>, loss: Option<LossRow>, gain: Option<GainRow>,
                         first: Option<StartedRow>, pickup: Option<StartedRow>)

function ObservedLocation(loc: Nullish<string>): Option<string> {
  if loc.Value? then Some(loc.value) else None
}

function EvidenceAt(m: map<AnswerKey, bool>, key: AnswerKey): Option<bool> {
  if key in m then Some(m[key]) else None
}

function PreviousValue(m: map<AnswerKey, Option<string>>, key: AnswerKey): Option<string> {
  if key in m then m[key] else None
}

// A combined baseline names the sweep of each answer. Otherwise it is one sweep.
function SourceSweep(own: Option<string>, baseline: string): string {
  if own.Some? then own.value else baseline
}

predicate SameBasket(a: AnswerRow, b: AnswerRow) {
  a.query == b.query && ObservedLocation(a.location) == ObservedLocation(b.location)
}

lemma AnswerKeys(a: AnswerRow, b: AnswerRow)
  ensures (queryLocationKey(a) == queryLocationKey(b)) == SameBasket(a, b)
  ensures (snapshotKey(a) == snapshotKey(b)) == (SameBasket(a, b) && a.provider == b.provider)
  ensures (queryProviderKey(a) == queryProviderKey(b)) == (a.query == b.query && a.provider == b.provider)
{
}

function PriorAnswers(xs: seq<AnswerRow>): Baseline
  decreases |xs|
{
  if |xs| == 0 then Baseline(map[], map[], map[], map[], {}, {}) else
  AddBaseline(PriorAnswers(xs[..|xs|-1]), xs[|xs|-1])
}

ghost predicate Reported(xs: seq<AnswerRow>, r: AnswerRow, pairOnly: bool, signal: bool) {
  exists prior :: prior in xs && SameBasket(prior, r) && (!pairOnly || prior.provider == r.provider)
    && prior.cited == Some(signal)
}

ghost function ExpectedEvidence(xs: seq<AnswerRow>, r: AnswerRow, pairOnly: bool): Option<bool> {
  if Reported(xs, r, pairOnly, true) then Some(true)
  else if Reported(xs, r, pairOnly, false) then Some(false) else None
}

ghost function LastMarketCitation(xs: seq<AnswerRow>, r: AnswerRow): Option<string>
  decreases |xs|
{
  if |xs| == 0 then None else
  var row := xs[|xs|-1];
  if row.cited == Some(true) && SameBasket(row, r) && row.provider == r.provider
    then row.citationUrl else LastMarketCitation(xs[..|xs|-1], r)
}

ghost function LastMarketSweep(xs: seq<AnswerRow>, r: AnswerRow): Option<string>
  decreases |xs|
{
  if |xs| == 0 then None else
  var row := xs[|xs|-1];
  if row.cited == Some(true) && SameBasket(row, r) && row.provider == r.provider
    then row.runId else LastMarketSweep(xs[..|xs|-1], r)
}

ghost predicate CitedAnywhere(xs: seq<AnswerRow>, r: AnswerRow, pair: bool) {
  exists prior :: prior in xs && prior.query == r.query && (!pair || prior.provider == r.provider)
    && prior.cited == Some(true)
}

lemma TransitionBaseline(xs: seq<AnswerRow>, r: AnswerRow)
  ensures EvidenceAt(PriorAnswers(xs).queries, queryLocationKey(r)) == ExpectedEvidence(xs, r, false)
  ensures EvidenceAt(PriorAnswers(xs).pairs, snapshotKey(r)) == ExpectedEvidence(xs, r, true)
  ensures (r.query in PriorAnswers(xs).citedQueries) == CitedAnywhere(xs, r, false)
  ensures (queryProviderKey(r) in PriorAnswers(xs).citedPairs) == CitedAnywhere(xs, r, true)
  ensures PreviousValue(PriorAnswers(xs).urls, snapshotKey(r)) == LastMarketCitation(xs, r)
  ensures PreviousValue(PriorAnswers(xs).sweeps, snapshotKey(r)) == LastMarketSweep(xs, r)
  decreases |xs|
{
  if |xs| > 0 {
    var prior := xs[..|xs|-1];
    var last := xs[|xs|-1];
    TransitionBaseline(prior, r);
    AnswerKeys(last, r);
    assert xs == prior + [last];
    forall pair: bool
      ensures CitedAnywhere(xs, r, pair) == (CitedAnywhere(prior, r, pair) ||
        (last.query == r.query && (!pair || last.provider == r.provider) && last.cited == Some(true)))
    {}
    forall pair, signal: bool
      ensures Reported(xs, r, pair, signal) == (Reported(prior, r, pair, signal) ||
        (SameBasket(last, r) && (!pair || last.provider == r.provider) && last.cited == Some(signal)))
    {}
  }
}

lemma CurrentCitations(rows: seq<AnswerRow>, r: AnswerRow)
  ensures (queryProviderKey(r) in CurrentPairs(rows)) == CitedAnywhere(rows, r, true)
{
  forall other | other in rows
    ensures (queryProviderKey(other) == queryProviderKey(r)) == (other.query == r.query && other.provider == r.provider)
  {
    AnswerKeys(other, r);
  }
}

lemma CitationEvents(xs: seq<AnswerRow>, r: AnswerRow, now: SweepId, earlier: SweepId,
                     rows: seq<AnswerRow>, seen: set<AnswerKey>, changed: set<AnswerKey>)
  ensures var e := Decide(PriorAnswers(xs), now, earlier, rows, seen, changed, r);
    var same := ObservedLocation(now.location) == ObservedLocation(earlier.location);
    var cited := same && r.cited == Some(true);
    var id := queryProviderKey(r);
    var newCitation := cited && id !in seen;
    var started := StartedRow(r.query, r.provider, r.citationUrl, now.runId);
    var miss := Reported(xs, r, true, false) && !CitedAnywhere(xs, r, true);
    var sibling := CitedAnywhere(xs, r, false);
    e.gain == (if cited && miss && id !in changed then Some(GainRow(r.query, r.provider, r.citationUrl, r.snippet, now.runId)) else None) &&
    e.loss == (if same && r.cited == Some(false) && Reported(xs, r, true, true) && !CitedAnywhere(rows, r, true) && id !in changed
      then Some(LossRow(r.query, r.provider, LastMarketCitation(xs, r),
        SourceSweep(LastMarketSweep(xs, r), earlier.runId), now.runId)) else None) &&
    e.first == (if newCitation && Reported(xs, r, false, false) && !sibling then Some(started) else None) &&
    e.pickup == (if newCitation && miss && sibling then Some(started) else None) &&
    e.changed == (if e.gain.Some? || e.loss.Some? then changed + {id} else changed) &&
    e.seen == (if e.first.Some? || e.pickup.Some? then seen + {id} else seen)
{
  TransitionBaseline(xs, r);
  CurrentCitations(rows, r);
  assert Reported(xs, r, false, true) ==> CitedAnywhere(xs, r, false);
  assert Reported(xs, r, true, true) ==> CitedAnywhere(xs, r, true);
}

// Any intervening emissions may only add identities. A second eligible
// market can never publish the same change, or a contradictory one.
lemma MarketIdentity(xs: seq<AnswerRow>, rows: seq<AnswerRow>, now: SweepId, earlier: SweepId,
    seen: set<AnswerKey>, changed: set<AnswerKey>, a: AnswerRow, b: AnswerRow,
    laterSeen: set<AnswerKey>, laterChanged: set<AnswerKey>)
  ensures var e := Decide(PriorAnswers(xs), now, earlier, rows, seen, changed, a);
    var f := Decide(PriorAnswers(xs), now, earlier, rows, laterSeen, laterChanged, b);
    seen <= e.seen && changed <= e.changed &&
    (e.seen <= laterSeen && e.changed <= laterChanged && a.query == b.query && a.provider == b.provider ==>
      ((e.gain.Some? || e.loss.Some?) ==> f.gain.None? && f.loss.None?) &&
      ((e.first.Some? || e.pickup.Some?) ==> f.first.None? && f.pickup.None?))
{
  AnswerKeys(a, b);
  CitationEvents(xs, a, now, earlier, rows, seen, changed);
  CitationEvents(xs, b, now, earlier, rows, laterSeen, laterChanged);
}
