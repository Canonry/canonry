
// A citation rollup depends only on which observations occur. No answers
// and answers with no source measurement give different results.
datatype CitationObservation = SourceHit | SourceMiss | NoSource
datatype CitationProgress = CitationProgress(done: bool, combined: Option<CitationObservation>)

lemma CitationHistories(xs: seq<CitationObservation>)
  ensures CombineCitationStates(xs).done <==> SourceHit in xs
  ensures CombineCitationStates(xs).combined == None <==> |xs| == 0
  ensures CombineCitationStates(xs).combined == Some(SourceHit) <==> SourceHit in xs
  ensures CombineCitationStates(xs).combined == Some(SourceMiss) <==> SourceMiss in xs && SourceHit !in xs
  ensures CombineCitationStates(xs).combined == Some(NoSource) <==> |xs| > 0 && SourceHit !in xs && SourceMiss !in xs
  decreases |xs|
{
  if |xs| != 0 {
    var prior := xs[..|xs|-1];
    CitationHistories(prior);
    var last := xs[|xs|-1];
    assert last == SourceHit || last == SourceMiss || last == NoSource;
    assert xs == prior + [last];
  }
}

// For either signal independently, project is None outside its denominator.
// The same query may reappear under any number of providers in any order.
// A missing map key is distinct from a measured false answer.
datatype QueryEvidence = QueryEvidence(key: string, project: Option<bool>, rivals: nat)

// The two input projections used by the independent specification. A row
// without sources is still an answer in the mention denominator.
datatype GaugeRow = GaugeRow(queryId: string, citationState: string,
  answerMentioned: Nullish<bool>, citedCompetitorDomains: nat, mentionedCompetitorDomains: nat)

function CitationEvidence(row: GaugeRow): QueryEvidence {
  QueryEvidence(row.queryId, if row.citationState == "not-measured" then None
    else Some(row.citationState == "cited"), row.citedCompetitorDomains)
}

function MentionEvidence(row: GaugeRow): QueryEvidence {
  QueryEvidence(row.queryId, Some(row.answerMentioned == Value(true)), row.mentionedCompetitorDomains)
}

function QueryCoverage(xs: seq<QueryEvidence>): map<string, bool>
  decreases |xs|
{
  if |xs| == 0 then map[] else
  var row := xs[|xs|-1];
  RecordCoverage(QueryCoverage(xs[..|xs|-1]), row.key, row.project)
}

function RecordGap(m: map<string, string>, row: QueryEvidence): map<string, string> {
  var oldValue := if row.key in m then Some(m[row.key]) else None;
  if row.project.None? then m else
  m[row.key := addGapEvidence(oldValue, row.project.value, row.rivals)]
}

function QueryGaps(xs: seq<QueryEvidence>): map<string, string>
  decreases |xs|
{
  if |xs| == 0 then map[] else
  RecordGap(QueryGaps(xs[..|xs|-1]), xs[|xs|-1])
}

ghost predicate Measured(xs: seq<QueryEvidence>, key: string) {
  exists row :: row in xs && row.key == key && row.project.Some?
}
ghost predicate Hit(xs: seq<QueryEvidence>, key: string) {
  exists row :: row in xs && row.key == key && row.project == Some(true)
}
ghost predicate Rival(xs: seq<QueryEvidence>, key: string) {
  exists row :: row in xs && row.key == key && row.project.Some? && row.rivals > 0
}

// Both gauges must have exactly the same denominator. Their numerators are
// disjoint even when one provider found only rivals and another found us.
lemma QueryHistories(xs: seq<QueryEvidence>, key: string)
  ensures key in QueryCoverage(xs) <==> Measured(xs, key)
  ensures key in QueryGaps(xs) <==> Measured(xs, key)
  ensures key in QueryCoverage(xs) ==> (QueryCoverage(xs)[key] <==> Hit(xs, key))
  ensures key in QueryGaps(xs) ==> (QueryGaps(xs)[key] == "project" <==> Hit(xs, key))
  ensures key in QueryGaps(xs) ==> (QueryGaps(xs)[key] == "competitor-only" <==> Rival(xs, key) && !Hit(xs, key))
  decreases |xs|
{
  if |xs| != 0 {
    var tail := xs[|xs|-1];
    var prior := xs[..|xs|-1];
    QueryHistories(prior, key);
    assert xs == prior + [tail];
    assert Measured(xs, key) <==> Measured(prior, key) || (tail.key == key && tail.project.Some?);
    assert Hit(xs, key) <==> Hit(prior, key) || (tail.key == key && tail.project == Some(true));
    assert Rival(xs, key) <==> Rival(prior, key) || (tail.key == key && tail.project.Some? && tail.rivals > 0);
  }
}

