
datatype ModelField = OmittedModel | NullModel | NamedModel(modelId: string)
datatype ModelObservation = ModelObservation(runId: string, location: Option<string>, model: ModelField)
datatype ModelHistory = ModelHistory(slots: map<Option<string>, ModelObservation>, changes: seq<ModelField>)

// JavaScript truthiness on the typed optional model field.
ghost function NonemptyModel(model: ModelField): bool {
  model.NamedModel? && model.modelId != ""
}

// Search the prefix backwards. Stop at the nearest row for this location,
// including a repeat run or a missing model, even if older models are known.
ghost function LastAtLocation(xs: seq<ModelObservation>, key: Option<string>): Option<ModelObservation>
  decreases |xs|
{
  if |xs| == 0 then None else
  var last := xs[|xs|-1];
  if last.location == key then Some(last) else LastAtLocation(xs[..|xs|-1], key)
}

ghost function ExpectedChange(xs: seq<ModelObservation>, point: ModelObservation): ModelField {
  var previous := LastAtLocation(xs, point.location);
  if previous.None? || previous.value.runId == point.runId then NullModel else
  var oldModel := previous.value.model;
  if !oldModel.NamedModel? || !point.model.NamedModel? then NullModel
  else if |oldModel.modelId| == 0 || |point.model.modelId| == 0 || oldModel.modelId == point.model.modelId then NullModel
  else NamedModel(oldModel.modelId)
}

lemma ModelBaselines(xs: seq<ModelObservation>, key: Option<string>)
  ensures var slots := ChangedModels(xs).slots;
    (if key in slots then Some(slots[key]) else None) == LastAtLocation(xs, key)
  decreases |xs|
{
  if |xs| > 0 {
    ModelBaselines(xs[..|xs|-1], key);
  }
}

// Every input position yields exactly one result in order, for arbitrary
// interleavings of runs and locations, including the unlocated group.
lemma ModelChanges(xs: seq<ModelObservation>, i: nat)
  ensures |ChangedModels(xs).changes| == |xs|
  ensures i < |xs| ==> ChangedModels(xs).changes[i] == ExpectedChange(xs[..i], xs[i])
  decreases |xs|
{
  if |xs| > 0 {
    var before := xs[..|xs|-1];
    ModelChanges(before, i);
    if i == |before| {
      ModelBaselines(before, xs[i].location);
    } else if i < |before| {
      assert before[..i] == xs[..i];
    }
  }
}
