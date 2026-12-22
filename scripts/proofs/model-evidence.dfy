
// Give the distinct trimmed names across both histories positive ranks in
// default JS string order. Zero represents null, undefined and trimmed blanks.
// The literal name "unknown" has its own positive rank like any other name.
datatype EvidenceState = UnknownEvidence | KnownEvidence(model: nat)
                       | MixedEvidence(models: seq<nat>, includesUnknown: bool)
datatype ModelComparison = ModelComparison(status: string, fromModels: seq<nat>, toModels: seq<nat>)

ghost function EvidenceStatus(e: EvidenceState): string {
  if e.KnownEvidence? then "known" else if e.UnknownEvidence? then "unknown" else "mixed"
}

// Model [...set].sort() by its canonical rank sequence. JS trim, Set and
// the native UTF-16 sort are trusted. Check the properties used below.
ghost function LeastModel(ids: set<nat>): nat
  ensures ids != {} ==> LeastModel(ids) in ids
  ensures forall k | k in ids :: LeastModel(ids) <= k
  decreases ids
{
  if ids == {} then 0 else
  var x :| x in ids;
  var rest := ids - {x};
  assert forall k | k in ids && k != x :: k in rest && LeastModel(rest) <= k;
  if rest == {} || x < LeastModel(rest) then x else LeastModel(rest)
}

ghost function OrderedModels(ids: set<nat>): seq<nat>
  ensures |OrderedModels(ids)| == |ids|
  ensures forall k :: k in OrderedModels(ids) <==> k in ids
  decreases ids
{
  if ids == {} then [] else
  var x := LeastModel(ids);
  [x] + OrderedModels(ids - {x})
}

lemma ModelOrder(ids: set<nat>)
  ensures forall i, j | 0 <= i < j < |ids| :: OrderedModels(ids)[i] < OrderedModels(ids)[j]
  decreases ids
{
  if ids != {} {
    var x := LeastModel(ids);
    var rest := ids - {x};
    ModelOrder(rest);
    forall i, j | 0 <= i < j < |ids|
      ensures OrderedModels(ids)[i] < OrderedModels(ids)[j]
    {
      assert OrderedModels(ids)[j] == OrderedModels(rest)[j-1];
      if i == 0 {
        assert OrderedModels(ids)[j] in rest;
      } else {
        assert OrderedModels(ids)[i] == OrderedModels(rest)[i-1];
      }
    }
  }
}

ghost function ModelNames(xs: seq<nat>): set<nat> {
  set k | k in xs && k != 0
}

lemma EvidenceCollection(xs: seq<nat>)
  ensures EvidenceFold(xs).0 == ModelNames(xs)
  ensures EvidenceFold(xs).1 <==> 0 in xs
  decreases |xs|
{
  if |xs| > 0 {
    var before := xs[..|xs|-1];
    EvidenceCollection(before);
    assert xs == before + [xs[|xs|-1]];
    assert forall k :: k in xs <==> k in before || k == xs[|xs|-1];
    var last := xs[|xs|-1];
    assert ModelNames(xs) == ModelNames(before) + (if last == 0 then {} else {last});
    assert (0 in xs) == (0 in before || last == 0);
  }
}

lemma ModelClassification(xs: seq<nat>)
  ensures ClassifyEvidence(xs).UnknownEvidence? <==> ModelNames(xs) == {}
  ensures ClassifyEvidence(xs).KnownEvidence? <==> |ModelNames(xs)| == 1 && 0 !in xs
  ensures var e := ClassifyEvidence(xs);
    e.KnownEvidence? ==> {e.model} == ModelNames(xs)
  ensures var e := ClassifyEvidence(xs);
    e.MixedEvidence? ==> e.models == OrderedModels(ModelNames(xs)) && e.includesUnknown == (0 in xs)
{
  EvidenceCollection(xs);
  var ids := ModelNames(xs);
  if |ids| == 1 {
    var m := OrderedModels(ids)[0];
    assert m in ids;
    assert ids == {m};
  }
}

lemma ModelStateEquality(a: EvidenceState, b: EvidenceState)
  ensures SameEvidence(a, b) <==> a == b
{
  if a.MixedEvidence? && b.MixedEvidence? && SameEvidence(a, b) {
    assert a.models == b.models;
  }
}

// A clean comparison needs all observations to name one and the same
// model. Missing data outranks even a definite model change.
lemma ModelContinuity(xs: seq<nat>, ys: seq<nat>)
  ensures CompareEvidence(xs, ys).fromModels == OrderedModels(ModelNames(xs))
  ensures CompareEvidence(xs, ys).toModels == OrderedModels(ModelNames(ys))
  ensures CompareEvidence(xs, ys).status ==
    (if xs == [] || ys == [] || 0 in xs || 0 in ys then "model-unknown"
     else if |ModelNames(xs) + ModelNames(ys)| == 1 then "included"
     else "model-discontinuous")
{
  ModelClassification(xs);
  ModelClassification(ys);
  if xs != [] && ys != [] && 0 !in xs && 0 !in ys {
    var ids := ModelNames(xs) + ModelNames(ys);
    assert xs[0] in ids && ys[0] in ids;
    if |ids| == 1 {
      assert |ids - {xs[0]}| == |ids| - 1;
      assert ids == {xs[0]};
      assert ModelNames(xs) == ids == ModelNames(ys);
    }
  }
}