// Per key, reduce each run's observations in input order. An absent query is
// an empty run, a sourceless response is None. Neither can extend a miss.
datatype GapHistory = GapHistory(lastMeasured: int, streak: int)

function AddRun(state: GapHistory, index: nat, answers: seq<Option<bool>>): GapHistory
  decreases |answers|
{
  if |answers| == 0 then state else
  var prior := AddRun(state, index, answers[..|answers|-1]);
  var answer := answers[|answers|-1];
  RecordRun(prior, index, answer)
}

function RunHistory(runs: seq<seq<Option<bool>>>): GapHistory
  decreases |runs|
{
  if |runs| == 0 then InitialGap() else
  AddRun(RunHistory(runs[..|runs|-1]), |runs|-1, runs[|runs|-1])
}

ghost predicate OnlyMisses(answers: seq<Option<bool>>) {
  Some(false) in answers && Some(true) !in answers
}

// The independent specification counts the maximal suffix of measured
// runs where no provider cited the project. It never counts providers.
ghost function MissSuffix(runs: seq<seq<Option<bool>>>): nat
  decreases |runs|
{
  if |runs| == 0 || !OnlyMisses(runs[|runs|-1]) then 0
  else 1 + MissSuffix(runs[..|runs|-1])
}

lemma RunReduction(state: GapHistory, index: nat, answers: seq<Option<bool>>)
  ensures state.lastMeasured < index ==>
    (if Some(true) in answers then AddRun(state, index, answers) == GapHistory(index, 0)
     else if Some(false) in answers then AddRun(state, index, answers) ==
        GapHistory(index, 1 + (if state.lastMeasured + 1 == index then state.streak else 0))
     else AddRun(state, index, answers) == state)
  decreases |answers|
{
  if |answers| != 0 {
    var prior := answers[..|answers|-1];
    RunReduction(state, index, prior);
    assert answers == prior + [answers[|answers|-1]];
  }
}

lemma ConsecutiveRuns(runs: seq<seq<Option<bool>>>, threshold: int)
  ensures RunHistory(runs).lastMeasured < |runs|
  ensures MissSuffix(runs) <= |runs|
  ensures MissSuffix(runs) ==
    (if RunHistory(runs).lastMeasured + 1 == |runs| then RunHistory(runs).streak else 0)
  ensures threshold > 0 ==>
    terminalGap(RunHistory(runs).lastMeasured, RunHistory(runs).streak, |runs|, threshold) ==
      (if MissSuffix(runs) >= threshold then Some(MissSuffix(runs)) else None)
  decreases |runs|
{
  if |runs| != 0 {
    var prior := runs[..|runs|-1];
    ConsecutiveRuns(prior, threshold);
    RunReduction(RunHistory(prior), |prior|, runs[|runs|-1]);
  }
}

// Relate independent per-query histories to the shared map in the outer
// traversal. Every run occupies a slot even when a query has no answers.
datatype GapRow = GapRow(query: string, cited: Option<bool>)

function FoldGapRows(states: map<string, GapHistory>, index: nat, rows: seq<GapRow>): map<string, GapHistory>
  decreases |rows|
{
  if |rows| == 0 then states else
  var prior := FoldGapRows(states, index, rows[..|rows|-1]);
  var row := rows[|rows|-1];
  var state := if row.query in prior then prior[row.query] else InitialGap();
  if row.query == "" then prior else prior[row.query := RecordRun(state, index, row.cited)]
}

function GapMap(runs: seq<seq<GapRow>>): map<string, GapHistory>
  decreases |runs|
{
  if |runs| == 0 then map[] else FoldGapRows(GapMap(runs[..|runs|-1]), |runs|-1, runs[|runs|-1])
}

