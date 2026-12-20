
// Input strings have been trimmed, source counts come from sourcesOf.
// Position distinguishes equal snapshots, including repeated source-only rows.
datatype LandscapeInput = LandscapeInput(trimmed: Option<string>, sources: nat)
datatype LandscapeCounts = LandscapeCounts(answeredResults: int, sourceResults: int, missingAnswerTextResults: int)
datatype LandscapeDecision = LandscapeDecision(total: int, availability: string, reason: Option<string>, score: Option<(int, int)>)
datatype LandscapeRow = LandscapeRow(mentions: int, citations: int, answers: int, share: Option<(int, int)>)
datatype LandscapeOutput = LandscapeOutput(evidence: LandscapeCounts, credits: int, availability: string,
  reason: Option<string>, frameScore: Option<(int, int)>, project: LandscapeRow,
  pinned: LandscapeRow, observed: LandscapeRow, other: LandscapeRow)

ghost function LandscapeAnswers(xs: seq<LandscapeInput>): set<int> {
  set i: int | 0 <= i < |xs| && xs[i].trimmed != None && xs[i].trimmed != Some("")
}

ghost function LandscapeSources(xs: seq<LandscapeInput>): set<int> {
  set i: int | 0 <= i < |xs| && xs[i].sources != 0
}

lemma LandscapeCoverage(xs: seq<LandscapeInput>)
  ensures var a := LandscapeAnswers(xs); var s := LandscapeSources(xs);
    LandscapeFold(xs) == LandscapeCounts(|a|, |s|, |s - a|) && |a| + |s - a| <= |xs|
  decreases |xs|
{
  reveal LandscapeFold();
  if |xs| == 0 {
    assert LandscapeAnswers(xs) == {} && LandscapeSources(xs) == {};
  } else {
    var i := |xs| - 1;
    var prior := xs[..i];
    var a := LandscapeAnswers(prior);
    var s := LandscapeSources(prior);
    LandscapeCoverage(prior);
    assert i !in a && i !in s;
    var more := if i in LandscapeAnswers(xs) then {i} else {};
    var added := if i in LandscapeSources(xs) then {i} else {};
    assert LandscapeAnswers(xs) == a + more;
    assert LandscapeSources(xs) == s + added;
    assert LandscapeSources(xs) - LandscapeAnswers(xs) == (s - a) + (added - more);
    assert a !! more && s !! added && (s - a) !! (added - more);
  }
}

// Presence is distinct from zero credits. Pins always select exactly the
// pinned domains. Inheriting a whole-read frame preserves absent rows at zero.
lemma LandscapeSelection(pins: nat, pinned: bool, observed: bool, supplied: bool, inWhole: bool,
    mentions: nat, citations: nat)
  ensures var row := LandscapeCandidate(pins, pinned, observed, supplied, inWhole, mentions, citations);
    var selected := if pins > 0 then pinned else if supplied then inWhole else observed && mentions >= 3;
    row.Some? == selected &&
    (selected ==> row == Some(if pins == 0 && !observed then 0 else mentions))
{
}

// Keep both operands, even when distinct ratios round to the same wire value.
ghost function LandscapePercent(part: int, whole: int): Option<(int, int)> {
  if whole > 0 then Some((part, whole)) else None
}

// Arbitrary normalized row counts and selected competitor total, within the
// exact integer range in JS. A domain outside the comparison still keeps both
// counts. Pooled and explicitly blocked reads keep every count but no share.
lemma LandscapePublication(xs: seq<LandscapeInput>, project: nat, ownCitations: nat, rivals: nat,
    scoped: bool, block: Option<string>, basis: Option<string>, size: nat,
    member: bool, mentions: nat, citations: nat)
  ensures var t := LandscapeFold(xs);
    var out := LandscapeView(t, project, ownCitations, rivals, scoped, block, basis, size, member, mentions, citations);
    var answers := |LandscapeAnswers(xs)|;
    var total := project + rivals;
    var frame := basis == Some("tracked") || (basis != None && size >= 3);
    var measured := scoped && block == None && frame && answers > 0 && total > 0;
    var row := LandscapeRow(mentions, citations, answers, if measured && member then Some((mentions, total)) else None);
    out.evidence == t && out.credits == total &&
    out.availability == (if measured then "measured" else "not-measured") &&
    (out.reason == None) == measured && (block != None ==> out.reason == block) &&
    (block == None && !scoped ==> out.reason == Some("select-query-class")) &&
    out.project == LandscapeRow(project, ownCitations, answers, if measured then Some((project, total)) else None) &&
    out.frameScore == out.project.share && out.pinned == row && out.observed == row &&
    out.other == LandscapeRow(mentions, citations, answers, None)
{
  LandscapeCoverage(xs);
  publicationBlocker_ensures(scoped, basis, size, |LandscapeAnswers(xs)|, project + rivals);
}
