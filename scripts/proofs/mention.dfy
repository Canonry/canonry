
// Null and absent classes use the empty tag. Prose is the set of domains
// whose compiled aliases matched the prepared answer, independent of the
// supplied project flag. Each observation has its own sequence position.
type MentionTag = tag: string | tag == "branded" || tag == "non-brand" || tag == "" witness ""
datatype MentionInput = MentionInput(tag: MentionTag, text: Option<string>, projectMentioned: bool, prose: set<string>)
datatype ShareCounts = ShareCounts(snapshotsTotal: int, snapshotsWithAnswerText: int,
  projectMentionSnapshots: int, competitorCounts: map<string, int>)
datatype ShareOperand = ShareOperand(part: int, whole: int)
datatype ShareRankingPair = ShareRankingPair(project: int, projectPart: int, projectWhole: int,
  rival: int, rivalPart: int, rivalWhole: int, projectPrecedes: bool)
datatype ShareSummary = ShareSummary(snapshotsTotal: int, snapshotsWithAnswerText: int,
  projectMentionSnapshots: int, competitorMentionSnapshots: int, combinedMentionSnapshots: int,
  ranked: bool, score: Option<ShareOperand>)
datatype ShareDisplay = ShareDisplay(scope: string, headline: ShareSummary, branded: ShareSummary,
  status: string, progress: Option<ShareOperand>, display: Option<ShareOperand>)

// Keep the operands of percentOf (verified separately over binary64) and
// unrounded division distinct. Counts use exact integers within JS safe range.
function SharePercent(part: int, whole: int): Option<ShareOperand> {
  if whole > 0 then Some(ShareOperand(part, whole)) else None
}

// The specification counts named subjects in each answer independently of
// the production algorithm that sums the Map of counts after the last row.
datatype SharePopulation = SharePopulation(rows: nat, answers: nat, project: nat, rivals: nat)

opaque ghost function ShareEvidence(xs: seq<MentionInput>, tag: MentionTag, domains: set<string>): SharePopulation
  decreases |xs|
{
  if |xs| == 0 then SharePopulation(0, 0, 0, 0) else
  var r := xs[|xs|-1];
  var prior := ShareEvidence(xs[..|xs|-1], tag, domains);
  if r.tag != tag then prior else
  if r.text == None || r.text == Some("") then prior.(rows := prior.rows + 1) else
  SharePopulation(prior.rows + 1, prior.answers + 1, prior.project + (if r.projectMentioned then 1 else 0),
    prior.rivals + |r.prose * domains|)
}

lemma MentionObservations(xs: seq<MentionInput>, tag: MentionTag, domains: set<string>, d: string)
  ensures var s := ShareEvidence(xs, tag, domains); s.project <= s.answers <= s.rows <= |xs|
  ensures domains == {} || ShareEvidence(xs, tag, domains).answers == 0 ==> ShareEvidence(xs, tag, domains).rivals == 0
  ensures d !in domains ==>
    ShareEvidence(xs, tag, domains + {d}).rivals ==
    ShareEvidence(xs, tag, domains).rivals + ShareEvidence(xs, tag, {d}).rivals
  decreases |xs|
{
  reveal ShareEvidence();
  if |xs| != 0 {
    var r := xs[|xs|-1];
    MentionObservations(xs[..|xs|-1], tag, domains, d);
    if d !in domains {
      assert r.prose * (domains + {d}) == r.prose * domains + r.prose * {d};
      assert r.prose * domains !! r.prose * {d};
    }
  }
}

lemma MentionCounts(xs: seq<MentionInput>, tag: MentionTag, domains: set<string>, d: string)
  ensures var t := MentionFold(xs, tag, domains); var s := ShareEvidence(xs, tag, domains);
    t.snapshotsTotal == s.rows && t.snapshotsWithAnswerText == s.answers &&
    t.projectMentionSnapshots == s.project && t.competitorCounts.Keys == domains &&
    (d in domains ==> t.competitorCounts[d] == ShareEvidence(xs, tag, {d}).rivals)
  decreases |xs|
{
  reveal MentionFold(), ShareEvidence();
  if |xs| != 0 {
    var r := xs[|xs|-1];
    MentionCounts(xs[..|xs|-1], tag, domains, d);
    assert r.prose * {d} == (if d in r.prose then {d} else {});
    if r.text.Some? {
      assert (|r.text.value| == 0) == (r.text == Some(""));
    }
    if d in domains { assert |domains| > 0; }
  }
}

