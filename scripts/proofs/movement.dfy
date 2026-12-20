
type MovementLookup = Option<map<string, string>>
datatype MovementOptions = MovementOptions(queryLookup: MovementLookup, previousRunAt: Option<string>)
datatype MovementStats = MovementStats(gained: int, lost: int, tone: string, hasPreviousRun: bool)
// Keep each input ID beside its emitted text before sorting. Distinct IDs may
// have the same text and a missing label must never reduce a movement count.
datatype MovementLabels = MovementLabels(requested: set<string>, emitted: map<string, string>)
datatype Movement = Movement(stats: MovementStats, gainedQueries: Option<MovementLabels>, lostQueries: Option<MovementLabels>)
datatype SweepComparison = SweepComparison(hasPreviousRun: bool, flags: BasketComparison, previousRunAt: Option<string>,
  current: int, previous: int, shared: int, added: int, removed: int, addedQueries: MovementLabels, removedQueries: MovementLabels)

lemma MovementSets(a: set<string>, b: set<string>)
  ensures intersection(a, b) == a * b && difference(a, b) == a - b
  ensures |a| == |intersection(a, b)| + |difference(a, b)|
{
  assert a * b !! a - b && a * b + (a - b) == a;
}

lemma MovementLabelsResolved(keys: set<string>, lookup: MovementLookup)
  ensures resolveQueryTexts(keys, lookup).requested == keys
  ensures var out := resolveQueryTexts(keys, lookup).emitted;
    out.Keys <= keys && |out| <= |keys| && (lookup.None? ==> out == map[])
  ensures var out := resolveQueryTexts(keys, lookup).emitted;
    lookup.Some? ==> forall key :: key in out <==>
      key in keys && key in lookup.value && lookup.value[key] != ""
  ensures var out := resolveQueryTexts(keys, lookup).emitted;
    forall key :: key in out ==> lookup.Some? && key in lookup.value && out[key] == lookup.value[key]
{
  var out := resolveQueryTexts(keys, lookup).emitted;
  assert out.Keys <= keys;
  assert |out| == |out.Keys|;
  MovementSets(keys, out.Keys);
  assert intersection(keys, out.Keys) == out.Keys;
}

// A query is observed for mentions whenever an answer exists. Citation needs
// a source check, which can come from any one of the providers in the sweep.
ghost function MovementObserved(rows: set<GaugeRow>, mentions: bool): set<string> {
  (set r | r in rows && (mentions || r.citationState != "not-measured") :: r.queryId) - {""}
}

ghost function MovementActive(rows: set<GaugeRow>, mentions: bool): set<string> {
  (set r | r in rows && (if mentions then r.answerMentioned == Value(true) else r.citationState == "cited") :: r.queryId) - {""}
}

// The comparison DTO reports basket drift across all answers, even when
// source coverage is partial. Only a previous sweep can establish churn.
lemma MovementBaskets(now: set<GaugeRow>, prior: set<GaugeRow>, opts: MovementOptions)
  ensures var a := MovementObserved(now, true); var b := MovementObserved(prior, true);
    var added := if prior == {} then {} else a - b; var removed := b - a;
    buildMovementComparison(now, prior, opts) ==
      SweepComparison(prior != {}, BasketComparison(a == b && a != {}, prior != {} && a != b),
        if prior == {} then None else opts.previousRunAt, |a|, |b|, |a * b|, |added|, |removed|,
        resolveQueryTexts(added, opts.queryLookup), resolveQueryTexts(removed, opts.queryLookup))
  ensures var m := buildMovementComparison(now, prior, opts);
    m.previous == m.shared + m.removed && (m.hasPreviousRun ==> m.current == m.shared + m.added)
{
  var a := MovementObserved(now, true);
  var b := MovementObserved(prior, true);
  assert collectQueryIds(now) == a && collectQueryIds(prior) == b;
  MovementSets(a, b);
  MovementSets(b, a);
  assert a * b == b * a;
  if prior == {} {
    assert b == {};
    assert resolveQueryTexts({}, opts.queryLookup) == MovementLabels({}, map[]);
  } else {
    assert (a == b) == (a - b == {} && b - a == {});
  }
}

