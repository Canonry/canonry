
datatype TimelineSeries = QuerySeries | ProviderSeries | ModelSeries
type TimelineCitation = s: string | s == "cited" || s == "not-cited" || s == "not-measured" witness "cited"
datatype TimelineAnswer = TimelineAnswer(runId: string, createdAt: string, location: Option<string>,
  citationState: TimelineCitation, answerMentioned: bool)
datatype TimelinePoint = TimelinePoint(runId: string, createdAt: string, citationState: string, transition: string,
  answerMentioned: bool, visibilityState: string, visibilityTransition: string, mentionState: string,
  mentionTransition: string, location: Option<string>)
datatype TimelineBaseline = TimelineBaseline(answerMentioned: bool, lastMeasured: Option<string>)
datatype TimelineHistory = TimelineHistory(slots: map<Option<string>, TimelineBaseline>, points: seq<TimelinePoint>)

// Independent specification. The place an answer counts for. An engine that
// applied its location names it on the answer. One that ignored it names none,
// and the answer counts where its run asked from (`places`), as the visibility
// report counts it. Only a run that asked from no location leaves none.
ghost function TimelinePlace(row: TimelineAnswer, places: map<string, Option<string>>): Option<string> {
  match row.location
  case Some(applied) => Some(applied)
  case None => if row.runId in places then places[row.runId] else None
}

// Select a history before interpreting either signal. The query has a single
// history. In an engine or model history the answers of runs without a place
// belong to a separate group from every named location.
ghost function TimelinePrior(xs: seq<TimelineAnswer>, places: map<string, Option<string>>, series: TimelineSeries,
                             key: Option<string>): seq<TimelineAnswer>
  decreases |xs|
{
  if |xs| == 0 then [] else
  var row := xs[|xs|-1];
  var keep := if series == QuerySeries then key.None? else TimelinePlace(row, places) == key;
  TimelinePrior(xs[..|xs|-1], places, series, key) + (if keep then [row] else [])
}

// Search backwards for the last answer with sources. The previous mention
// is always read from the final answer, even if it supplied no sources.
ghost function LastCitation(xs: seq<TimelineAnswer>): Option<string>
  decreases |xs|
{
  if |xs| == 0 then None else
  var state := xs[|xs|-1].citationState;
  if state == "not-measured" then LastCitation(xs[..|xs|-1]) else Some(state)
}

ghost function TimelineLabel(prior: Option<bool>, hit: bool, steady: string): string {
  if prior.None? then "new"
  else if prior.value == hit then steady
  else if hit then "emerging" else "lost"
}

ghost function ExpectedPoint(prior: seq<TimelineAnswer>, row: TimelineAnswer, times: map<string, string>): TimelinePoint {
  var cited := LastCitation(prior);
  var priorHit := if cited.None? then None else Some(cited.value == "cited");
  var state := row.citationState;
  var transition := if state == "not-measured" then state else TimelineLabel(priorHit, state == "cited", state);
  var mentioned := if |prior| == 0 then None else Some(prior[|prior|-1].answerMentioned);
  var legacy := if row.answerMentioned then "visible" else "not-visible";
  var canonical := if row.answerMentioned then "mentioned" else "not-mentioned";
  TimelinePoint(row.runId, if row.runId in times then times[row.runId] else row.createdAt,
    state, transition, row.answerMentioned, legacy, TimelineLabel(mentioned, row.answerMentioned, legacy),
    canonical, TimelineLabel(mentioned, row.answerMentioned, canonical), row.location)
}

lemma TimelineBaselines(xs: seq<TimelineAnswer>, times: map<string, string>, places: map<string, Option<string>>,
                        series: TimelineSeries, key: Option<string>)
  ensures var prior := TimelinePrior(xs, places, series, key);
    var slots := ComputeTransitions(xs, times, places, series).slots;
    (key in slots <==> |prior| > 0) &&
    (key in slots ==> slots[key] == TimelineBaseline(prior[|prior|-1].answerMentioned, LastCitation(prior)))
  ensures var measured := LastCitation(TimelinePrior(xs, places, series, key));
    measured == None || measured == Some("cited") || measured == Some("not-cited")
  decreases |xs|
{
  if |xs| > 0 {
    var before := xs[..|xs|-1];
    TimelineBaselines(before, times, places, series, key);
    var row := xs[|xs|-1];
    if (if series == QuerySeries then key.None? else TimelinePlace(row, places) == key) {
      var prior := TimelinePrior(before, places, series, key);
      var next := TimelinePrior(xs, places, series, key);
      assert next == prior + [row];
      assert next[..|next|-1] == prior;
      assert next[|next|-1] == row;
      assert LastCitation(next) == (if row.citationState == "not-measured" then LastCitation(prior) else Some(row.citationState));
      if |prior| == 0 {
        assert LastCitation(prior) == None;
      }
    } else {
      assert TimelinePrior(xs, places, series, key) == TimelinePrior(before, places, series, key);
    }
  }
}

// No point can be lost or duplicated. Relate every output position to the
// prefix strictly before that position, including repeated rows and IDs.
lemma TimelinePoints(xs: seq<TimelineAnswer>, times: map<string, string>, places: map<string, Option<string>>,
                     series: TimelineSeries, i: nat)
  ensures |ComputeTransitions(xs, times, places, series).points| == |xs|
  ensures i < |xs| ==>
    (var key := if series == QuerySeries then None else TimelinePlace(xs[i], places);
     ComputeTransitions(xs, times, places, series).points[i] ==
       ExpectedPoint(TimelinePrior(xs[..i], places, series, key), xs[i], times))
  decreases |xs|
{
  if |xs| > 0 {
    var before := xs[..|xs|-1];
    TimelinePoints(before, times, places, series, i);
    if i == |before| {
      var key := if series == QuerySeries then None else TimelinePlace(xs[i], places);
      TimelineBaselines(before, times, places, series, key);
    } else if i < |before| {
      assert before[..i] == xs[..i];
    }
  }
}

// Arbitrary insertions, removals or changes in all other places, even by
// answers that name no location, cannot change the next point for this place.
// The empty place of runs that asked from no location is one of them.
lemma TimelineScopes(xs: seq<TimelineAnswer>, ys: seq<TimelineAnswer>, row: TimelineAnswer,
                     times: map<string, string>, places: map<string, Option<string>>, series: TimelineSeries)
  ensures |ComputeTransitions(xs + [row], times, places, series).points| > |xs|
  ensures |ComputeTransitions(ys + [row], times, places, series).points| > |ys|
  ensures var key := TimelinePlace(row, places);
    series != QuerySeries && TimelinePrior(xs, places, series, key) == TimelinePrior(ys, places, series, key)
    ==> ComputeTransitions(xs + [row], times, places, series).points[|xs|] ==
        ComputeTransitions(ys + [row], times, places, series).points[|ys|]
{
  TimelinePoints(xs + [row], times, places, series, |xs|);
  TimelinePoints(ys + [row], times, places, series, |ys|);
  assert (xs + [row])[..|xs|] == xs;
  assert (ys + [row])[..|ys|] == ys;
}
