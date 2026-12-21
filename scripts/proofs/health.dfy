
// A row is one supplied pair, including repeats. Missing rows never enter
// this population. Count measured answers directly, independent of the
// production reduction that subtracts unmeasured answers from a total.
datatype HealthRow = HealthRow(provider: string, cited: Option<bool>, answerMentioned: Nullish<bool>)
datatype HealthPopulation = HealthPopulation(pairs: nat, sources: nat, hits: nat, mentions: nat)
datatype HealthCounts = HealthCounts(total: int, cited: int, citationNotMeasured: int, mentioned: int)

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
  if |xs| == 0 then HealthPopulation(0, 0, 0, 0) else
  var row := xs[|xs|-1];
  var n := Population(xs[..|xs|-1], selected);
  if row.provider !in selected then n else
  HealthPopulation(n.pairs + 1, n.sources + (if row.cited.Some? then 1 else 0),
    n.hits + (if row.cited == Some(true) then 1 else 0),
    n.mentions + (if row.answerMentioned == Value(true) then 1 else 0))
}

ghost function PairCounts(n: HealthPopulation): HealthCounts {
  HealthCounts(n.pairs, n.hits, n.pairs - n.sources, n.mentions)
}

ghost function ExpectedHealth(n: HealthPopulation): HealthView {
  HealthView(PairCounts(n),
    if n.sources > 0 then DivideRate(n.hits, n.sources) else if n.pairs > 0 then MissingRate else ZeroRate,
    if n.pairs == 0 then ZeroRate else DivideRate(n.mentions, n.pairs))
}

lemma HealthPairCounts(xs: seq<HealthRow>, provider: string)
  ensures HealthBuckets(xs).Keys == HealthProviders(xs)
  ensures provider in HealthProviders(xs) ==>
    Population(xs, {provider}).pairs > 0 && HealthBuckets(xs)[provider] == PairCounts(Population(xs, {provider}))
  ensures provider !in HealthProviders(xs) ==> Population(xs, {provider}) == HealthPopulation(0, 0, 0, 0)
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
    n.hits <= n.sources <= n.pairs <= |xs| && n.mentions <= n.pairs
  ensures HealthProviders(xs) <= selected ==> Population(xs, selected).pairs == |xs|
  ensures selected == {} ==> Population(xs, selected) == HealthPopulation(0, 0, 0, 0)
  ensures key !in selected ==>
    (var a := Population(xs, selected); var b := Population(xs, {key});
     Population(xs, selected + {key}) ==
       HealthPopulation(a.pairs + b.pairs, a.sources + b.sources, a.hits + b.hits, a.mentions + b.mentions))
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

@IsolateAssertions
lemma HealthProviderTotals(xs: seq<HealthRow>, order: seq<string>, k: string)
  ensures NoRepeats(order) && Visited(order) <= HealthProviders(xs) ==>
    (var result := HealthReduce(HealthBuckets(xs), order);
     result.totals == PairCounts(Population(xs, Visited(order))) &&
     result.breakdown.Keys == Visited(order) &&
     (k in Visited(order) ==> result.breakdown[k] == ExpectedHealth(Population(xs, {k}))))
  decreases |order|
{
  reveal HealthReduce();
  if |order| == 0 {
    assert Visited(order) == {};
    HealthPartition(xs, {}, "");
  } else if NoRepeats(order) && Visited(order) <= HealthProviders(xs) {
    var prior := order[..|order|-1];
    var key := order[|order|-1];
    assert order == prior + [key];
    assert Visited(order) == Visited(prior) + {key};
    HealthProviderTotals(xs, prior, k);
    HealthPairCounts(xs, key);
    HealthPartition(xs, Visited(prior), key);
    assert HealthProviderRecord(HealthBuckets(xs)[key]) == ExpectedHealth(Population(xs, {key}));
  }
}

@IsolateAssertions
lemma HealthRates(xs: seq<HealthRow>, order: seq<string>, k: string)
  ensures NoRepeats(order) && Visited(order) == HealthProviders(xs) ==>
    (var n := Population(xs, Visited(order));
     var result := HealthReduce(HealthBuckets(xs), order);
     n.pairs == |xs| && n.hits <= n.sources <= |xs| && n.mentions <= |xs| &&
     HealthOverall(result.totals) == ExpectedHealth(n) &&
     result.breakdown.Keys == HealthProviders(xs) &&
     (k in HealthProviders(xs) ==> result.breakdown[k] == ExpectedHealth(Population(xs, {k}))))
{
  HealthProviderTotals(xs, order, k);
  HealthPartition(xs, Visited(order), "");
  var n := Population(xs, Visited(order));
  if NoRepeats(order) && Visited(order) == HealthProviders(xs) {
    assert HealthReduce(HealthBuckets(xs), order).totals == PairCounts(n);
    assert n.hits <= n.sources <= n.pairs;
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