ghost function MovementResult(now: set<GaugeRow>, prior: set<GaugeRow>, opts: MovementOptions, mentions: bool): Movement {
  if mentions then buildMentionMovementSummary(now, prior, opts) else buildCitationMovementSummary(now, prior, opts)
}

ghost function MovementList(keys: set<string>, lookup: MovementLookup): Option<MovementLabels> {
  if lookup.None? then None else Some(resolveQueryTexts(keys, lookup))
}

ghost function ExpectedMovement(gains: set<string>, losses: set<string>, hasPrior: bool, lookup: MovementLookup): Movement {
  var tone := if |gains| == |losses| then "neutral" else if |losses| < |gains| then "positive" else "negative";
  Movement(MovementStats(|gains|, |losses|, tone, hasPrior), MovementList(gains, lookup), MovementList(losses, lookup))
}

ghost function MovementEligible(rows: set<GaugeRow>, observed: GaugeRow -> bool): set<string> {
  collectQueryIds(set r | r in rows && observed(r))
}

// Work out the ID algebra once for any pair of predicates. A positive
// observation must also be a measurement of that signal.
lemma MovementChanges(now: set<GaugeRow>, prior: set<GaugeRow>, opts: MovementOptions,
                      active: GaugeRow -> bool, observed: GaugeRow -> bool)
  ensures var a := collectActiveQueryIds(now, active); var b := collectActiveQueryIds(prior, active);
    var current := MovementEligible(now, observed);
    var previous := MovementEligible(prior, observed);
    var gained := if prior == {} then a else a * (previous - b);
    var lost := b * (current - a);
    a <= current && b <= previous ==>
      gained !! lost && buildSignalMovementSummary(now, prior, active, opts, observed) ==
        ExpectedMovement(gained, lost, prior != {}, opts.queryLookup)
{
  var a := collectActiveQueryIds(now, active);
  var b := collectActiveQueryIds(prior, active);
  var current := MovementEligible(now, observed);
  var previous := MovementEligible(prior, observed);
  var shared := current * previous;
  if prior == {} {
    assert b == {};
  } else if a <= current && b <= previous {
    MovementSets(current, previous);
    MovementSets(a, shared);
    MovementSets(b, shared);
    MovementSets(a * shared, b * shared);
    MovementSets(b * shared, a * shared);
    assert a * shared - b * shared == a * (previous - b);
    assert b * shared - a * shared == b * (current - a);
  }
}

lemma MovementSelection(rows: set<GaugeRow>, mentions: bool)
  ensures MovementActive(rows, mentions) <= MovementObserved(rows, mentions)
  ensures mentions ==>
    MovementEligible(rows, MovementDefault) == MovementObserved(rows, true)
    && collectActiveQueryIds(rows, buildMentionMovementSummaryActive) == MovementActive(rows, true)
  ensures !mentions ==>
    MovementEligible(rows, buildMovementSummaryObserved) == MovementObserved(rows, false)
    && collectActiveQueryIds(rows, buildMovementSummaryActive) == MovementActive(rows, false)
{
  if mentions {
    assert (set r | r in rows && MovementDefault(r)) == rows;
  } else {
    assert (set r | r in rows && buildMovementSummaryObserved(r)) == (set r | r in rows && r.citationState != "not-measured");
  }
}

