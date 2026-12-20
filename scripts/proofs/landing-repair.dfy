// String ids have integer ranks in SQLite order. Other text only needs
// equality. Reserve two raw values for the web analytics buckets.
datatype RepairTable = RepairTraffic | RepairAi | RepairAcquisition | RepairLead | RepairWeb
datatype RepairOpt = RepairNone | RepairSome(value: int)
datatype RepairRow = RepairRow(id: int, project: int, raw: int, key: RepairOpt, landing: bool)

ghost predicate RepairEligible(t: RepairTable, r: RepairRow) {
  @ELIGIBLE@
}

ghost predicate RepairScope(t: RepairTable, r: RepairRow, project: RepairOpt) {
  @SCOPE@
}

ghost predicate RepairSelect(t: RepairTable, r: RepairRow, project: RepairOpt, cursor: RepairOpt, last: int) {
  @SELECT@
}

lemma RepairSelection(t: RepairTable, r: RepairRow, project: RepairOpt, cursor: RepairOpt, last: int)
  ensures RepairScope(t,r,project) <==>
    (project == RepairNone || project == RepairSome(r.project)) &&
    (t != RepairLead || r.landing) && (t != RepairWeb || (r.raw != 0 && r.raw != 1))
  ensures RepairSelect(t,r,project,cursor,last) <==>
    RepairScope(t,r,project) && (cursor == RepairNone || cursor.value < r.id) && r.id <= last
{}

// For non-safe values the comparison result is immaterial, including NaN.
lemma RepairPageSize(safe: bool, size: int)
  ensures !(@INVALID@) <==> safe && size > 0
{}

// SQL returns the first cap matching rows in ascending order. For each
// result set, prove the next cursor excludes exactly the consumed prefix.
// A changing table need not keep the same suffix between two reads.
ghost predicate RepairStop(n: nat, cap: nat, cursor: int, last: int) {
  @SHORT@ || @END@
}

ghost predicate RepairOrdered(ids: seq<int>) {
  forall i,j :: 0 <= i < j < |ids| ==> ids[i] < ids[j]
}

ghost function RepairTake(ids: seq<int>, cap: nat): nat {
  if |ids| < cap then |ids| else cap
}

lemma RepairCursor(ids: seq<int>, cap: nat, last: int, i: int)
  ensures var n := RepairTake(ids,cap);
    cap > 0 && RepairOrdered(ids) && |ids| > 0 && ids[|ids|-1] <= last ==>
      0 < n <= |ids| &&
      (0 <= i < |ids| ==> (ids[i] > ids[n-1] <==> i >= n)) &&
      (RepairStop(n,cap,ids[n-1],last) ==> n == |ids|)
  ensures var n := 0; cap > 0 ==> @SHORT@
{
  var n := RepairTake(ids,cap);
  if 0 < n < |ids| && RepairOrdered(ids) {
    assert ids[n-1] < ids[|ids|-1];
  }
}

// A page supplies the projection read, its normalization result, and the
// row visible at UPDATE. Missing rows give a zero affected-row count.
// Allow a different transaction marker for every row. A single snapshot
// for the entire transaction is a special case.
datatype RepairAttempt = RepairAttempt(seen: RepairRow, goal: RepairOpt, present: bool, live: RepairRow, started: RepairOpt, completed: RepairOpt, version: int)

// Each name has two possible receipts. The descending SQL read returns
// the highest version, including a start whose scan has yet to finish.
ghost function RepairLatest(started: RepairOpt, completed: RepairOpt): RepairOpt {
  if started == RepairNone then completed
  else if completed == RepairNone || started.value >= completed.value then started
  else completed
}

ghost function RepairReserve(live: RepairOpt, version: int): RepairOpt {
  if live == RepairNone || @RESERVE@ then RepairSome(version) else live
}

ghost predicate RepairRefused(live: RepairOpt, version: int) {
  var changes := if live == RepairNone || @RESERVE@ then 1 else 0;
  @REFUSED@
}

