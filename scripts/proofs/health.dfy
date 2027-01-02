
// A row is one supplied pair, including repeats. Missing rows never enter
// this population. An answer without a web search is a pair and nothing
// else. Count measured answers directly, independent of the
// production reduction that subtracts unmeasured answers from a total.
datatype HealthRow = HealthRow(provider: string, cited: Option<bool>, answerMentioned: Nullish<bool>, searchSkipped: Option<bool>)
datatype HealthPopulation = HealthPopulation(pairs: nat, searched: nat, sources: nat, hits: nat, mentions: nat)
datatype HealthCounts = HealthCounts(total: int, cited: int, citationNotMeasured: int, excludedNoRetrieval: int, mentioned: int)

// Preserve the exact inputs and ordering of JS division and subtraction.
// Empty runs produce literal zero. Nonempty runs without sources have no rate.
datatype HealthRate = ZeroRate | MissingRate | DivideRate(part: int, whole: int)
  | SubtractRates(current: HealthRate, previous: HealthRate)
datatype HealthView = HealthView(counts: HealthCounts, citedRate: HealthRate, mentionRate: HealthRate)
datatype HealthFold = HealthFold(totals: HealthCounts, breakdown: map<string, HealthView>)
datatype HealthMovement = HealthMovement(current: HealthRate, previous: HealthRate, delta: HealthRate)

ghost function HealthProviders(xs: seq<HealthRow>): set<string> {
  set row | row in xs :: row.provider
}

opaque ghost function Population(xs: seq<HealthRow>, selected: set<string>): HealthPopulation
  decreases |xs|
{
  if |xs| == 0 then HealthPopulation(0, 0, 0, 0, 0) else
  var row := xs[|xs|-1];
  var n := Population(xs[..|xs|-1], selected);
  if row.provider !in selected then n else
  if row.searchSkipped == Some(true) then n.(pairs := n.pairs + 1) else
  HealthPopulation(n.pairs + 1, n.searched + 1, n.sources + (if row.cited.Some? then 1 else 0),
    n.hits + (if row.cited == Some(true) then 1 else 0),
    n.mentions + (if row.answerMentioned == Value(true) then 1 else 0))
}

ghost function PairCounts(n: HealthPopulation): HealthCounts {
  HealthCounts(n.pairs, n.hits, n.searched - n.sources, n.pairs - n.searched, n.mentions)
}

ghost function ExpectedHealth(n: HealthPopulation): HealthView {
  HealthView(PairCounts(n),
    if n.sources > 0 then DivideRate(n.hits, n.sources) else if n.pairs > 0 then MissingRate else ZeroRate,
    if n.searched > 0 then DivideRate(n.mentions, n.searched) else if n.pairs > 0 then MissingRate else ZeroRate)
}

lemma HealthPairCounts(xs: seq<HealthRow>, provider: string)
  ensures HealthBuckets(xs).Keys == HealthProviders(xs)
  ensures provider in HealthProviders(xs) ==>
    Population(xs, {provider}).pairs > 0 && HealthBuckets(xs)[provider] == PairCounts(Population(xs, {provider}))
  ensures provider !in HealthProviders(xs) ==> Population(xs, {provider}) == HealthPopulation(0, 0, 0, 0, 0)
  decreases |xs|
{
  reveal Population(), HealthBuckets();
  if |xs| > 0 {
    var prior := xs[..|xs|-1];
    var row := xs[|xs|-1];
    HealthPairCounts(prior, provider);
    assert xs == prior + [row];
    assert HealthProviders(xs) == HealthProviders(prior) + {row.provider};
  }
}

// A fresh provider adds a disjoint population, in any Map traversal order.
lemma HealthPartition(xs: seq<HealthRow>, selected: set<string>, key: string)
  ensures var n := Population(xs, selected);
    n.hits <= n.sources <= n.searched <= n.pairs <= |xs| && n.mentions <= n.searched
  ensures HealthProviders(xs) <= selected ==> Population(xs, selected).pairs == |xs|
  ensures selected == {} ==> Population(xs, selected) == HealthPopulation(0, 0, 0, 0, 0)
  ensures key !in selected ==>
    (var a := Population(xs, selected); var b := Population(xs, {key});
     Population(xs, selected + {key}) ==
       HealthPopulation(a.pairs + b.pairs, a.searched + b.searched, a.sources + b.sources, a.hits + b.hits, a.mentions + b.mentions))
  decreases |xs|
{
  reveal Population();
  if |xs| > 0 {
    var prior := xs[..|xs|-1];
    var row := xs[|xs|-1];
    HealthPartition(prior, selected, key);
    assert xs == prior + [row];
    assert HealthProviders(xs) == HealthProviders(prior) + {row.provider};
  }
}

ghost function AddCounts(a: HealthCounts, b: HealthCounts): HealthCounts {
  HealthCounts(a.total + b.total, a.cited + b.cited, a.citationNotMeasured + b.citationNotMeasured,
    a.excludedNoRetrieval + b.excludedNoRetrieval, a.mentioned + b.mentioned)
}

// Unfold one step of the production reduction, apart from what it counts.
lemma HealthReduceStep(buckets: map<string, HealthCounts>, prior: seq<string>, key: string)
  ensures HealthReduce(buckets, []).totals == HealthCounts(0, 0, 0, 0, 0) && HealthReduce(buckets, []).breakdown == map[]
  ensures key in buckets ==>
    (var before := HealthReduce(buckets, prior); var stats := buckets[key]; var after := HealthReduce(buckets, prior + [key]);
     after.totals == AddCounts(before.totals, stats) &&
     after.breakdown == before.breakdown[key := HealthProviderRecord(stats)])
{
  reveal HealthReduce();
  var order := prior + [key];
  assert order[..|order|-1] == prior;
}

