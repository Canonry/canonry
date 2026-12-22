// Inputs are the validated, trimmed tokens and the rows after WHERE.
// JS Set preserves the first occurrence of each dimension.
ghost function GAUnique(xs: seq<string>): seq<string>
  decreases |xs|
{
  if |xs| == 0 then [] else
    var previous := GAUnique(xs[..|xs|-1]);
    var k := xs[|xs|-1];
    if k in previous then previous else previous + [k]
}

ghost predicate GADistinct(xs: seq<string>) {
  forall i, j :: 0 <= i < j < |xs| ==> xs[i] != xs[j]
}

lemma GASelection(xs: seq<string>, k: string)
  ensures k in GAUnique(xs) <==> k in xs
  ensures GADistinct(GAUnique(xs))
  ensures |xs| > 0 ==> |GAUnique(xs)| > 0
  decreases |xs|
{
  if |xs| > 0 {
    var prefix := xs[..|xs|-1];
    GASelection(prefix, k);
    assert xs == prefix + [xs[|xs|-1]];
  }
}

datatype GARow = GARow(date: string, channelGroup: string, source: string, medium: string,
                       hostName: string, landingPage: string, normalized: string, hasNormalized: bool, sessions: nat)
type GAKey = map<string, string>

ghost function GAColumns(r: GARow): GAKey {
  map[@COLUMNS@]
}

// Object.fromEntries and GROUP BY have the same selected columns.
// A map with those fixed keys is isomorphic to the SQL grouping tuple.
ghost function GAProject(r: GARow, selected: seq<string>): GAKey {
  map k | k in selected && k in GAColumns(r) :: GAColumns(r)[k]
}

lemma GAProjection(r: GARow, selected: seq<string>, k: string)
  ensures k in GAColumns(r) <==> k in @DEFAULT@
  ensures k in GAProject(r, selected) <==> k in selected && k in @DEFAULT@
  ensures k in GAProject(r, selected) ==> (GAProject(r, selected)[k] ==
    (if k == "date" then r.date else if k == "channelGroup" then r.channelGroup else
     if k == "medium" then r.medium else if k == "source" then r.source else
     if k == "hostName" then r.hostName else if r.hasNormalized then r.normalized else r.landingPage))
{}

// GROUP BY generalizes over any ordering and cardinality of the input.
// Each step adds a row to exactly one selected key, including zero-count
// rows. As in SQLite, totals below require exact non-overflowing sums.
datatype GAGroup = GAGroup(key: GAKey, n: nat)
ghost function GAAdd(groups: seq<GAGroup>, key: GAKey, n: nat): seq<GAGroup> {
  if |groups| == 0 then [GAGroup(key, n)]
  else if groups[0].key == key then [GAGroup(key, groups[0].n + n)] + groups[1..]
  else [groups[0]] + GAAdd(groups[1..], key, n)
}
ghost function GAWhole(groups: seq<GAGroup>): nat {
  if |groups| == 0 then 0 else groups[0].n + GAWhole(groups[1..])
}
ghost function GAFor(groups: seq<GAGroup>, k: GAKey): nat {
  if |groups| == 0 then 0 else (if groups[0].key == k then groups[0].n else 0) + GAFor(groups[1..], k)
}
ghost function GACount(groups: seq<GAGroup>, k: GAKey): nat {
  if |groups| == 0 then 0 else (if groups[0].key == k then 1 else 0) + GACount(groups[1..], k)
}

lemma GAInsert(groups: seq<GAGroup>, key: GAKey, n: nat, k: GAKey)
  ensures GAWhole(GAAdd(groups, key, n)) == GAWhole(groups) + n
  ensures GAFor(GAAdd(groups, key, n), k) == GAFor(groups, k) + (if key == k then n else 0)
  ensures GACount(GAAdd(groups, key, n), k) == (if key == k && GACount(groups, k) == 0 then 1 else GACount(groups, k))
  decreases |groups|
{
  if |groups| > 0 && groups[0].key != key {
    GAInsert(groups[1..], key, n, k);
  }
}

ghost function GAGroups(rows: seq<GARow>, sel: seq<string>): seq<GAGroup> {
  if |rows| == 0 then []
  else GAAdd(GAGroups(rows[1..], sel), GAProject(rows[0], sel), rows[0].sessions)
}
ghost function GASessions(rows: seq<GARow>): nat {
  if |rows| == 0 then 0 else rows[0].sessions + GASessions(rows[1..])
}
ghost function GAMatching(rows: seq<GARow>, sel: seq<string>, k: GAKey): seq<GARow> {
  if |rows| == 0 then []
  else (if GAProject(rows[0], sel) == k then [rows[0]] else []) + GAMatching(rows[1..], sel, k)
}

lemma GAPartition(rows: seq<GARow>, sel: seq<string>, k: GAKey)
  ensures GAWhole(GAGroups(rows, sel)) == GASessions(rows)
  ensures GAFor(GAGroups(rows, sel), k) == GASessions(GAMatching(rows, sel, k))
  ensures GACount(GAGroups(rows, sel), k) == (if |GAMatching(rows, sel, k)| == 0 then 0 else 1)
  decreases |rows|
{
  if |rows| > 0 {
    GAPartition(rows[1..], sel, k);
    GAInsert(GAGroups(rows[1..], sel), GAProject(rows[0], sel), rows[0].sessions, k);
    var matches := GAMatching(rows, sel, k);
    if GAProject(rows[0], sel) == k {
      assert matches == [rows[0]] + GAMatching(rows[1..], sel, k);
      assert matches[1..] == GAMatching(rows[1..], sel, k);
      assert GASessions(matches) == rows[0].sessions + GASessions(matches[1..]);
    } else {
      assert matches == GAMatching(rows[1..], sel, k);
    }
  }
}
