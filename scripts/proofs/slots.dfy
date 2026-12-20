
// The key domain is the pair after normalization. A missing or blank execution
// ID has the empty string as its sentinel. No valid manifest slot has that ID.
lemma SlotIdentity(a: (string,string), b: (string,string))
  ensures FrozenSlot(a.0, a.1) == b <==> a == b
{}

lemma SlotEvidence(expected: set<(string,string)>, rows: seq<(string,string)>)
  ensures var r := SlotFold(expected, rows);
    r.0 == (set k | k in expected && k.0 != "" && k in rows)
  ensures SlotFold(expected, rows).1 <==> exists i | 0 <= i < |rows| :: rows[i].0 == ""
  decreases |rows|
{
  reveal SlotFold();
  if |rows| > 0 {
    var n := |rows|-1;
    var row := rows[n];
    SlotEvidence(expected, rows[..n]);
    SlotIdentity(row, row);
    assert rows == rows[..n] + [row];
    assert forall k :: (k in rows <==> k in rows[..n] || k == row);
    if row.0 == "" { assert rows[n].0 == ""; }
  }
}

lemma SlotPartition(expected: set<(string,string)>, rows: seq<(string,string)>)
  ensures var r := SlotFold(expected, rows);
    |r.0| + |MissingSlots(expected, r.0)| == |expected|
  ensures var r := SlotFold(expected, rows);
    (MissingSlots(expected, r.0) == {} && !r.1) <==>
      (expected <= (set k | k in rows) && forall k | k in rows :: k.0 != "")
{
  SlotEvidence(expected, rows);
  var r := SlotFold(expected, rows);
  var missing := MissingSlots(expected, r.0);
  assert r.0 !! missing;
  assert r.0 + missing == expected;
  assert r.1 <==> exists k | k in rows :: k.0 == "";
}
