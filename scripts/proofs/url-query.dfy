// Rank is a key's position among the finite set of raw query keys under
// compareText. Token retains the whole raw pair, including '=' and escapes.
// The predicate is computed on the original pair before sorting.
datatype UrlPair = UrlPair(rank: int, token: int, keep: bool)

ghost function QueryInsert(pair: UrlPair, rest: seq<UrlPair>): seq<UrlPair>
  decreases |rest|
{
  if |rest| == 0 || pair.rank <= rest[0].rank then [pair] + rest
  else [rest[0]] + QueryInsert(pair, rest[1..])
}

ghost function QueryProjection(xs: seq<UrlPair>, ordered: bool): seq<UrlPair>
  decreases |xs|
{
  if |xs| == 0 then [] else
    var rest := QueryProjection(xs[1..], ordered);
    if !xs[0].keep then rest
    else if ordered then QueryInsert(xs[0], rest)
    else [xs[0]] + rest
}

ghost function QueryAt(xs: seq<UrlPair>, key: int): seq<int>
  decreases |xs|
{
  if |xs| == 0 then [] else
    (if xs[0].keep && xs[0].rank == key then [xs[0].token] else []) + QueryAt(xs[1..], key)
}

ghost predicate QueryCanonical(xs: seq<UrlPair>, ordered: bool)
{
  (forall i :: 0 <= i < |xs| ==> xs[i].keep) &&
  (ordered ==> forall i :: 0 < i < |xs| ==> xs[i-1].rank <= xs[i].rank)
}

lemma InsertQueryOrder(pair: UrlPair, xs: seq<UrlPair>, key: int)
  ensures QueryAt(QueryInsert(pair, xs), key) == QueryAt([pair] + xs, key)
  ensures pair.keep && QueryCanonical(xs, true) ==> QueryCanonical(QueryInsert(pair, xs), true)
  ensures |QueryInsert(pair, xs)| == 1 + |xs|
  ensures QueryInsert(pair, xs)[0] == (if |xs| == 0 || pair.rank <= xs[0].rank then pair else xs[0])
  decreases |xs|
{
  var result := QueryInsert(pair, xs);
  if |xs| > 0 && xs[0].rank < pair.rank {
    InsertQueryOrder(pair, xs[1..], key);
    assert result[1..] == QueryInsert(pair, xs[1..]);
    assert ([pair] + xs)[1..] == xs;
    assert ([pair] + xs[1..])[1..] == xs[1..];
    if QueryCanonical(xs, true) && pair.keep {
      assert QueryCanonical(xs[1..], true);
      assert result[1].rank >= result[0].rank;
    }
  } else {
    assert result[1..] == xs;
  }
  if pair.keep && QueryCanonical(xs, true) {
    assert QueryCanonical(result[1..], true);
    forall i | 0 < i < |result|
      ensures result[i].keep && result[i-1].rank <= result[i].rank
    {
      assert result[i] == result[1..][i-1];
      if i > 1 { assert result[i-1] == result[1..][i-2]; }
    }
  }
}

ghost function QueryCount(xs: seq<UrlPair>): nat
  decreases |xs|
{
  if |xs| == 0 then 0 else (if xs[0].keep then 1 else 0) + QueryCount(xs[1..])
}

lemma QueryRoundTrip(xs: seq<UrlPair>, key: int, ordered: bool)
  ensures QueryCanonical(QueryProjection(xs, ordered), ordered)
  ensures QueryAt(QueryProjection(xs, ordered), key) == QueryAt(xs, key)
  ensures |QueryProjection(xs, ordered)| == QueryCount(xs)
  ensures QueryCanonical(xs, ordered) ==> QueryProjection(xs, ordered) == xs
  decreases |xs|
{
  if |xs| > 0 {
    var tail := xs[1..];
    var rest := QueryProjection(tail, ordered);
    var result := QueryProjection(xs, ordered);
    QueryRoundTrip(tail, key, ordered);
    if QueryCanonical(xs, ordered) {
      assert QueryCanonical(tail, ordered);
      assert [xs[0]] + tail == xs;
    }
    if xs[0].keep {
      if ordered { InsertQueryOrder(xs[0], rest, key); }
      else {
        assert result[1..] == rest;
        forall i | 1 <= i < |result| ensures result[i].keep
        { assert result[i] == rest[i-1]; }
      }
      assert ([xs[0]] + rest)[1..] == rest;
    }
  }
}

lemma QueryIdempotent(xs: seq<UrlPair>, ordered: bool)
  ensures QueryProjection(QueryProjection(xs, ordered), ordered) == QueryProjection(xs, ordered)
{
  QueryRoundTrip(xs, 0, ordered);
  QueryRoundTrip(QueryProjection(xs, ordered), 0, ordered);
}
