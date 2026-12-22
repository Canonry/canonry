
// A dense array supplies one projected value or predicate outcome per
// position. Equal values retain distinct positions. No commutativity or
// associativity is available for the machine operator, even on finite inputs.
ghost function FoldForward<T>(xs: seq<T>, seed: T, op: (T, T) -> T): T
  decreases |xs|
{
  if |xs| == 0 then seed else FoldForward(xs[1..], op(seed, xs[0]), op)
}

ghost function FoldPrefixes<T>(xs: seq<T>, seed: T, op: (T, T) -> T): T
  decreases |xs|
{
  if |xs| == 0 then seed else op(FoldPrefixes(xs[..|xs|-1], seed, op), xs[|xs|-1])
}

lemma OrderedReduction<T>(xs: seq<T>, seed: T, op: (T, T) -> T)
  ensures FoldForward(xs, seed, op) == FoldPrefixes(xs, seed, op)
  decreases |xs|
{
  if |xs| > 0 {
    OrderedReduction(xs[1..], op(seed, xs[0]), op);
    if |xs| > 1 {
      OrderedReduction(xs[..|xs|-1], seed, op);
      OrderedReduction(xs[1..][..|xs|-2], op(seed, xs[0]), op);
      assert xs[..|xs|-1][1..] == xs[1..][..|xs|-2];
      assert xs[..|xs|-1][0] == xs[0] && xs[1..][|xs|-2] == xs[|xs|-1];
      assert FoldPrefixes(xs[..|xs|-1], seed, op) ==
        FoldPrefixes(xs[1..][..|xs|-2], op(seed, xs[0]), op);
    } else {
      assert xs[1..] == [] && xs[..|xs|-1] == [];
    }
  }
}

ghost function ProjectionSum(xs: seq<int>): int
  decreases |xs|
{
  if |xs| == 0 then 0 else xs[0] + ProjectionSum(xs[1..])
}

lemma ProjectionAppend(xs: seq<int>, value: int)
  ensures ProjectionSum(xs + [value]) == ProjectionSum(xs) + value
  decreases |xs|
{
  if |xs| > 0 {
    ProjectionAppend(xs[1..], value);
    assert (xs + [value])[1..] == xs[1..] + [value];
  }
}

// Z3 checks that the safe operands and safe result of each step need no
// rounding. A safe final total alone would not justify the intermediate sums.
ghost predicate InSafeRange(x: int) {
  -9007199254740991 <= x <= 9007199254740991
}

ghost predicate SafePrefixes(xs: seq<int>) {
  forall i | 0 <= i < |xs| :: InSafeRange(xs[i]) && InSafeRange(ProjectionSum(xs[..i+1]))
}

lemma ExactReduction(xs: seq<int>, add: (int, int) -> int)
  ensures (SafePrefixes(xs) &&
    (forall a, b :: InSafeRange(a) && InSafeRange(b) && InSafeRange(a+b) ==> add(a,b) == a+b)) ==>
      FoldForward(xs, 0, add) == ProjectionSum(xs)
  decreases |xs|
{
  OrderedReduction(xs, 0, add);
  if SafePrefixes(xs) && |xs| > 0 {
    var n := |xs|-1;
    var previous := xs[..n];
    forall i | 0 <= i < n
      ensures InSafeRange(previous[i]) && InSafeRange(ProjectionSum(previous[..i+1]))
    {
      assert previous[..i+1] == xs[..i+1];
    }
    assert SafePrefixes(previous);
    ExactReduction(previous, add);
    OrderedReduction(previous, 0, add);
    ProjectionAppend(previous, xs[n]);
    assert xs == previous + [xs[n]];
    assert xs[..n+1] == xs;
    assert n > 0 ==> xs[..n] == xs[..(n-1)+1];
    assert InSafeRange(ProjectionSum(previous));
  }
}

ghost function SelectedPositions(matches: seq<bool>): seq<nat>
  decreases |matches|
{
  if |matches| == 0 then [] else
  var n := |matches|-1;
  SelectedPositions(matches[..n]) + (if matches[n] then [n] else [])
}

lemma FilteredLength(matches: seq<bool>)
  ensures |SelectedPositions(matches)| == |set i | 0 <= i < |matches| && matches[i]|
  ensures |SelectedPositions(matches)| <= |matches|
  ensures |matches| <= 4294967295 ==> InSafeRange(|SelectedPositions(matches)|)
  decreases |matches|
{
  if |matches| > 0 {
    var n := |matches|-1;
    FilteredLength(matches[..n]);
    var previous := set i | 0 <= i < n && matches[..n][i];
    var next := set i | 0 <= i < |matches| && matches[i];
    assert next == previous + (if matches[n] then {n} else {});
    assert n !in previous;
  }
}