function AnswersOf(rows: seq<GapRow>, q: string): seq<Option<bool>>
  decreases |rows|
{
  if |rows| == 0 then [] else
  var row := rows[|rows|-1];
  AnswersOf(rows[..|rows|-1], q) + (if row.query == q then [row.cited] else [])
}

function ProjectGaps(runs: seq<seq<GapRow>>, q: string): seq<seq<Option<bool>>>
  decreases |runs|
{
  if |runs| == 0 then [] else
  ProjectGaps(runs[..|runs|-1], q) + [AnswersOf(runs[|runs|-1], q)]
}

function GapAt(m: map<string, GapHistory>, q: string): GapHistory {
  if q in m then m[q] else InitialGap()
}

lemma AppendGapRow(state: GapHistory, index: nat, answers: seq<Option<bool>>, answer: Option<bool>)
  ensures AddRun(state, index, answers + [answer]) == RecordRun(AddRun(state, index, answers), index, answer)
{
  assert (answers + [answer])[..|answers|] == answers;
}

lemma GapRows(states: map<string, GapHistory>, index: nat, rows: seq<GapRow>, q: string)
  ensures q != "" ==>
    GapAt(FoldGapRows(states, index, rows), q) == AddRun(GapAt(states, q), index, AnswersOf(rows, q))
  ensures q == "" && q !in states ==> q !in FoldGapRows(states, index, rows)
  decreases |rows|
{
  if |rows| > 0 {
    var prefix := rows[..|rows|-1];
    GapRows(states, index, prefix, q);
    var row := rows[|rows|-1];
    var prior := FoldGapRows(states, index, prefix);
    var after := FoldGapRows(states, index, rows);
    if row.query == q && q != "" {
      assert GapAt(after, q) == RecordRun(GapAt(prior, q), index, row.cited);
      assert AnswersOf(rows, q) == AnswersOf(prefix, q) + [row.cited];
      AppendGapRow(GapAt(states, q), index, AnswersOf(prefix, q), row.cited);
    } else if q != "" {
      assert GapAt(after, q) == GapAt(prior, q);
      assert AnswersOf(rows, q) == AnswersOf(prefix, q);
    }
  }
}

lemma GapPublication(runs: seq<seq<GapRow>>, q: string, threshold: int)
  ensures |ProjectGaps(runs, q)| == |runs|
  ensures q == "" ==> q !in GapMap(runs)
  ensures q != "" ==> GapAt(GapMap(runs), q) == RunHistory(ProjectGaps(runs, q))
  ensures threshold > 0 ==>
    (if q in GapMap(runs) then PublishGap(GapMap(runs)[q], |runs|, threshold) else None) ==
    (var n := MissSuffix(ProjectGaps(runs, q)); if q != "" && n >= threshold then Some(n) else None)
  decreases |runs|
{
  var history := ProjectGaps(runs, q);
  if |runs| > 0 {
    var prior := runs[..|runs|-1];
    GapPublication(prior, q, threshold);
    GapRows(GapMap(prior), |prior|, runs[|runs|-1], q);
    assert history[..|history|-1] == ProjectGaps(prior, q);
  }
  ConsecutiveRuns(history, threshold);
}

// For a fixed query/provider/location key, merge either signal independently.
// The first row is stored verbatim. A later unmeasured answer cannot erase
// evidence, and two spellings of the same query cannot double its vote.
function MergedAnswers(xs: seq<Nullish<bool>>): Nullish<bool>
  decreases |xs|
{
  if |xs| == 0 then Undefined
  else if |xs| == 1 then xs[0]
  else either(MergedAnswers(xs[..|xs|-1]), xs[|xs|-1])
}

lemma DuplicateAnswers(xs: seq<Nullish<bool>>)
  ensures MergedAnswers(xs) == Value(true) <==> Value(true) in xs
  ensures MergedAnswers(xs) == Value(false) <==> Value(false) in xs && Value(true) !in xs
  ensures MergedAnswers(xs).Value? <==> Value(false) in xs || Value(true) in xs
  decreases |xs|
{
  if |xs| != 0 {
    var prior := xs[..|xs|-1];
    DuplicateAnswers(prior);
    var result := MergedAnswers(xs);
    if result.Value? {
      if result.value { assert result == Value(true); }
      else { assert result == Value(false); }
    }
    assert xs == prior + [xs[|xs|-1]];
  }
}