lemma MentionTotals(xs: seq<MentionInput>, tag: MentionTag, domains: set<string>, order: seq<string>)
  ensures NoRepeats(order) && Visited(order) <= domains ==>
    ShareSum(MentionFold(xs, tag, domains), order) == ShareEvidence(xs, tag, Visited(order)).rivals
  decreases |order|
{
  reveal ShareSum();
  if |order| == 0 {
    assert Visited(order) == {};
    MentionObservations(xs, tag, {}, "");
  } else if NoRepeats(order) && Visited(order) <= domains {
    var prefix := order[..|order|-1];
    var d := order[|order|-1];
    assert order == prefix + [d];
    assert Visited(order) == Visited(prefix) + {d};
    MentionTotals(xs, tag, domains, prefix);
    MentionCounts(xs, tag, domains, d);
    MentionObservations(xs, tag, Visited(prefix), d);
  }
}

opaque ghost function ExpectedShare(s: SharePopulation, n: nat): ShareSummary {
  var total := s.project + s.rivals;
  ShareSummary(s.rows, s.answers, s.project, s.rivals, total, n > 0 && total > 0,
    if total == 0 then None else Some(ShareOperand(s.project, total)))
}

lemma MentionDenominators(xs: seq<MentionInput>, tag: MentionTag, order: seq<string>, d: string)
  ensures NoRepeats(order) ==>
    (var domains := Visited(order); var tally := MentionFold(xs, tag, domains);
     var s := ShareEvidence(xs, tag, domains); var combined := s.project + s.rivals;
     var other := ShareSum(tally, order); var count := ShareEvidence(xs, tag, {d}).rivals;
     ShareView(tally, |order|, other) == ExpectedShare(s, |order|) &&
     (d in domains ==>
       count <= s.answers && count <= other &&
       RivalShare(tally, d, other) == (if count == 0 then None else Some(ShareOperand(count, other))) &&
       RankingOperands(tally, d, RankingBase(tally, other)) ==
         ShareRankingPair(s.project, s.project, combined, count, count, combined, s.project >= count)))
{
  reveal ExpectedShare();
  var domains := Visited(order);
  MentionTotals(xs, tag, domains, order);
  MentionCounts(xs, tag, domains, d);
  if d in domains {
    MentionObservations(xs, tag, domains - {d}, d);
    assert domains - {d} + {d} == domains;
    RivalBound(xs, tag, domains, d);
  }
}

lemma RivalBound(xs: seq<MentionInput>, tag: MentionTag, domains: set<string>, d: string)
  ensures ShareEvidence(xs, tag, {d}).rivals <= ShareEvidence(xs, tag, domains).answers
  decreases |xs|
{
  reveal ShareEvidence();
  if |xs| > 0 {
    var r := xs[|xs|-1];
    assert r.prose * {d} == (if d in r.prose then {d} else {});
    assert |r.prose * {d}| <= 1;
    RivalBound(xs[..|xs|-1], tag, domains, d);
  }
}

// Any three independent populations, including empty windows, partial
// classification and project-only observations with no tracked competitors.
lemma MentionPublication(hint: Option<bool>, n: nat, a: SharePopulation, b: SharePopulation, u: SharePopulation)
  ensures var size := a.rows + b.rows + u.rows;
    var classified := hint == Some(true) || a.rows + b.rows > 0;
    var s := if classified then a else u;
    var result := SharePublish(hint, size, n, ExpectedShare(a, n), ExpectedShare(b, n), ExpectedShare(u, n));
    var rated := size > 0 && n > 0 && s.rows > 0 && s.answers > 0 && s.project + s.rivals > 0;
    var rate := if rated then Some(ShareOperand(s.project, s.project + s.rivals)) else None;
    result.scope == (if classified then "non-brand" else "pooled") &&
    result.headline == (if size > 0 && n == 0 then ExpectedShare(s, n).(score := None) else ExpectedShare(s, n)) &&
    result.branded == (if size > 0 && n == 0 then ExpectedShare(b, n).(score := None) else ExpectedShare(b, n)) &&
    result.progress == rate && result.display == rate &&
    result.status == (if size == 0 then "No data" else if n == 0 then "Add competitors"
       else if s.rows == 0 then "No non-brand queries"
       else if s.answers == 0 then (if classified then "No non-brand answers" else "No answers")
       else if s.rivals + s.project == 0 then "No mentions" else "rated")
{
  reveal SharePublish(), ExpectedShare();
}

