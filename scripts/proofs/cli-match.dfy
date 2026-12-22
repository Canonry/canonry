// Dense arrays of string tokens. Only exact equality is observed.
type CliPath = seq<string>

ghost predicate CliMatches(argv: CliPath, path: CliPath) {
  if @SHORT@ then false else forall i :: 0 <= i < |path| ==> @TEST@
}

lemma CliPrefix(argv: CliPath, path: CliPath)
  ensures CliMatches(argv, path) <==> path <= argv
{
  if CliMatches(argv, path) { assert path == argv[..|path|]; }
  if path <= argv { assert path == argv[..|path|]; }
}

// The subtraction of two JS array lengths is exact.
ghost function CliCompare(a: CliPath, b: CliPath): int { @COMPARE@ }

lemma CliComparePaths(a: CliPath, b: CliPath)
  ensures CliCompare(a, b) < 0 <==> |a| > |b|
  ensures CliCompare(a, b) == 0 <==> |a| == |b|
{
}

// Array.sort is stable. Track the original registration index so two
// different specs with identical paths remain distinguishable.
ghost predicate CliSorted(paths: seq<CliPath>, order: seq<nat>) {
  |order| == |paths| &&
  (forall i :: 0 <= i < |paths| ==> i in order) &&
  (forall i :: 0 <= i < |order| ==> order[i] < |paths|) &&
  (forall i, j :: 0 <= i < j < |order| ==>
    var cmp := CliCompare(paths[order[i]], paths[order[j]]);
    cmp < 0 || (cmp == 0 && order[i] < order[j]))
}

// Array.find returns the first match. The end position means undefined.
ghost function CliFind(argv: CliPath, paths: seq<CliPath>, order: seq<nat>): nat
  decreases |order|
{
  if |order| == 0 || (order[0] < |paths| && CliMatches(argv, paths[order[0]]))
  then 0 else 1 + CliFind(argv, paths, order[1..])
}

lemma CliFirstMatch(argv: CliPath, paths: seq<CliPath>, order: seq<nat>)
  ensures CliFind(argv, paths, order) <= |order|
  ensures forall i :: 0 <= i < |order| && order[i] < |paths| ==>
    (i == CliFind(argv, paths, order) ==> paths[order[i]] <= argv) &&
    (paths[order[i]] <= argv ==> CliFind(argv, paths, order) <= i)
  decreases |order|
{
  if |order| > 0 {
    if order[0] < |paths| { CliPrefix(argv, paths[order[0]]); }
    CliFirstMatch(argv, paths, order[1..]);
    assert forall i :: 0 < i < |order| ==> order[1..][i-1] == order[i];
  }
}

lemma CliLongestPath(argv: CliPath, paths: seq<CliPath>, order: seq<nat>)
  ensures CliSorted(paths, order) ==>
    var pos := CliFind(argv, paths, order);
    pos <= |order| &&
    (pos == |order| <==> (forall i :: 0 <= i < |paths| ==> !(paths[i] <= argv))) &&
    (pos < |order| ==> paths[order[pos]] <= argv) &&
    (forall i :: 0 <= i < |paths| && paths[i] <= argv ==>
      pos < |order| && (|paths[order[pos]]| > |paths[i]| ||
        (|paths[order[pos]]| == |paths[i]| && order[pos] <= i)))
{
  if CliSorted(paths, order) {
    CliFirstMatch(argv, paths, order);
    var pos := CliFind(argv, paths, order);
    forall i | 0 <= i < |paths| && paths[i] <= argv
      ensures pos < |order| && (|paths[order[pos]]| > |paths[i]| ||
        (|paths[order[pos]]| == |paths[i]| && order[pos] <= i))
    {
      assert i in order;
      var j :| 0 <= j < |order| && order[j] == i;
      assert pos <= j;
      CliComparePaths(paths[order[pos]], paths[i]);
    }
  }
}
