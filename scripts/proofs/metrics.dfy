
// The independent count starts from each identity in the selected population.
// One provider can supply the citation and a different one the mention.
// A query with no checked answer contributes only to the unmeasured count
// on the citation side.
datatype SignalCounts = SignalCounts(total: int, cited: int, mentioned: int, unmeasured: int)
datatype ClassSummary = ClassSummary(nonBrand: SignalCounts, branded: SignalCounts, unclassified: int)
type MetricClass = s: string | s == "branded" || s == "non-brand" witness "branded"

ghost function MetricIds(rows: set<GaugeRow>): set<string> {
  set row | row in rows :: row.queryId
}

ghost function ExpectedCounts(rows: set<GaugeRow>, keys: set<string>): SignalCounts {
  var cited := set k | k in keys && exists row :: row in rows && row.queryId == k && row.citationState == "cited";
  var mentioned := set k | k in keys && exists row :: row in rows && row.queryId == k && row.answerMentioned == Value(true);
  var unknown := set k | k in keys && forall row :: row in rows && row.queryId == k ==> row.citationState == "not-measured";
  SignalCounts(|keys|, |cited|, |mentioned|, |unknown|)
}

lemma ObservedQueryTotals(rows: set<GaugeRow>, keys: set<string>)
  ensures CountObserved(set row | row in rows && row.queryId in keys) == ExpectedCounts(rows, MetricIds(rows) * keys)
  ensures CountObserved(rows) == ExpectedCounts(rows, MetricIds(rows))
{
  var ids := MetricIds(rows);
  forall scope | scope in {ids, keys}
    ensures CountObserved(set row | row in rows && row.queryId in scope) == ExpectedCounts(rows, ids * scope)
  {
    var selected := set row | row in rows && row.queryId in scope;
    var all := ids * scope;
    assert MetricIds(selected) == all;
    var sources := set row | row in selected && isCitationStateMeasured(row.citationState) :: row.queryId;
    var unknown := set k | k in all && forall row :: row in rows && row.queryId == k ==> row.citationState == "not-measured";
    assert sources !! unknown;
    assert sources + unknown == all;
    assert |sources| + |unknown| == |all|;
    assert (set row | row in selected && row.citationState == "cited" :: row.queryId) ==
      (set k | k in all && exists row :: row in rows && row.queryId == k && row.citationState == "cited");
    assert (set row | row in selected && row.answerMentioned == Value(true) :: row.queryId) ==
      (set k | k in all && exists row :: row in rows && row.queryId == k && row.answerMentioned == Value(true));
  }
  assert (set row | row in rows && row.queryId in ids) == rows;
  assert ids * ids == ids;
}

// A stable classifier is a partial map. A missing key represents no class.
// An empty batch still returns two zero summaries. A nonempty batch with
// no classified ID must withhold the class split altogether.
lemma ObservedClassTotals(rows: set<GaugeRow>, classes: map<string, MetricClass>)
  ensures CountClasses(rows, classes).None? <==> rows != {} && MetricIds(rows) !! classes.Keys
  ensures var counted := CountClasses(rows, classes);
    var branded := set k | k in classes && classes[k] == "branded";
    var category := set k | k in classes && classes[k] == "non-brand";
    counted.Some? ==> counted.value == ClassSummary(ExpectedCounts(rows, MetricIds(rows) * category),
      ExpectedCounts(rows, MetricIds(rows) * branded), |MetricIds(rows) - classes.Keys|)
  ensures var counted := CountClasses(rows, classes);
    counted.Some? ==> counted.value.branded.total + counted.value.nonBrand.total + counted.value.unclassified == CountObserved(rows).total
{
  var ids := MetricIds(rows);
  var unknown := ids - classes.Keys;
  var branded := set k | k in classes && classes[k] == "branded";
  var category := set k | k in classes && classes[k] == "non-brand";
  ObservedQueryTotals(rows, branded);
  ObservedQueryTotals(rows, category);
  assert (set row | row in rows && row.queryId !in classes :: row.queryId) == unknown;
  assert (set row | row in rows && row.queryId in classes && classes[row.queryId] == "branded") ==
    (set row | row in rows && row.queryId in branded);
  assert (set row | row in rows && row.queryId in classes && classes[row.queryId] == "non-brand") ==
    (set row | row in rows && row.queryId in category);
  assert branded !! category && branded + category == classes.Keys;
  var known := ids * classes.Keys;
  assert (ids * branded) !! (ids * category) && (ids * branded) + (ids * category) == known;
  assert |ids * branded| + |ids * category| == |known|;
  assert unknown !! known && unknown + known == ids;
  assert |unknown| + |known| == |ids|;
  if rows != {} {
    var row :| row in rows;
    assert row.queryId in ids;
  }
}