lemma MentionPartition(xs: seq<MentionInput>, domains: set<string>)
  ensures ShareEvidence(xs, "branded", domains).rows + ShareEvidence(xs, "non-brand", domains).rows +
    ShareEvidence(xs, "", domains).rows == |xs|
  decreases |xs|
{
  reveal ShareEvidence();
  if |xs| > 0 {
    MentionPartition(xs[..|xs|-1], domains);
    var tag := xs[|xs|-1].tag;
    assert tag == "" || tag == "branded" || tag == "non-brand";
  }
}

ghost function ShareClass(xs: seq<MentionInput>, tag: MentionTag, order: seq<string>): ShareSummary {
  var tally := MentionFold(xs, tag, Visited(order));
  ShareView(tally, |order|, ShareSum(tally, order))
}

opaque ghost function FinalShare(s: SharePopulation, n: nat): ShareSummary {
  var total := s.project + s.rivals;
  ShareSummary(s.rows, s.answers, s.project, s.rivals, total, n != 0 && total > 0,
    if n == 0 || total == 0 then None else Some(ShareOperand(s.project, total)))
}

lemma PublishedPopulations(hint: Option<bool>, n: nat, a: SharePopulation, b: SharePopulation, u: SharePopulation)
  ensures (forall s :: s in {a, b, u} ==> s.project <= s.answers <= s.rows && (s.answers == 0 ==> s.rivals == 0)) ==>
    (var size := a.rows + b.rows + u.rows;
     var view := SharePublish(hint, size, n, ExpectedShare(a, n), ExpectedShare(b, n), ExpectedShare(u, n));
     var pooled := hint != Some(true) && u.rows == size;
     view.scope == (if pooled then "pooled" else "non-brand") &&
     view.headline == FinalShare(if pooled then u else a, n) &&
     view.branded == FinalShare(b, n) &&
     view.progress == view.headline.score && view.display == view.headline.score)
{
  reveal ExpectedShare(), FinalShare();
  MentionPublication(hint, n, a, b, u);
}

lemma MentionRollup(xs: seq<MentionInput>, order: seq<string>, hint: Option<bool>)
  ensures NoRepeats(order) ==>
    (var a := ShareEvidence(xs, "non-brand", Visited(order));
     var b := ShareEvidence(xs, "branded", Visited(order));
     var u := ShareEvidence(xs, "", Visited(order));
     var view := SharePublish(hint, |xs|, |order|, ShareClass(xs, "non-brand", order),
       ShareClass(xs, "branded", order), ShareClass(xs, "", order));
     var pooled := hint != Some(true) && u.rows == |xs|;
     view.scope == (if pooled then "pooled" else "non-brand") &&
     view.headline == FinalShare(if pooled then u else a, |order|) &&
     view.branded == FinalShare(b, |order|) &&
     view.progress == view.headline.score && view.display == view.headline.score)
{
  var domains := Visited(order);
  MentionPartition(xs, domains);
  MentionDenominators(xs, "non-brand", order, "");
  MentionDenominators(xs, "branded", order, "");
  MentionDenominators(xs, "", order, "");
  MentionObservations(xs, "non-brand", domains, "");
  MentionObservations(xs, "", domains, "");
  MentionObservations(xs, "branded", domains, "");
  PublishedPopulations(hint, |order|, ShareEvidence(xs, "non-brand", domains),
    ShareEvidence(xs, "branded", domains), ShareEvidence(xs, "", domains));
}
