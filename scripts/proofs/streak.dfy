
// Characterize the longest constant suffix without counting it: all its
// positions match and the row immediately before it, if any, differs.
ghost predicate MaximalStreak(xs: seq<string>, latest: string, limit: int, count: int) {
  0 <= count <= limit <= |xs| &&
  (forall j :: limit - count <= j < limit ==> xs[j] == latest) &&
  (count == limit || xs[limit - count - 1] != latest)
}

lemma StreakPrefixes(xs: seq<string>, latest: string, i: int, seed: int)
  ensures i < 0 ==> CitationScan(xs, latest, i, seed) == seed && MentionScan(xs, latest, i, seed) == seed
  ensures -1 <= i < |xs| ==> MaximalStreak(xs, latest, i + 1, CitationScan(xs, latest, i, seed) - seed)
  ensures -1 <= i < |xs| ==> MaximalStreak(xs, latest, i + 1, MentionScan(xs, latest, i, seed) - seed)
  decreases i
{
  if 0 <= i < |xs| && xs[i] == latest {
    StreakPrefixes(xs, latest, i - 1, seed + 1);
  }
}

lemma CitationStreak(xs: seq<string>)
  ensures |xs| == 0 ==> CitationCount(xs) == 0
  ensures |xs| > 0 ==> 1 <= CitationCount(xs) && MaximalStreak(xs, xs[|xs|-1], |xs|, CitationCount(xs))
{
  if |xs| > 0 {
    StreakPrefixes(xs, xs[|xs|-1], |xs|-1, 0);
  }
}

// The supplied assessment replaces the last timeline entry, which may be
// stale after a rescore. Without any history it is the sole observation.
lemma MentionStreak(xs: seq<string>, latest: string)
  ensures MentionCount(xs, latest) >= 1
  ensures var history := (if |xs| == 0 then [] else xs[..|xs|-1]) + [latest];
    MaximalStreak(history, latest, |history|, MentionCount(xs, latest))
{
  StreakPrefixes(xs, latest, |xs|-2, 1);
  if |xs| > 0 {
    var history := xs[..|xs|-1] + [latest];
    assert history[..|xs|-1] == xs[..|xs|-1];
  }
}
