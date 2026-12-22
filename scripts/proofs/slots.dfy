
// The key domain is the pair after normalization. A missing or blank execution
// ID has the empty string as its sentinel. No valid manifest slot has that ID.
lemma SlotIdentity(a: (string,string), b: (string,string))
  ensures FrozenSlot(a.0, a.1) == b <==> a == b
{}

lemma SlotEvidence(expected: set<(string,string)>, rows: seq<(string,string)>)
  ensures SlotFold(expected, rows) == (set k | k in expected && k.0 != "" && k in rows)
  ensures |SlotFold(expected, rows)| <= |rows|
  ensures !RejectedSlots(rows, SlotFold(expected, rows)) <==>
    (forall i | 0 <= i < |rows| :: rows[i] in expected && rows[i].0 != "" && rows[i] !in rows[..i])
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
    assert forall i | 0 <= i < n :: rows[..n][..i] == rows[..i];
    var prev := SlotFold(expected, rows[..n]);
    if row !in prev { assert |prev + {row}| == |prev| + 1; }
  }
}

lemma SlotPartition(expected: set<(string,string)>, rows: seq<(string,string)>)
  ensures var r := SlotFold(expected, rows);
    |r| + |MissingSlots(expected, r)| == |expected|
  ensures var r := SlotFold(expected, rows);
    (MissingSlots(expected, r) == {} && !RejectedSlots(rows, r)) <==>
      (|expected| == |rows| && forall k | k in expected :: k.0 != "" && k in rows)
{
  SlotEvidence(expected, rows);
  var r := SlotFold(expected, rows);
  var missing := MissingSlots(expected, r);
  assert r !! missing;
  assert r + missing == expected;
}
