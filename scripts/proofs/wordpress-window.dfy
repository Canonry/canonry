
// A timestamp is an integer UTC millisecond plus the exact decimal left
// after its first three fractional-second digits. Digits are ASCII ranks.
ghost predicate WpDigits(s: seq<int>)
{
  forall i :: 0 <= i < |s| ==> 0 <= s[i] < 10
}

ghost function WpFraction(s: seq<int>): real
  decreases |s|
{
  if |s| == 0 then 0.0 else ((s[0] as real) + WpFraction(s[1..])) / 10.0
}

ghost predicate WpCanonical(s: seq<int>)
{
  WpDigits(s) && (|s| == 0 || s[|s|-1] != 0)
}

ghost function WpTrim(s: seq<int>): seq<int>
  decreases |s|
{
  if |s| > 0 && s[|s|-1] == 0 then WpTrim(s[..|s|-1]) else s
}

lemma WpDigitsTail(s: seq<int>)
  ensures WpDigits(s) && |s| > 0 ==> WpDigits(s[1..])
  ensures WpCanonical(s) && |s| > 0 ==> WpCanonical(s[1..])
{
  if WpDigits(s) && |s| > 0 {
    forall i | 0 <= i < |s[1..]|
      ensures 0 <= s[1..][i] < 10
    { assert s[1..][i] == s[i+1]; }
    if |s| > 1 { assert s[1..][|s|-2] == s[|s|-1]; }
  }
}

lemma WpDigitBounds(s: seq<int>)
  ensures WpDigits(s) ==> 0.0 <= WpFraction(s) < 1.0
  ensures WpCanonical(s) && |s| > 0 ==> WpFraction(s) > 0.0
  decreases |s|
{
  if WpDigits(s) && |s| > 0 {
    WpDigitsTail(s);
    WpDigitBounds(s[1..]);
    assert 0 <= s[0] < 10;
  }
}

lemma WpTrailingZero(s: seq<int>)
  ensures WpFraction(s + [0]) == WpFraction(s)
  decreases |s|
{
  if |s| > 0 {
    assert (s + [0])[1..] == s[1..] + [0];
    WpTrailingZero(s[1..]);
  } else {
    assert s == [];
    assert [0][1..] == [];
  }
}

lemma WpNormalize(s: seq<int>)
  ensures WpDigits(s) ==> WpCanonical(WpTrim(s)) && WpFraction(WpTrim(s)) == WpFraction(s)
  decreases |s|
{
  if WpDigits(s) && |s| > 0 && s[|s|-1] == 0 {
    var prefix := s[..|s|-1];
    assert s == prefix + [0];
    forall i | 0 <= i < |prefix|
      ensures 0 <= prefix[i] < 10
    { assert prefix[i] == s[i]; }
    WpNormalize(prefix);
    WpTrailingZero(prefix);
  }
}

lemma WpDecimalOrder(a: seq<int>, b: seq<int>)
  ensures WpCanonical(a) && WpCanonical(b) ==>
    (LexicalCompare(a,b) < 0 <==> WpFraction(a) < WpFraction(b))
  decreases |a|
{
  if WpCanonical(a) && WpCanonical(b) {
    WpDigitBounds(a);
    WpDigitBounds(b);
    if |a| > 0 && |b| > 0 {
      WpDigitsTail(a);
      WpDigitsTail(b);
      WpDigitBounds(a[1..]);
      WpDigitBounds(b[1..]);
      if a[0] == b[0] { WpDecimalOrder(a[1..], b[1..]); }
    }
  }
}