ghost function CoveredKeys(xs: seq<QueryEvidence>): set<string> {
  set k | k in QueryCoverage(xs) && QueryCoverage(xs)[k]
}
ghost function GapKeys(xs: seq<QueryEvidence>): set<string> {
  set k | k in QueryGaps(xs) && QueryGaps(xs)[k] == "competitor-only"
}

lemma QueryTotals(xs: seq<QueryEvidence>)
  ensures QueryCoverage(xs).Keys == QueryGaps(xs).Keys
  ensures CoveredKeys(xs) !! GapKeys(xs)
  ensures |CoveredKeys(xs)| + |GapKeys(xs)| <= |QueryCoverage(xs)|
{
  forall k: string
    ensures k in QueryCoverage(xs) <==> k in QueryGaps(xs)
    ensures k in CoveredKeys(xs) ==> k !in GapKeys(xs)
  {
    QueryHistories(xs, k);
  }
  assert CoveredKeys(xs) !! GapKeys(xs);
  var selected := CoveredKeys(xs) + GapKeys(xs);
  assert |selected| == |CoveredKeys(xs)| + |GapKeys(xs)|;
  assert selected <= QueryCoverage(xs).Keys;
  var remainder := QueryCoverage(xs).Keys - selected;
  assert selected !! remainder;
  assert selected + remainder == QueryCoverage(xs).Keys;
  assert |selected| + |remainder| == |QueryCoverage(xs).Keys|;
  assert |QueryCoverage(xs).Keys| == |QueryCoverage(xs)|;
}

// Both countGaps and filtering a boolean map count one per matching value,
// including equal values under different query IDs. Quantify over every
// traversal of the keys. The ordering of the two maps need not agree.
ghost function Visited(order: seq<string>): set<string> {
  set k | k in order
}

ghost predicate NoRepeats(order: seq<string>)
  decreases |order|
{
  |order| == 0 || (order[|order|-1] !in order[..|order|-1] && NoRepeats(order[..|order|-1]))
}

ghost function CountKeys(order: seq<string>, accepted: set<string>): nat
  decreases |order|
{
  if |order| == 0 then 0 else
  CountKeys(order[..|order|-1], accepted) + (if order[|order|-1] in accepted then 1 else 0)
}

lemma MapReduction(order: seq<string>, accepted: set<string>)
  ensures NoRepeats(order) ==> CountKeys(order, accepted) == |accepted * Visited(order)|
  decreases |order|
{
  if |order| != 0 && NoRepeats(order) {
    var prior := order[..|order|-1];
    var k := order[|order|-1];
    MapReduction(prior, accepted);
    assert order == prior + [k];
    assert Visited(order) == Visited(prior) + {k};
    var before := accepted * Visited(prior);
    if k in accepted {
      assert k !in before;
      assert accepted * Visited(order) == before + {k};
    } else {
      assert accepted * Visited(order) == before;
    }
  }
}

ghost function Answered(xs: seq<QueryEvidence>): set<string> {
  set row | row in xs :: row.key
}

ghost function Eligible(xs: seq<QueryEvidence>): set<string> {
  set row | row in xs && row.project.Some? :: row.key
}

datatype GaugeMode = NoData | Unmeasured | Scored
datatype GaugeOperands = GaugeOperands(numerator: nat, denominator: nat, displayedCount: nat, delta: (nat, nat),
  notMeasured: int, mode: GaugeMode)

// Standard filter visits every configured slot, including repeats. A
// provider answering many queries still contributes only once per slot.
datatype CoverageNotice = CoverageNotice(tone: string, warning: Option<(nat, nat)>)

lemma ConfiguredProviderCount(configured: seq<string>, observed: set<string>)
  ensures CountKeys(configured, observed) <= |configured|
  ensures CountKeys(configured, observed) == |configured| <==> Visited(configured) <= observed
  ensures NoRepeats(configured) ==> CountKeys(configured, observed) == |observed * Visited(configured)|
  decreases |configured|
{
  if |configured| != 0 {
    var before := configured[..|configured|-1];
    var provider := configured[|configured|-1];
    ConfiguredProviderCount(before, observed);
    assert configured == before + [provider];
    assert Visited(configured) == Visited(before) + {provider};
  }
  MapReduction(configured, observed);
}

