
// Duplicated provider answers or repeated domains may only add evidence.
// A stale domain on an answer without a source measurement cannot do so.
datatype RivalRow = RivalRow(answer: AnswerRow, domains: Option<set<string>>)
datatype RivalSweep = RivalSweep(location: Nullish<string>, snapshots: set<RivalRow>)
datatype RivalChange = RivalChange(query: string, domain: string)
datatype RivalPlan = RivalPlan(known: set<string>, ready: map<AnswerKey, string>)
datatype RivalLog = RivalLog(known: set<string>, events: multiset<RivalChange>)

function RivalKey(row: RivalRow): AnswerKey { queryLocationKey(row.answer) }

ghost predicate RivalMeasured(run: RivalSweep, r: AnswerRow) {
  exists row :: row in run.snapshots && SameBasket(row.answer, r) && row.answer.cited.Some?
}

ghost predicate RivalCited(run: RivalSweep, r: AnswerRow, domain: string) {
  exists row :: row in run.snapshots && SameBasket(row.answer, r) && row.answer.cited.Some? &&
    row.domains.Some? && domain in row.domains.value
}

lemma RivalProjections(run: RivalSweep, project: RivalRow -> AnswerKey, key: AnswerKey)
  ensures (key in RivalObserved(run, project)) ==
    (exists row :: row in run.snapshots && row.answer.cited.Some? && project(row) == key)
{
}

lemma RivalCoverage(run: RivalSweep, r: AnswerRow)
  ensures (queryLocationKey(r) in RivalObserved(run, RivalKey)) ==
    RivalMeasured(run, r)
{
  RivalProjections(run, RivalKey, queryLocationKey(r));
  forall row | row in run.snapshots
    ensures (queryLocationKey(row.answer) == queryLocationKey(r)) == SameBasket(row.answer, r)
  {
    AnswerKeys(row.answer, r);
  }
}

lemma RivalMembership(run: RivalSweep, r: AnswerRow, tracked: set<string>, domain: string)
  ensures var index := RivalIndex(run, tracked, domain); var k := queryLocationKey(r);
    (k in index) == (domain in tracked && r.query != "" && RivalCited(run, r, domain)) &&
    (k in index ==> index[k] == r.query)
{
  forall row | row in run.snapshots
    ensures (queryLocationKey(row.answer) == queryLocationKey(r)) == SameBasket(row.answer, r)
  {
    AnswerKeys(row.answer, r);
  }
}

// A public change has no market dimension. A prior citation anywhere vetoes
// it, but absence counts only in a market with an actual measurement.
ghost predicate RivalAnywhere(run: RivalSweep, query: string, domain: string) {
  exists row :: row in run.snapshots && row.answer.query == query && row.answer.cited.Some? &&
    row.domains.Some? && domain in row.domains.value
}

ghost predicate RivalMatched(now: RivalSweep, prior: RivalSweep, query: string, domain: string) {
  exists row :: row in now.snapshots && row.answer.query == query && row.answer.cited.Some? &&
    row.domains.Some? && domain in row.domains.value && RivalMeasured(prior, row.answer)
}

lemma RivalOrigins(run: RivalSweep, tracked: set<string>, domain: string, query: string)
  ensures (query in RivalIndex(run, tracked, domain).Values) ==
    (domain in tracked && query != "" && RivalAnywhere(run, query, domain))
  ensures forall k | k in RivalIndex(run, tracked, domain) ::
    exists row :: row in run.snapshots && RivalKey(row) == k &&
      row.answer.cited.Some? && row.domains.Some? && domain in row.domains.value
{
  var index := RivalIndex(run, tracked, domain);
  if query in index.Values {
    var k :| k in index && index[k] == query;
    var row :| row in run.snapshots && RivalKey(row) == k &&
      row.answer.cited.Some? && row.domains.Some? && domain in row.domains.value;
    RivalMembership(run, row.answer, tracked, domain);
    assert RivalAnywhere(run, query, domain);
  }
  if domain in tracked && query != "" && RivalAnywhere(run, query, domain) {
    var row :| row in run.snapshots && row.answer.query == query && row.answer.cited.Some? &&
      row.domains.Some? && domain in row.domains.value;
    RivalMembership(run, row.answer, tracked, domain);
    assert RivalCited(run, row.answer, domain);
    assert RivalKey(row) in index && index[RivalKey(row)] == query;
  }
}

