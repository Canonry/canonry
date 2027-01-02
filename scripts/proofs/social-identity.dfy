ghost function SocialCoverage(p: string, k: string, lowerP: string, lowerK: string): bool {
  @COVERS@
}

lemma SocialBoundary(p: string, k: string, lowerP: string, lowerK: string)
  ensures SocialCoverage(p,k,lowerP,lowerK) <==>
    p == k || (if '?' in p then lowerP == p && p == lowerK
      else p < k && k[|p|] in {'/', '?'})
{
  if p < k {
    assert k[..|p|+1] == p + [k[|p|]];
  }
  if p + "/" <= k || p + "?" <= k {
    assert p < k;
  }
}

// The match predicate has been checked on an arbitrary pattern/key pair.
// A rule carries its JS code unit length and the results for all supplied
// keys. Keeping the index also distinguishes equal-length, conflicting rules.
datatype SourceCandidate = SourceCandidate(width: nat, covers: seq<bool>)

ghost function SourceChoice(rs: seq<SourceCandidate>): int
  decreases |rs|
{
  if |rs| == 0 then -1 else
    var n := |rs|-1;
    var prior := SourceChoice(rs[..n]);
    if 0 <= prior < n && rs[n].width @SKIP@ rs[prior].width then prior
    else if true in rs[n].covers then n else prior
}

lemma MostSpecificSource(rs: seq<SourceCandidate>)
  ensures -1 <= SourceChoice(rs) < |rs|
  ensures SourceChoice(rs) == -1 <==>
    forall i :: 0 <= i < |rs| ==> true !in rs[i].covers
  ensures SourceChoice(rs) >= 0 ==> true in rs[SourceChoice(rs)].covers
  ensures forall i :: 0 <= i < |rs| && true in rs[i].covers ==>
    0 <= SourceChoice(rs) &&
    (rs[SourceChoice(rs)].width > rs[i].width ||
      (rs[SourceChoice(rs)].width == rs[i].width && SourceChoice(rs) <= i))
  decreases |rs|
{
  if |rs| > 0 {
    var n := |rs| - 1;
    var prefix := rs[..n];
    MostSpecificSource(prefix);
    assert forall i :: 0 <= i < n ==> prefix[i] == rs[i];
  }
}
