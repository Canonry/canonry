
// Duplicated provider answers or repeated domains may only add evidence.
// A stale domain on an answer without a source measurement cannot do so.
datatype RivalRow = RivalRow(answer: AnswerRow, domains: Option<set<string>>)
datatype RivalSweep = RivalSweep(location: Nullish<string>, snapshots: set<RivalRow>)
datatype RivalChange = RivalChange(query: string, domain: string)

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

// Arbitrary keys include tuples that do not correspond to any snapshot.
ghost predicate RivalOrigin(run: RivalSweep, domain: string, key: AnswerKey) {
  exists row :: row in run.snapshots && RivalKey(row) == key &&
    row.answer.cited.Some? && row.domains.Some? && domain in row.domains.value
}

lemma RivalOrigins(now: RivalSweep, prior: RivalSweep, tracked: set<string>, domain: string, k: AnswerKey)
  ensures RivalGain(now, prior, tracked, domain, k).Some? ==> RivalOrigin(now, domain, k)
  ensures RivalLoss(now, prior, tracked, domain, k).Some? ==> RivalOrigin(prior, domain, k)
{
}

lemma RivalMovements(now: RivalSweep, prior: RivalSweep, r: AnswerRow, tracked: set<string>, domain: string)
  ensures var key := queryLocationKey(r);
    var scope := ObservedLocation(now.location) == ObservedLocation(prior.location) && domain in tracked && r.query != "";
    var gained := RivalGain(now, prior, tracked, domain, key);
    var lost := RivalLoss(now, prior, tracked, domain, key);
    var event := Some(RivalChange(r.query, domain));
    gained == (if scope && RivalMeasured(prior, r) && !RivalCited(prior, r, domain) && RivalCited(now, r, domain)
               then event else None) &&
    lost == (if scope && RivalMeasured(now, r) && !RivalCited(now, r, domain) && RivalCited(prior, r, domain)
             then event else None) &&
    (lost.None? || gained.None?)
{
  RivalCoverage(now, r);
  RivalCoverage(prior, r);
  RivalMembership(now, r, tracked, domain);
  RivalMembership(prior, r, tracked, domain);
}

// RunData has one location per sweep. Within that scope, even colliding
// provider answers cannot emit the same query and domain under two keys.
lemma RivalUnique(now: RivalSweep, prior: RivalSweep, tracked: set<string>, domain: string, a: AnswerKey, b: AnswerKey)
  ensures var event := RivalGain(now, prior, tracked, domain, a);
    event.Some? && event == RivalGain(now, prior, tracked, domain, b) &&
    (forall row :: row in now.snapshots ==> ObservedLocation(row.answer.location) == ObservedLocation(now.location))
    ==> a == b
{
  RivalOrigins(now, prior, tracked, domain, a);
  RivalOrigins(now, prior, tracked, domain, b);
  if RivalOrigin(now, domain, a) && RivalOrigin(now, domain, b) {
    var first :| first in now.snapshots && RivalKey(first) == a;
    var other :| other in now.snapshots && RivalKey(other) == b;
    RivalMovements(now, prior, first.answer, tracked, domain);
    RivalMovements(now, prior, other.answer, tracked, domain);
    AnswerKeys(first.answer, other.answer);
  }
}
