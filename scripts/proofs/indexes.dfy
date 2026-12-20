
// Keys are arbitrary equality classes under SameValueZero. Values stand for
// the full source row or its projected field. No uniqueness assumption.
datatype IndexEntry = IndexEntry(indexKey: int, projected: int)

ghost function LookupIndex(rows: seq<IndexEntry>): map<int,int>
  decreases |rows|
{
  if |rows| == 0 then map[] else
    var n := |rows|-1;
    LookupIndex(rows[..n])[rows[n].indexKey := rows[n].projected]
}

ghost function DistinctIndex(rows: seq<IndexEntry>): seq<int>
  decreases |rows|
{
  if |rows| == 0 then [] else
    var n := |rows|-1;
    var k := rows[n].indexKey;
    var seen := DistinctIndex(rows[..n]);
    if k in seen then seen else seen + [k]
}

lemma IndexMembership(rows: seq<IndexEntry>, key: int)
  ensures key in LookupIndex(rows) <==> key in DistinctIndex(rows)
  ensures key in LookupIndex(rows) <==> exists i :: 0 <= i < |rows| && rows[i].indexKey == key
  ensures key in LookupIndex(rows) ==>
    exists i :: (0 <= i < |rows| &&
      rows[i].indexKey == key && rows[i].projected == LookupIndex(rows)[key] &&
      (forall j :: i < j < |rows| ==> rows[j].indexKey != key))
  decreases |rows|
{
  if |rows| > 0 {
    var n := |rows|-1;
    var prefix := rows[..n];
    IndexMembership(prefix, key);
    if rows[n].indexKey == key {
      assert rows[n].projected == LookupIndex(rows)[key];
    } else if key in LookupIndex(prefix) {
      var i :| 0 <= i < n && prefix[i].indexKey == key &&
        prefix[i].projected == LookupIndex(prefix)[key] &&
        (forall j :: i < j < n ==> prefix[j].indexKey != key);
      assert rows[i] == prefix[i];
      forall j | i < j < |rows|
        ensures rows[j].indexKey != key
      { if j < n { assert rows[j] == prefix[j]; } }
    } else {
      forall i | 0 <= i < |rows|
        ensures rows[i].indexKey != key
      { if i < n { assert rows[i] == prefix[i]; } }
    }
  }
}

lemma IndexCardinality(rows: seq<IndexEntry>)
  ensures |DistinctIndex(rows)| == |LookupIndex(rows)| <= |rows|
  ensures forall i,j :: 0 <= i < j < |DistinctIndex(rows)| ==>
    DistinctIndex(rows)[i] != DistinctIndex(rows)[j]
  decreases |rows|
{
  if |rows| > 0 {
    var n := |rows|-1;
    var prefix := rows[..n];
    var key := rows[n].indexKey;
    IndexCardinality(prefix);
    IndexMembership(prefix, key);
    assert LookupIndex(rows).Keys == LookupIndex(prefix).Keys + {key};
    if key !in DistinctIndex(prefix) {
      forall i,j | 0 <= i < j < |DistinctIndex(rows)|
        ensures DistinctIndex(rows)[i] != DistinctIndex(rows)[j]
      {
        assert DistinctIndex(rows)[i] == DistinctIndex(prefix)[i];
        if j < |DistinctIndex(prefix)| {
          assert DistinctIndex(rows)[j] == DistinctIndex(prefix)[j];
        }
      }
    }
  }
}

lemma IndexFirstAppearance(rows: seq<IndexEntry>, i: int)
  ensures 0 <= i < |rows| && (forall j :: 0 <= j < i ==> rows[j].indexKey != rows[i].indexKey) ==>
    |LookupIndex(rows[..i])| < |DistinctIndex(rows)| &&
      DistinctIndex(rows)[|LookupIndex(rows[..i])|] == rows[i].indexKey
  decreases |rows|
{
  if 0 <= i < |rows| && (forall j :: 0 <= j < i ==> rows[j].indexKey != rows[i].indexKey) {
    var n := |rows|-1;
    var prefix := rows[..n];
    if i < n {
      IndexFirstAppearance(prefix, i);
      assert prefix[..i] == rows[..i];
    } else {
      IndexMembership(prefix, rows[i].indexKey);
      IndexCardinality(prefix);
      forall j | 0 <= j < i
        ensures prefix[j].indexKey != rows[i].indexKey
      { assert prefix[j] == rows[j]; }
    }
  }
}