ghost predicate RepairCandidate(a: RepairAttempt) {
  !(@SKIP@)
}

ghost predicate RepairWrite(t: RepairTable, a: RepairAttempt) {
  var marker := RepairLatest(a.started,a.completed);
  RepairCandidate(a) && !(@NEWER@) && a.present && @MATCH@
}

ghost function RepairAfter(t: RepairTable, a: RepairAttempt): RepairRow {
  if RepairWrite(t,a) then a.live.(key := @SET@) else a.live
}

lemma RepairCompareSwap(t: RepairTable, a: RepairAttempt)
  ensures RepairCandidate(a) <==> a.goal != RepairNone && a.goal != a.seen.key
  ensures RepairWrite(t,a) <==>
    a.present && RepairCandidate(a) && RepairEligible(t,a.live) &&
    (a.started == RepairNone || a.started.value <= a.version) &&
    (a.completed == RepairNone || a.completed.value <= a.version) &&
    a.live.id == a.seen.id && a.live.project == a.seen.project &&
    a.live.raw == a.seen.raw && a.live.key == a.seen.key
  ensures RepairWrite(t,a) ==> RepairAfter(t,a) == a.live.(key := a.goal) && RepairAfter(t,a) != a.live
  ensures !RepairWrite(t,a) ==> RepairAfter(t,a) == a.live
{}

// A reservation never regresses, even after an older worker retries.
// Once the reservation is visible an older worker cannot write a page.
lemma RepairReservation(t: RepairTable, a: RepairAttempt, version: int)
  ensures RepairRefused(a.started,version) <==> a.started.RepairSome? && a.started.value > version
  ensures !RepairRefused(RepairReserve(a.started,version),version) <==> !RepairRefused(a.started,version)
  ensures var started := RepairReserve(a.started,version);
    started.RepairSome? && started.value >= version &&
    (a.started.RepairSome? ==> started.value >= a.started.value) &&
    RepairReserve(started,version) == started
  ensures a.version < version ==>
    !RepairWrite(t,a.(started := RepairReserve(a.started,version)))
{
  RepairCompareSwap(t,a.(started := RepairReserve(a.started,version)));
}

// On restart a fresh read uses the same deterministic normalization for
// an unchanged raw path. No fixed-point property of the key is necessary.
lemma RepairReplay(t: RepairTable, r: RepairRow, goal: RepairOpt, version: int)
  ensures var first := RepairAttempt(r,goal,true,r,RepairSome(version),RepairNone,version);
    var after := RepairAfter(t,first);
    RepairEligible(t,r) ==>
      after.key == (if goal == RepairNone then r.key else goal) &&
      !RepairCandidate(RepairAttempt(after,goal,true,after,RepairSome(version),RepairNone,version))
{
  RepairCompareSwap(t,RepairAttempt(r,goal,true,r,RepairSome(version),RepairNone,version));
}

ghost function RepairChanges(xs: seq<RepairAttempt>): nat {
  if |xs| == 0 then 0 else RepairChanges(xs[1..]) + (if RepairCandidate(xs[0]) then 1 else 0)
}

ghost function RepairWritten(t: RepairTable, xs: seq<RepairAttempt>): nat {
  if |xs| == 0 then 0 else RepairWritten(t,xs[1..]) + (if RepairWrite(t,xs[0]) then 1 else 0)
}

ghost predicate RepairMiss(t: RepairTable, xs: seq<RepairAttempt>) {
  exists a :: a in xs && RepairCandidate(a) && !RepairWrite(t,a)
}

ghost predicate RepairNotify(t: RepairTable, xs: seq<RepairAttempt>) {
  @TRANSACT@ && @CONFLICT@
}

