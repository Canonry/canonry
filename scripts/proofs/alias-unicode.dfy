// A sequence element is one Unicode code point. The normalized brand keys
// contain no unpaired surrogates. JS iteration and startsWith at a character
// boundary are primitives. The cursor itself counts UTF-16 code units.
type AliasPoints = seq<int>

ghost function AliasWidth(c: int): nat {
  if c > 65535 then 2 else 1
}

ghost function AliasUnits(s: AliasPoints): nat {
  if |s| == 0 then 0 else AliasWidth(s[0]) + AliasUnits(s[1..])
}

// The declarative relation allows any positions, including skipping an
// equal character. The implementation consumes the earliest match.
ghost predicate AliasEmbeds(n: AliasPoints, h: AliasPoints) {
  |n| == 0 || (|h| > 0 &&
    (AliasEmbeds(n, h[1..]) || (n[0] == h[0] && AliasEmbeds(n[1..], h[1..]))))
}

lemma AliasDropHead(n: AliasPoints, h: AliasPoints)
  ensures |n| > 0 && AliasEmbeds(n, h) ==> AliasEmbeds(n[1..], h)
  decreases |h|
{
  if |n| > 0 && AliasEmbeds(n, h) && AliasEmbeds(n, h[1..]) { AliasDropHead(n, h[1..]); }
}

// n is the unconsumed suffix. The JS loop exits immediately on matching
// the last letter, so only an empty initial needle enters with no letters.
ghost predicate AliasWalk(n: AliasPoints, h: AliasPoints, offset: nat, limit: nat)
  decreases |h|
{
  if |h| == 0 then limit == 0 else
  var advance := |n| > 0 && n[0] == h[0];
  var next := if advance then offset + AliasWidth(h[0]) else offset;
  next == limit || AliasWalk(if advance then n[1..] else n, h[1..], next, limit)
}

lemma AliasCursor(n: AliasPoints, h: AliasPoints, offset: nat, limit: nat)
  ensures offset + AliasUnits(n) == limit && (|n| > 0 || offset == 0) ==>
    (AliasWalk(n, h, offset, limit) <==> AliasEmbeds(n, h))
  decreases |h|
{
  if |n| > 0 && |h| > 0 {
    if n[0] == h[0] {
      if AliasEmbeds(n, h[1..]) { AliasDropHead(n, h[1..]); }
      if |n[1..]| > 0 {
        assert AliasUnits(n[1..]) > 0;
        AliasCursor(n[1..], h[1..], offset + AliasWidth(h[0]), limit);
      }
    } else {
      AliasCursor(n, h[1..], offset, limit);
    }
  }
}

ghost predicate AliasAbbreviation(multi: bool, core: AliasPoints, hostKey: AliasPoints, first: AliasPoints) {
  var opening := core[..if |core| < @SLICE@ then |core| else @SLICE@];
  @DECISION@
}

lemma AliasOpening(multi: bool, core: AliasPoints, hostKey: AliasPoints, first: AliasPoints)
  ensures AliasAbbreviation(multi, core, hostKey, first) <==>
    multi && |core| >= 4 && AliasEmbeds(core, hostKey) &&
    ((|hostKey| >= 4 && core[..4] == hostKey[..4]) || (|first| >= 3 && first <= hostKey))
{
  AliasCursor(core, hostKey, 0, AliasUnits(core));
}