datatype HistorySignals = HistorySignals(cites: map<string, bool>, names: map<string, bool>)
datatype HistoryRun = HistoryRun(id: string, createdAt: string, status: string)
datatype HistoryRate = ZeroPercent | NoPercent | PercentInputs(numerator: int, denominator: int)
datatype HistoryResult = HistoryResult(runId: string, createdAt: string, cited: int, total: int,
  unmeasured: int, citationRate: HistoryRate, mentioned: int, mentionRate: HistoryRate, status: string)

// The binary64 check owns percentOf. Track its operands and the observable
// difference between no answers, no measured answers and zero successes.
ghost function HistoryPercent(part: int, whole: int): HistoryRate {
  if whole <= 0 then NoPercent else PercentInputs(part, whole)
}

ghost function TrueIds(m: map<string, bool>): set<string> {
  set k | k in m && m[k]
}

ghost function MetricRows(xs: seq<GaugeRow>): set<GaugeRow> {
  set row | row in xs
}

lemma HistoryCoverage(xs: seq<GaugeRow>, key: string)
  ensures key in HistoryMaps(xs).names <==> exists row :: row in xs && row.queryId == key
  ensures key in HistoryMaps(xs).cites <==> exists row :: row in xs && row.queryId == key && row.citationState != "not-measured"
  ensures key in TrueIds(HistoryMaps(xs).cites) <==> exists row :: row in xs && row.queryId == key && row.citationState == "cited"
  ensures key in TrueIds(HistoryMaps(xs).names) <==> exists row :: row in xs && row.queryId == key && row.answerMentioned == Value(true)
  decreases |xs|
{
  if |xs| > 0 {
    var before := xs[..|xs|-1];
    var row := xs[|xs|-1];
    HistoryCoverage(before, key);
    assert xs == before + [row];
    if key == row.queryId {
      assert row in xs;
    }
  }
}

lemma HistoryCounts(xs: seq<GaugeRow>)
  ensures var h := HistoryMaps(xs);
    CountObserved(MetricRows(xs)) == SignalCounts(|h.names|, |TrueIds(h.cites)|, |TrueIds(h.names)|, |h.names| - |h.cites|)
  ensures |xs| == 0 <==> |HistoryMaps(xs).names| == 0
{
  var h := HistoryMaps(xs);
  var rows := MetricRows(xs);
  var cited := set row | row in rows && row.citationState == "cited" :: row.queryId;
  var mentioned := set row | row in rows && row.answerMentioned == Value(true) :: row.queryId;
  var checked := set row | row in rows && isCitationStateMeasured(row.citationState) :: row.queryId;
  forall key: string
    ensures key in h.names <==> key in MetricIds(rows)
    ensures key in h.cites <==> key in checked
    ensures key in TrueIds(h.cites) <==> key in cited
    ensures key in TrueIds(h.names) <==> key in mentioned
  {
    HistoryCoverage(xs, key);
  }
  assert h.names.Keys == MetricIds(rows);
  assert h.cites.Keys == checked;
  assert TrueIds(h.cites) == cited && TrueIds(h.names) == mentioned;
  assert |h.cites| == |h.cites.Keys| && |h.names| == |h.names.Keys|;
  if |xs| > 0 {
    assert xs[0] in rows;
    assert xs[0].queryId in h.names;
  } else {
    assert rows == {};
  }
}

lemma HistoryRates(run: HistoryRun, xs: seq<GaugeRow>, citesOrder: seq<string>, namesOrder: seq<string>)
  ensures NoRepeats(citesOrder) && Visited(citesOrder) == HistoryMaps(xs).cites.Keys &&
          NoRepeats(namesOrder) && Visited(namesOrder) == HistoryMaps(xs).names.Keys ==>
    (var totals := CountObserved(MetricRows(xs));
     var checked := totals.total - totals.unmeasured;
     HistoryEntry(run, xs, citesOrder, namesOrder) == HistoryResult(run.id, run.createdAt,
       totals.cited, totals.total, totals.unmeasured, if |xs| == 0 then ZeroPercent
         else if checked == 0 then NoPercent else PercentInputs(totals.cited, checked),
       totals.mentioned, if |xs| == 0 then ZeroPercent else PercentInputs(totals.mentioned, totals.total), run.status))
{
  var h := HistoryMaps(xs);
  HistoryCounts(xs);
  MapReduction(citesOrder, TrueIds(h.cites));
  MapReduction(namesOrder, TrueIds(h.names));
  assert TrueIds(h.cites) <= h.cites.Keys && TrueIds(h.names) <= h.names.Keys;
  if NoRepeats(citesOrder) && Visited(citesOrder) == h.cites.Keys &&
      NoRepeats(namesOrder) && Visited(namesOrder) == h.names.Keys {
    assert TrueIds(h.cites) * Visited(citesOrder) == TrueIds(h.cites);
    assert TrueIds(h.names) * Visited(namesOrder) == TrueIds(h.names);
    assert CountKeys(citesOrder, TrueIds(h.cites)) == |TrueIds(h.cites)|;
    assert CountKeys(namesOrder, TrueIds(h.names)) == |TrueIds(h.names)|;
  }
}
