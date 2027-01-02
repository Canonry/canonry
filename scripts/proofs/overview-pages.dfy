// Indexes are findIndex results over the same stable order. A negative
// resume position represents validation failure, never the beginning.
ghost function OverviewOffset(present: bool, modern: bool, implicitSort: bool, current: bool,
                              keyed: int, legacy: int): int
{
  if !(@present) then @first
  else if @stale then -1
  else var pos := if @old then (if @defaultSort then legacy else @unsupported) else keyed;
       if @missing then -1 else @after
}

lemma OverviewCursor(present: bool, modern: bool, implicitSort: bool, current: bool, keyed: int, legacy: int)
  ensures var start := OverviewOffset(present, modern, implicitSort, current, keyed, legacy);
    if !present then start == 0
    else if modern then start == (if current && keyed >= 0 then keyed + 1 else -1)
    else start == (if implicitSort && legacy >= 0 then legacy + 1 else -1)
{}

// Array.at returns either one key or no value. Negative indexes count
// backwards. Keys are preserved when the compact projection clears providers.
ghost function OverviewAt(rows: seq<int>, i: int): seq<int>
{
  var p := if i < 0 then |rows| + i else i;
  if 0 <= p < |rows| then [rows[p]] else []
}

ghost function OverviewFind(rows: seq<int>, key: int): int
  decreases |rows|
{
  if |rows| == 0 then -1
  else if @matches then 0
  else var tail := OverviewFind(rows[1..], key);
       if tail < 0 then -1 else 1 + tail
}

ghost predicate OverviewDistinct(rows: seq<int>)
{
  forall i, j :: 0 <= i < j < |rows| ==> rows[i] != rows[j]
}

lemma OverviewFindKey(rows: seq<int>, i: nat)
  ensures OverviewDistinct(rows) && i < |rows| ==> OverviewFind(rows, rows[i]) == i
  decreases |rows|
{
  if OverviewDistinct(rows) && 0 < i < |rows| {
    assert rows[0] != rows[i];
    forall a, b | 0 <= a < b < |rows[1..]|
      ensures rows[1..][a] != rows[1..][b]
    {
      assert rows[a+1] != rows[b+1];
    }
    OverviewFindKey(rows[1..], i-1);
    assert rows[1..][i-1] == rows[i];
  }
}

// chars(n) is the pretty-printed length of the first n projected rows.
// No monotonicity is needed. The empty array serializes as two characters.
lemma OverviewPage(rows: seq<int>, offset: nat, limit: nat, compact: bool, chars: nat -> nat)
    returns (items: seq<int>, token: seq<int>, rejected: bool, total: nat)
  ensures offset <= |rows| && 0 < limit && chars(0) == 2 ==>
    (rejected <==> (compact && offset < |rows| &&
      (forall n :: 0 < n <= limit && offset + n <= |rows| ==> chars(n) > 12000)))
  ensures offset <= |rows| && 0 < limit && chars(0) == 2 && !rejected ==>
    total == |rows| && |items| <= limit && items <= rows[offset..] &&
    (offset < |rows| ==> |items| > 0) && (compact ==> chars(|items|) <= 12000) &&
    (forall n :: |items| < n <= limit && offset + n <= |rows| ==> compact && chars(n) > 12000)
  ensures offset <= |rows| && 0 < limit && chars(0) == 2 && !rejected ==>
    (if offset + |items| == |rows| then token == [] else
      |items| > 0 && token == [items[|items|-1]] &&
      (OverviewDistinct(rows) ==>
        OverviewOffset(true, true, false, true, OverviewFind(rows, token[0]), -1) == offset + |items|))
{
  items, token, rejected, total := [], [], false, 0;
  if offset > |rows| || limit == 0 || chars(0) != 2 { return; }
  var end := @end;
  var selected := rows[@begin..if end > |rows| then |rows| else end];
  items := selected;
  if @compact {
    while @trim
      invariant items <= selected
      invariant 0 < |selected| ==> 0 < |items|
      invariant forall n :: |items| < n <= |selected| ==> chars(n) > 12000
      decreases |items|
    {
      items := items[..|items|-1];
    }
    if @reject { rejected := true; return; }
  }
  var last := OverviewAt(items, @last);
  token := if @done then [] else last;
  total := @total;
  if offset + |items| < |rows| {
    var i := offset + |items| - 1;
    assert items[|items|-1] == rows[i];
    OverviewFindKey(rows, i);
  }
}

lemma OverviewEnvelope(compact: bool, size: nat)
  ensures (@metadata) <==> compact && size > 18000
{}
