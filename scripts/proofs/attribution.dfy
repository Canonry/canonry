
// Start after logicalSweeps. Each provider's classified state is an opaque
// identity, including unknown and mixed states. An absent key is no state.
// Bucket assignment and evidence equality are arbitrary input functions.
datatype AttributionSweep = AttributionSweep(at: string, bucket: string, states: map<string, int>)
datatype AttributionInput = AttributionInput(anchor: Option<int>, stamp: Option<string>, unavailable: bool,
                                             same: (int, int) -> bool)
datatype AttributionPoint = AttributionPoint(at: string, state: int)
datatype AttributionEvent = AttributionEvent(at: string, bucket: string, origin: int, target: int,
                                             anchored: Option<bool>, stamp: Option<string>)
datatype AttributionScan = AttributionScan(previous: Option<int>, anchored: bool, stamp: Option<string>,
                                           latest: Option<AttributionPoint>, events: seq<AttributionEvent>)
datatype AttributionEntry = AttributionEntry(latest: AttributionPoint, events: seq<AttributionEvent>,
                                             total: nat, unavailable: Option<bool>)

// Independently search backward from each observation, skipping all sweeps
// for other providers. An anchor is never a candidate for latest observation.
ghost function LastAttribution(xs: seq<AttributionSweep>, p: string): Option<AttributionPoint>
  decreases |xs|
{
  if |xs| == 0 then None else
  var x := xs[|xs|-1];
  if p in x.states then Some(AttributionPoint(x.at, x.states[p]))
  else LastAttribution(xs[..|xs|-1], p)
}

ghost function AdjacentChanges(xs: seq<AttributionSweep>, p: string, w: AttributionInput): seq<AttributionEvent>
  decreases |xs|
{
  if |xs| == 0 then [] else
  var prefix := xs[..|xs|-1];
  var x := xs[|prefix|];
  var prior := LastAttribution(prefix, p);
  var changes := AdjacentChanges(prefix, p, w);
  if p !in x.states then changes else
  var state := x.states[p];
  if prior.Some? then
    if w.same(prior.value.state, state) then changes else
    changes + [AttributionEvent(x.at, x.bucket, prior.value.state, state, None, None)]
  else if w.anchor.None? || w.same(w.anchor.value, state) then changes else
    changes + [AttributionEvent(x.at, x.bucket, w.anchor.value, state, Some(true),
      if w.stamp == Some("") then None else w.stamp)]
}

lemma AttributionHistory(xs: seq<AttributionSweep>, p: string, w: AttributionInput)
  ensures var last := LastAttribution(xs, p);
    var scan := AttributionFold(xs, p, w);
    (p in AttributionProviders(xs)) == last.Some? &&
    scan.latest == last &&
    scan.previous == (if last.Some? then Some(last.value.state) else w.anchor) &&
    scan.anchored == (last.None? && w.anchor.Some?) &&
    (scan.anchored ==> scan.stamp == w.stamp) &&
    scan.events == AdjacentChanges(xs, p, w)
  decreases |xs|
{
  if |xs| > 0 {
    AttributionHistory(xs[..|xs|-1], p, w);
  }
}

// The list is the exact suffix of the full history. Its first origin is
// the actual predecessor, even if that predecessor predates the retained list.
lemma AttributionRetention(xs: seq<AttributionSweep>, p: string, w: AttributionInput)
  ensures var last := LastAttribution(xs, p);
    var result := PublishedAttribution(xs, p, w);
    var changes := AdjacentChanges(xs, p, w);
    var kept := if |changes| < AttributionLimit() then |changes| else AttributionLimit();
    result.Some? == last.Some? &&
    (last.Some? ==>
      result.value.latest == last.value &&
      result.value.unavailable == (if w.unavailable then Some(true) else None) &&
      result.value.total == |changes| &&
      |result.value.events| == kept &&
      result.value.events == changes[|changes|-kept..])
{
  AttributionHistory(xs, p, w);
}
