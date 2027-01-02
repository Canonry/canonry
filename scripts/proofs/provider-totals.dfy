
// The score and the query map are independent reductions over the same key.
// An empty query map still records that this engine answered at least once.
datatype ProviderPair = ProviderPair(provider: string, model: Option<string>)
datatype ProviderAnswer = ProviderAnswer(pair: ProviderPair, queryId: string, state: string)
datatype ProviderCounts = ProviderCounts(total: int, cited: int, citationNotMeasured: int)
datatype ProviderBucket = ProviderBucket(counts: ProviderCounts, queries: map<string, bool>)
datatype ProviderPopulation = ProviderPopulation(total: nat, measured: nat, cited: nat)

function ProviderAt(m: map<ProviderPair, ProviderBucket>, key: ProviderPair): ProviderBucket {
  if key in m then m[key] else ProviderBucket(ProviderCounts(0, 0, 0), map[])
}

opaque function ProviderFold(xs: seq<ProviderAnswer>): map<ProviderPair, ProviderBucket>
  decreases |xs|
{
  if |xs| == 0 then map[] else
  var prior := ProviderFold(xs[..|xs|-1]);
  var row := xs[|xs|-1];
  var b := ProviderAt(prior, row.pair);
  var signal := CitationEvidence(GaugeRow(row.queryId, row.state, Undefined, 0, 0)).project;
  prior[row.pair := ProviderBucket(CountProvider(b.counts, row), RecordCoverage(b.queries, row.queryId, signal))]
}

ghost function ProviderRows(xs: seq<ProviderAnswer>, key: ProviderPair): set<ProviderAnswer> {
  set row | row in xs && row.pair == key
}

// Count measured rows directly, retaining duplicate observations.
opaque ghost function ProviderSample(xs: seq<ProviderAnswer>, key: ProviderPair): ProviderPopulation
  decreases |xs|
{
  if |xs| == 0 then ProviderPopulation(0, 0, 0) else
  var p := ProviderSample(xs[..|xs|-1], key);
  var row := xs[|xs|-1];
  if row.pair != key then p else
    ProviderPopulation(p.total + 1, p.measured + (if row.state == "not-measured" then 0 else 1),
      p.cited + (if row.state == "cited" then 1 else 0))
}

lemma ProviderBuckets(xs: seq<ProviderAnswer>, key: ProviderPair)
  ensures (key in ProviderFold(xs)) == (ProviderRows(xs, key) != {})
  ensures var n := ProviderSample(xs, key);
    n.cited <= n.measured <= n.total <= |xs| && (n.total > 0) == (key in ProviderFold(xs)) &&
    ProviderAt(ProviderFold(xs), key).counts == ProviderCounts(n.total, n.cited, n.total - n.measured)
  decreases |xs|
{
  reveal ProviderSample(), ProviderFold();
  if |xs| > 0 {
    var prior := xs[..|xs|-1];
    var row := xs[|xs|-1];
    ProviderBuckets(prior, key);
    assert xs == prior + [row];
    assert ProviderRows(xs, key) == ProviderRows(prior, key) + (if row.pair == key then {row} else {});
  }
}

lemma ProviderEvidence(xs: seq<ProviderAnswer>, key: ProviderPair, id: string)
  ensures id in ProviderAt(ProviderFold(xs), key).queries <==>
    exists row :: row in ProviderRows(xs, key) && row.queryId == id && row.state != "not-measured"
  ensures id in TrueIds(ProviderAt(ProviderFold(xs), key).queries) <==>
    exists row :: row in ProviderRows(xs, key) && row.queryId == id && row.state == "cited"
  decreases |xs|
{
  reveal ProviderFold();
  if |xs| > 0 {
    var prior := xs[..|xs|-1];
    var row := xs[|xs|-1];
    ProviderEvidence(prior, key, id);
    assert xs == prior + [row];
    assert ProviderRows(xs, key) == ProviderRows(prior, key) + (if row.pair == key then {row} else {});
  }
}

ghost function ExpectedProviderPoint(xs: seq<ProviderAnswer>, key: ProviderPair): HistoryRate {
  var rows := ProviderRows(xs, key);
  var hits := set row | row in rows && row.state == "cited" :: row.queryId;
  var checked := set row | row in rows && row.state != "not-measured" :: row.queryId;
  if rows == {} then ZeroPercent else if checked == {} then NoPercent else PercentInputs(|hits|, |checked|)
}

lemma ProviderRates(xs: seq<ProviderAnswer>, key: ProviderPair)
  ensures var n := ProviderSample(xs, key);
    ProviderScore(ProviderAt(ProviderFold(xs), key).counts) ==
      (if n.measured == 0 then NoPercent else PercentInputs(n.cited, n.measured))
  ensures ProviderPoint(key in ProviderFold(xs), ProviderAt(ProviderFold(xs), key).queries) == ExpectedProviderPoint(xs, key)
{
  ProviderBuckets(xs, key);
  var rows := ProviderRows(xs, key);
  var q := ProviderAt(ProviderFold(xs), key).queries;
  var hits := set row | row in rows && row.state == "cited" :: row.queryId;
  var checked := set row | row in rows && row.state != "not-measured" :: row.queryId;
  forall id: string
    ensures (id in q) == (id in checked) && (id in TrueIds(q)) == (id in hits)
  {
    ProviderEvidence(xs, key, id);
  }
  assert q.Keys == checked && TrueIds(q) == hits && hits <= checked;
}

// Comparison signs for any two runs under stable native sorting. The
// chronological direction changes only after selecting the recent prefix.
lemma ProviderOrdering(p: int, m: int, t: int)
  ensures (ProviderOrder(p, m) < 0) == (p < 0 || (p == 0 && m < 0))
  ensures (ProviderOrder(p, m) == 0) == (p == 0 && m == 0)
  ensures (PickRun(t) < 0) == (t > 0) && (DisplayRun(t) < 0) == (t < 0)
  ensures (PickRun(t) == 0) == (t == 0) == (DisplayRun(t) == 0)
{
}

// The selection emits a point for every key in the union of input buckets,
// including a missing bucket on an individual run. Quantify over any key
// and any order after the stable sort and bounded slice.
lemma ProviderSparkline(runs: seq<HistoryRun>, rows: map<string, seq<ProviderAnswer>>, key: ProviderPair, i: nat)
  ensures |ProviderTrendLine(runs, rows, key)| == |runs|
  ensures i < |runs| ==>
    (var run := runs[i]; var xs := if run.id in rows then rows[run.id] else [];
     ProviderTrendLine(runs, rows, key)[i] == (run.createdAt, ExpectedProviderPoint(xs, key)))
  decreases |runs|
{
  if |runs| > 0 {
    var prior := runs[..|runs|-1];
    var run := runs[|runs|-1];
    ProviderSparkline(prior, rows, key, i);
    if i == |prior| {
      ProviderRates(if run.id in rows then rows[run.id] else [], key);
    }
  }
}
