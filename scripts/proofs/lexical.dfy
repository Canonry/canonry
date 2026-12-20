// Each key is its order rank, negated for descending order. Equal ranks
// can represent distinct strings under the same collation.
ghost function LexicalCompare(a: seq<int>, b: seq<int>): int
  decreases |a|
{
  if |a| == 0 then (if |b| == 0 then 0 else -1)
  else if |b| == 0 then 1
  else if a[0] < b[0] then -1
  else if a[0] > b[0] then 1
  else LexicalCompare(a[1..], b[1..])
}

lemma LexicalStep(x: int, y: int, a: seq<int>, b: seq<int>)
  ensures LexicalCompare([x] + a, [y] + b) ==
    (if x == y then LexicalCompare(a, b) else if x < y then -1 else 1)
{
  assert ([x] + a)[1..] == a && ([y] + b)[1..] == b;
}

lemma LexicalPairs(a: seq<int>, b: seq<int>)
  ensures -1 <= LexicalCompare(a, b) <= 1
  ensures LexicalCompare(a, b) == -LexicalCompare(b, a)
  ensures LexicalCompare(a, b) == 0 <==> a == b
  decreases |a|
{
  if |a| > 0 && |b| > 0 && a[0] == b[0] {
    LexicalPairs(a[1..], b[1..]);
    assert a == [a[0]] + a[1..] && b == [b[0]] + b[1..];
  }
}

lemma LexicalTriples(a: seq<int>, b: seq<int>, c: seq<int>)
  ensures LexicalCompare(a, a) == 0
  ensures LexicalCompare(a, b) <= 0 && LexicalCompare(b, c) <= 0 ==> LexicalCompare(a, c) <= 0
  ensures LexicalCompare(a, b) == 0 ==>
    LexicalCompare(a, c) == LexicalCompare(b, c) && LexicalCompare(c, a) == LexicalCompare(c, b)
  decreases |a|
{
  LexicalPairs(a, a);
  LexicalPairs(a, b);
  if |a| > 0 && |b| > 0 && |c| > 0 && a[0] == b[0] == c[0] {
    LexicalTriples(a[1..], b[1..], c[1..]);
  }
}