lemma RepairPage(t: RepairTable, xs: seq<RepairAttempt>)
  ensures RepairWritten(t,xs) <= RepairChanges(xs) <= |xs|
  ensures RepairWritten(t,xs) < RepairChanges(xs) <==> RepairMiss(t,xs)
  ensures RepairNotify(t,xs) <==> RepairMiss(t,xs)
  ensures !(@TRANSACT@) ==> RepairChanges(xs) == 0
  decreases |xs|
{
  if |xs| > 0 {
    RepairPage(t,xs[1..]);
    assert xs == [xs[0]] + xs[1..];
    assert RepairMiss(t,xs) <==> (RepairCandidate(xs[0]) && !RepairWrite(t,xs[0])) || RepairMiss(t,xs[1..]);
  }
}

datatype RepairCounts = RepairCounts(examined: nat, updated: nat, conflicted: bool)
ghost function RepairPass(t: RepairTable, pages: seq<seq<RepairAttempt>>): RepairCounts
  decreases |pages|
{
  if |pages| == 0 then RepairCounts(0,0,false) else
    var prev := RepairPass(t,pages[..|pages|-1]);
    var xs := pages[|pages|-1];
    RepairCounts(prev.examined + |xs|, prev.updated + RepairWritten(t,xs),
      if RepairNotify(t,xs) then @LATCH@ else prev.conflicted)
}

ghost function RepairUnchanged(counts: RepairCounts): int {
  @UNCHANGED@
}

ghost predicate RepairAnyMiss(t: RepairTable, pages: seq<seq<RepairAttempt>>)
  decreases |pages|
{
  |pages| > 0 && (RepairMiss(t,pages[|pages|-1]) || RepairAnyMiss(t,pages[..|pages|-1]))
}

lemma RepairHistory(t: RepairTable, pages: seq<seq<RepairAttempt>>)
  ensures var counts := RepairPass(t,pages);
    0 <= RepairUnchanged(counts) && counts.updated + RepairUnchanged(counts) == counts.examined
  ensures RepairPass(t,pages).conflicted <==> RepairAnyMiss(t,pages)
  decreases |pages|
{
  if |pages| > 0 {
    var prior := pages[..|pages|-1];
    var xs := pages[|pages|-1];
    RepairHistory(t,prior);
    RepairPage(t,xs);
  }
}

lemma RepairMissedPage(t: RepairTable, pages: seq<seq<RepairAttempt>>, i: int)
  ensures 0 <= i < |pages| && RepairMiss(t,pages[i]) ==> RepairPass(t,pages).conflicted
  decreases |pages|
{
  if 0 <= i < |pages| {
    RepairHistory(t,pages);
    if i < |pages|-1 {
      var prior := pages[..|pages|-1];
      assert prior[i] == pages[i];
      RepairMissedPage(t,prior,i);
      RepairHistory(t,prior);
    }
  }
}

// Distinguish the receipt at the startup read from the possibly newer
// receipt at the upsert. An interrupted pass cannot publish a marker.
ghost predicate RepairSkip(seen: RepairOpt, version: int) {
  @CURRENT@
}

ghost function RepairMark(seen: RepairOpt, reservation: RepairOpt, live: RepairOpt, version: int, committed: bool, conflicted: bool): RepairOpt {
  if !RepairSkip(seen,version) && !RepairRefused(reservation,version) && committed && @PUBLISH@ && (live == RepairNone || @OLDER@)
  then RepairSome(version) else live
}

lemma RepairFence(t: RepairTable, pages: seq<seq<RepairAttempt>>, seen: RepairOpt, reservation: RepairOpt, live: RepairOpt, version: int, committed: bool)
  ensures RepairSkip(seen,version) <==> seen.RepairSome? && seen.value >= version
  ensures var result := RepairMark(seen,reservation,live,version,committed,RepairPass(t,pages).conflicted);
    result == (if committed && (seen == RepairNone || seen.value < version)
      && (reservation == RepairNone || reservation.value <= version)
      && (live == RepairNone || live.value < version)
      && !RepairAnyMiss(t,pages) then RepairSome(version) else live)
  ensures !RepairSkip(seen,version) && !committed ==>
    !RepairSkip(RepairMark(seen,reservation,seen,version,committed,RepairPass(t,pages).conflicted),version)
{
  RepairHistory(t,pages);
}