// A transition needs positive evidence on one side and a measured miss on
// the other. The first sweep instead reports its entire positive coverage.
lemma MovementSignals(now: set<GaugeRow>, prior: set<GaugeRow>, opts: MovementOptions, mentions: bool)
  ensures buildMovementSummary(now, prior, opts) == buildCitationMovementSummary(now, prior, opts)
  ensures var a := MovementActive(now, mentions); var b := MovementActive(prior, mentions);
    var gained := if prior == {} then a else a * (MovementObserved(prior, mentions) - b);
    var lost := b * (MovementObserved(now, mentions) - a);
    gained !! lost && MovementResult(now, prior, opts, mentions) ==
      ExpectedMovement(gained, lost, prior != {}, opts.queryLookup)
{
  MovementSelection(now, mentions);
  MovementSelection(prior, mentions);
  if mentions {
    MovementChanges(now, prior, opts, buildMentionMovementSummaryActive, MovementDefault);
  } else {
    MovementChanges(now, prior, opts, buildMovementSummaryActive, buildMovementSummaryObserved);
  }
}

lemma MovementReversal(now: set<GaugeRow>, prior: set<GaugeRow>, opts: MovementOptions, mentions: bool)
  ensures var m := MovementResult(now, prior, opts, mentions);
    var rev := MovementResult(prior, now, opts, mentions);
    now != {} && prior != {} ==>
      m.stats.gained == rev.stats.lost && m.stats.lost == rev.stats.gained &&
      m.gainedQueries == rev.lostQueries && m.lostQueries == rev.gainedQueries &&
      (m.stats.tone == "positive" <==> rev.stats.tone == "negative") &&
      (m.stats.tone == "neutral" <==> rev.stats.tone == "neutral")
{
  MovementSignals(now, prior, opts, mentions);
  MovementSignals(prior, now, opts, mentions);
}

// Holding just one signal's two projections fixed allows arbitrary changes
// to the other signal, repeated answers, provider overlap and ordering.
lemma MovementIndependence(now: set<GaugeRow>, prior: set<GaugeRow>, otherNow: set<GaugeRow>,
                           otherPrior: set<GaugeRow>, opts: MovementOptions, mentions: bool)
  ensures
    (prior == {} <==> otherPrior == {}) &&
    MovementActive(now, mentions) == MovementActive(otherNow, mentions) &&
    MovementActive(prior, mentions) == MovementActive(otherPrior, mentions) &&
    MovementObserved(now, mentions) == MovementObserved(otherNow, mentions) &&
    MovementObserved(prior, mentions) == MovementObserved(otherPrior, mentions) ==>
      MovementResult(now, prior, opts, mentions) == MovementResult(otherNow, otherPrior, opts, mentions)
{
  MovementSignals(now, prior, opts, mentions);
  MovementSignals(otherNow, otherPrior, opts, mentions);
}

// The net change is the change in active coverage over the shared cohort.
// A changing basket cannot alter the sign through added or removed queries.
lemma MovementBalance(now: set<GaugeRow>, prior: set<GaugeRow>, opts: MovementOptions, mentions: bool)
  ensures var m := MovementResult(now, prior, opts, mentions).stats;
    var shared := MovementObserved(now, mentions) * MovementObserved(prior, mentions);
    prior != {} ==>
      m.gained + m.lost <= |shared| &&
      m.gained - m.lost == |MovementActive(now, mentions) * shared| - |MovementActive(prior, mentions) * shared|
{
  MovementSignals(now, prior, opts, mentions);
  MovementSelection(now, mentions);
  MovementSelection(prior, mentions);
  var shared := MovementObserved(now, mentions) * MovementObserved(prior, mentions);
  var a := MovementActive(now, mentions) * shared;
  var b := MovementActive(prior, mentions) * shared;
  assert a - b == MovementActive(now, mentions) * (MovementObserved(prior, mentions) - MovementActive(prior, mentions));
  assert b - a == MovementActive(prior, mentions) * (MovementObserved(now, mentions) - MovementActive(now, mentions));
  MovementSets(a, b);
  MovementSets(b, a);
  assert a * b == b * a;
  var moved := (a - b) + (b - a);
  assert (a - b) !! (b - a);
  assert |moved| == |a - b| + |b - a|;
  MovementSets(shared, moved);
  assert shared * moved == moved;
}