// One more provider extends the totals by its own population.
@IsolateAssertions
lemma HealthProviderTotals(xs: seq<HealthRow>, order: seq<string>)
  ensures NoRepeats(order) && Visited(order) <= HealthProviders(xs) ==>
    (var result := HealthReduce(HealthBuckets(xs), order);
     result.totals == PairCounts(Population(xs, Visited(order))) && result.breakdown.Keys == Visited(order))
  decreases |order|
{
  if |order| == 0 {
    assert order == [];
    assert Visited(order) == {};
    HealthReduceStep(HealthBuckets(xs), [], "");
    HealthPartition(xs, {}, "");
    assert HealthReduce(HealthBuckets(xs), order).totals == PairCounts(Population(xs, Visited(order)));
  } else if NoRepeats(order) && Visited(order) <= HealthProviders(xs) {
    var prior := order[..|order|-1];
    var key := order[|order|-1];
    assert order == prior + [key];
    assert Visited(order) == Visited(prior) + {key};
    HealthProviderTotals(xs, prior);
    HealthPairCounts(xs, key);
    HealthPartition(xs, Visited(prior), key);
    HealthReduceStep(HealthBuckets(xs), prior, key);
    var seen := Visited(prior);
    assert key !in seen;
    assert seen <= HealthProviders(xs);
    assert key in HealthProviders(xs);
    var buckets := HealthBuckets(xs);
    assert HealthReduce(buckets, order).totals == AddCounts(HealthReduce(buckets, prior).totals, buckets[key]);
    var a := Population(xs, seen);
    var b := Population(xs, {key});
    assert HealthReduce(buckets, prior).totals == PairCounts(a);
    assert buckets[key] == PairCounts(b);
    var all := Population(xs, seen + {key});
    assert all.pairs == a.pairs + b.pairs && all.searched == a.searched + b.searched;
    assert all.sources == a.sources + b.sources && all.hits == a.hits + b.hits && all.mentions == a.mentions + b.mentions;
    assert AddCounts(PairCounts(a), PairCounts(b)) == PairCounts(all);
    assert HealthReduce(buckets, order).totals == PairCounts(Population(xs, Visited(order)));
  }
}

// Each provider's record depends on its own population only.
@IsolateAssertions
lemma HealthProviderRates(xs: seq<HealthRow>, order: seq<string>, k: string)
  ensures NoRepeats(order) && Visited(order) <= HealthProviders(xs) && k in Visited(order) ==>
    (var breakdown := HealthReduce(HealthBuckets(xs), order).breakdown;
     k in breakdown && breakdown[k] == ExpectedHealth(Population(xs, {k})))
  decreases |order|
{
  if |order| > 0 && NoRepeats(order) && Visited(order) <= HealthProviders(xs) {
    var prior := order[..|order|-1];
    var key := order[|order|-1];
    assert order == prior + [key];
    assert Visited(order) == Visited(prior) + {key};
    HealthPairCounts(xs, key);
    HealthReduceStep(HealthBuckets(xs), prior, key);
    if k == key {
      assert HealthProviderRecord(HealthBuckets(xs)[key]) == ExpectedHealth(Population(xs, {key}));
    } else {
      HealthProviderRates(xs, prior, k);
    }
  }
}

@IsolateAssertions
lemma HealthRates(xs: seq<HealthRow>, order: seq<string>, k: string)
  ensures NoRepeats(order) && Visited(order) == HealthProviders(xs) ==>
    (var n := Population(xs, Visited(order));
     var result := HealthReduce(HealthBuckets(xs), order);
     n.pairs == |xs| && n.hits <= n.sources <= n.searched <= |xs| && n.mentions <= n.searched &&
     HealthOverall(result.totals) == ExpectedHealth(n) &&
     result.breakdown.Keys == HealthProviders(xs) &&
     (k in HealthProviders(xs) ==> result.breakdown[k] == ExpectedHealth(Population(xs, {k}))))
{
  HealthProviderTotals(xs, order);
  HealthProviderRates(xs, order, k);
  HealthPartition(xs, Visited(order), "");
  var n := Population(xs, Visited(order));
  if NoRepeats(order) && Visited(order) == HealthProviders(xs) {
    assert HealthReduce(HealthBuckets(xs), order).totals == PairCounts(n);
    assert n.hits <= n.sources <= n.searched <= n.pairs;
  }
}

// Project each run to the returned overall cited rate. No constraint on the
// older prefix or the two values (including either side missing).
lemma HealthTrends(rates: seq<HealthRate>)
  ensures |rates| == 0 ==> HealthTrendValue(rates) == HealthMovement(ZeroRate, ZeroRate, ZeroRate)
  ensures |rates| == 1 ==> HealthTrendValue(rates) == HealthMovement(rates[0], ZeroRate, rates[0])
  ensures |rates| >= 2 ==>
    (var latest := rates[|rates|-1]; var prior := rates[|rates|-2];
     HealthTrendValue(rates) == HealthMovement(latest, prior,
       if latest != MissingRate && prior != MissingRate then SubtractRates(latest, prior) else MissingRate))
{
}
