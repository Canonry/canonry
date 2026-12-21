// Valid YYYY-MM-DD strings have ordinal order. The shared shift saturates at
// the last representable day, which may be the final requested day itself.
ghost function AmplitudeShift(day: int, offset: nat, ceiling: int): int
{
  if day + offset > ceiling then ceiling else day + offset
}

// A partition of [first, next) by nonempty, adjacent inclusive requests.
ghost predicate AmplitudePrefix(xs: seq<(int,int)>, first: int, next: int, width: int)
  decreases |xs|
{
  if |xs| == 0 then first == next
  else
    var r := xs[|xs|-1];
    r.1 == next - 1 && 1 <= next - r.0 <= width &&
    AmplitudePrefix(xs[..|xs|-1], first, r.0, width)
}

ghost function AmplitudeVisits(xs: seq<(int,int)>, day: int): nat
  decreases |xs|
{
  if |xs| == 0 then 0
  else
    var r := xs[|xs|-1];
    AmplitudeVisits(xs[..|xs|-1], day) + (if r.0 <= day <= r.1 then 1 else 0)
}

lemma AmplitudeCoverage(xs: seq<(int,int)>, first: int, next: int, width: int, day: int)
  ensures AmplitudePrefix(xs, first, next, width) ==> |xs| <= next - first
  ensures AmplitudePrefix(xs, first, next, width) ==>
    AmplitudeVisits(xs, day) == (if first <= day < next then 1 else 0)
  decreases |xs|
{
  if |xs| > 0 && AmplitudePrefix(xs, first, next, width) {
    AmplitudeCoverage(xs[..|xs|-1], first, xs[|xs|-1].0, width, day);
  }
}

lemma AmplitudePartition(first: int, last: int, maxDays: int, ceiling: int) returns (ranges: seq<(int,int)>)
  ensures first > last ==> ranges == []
  ensures first <= last <= ceiling && 1 <= maxDays ==> AmplitudePrefix(ranges, first, last + 1, maxDays)
{
  ranges := [];
  if last > ceiling || maxDays < 1 { return; }
  var startDate := first;
  while @condition
    invariant first <= startDate
    invariant startDate <= last || (first > last && ranges == [])
    invariant AmplitudePrefix(ranges, first, startDate, maxDays)
    decreases last - startDate
  {
    var chunkEnd := @chunk;
    var endDate := @end;
    var prior := ranges;
    ranges := ranges + [(startDate, endDate)];
    assert ranges[..|ranges|-1] == prior;
    assert AmplitudePrefix(ranges, first, endDate + 1, maxDays);
    if @stop { break; }
    assert endDate - startDate + 1 == maxDays;
    startDate := @advance;
  }
}