ghost predicate RivalExpected(now: RivalSweep, prior: RivalSweep, tracked: set<string>, domain: string, query: string) {
  ObservedLocation(now.location) == ObservedLocation(prior.location) && domain in tracked && query != "" &&
    RivalMatched(now, prior, query, domain) && !RivalAnywhere(prior, query, domain)
}

lemma RivalEligibility(now: RivalSweep, prior: RivalSweep, tracked: set<string>, domain: string, query: string)
  ensures var plan := RivalGain(now, prior, tracked, domain);
    (query in plan.ready.Values && query !in plan.known) == RivalExpected(now, prior, tracked, domain, query)
{
  var plan := RivalGain(now, prior, tracked, domain);
  var current := RivalIndex(now, tracked, domain);
  RivalOrigins(prior, tracked, domain, query);
  RivalOrigins(now, tracked, domain, query);
  if query in plan.ready.Values {
    var k :| k in plan.ready && plan.ready[k] == query;
    assert k in current;
    var row :| row in now.snapshots && RivalKey(row) == k &&
      row.answer.cited.Some? && row.domains.Some? && domain in row.domains.value;
    RivalMembership(now, row.answer, tracked, domain);
    RivalCoverage(prior, row.answer);
    assert RivalMatched(now, prior, query, domain);
  }
  if RivalExpected(now, prior, tracked, domain, query) {
    var row :| row in now.snapshots && row.answer.query == query && row.answer.cited.Some? &&
      row.domains.Some? && domain in row.domains.value && RivalMeasured(prior, row.answer);
    RivalMembership(now, row.answer, tracked, domain);
    RivalCoverage(prior, row.answer);
    assert RivalCited(now, row.answer, domain);
    assert RivalKey(row) in plan.ready;
  }
}

// Process eligible markets in arbitrary order. The order may even repeat
// keys, since the first eligible emission is the only one that can count.
ghost function RivalCollect(plan: RivalPlan, domain: string, order: seq<AnswerKey>): RivalLog
  decreases |order|
{
  if |order| == 0 then RivalLog(plan.known, multiset{}) else
  var before := RivalCollect(plan, domain, order[..|order|-1]);
  var k := order[|order|-1];
  if k !in plan.ready then before else RivalStep(before, plan.ready[k], domain)
}

ghost predicate RivalVisited(plan: RivalPlan, order: seq<AnswerKey>, query: string) {
  exists key :: key in order && key in plan.ready && plan.ready[key] == query
}

lemma RivalUnique(plan: RivalPlan, domain: string, order: seq<AnswerKey>, query: string)
  ensures var log := RivalCollect(plan, domain, order);
    var hit := RivalVisited(plan, order, query);
    (query in log.known) == (query in plan.known || hit) &&
    log.events[RivalChange(query, domain)] == (if hit && query !in plan.known then 1 else 0)
  decreases |order|
{
  if |order| > 0 {
    var prefix := order[..|order|-1];
    var last := order[|order|-1];
    RivalUnique(plan, domain, prefix, query);
    assert order == prefix + [last];
    assert RivalVisited(plan, order, query) == (RivalVisited(plan, prefix, query) ||
      (last in plan.ready && plan.ready[last] == query));
  }
}

lemma RivalMovements(now: RivalSweep, prior: RivalSweep, tracked: set<string>, domain: string,
                     query: string, gains: seq<AnswerKey>, losses: seq<AnswerKey>)
  ensures var g := RivalGain(now, prior, tracked, domain);
    var l := RivalLoss(now, prior, tracked, domain);
    var event := RivalChange(query, domain);
    var earned := RivalCollect(g, domain, gains).events[event];
    var dropped := RivalCollect(l, domain, losses).events[event];
    (forall k :: k in g.ready ==> k in gains) && (forall k :: k in l.ready ==> k in losses) ==>
      earned == (if RivalExpected(now, prior, tracked, domain, query) then 1 else 0) &&
      dropped == (if RivalExpected(prior, now, tracked, domain, query) then 1 else 0) &&
      earned + dropped <= 1
{
  RivalEligibility(now, prior, tracked, domain, query);
  RivalEligibility(prior, now, tracked, domain, query);
  RivalUnique(RivalGain(now, prior, tracked, domain), domain, gains, query);
  RivalUnique(RivalLoss(now, prior, tracked, domain), domain, losses, query);
}