// Missing an engine overrides even a perfect score. Extra engines can
// never fill a missing slot. A single configured engine has no warning.
lemma CoverageWarnings(configured: seq<string>, observed: set<string>, calculated: string)
  ensures CitationScoreInputsNotice(configured, observed, calculated) == MentionScoreInputsNotice(configured, observed, calculated)
  ensures CitationScoreInputsNotice(configured, observed, calculated) ==
    (if |configured| >= 2 && !(Visited(configured) <= observed)
     then CoverageNotice("caution", Some((CountKeys(configured, observed), |configured|)))
     else CoverageNotice(calculated, None))
{
  ConfiguredProviderCount(configured, observed);
}

ghost function ExpectedGauge(selected: set<string>, eligible: set<string>, missing: nat, mode: GaugeMode): GaugeOperands {
  GaugeOperands(|selected|, |eligible|, |selected|, (|selected|, |eligible|), missing, mode)
}

ghost function CitationMode(xs: seq<QueryEvidence>): GaugeMode {
  if |xs| == 0 then NoData else if |Eligible(xs)| == 0 then Unmeasured else Scored
}

ghost function MentionMode(xs: seq<QueryEvidence>): GaugeMode {
  if |xs| == 0 then NoData else Scored
}

// For the appropriate projection of every input, prove the two numerators,
// denominator and residual over distinct keys. No precondition on provider
// order or number of repeats. Only Map.values() must visit each key once.
lemma GaugeInputs(xs: seq<QueryEvidence>, order: seq<string>)
  ensures QueryCoverage(xs).Keys == Eligible(xs) == QueryGaps(xs).Keys
  ensures CitationMode(xs) == Scored <==> |Eligible(xs)| > 0
  ensures (forall row :: row in xs ==> row.project.Some?) ==>
    Answered(xs) == Eligible(xs) && (MentionMode(xs) == Scored <==> |Eligible(xs)| > 0)
  ensures NoRepeats(order) && Visited(order) == Eligible(xs) ==>
    CitationScoreInputs(xs, order) ==
      ExpectedGauge(CoveredKeys(xs), Eligible(xs), |Answered(xs) - Eligible(xs)|, CitationMode(xs))
  ensures NoRepeats(order) && Visited(order) == Eligible(xs) ==>
    MentionScoreInputs(xs, order) == ExpectedGauge(CoveredKeys(xs), Eligible(xs), 0, MentionMode(xs))
  ensures NoRepeats(order) && Visited(order) == Eligible(xs) ==>
    CitationGapInputs(xs, order) == ExpectedGauge(GapKeys(xs), Eligible(xs), 0, CitationMode(xs))
  ensures NoRepeats(order) && Visited(order) == Eligible(xs) ==>
    MentionGapInputs(xs, order) == ExpectedGauge(GapKeys(xs), Eligible(xs), 0, MentionMode(xs))
{
  QueryTotals(xs);
  forall k: string
    ensures k in QueryCoverage(xs) <==> k in Eligible(xs)
  {
    QueryHistories(xs, k);
    assert k in Eligible(xs) <==> Measured(xs, k);
  }
  assert QueryCoverage(xs).Keys == Eligible(xs);
  assert |QueryCoverage(xs)| == |Eligible(xs)| == |QueryGaps(xs)|;
  assert Eligible(xs) <= Answered(xs);
  if |xs| == 0 {
    assert Eligible(xs) == {};
  } else if (forall row :: row in xs ==> row.project.Some?) {
    assert xs[0] in xs;
    assert xs[0].key in Eligible(xs);
    assert Answered(xs) == Eligible(xs);
  }
  var remaining := Answered(xs) - Eligible(xs);
  assert remaining !! Eligible(xs);
  assert remaining + Eligible(xs) == Answered(xs);
  assert |remaining| + |Eligible(xs)| == |Answered(xs)|;
  if NoRepeats(order) && Visited(order) == Eligible(xs) {
    MapReduction(order, CoveredKeys(xs));
    MapReduction(order, GapKeys(xs));
    assert CoveredKeys(xs) * Visited(order) == CoveredKeys(xs);
    assert GapKeys(xs) * Visited(order) == GapKeys(xs);
  }
}
