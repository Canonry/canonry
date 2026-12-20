
// JSON string/null tuples preserve arity, delimiters and field order.
type AnswerKey = seq<Option<string>>
datatype AnswerRow = AnswerRow(query: string, provider: string, location: Nullish<string>,
  cited: Option<bool>, citationUrl: Option<string>, snippet: Option<string>)
datatype SweepId = SweepId(runId: string, location: Nullish<string>)
datatype Baseline = Baseline(queries: map<AnswerKey, bool>, pairs: map<AnswerKey, bool>,
                            urls: map<AnswerKey, Option<string>>)
datatype GainRow = GainRow(query: string, provider: string, url: Option<string>, snippet: Option<string>, run: string)
datatype LossRow = LossRow(query: string, provider: string, url: Option<string>, oldRun: string, run: string)
datatype StartedRow = StartedRow(query: string, provider: string, url: Option<string>, run: string)
datatype Events = Events(seen: set<AnswerKey>, loss: Option<LossRow>, gain: Option<GainRow>,
                         first: Option<StartedRow>, pickup: Option<StartedRow>)

function ObservedLocation(loc: Nullish<string>): Option<string> {
  if loc.Value? then Some(loc.value) else None
}

function EvidenceAt(m: map<AnswerKey, bool>, key: AnswerKey): Option<bool> {
  if key in m then Some(m[key]) else None
}

function PreviousUrl(m: map<AnswerKey, Option<string>>, key: AnswerKey): Option<string> {
  if key in m then m[key] else None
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
  if |xs| == 0 then Baseline(map[], map[], map[]) else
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

ghost function LastCitation(xs: seq<AnswerRow>, r: AnswerRow): Option<string>
  decreases |xs|
{
  if |xs| == 0 then None else
  var row := xs[|xs|-1];
  if row.cited == Some(true) && SameBasket(row, r) && row.provider == r.provider
    then row.citationUrl else LastCitation(xs[..|xs|-1], r)
}

lemma TransitionBaseline(xs: seq<AnswerRow>, r: AnswerRow)
  ensures EvidenceAt(PriorAnswers(xs).queries, queryLocationKey(r)) == ExpectedEvidence(xs, r, false)
  ensures EvidenceAt(PriorAnswers(xs).pairs, snapshotKey(r)) == ExpectedEvidence(xs, r, true)
  ensures PreviousUrl(PriorAnswers(xs).urls, snapshotKey(r)) == LastCitation(xs, r)
  decreases |xs|
{
  if |xs| > 0 {
    var prior := xs[..|xs|-1];
    var last := xs[|xs|-1];
    TransitionBaseline(prior, r);
    AnswerKeys(last, r);
    assert xs == prior + [last];
    forall pair, signal: bool
      ensures Reported(xs, r, pair, signal) == (Reported(prior, r, pair, signal) ||
        (SameBasket(last, r) && (!pair || last.provider == r.provider) && last.cited == Some(signal)))
    {}
  }
}

lemma CitationEvents(xs: seq<AnswerRow>, r: AnswerRow, now: SweepId, earlier: SweepId, seen: set<AnswerKey>)
  ensures var e := Decide(PriorAnswers(xs), now, earlier, seen, r);
    var same := ObservedLocation(now.location) == ObservedLocation(earlier.location);
    var cited := same && r.cited == Some(true);
    var newCitation := cited && snapshotKey(r) !in seen;
    var started := StartedRow(r.query, r.provider, r.citationUrl, now.runId);
    var miss := Reported(xs, r, true, false) && !Reported(xs, r, true, true);
    var sibling := Reported(xs, r, false, true);
    e.gain == (if cited && miss then Some(GainRow(r.query, r.provider, r.citationUrl, r.snippet, now.runId)) else None) &&
    e.loss == (if same && r.cited == Some(false) && Reported(xs, r, true, true)
      then Some(LossRow(r.query, r.provider, LastCitation(xs, r), earlier.runId, now.runId)) else None) &&
    e.first == (if newCitation && Reported(xs, r, false, false) && !sibling then Some(started) else None) &&
    e.pickup == (if newCitation && miss && sibling then Some(started) else None) &&
    e.seen == (if e.first.Some? || e.pickup.Some? then seen + {snapshotKey(r)} else seen)
{
  TransitionBaseline(xs, r);
}
