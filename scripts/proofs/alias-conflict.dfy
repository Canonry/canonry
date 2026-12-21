
// int sequences generalize UTF-16 code units. `wordsOnly` marks a short
// domain label (under the domain floor) checked by whole written words instead
// of key containment. The two boolean fields are the whole-word tests in each
// direction.
type AliasKey = seq<int>
datatype AliasName = AliasName(key: AliasKey, wordsOnly: bool, ab: bool, ba: bool)
datatype AliasRow = AliasRow(idx: int, owner: AliasKey, stated: bool, added: bool,
                             domains: seq<AliasName>, curated: seq<AliasName>)
datatype AliasPin = AliasPin(owner: AliasKey, names: seq<AliasName>)
datatype AliasFresh = AliasFresh(idx: int, owner: AliasKey, key: AliasKey)
datatype AliasSource = AliasNone | AliasDomain | AliasCurated
datatype AliasOutcome = AliasReject | AliasDrop | AliasRefuseAdd | AliasKeep

ghost function AliasJoin(ws: seq<AliasKey>): AliasKey {
  if |ws| == 0 then [] else ws[0] + AliasJoin(ws[1..])
}

ghost predicate AliasAt(a: AliasKey, b: AliasKey, i: int) {
  0 <= i <= |b| - |a| && b[i..i + |a|] == a
}

ghost predicate AliasContains(a: AliasKey, b: AliasKey) {
  exists i :: AliasAt(a, b, i)
}

lemma AliasPrefix(a: AliasKey, b: AliasKey, front: AliasKey)
  ensures AliasContains(a, b) ==> AliasContains(a, front + b)
{
  if AliasContains(a, b) {
    var i :| AliasAt(a, b, i);
    assert (front + b)[|front| + i..|front| + i + |a|] == b[i..i + |a|];
    assert AliasAt(a, front + b, |front| + i);
  }
}

lemma AliasReadPrefix(ws: seq<AliasKey>, cur: AliasKey, loose: bool, start: nat, end: nat,
                      keys: set<AliasKey>, cap: nat,
                      tight: nat -> bool, endsHyphen: (nat, nat) -> bool, caps: (nat, nat) -> bool)
  ensures AliasReadAt(ws, cur, loose, start, end, keys, cap, tight, endsHyphen, caps) ==>
    exists key :: key in keys && AliasContains(key, cur + AliasJoin(ws))
{
  if |ws| > 0 && AliasReadAt(ws, cur, loose, start, end, keys, cap, tight, endsHyphen, caps) {
    var nextLoose := loose || (end > start && !tight(end));
    var next := cur + ws[0];
    assert cur + AliasJoin(ws) == next + AliasJoin(ws[1..]);
    if AliasKeyCounts(next, keys, nextLoose, endsHyphen(start, end), caps(start, end)) {
      assert next in keys;
      assert (cur + AliasJoin(ws))[0..|next|] == next;
      assert AliasAt(next, cur + AliasJoin(ws), 0);
      assert AliasContains(next, cur + AliasJoin(ws));
    } else {
      AliasReadPrefix(ws[1..], next, nextLoose, start, end + 1, keys, cap, tight, endsHyphen, caps);
    }
  }
}

// This direction is independent of prefilter false negatives, short-key
// tight-join/capitals guards, and the cap.
lemma AliasReadHit(ws: seq<AliasKey>, start: nat, keys: set<AliasKey>, cap: nat,
                   tight: nat -> bool, endsHyphen: (nat, nat) -> bool, caps: (nat, nat) -> bool)
  ensures AliasReadsFrom(ws, start, keys, cap, tight, endsHyphen, caps) ==>
    exists key :: key in keys && AliasContains(key, AliasJoin(ws))
{
  if |ws| > 0 && AliasReadsFrom(ws, start, keys, cap, tight, endsHyphen, caps) {
    if AliasReadAt(ws, [], false, start, start, keys, cap, tight, endsHyphen, caps) {
      AliasReadPrefix(ws, [], false, start, start, keys, cap, tight, endsHyphen, caps);
      assert [] + AliasJoin(ws) == AliasJoin(ws);
    } else {
      AliasReadHit(ws[1..], start + 1, keys, cap, tight, endsHyphen, caps);
      var key :| key in keys && AliasContains(key, AliasJoin(ws[1..]));
      AliasPrefix(key, AliasJoin(ws[1..]), ws[0]);
    }
  }
}

// For arbitrary word breaks, crediting a non-wordsOnly key of length >=3
// forces rejection in both directions. This includes every split of a joined name.
lemma AliasSpelling(ws: seq<AliasKey>, keys: set<AliasKey>, cap: nat,
                    tight: nat -> bool, endsHyphen: (nat, nat) -> bool, caps: (nat, nat) -> bool,
                    otherWordsOnly: bool, ab: bool, ba: bool)
  ensures (forall k :: k in keys ==> |k| >= 3) && AliasReads(ws, keys, cap, tight, endsHyphen, caps) ==>
    exists k :: k in keys && AliasOverlap(k, false, AliasJoin(ws), otherWordsOnly, ab, ba)
                          && AliasOverlap(AliasJoin(ws), otherWordsOnly, k, false, ba, ab)
{
  if (forall k :: k in keys ==> |k| >= 3) && AliasReads(ws, keys, cap, tight, endsHyphen, caps) {
    AliasReadHit(ws, 0, keys, cap, tight, endsHyphen, caps);
    var k :| k in keys && AliasContains(k, AliasJoin(ws));
    assert AliasFound(k, false, AliasJoin(ws), ab);
  }
}

lemma AliasShort(a: AliasKey, aWordsOnly: bool, b: AliasKey, bWordsOnly: bool, ab: bool, ba: bool)
  ensures |a| == 0 ==> !AliasFound(a, aWordsOnly, b, ab)
  ensures (0 < |a| < 3 || (|a| > 0 && aWordsOnly)) ==> (AliasFound(a, aWordsOnly, b, ab) <==> ab)
  ensures |a| >= 3 && !aWordsOnly ==> (AliasFound(a, aWordsOnly, b, ab) <==> AliasContains(a, b))
  ensures AliasOverlap(a, aWordsOnly, b, bWordsOnly, ab, ba) == AliasOverlap(b, bWordsOnly, a, aWordsOnly, ba, ab)
  ensures |a| >= 3 && !aWordsOnly && |b| >= 3 && !bWordsOnly ==>
    (AliasOverlap(a, aWordsOnly, b, bWordsOnly, ab, ba) <==> AliasContains(a, b) || AliasContains(b, a))
{}

lemma AliasSelection(a: AliasKey, xs: seq<AliasName>)
  ensures |a| >= 3 ==> (AliasAny(a, xs) <==>
    exists b :: b in xs && AliasOverlap(a, false, b.key, b.wordsOnly, b.ab, b.ba))
{
  if |a| >= 3 && (exists b :: b in xs && b.key == a) {
    var b :| b in xs && b.key == a;
    assert b.key[0..|a|] == a;
    assert AliasAt(a, b.key, 0);
    assert AliasContains(a, b.key);
    assert AliasFound(a, false, b.key, b.ab);
    assert AliasOverlap(a, false, b.key, b.wordsOnly, b.ab, b.ba);
  }
}

ghost function AliasBlocked(a: AliasKey, idx: int, owner: AliasKey, explicit: bool, rows: seq<AliasRow>): seq<AliasRow> {
  if |rows| == 0 then [] else
  (if AliasBlock(a, idx, owner, explicit, rows[0]) then [rows[0]] else []) +
    AliasBlocked(a, idx, owner, explicit, rows[1..])
}

lemma AliasBlockedAdds(a: AliasKey, idx: int, owner: AliasKey, explicit: bool, rows: seq<AliasRow>, r: AliasRow)
  ensures r in AliasBlocked(a, idx, owner, explicit, rows) <==>
    r in rows && !explicit && r.idx != idx && r.owner != owner && r.added && AliasAny(a, r.domains)
{
  if |rows| > 0 {
    assert rows == [rows[0]] + rows[1..];
    AliasBlockedAdds(a, idx, owner, explicit, rows[1..], r);
  }
}

// For length-qualified aliases, every blocked add takes priority over
// project claims and existing list conflicts. Same-owner rows never count.
lemma AliasManual(a: AliasKey, idx: int, owner: AliasKey, explicit: bool, rows: seq<AliasRow>,
                  pins: seq<AliasPin>, project: seq<AliasName>)
  ensures AliasDecision(a, idx, owner, explicit, rows, pins, project) == AliasRefuseAdd <==>
    !explicit && (exists r :: r in rows && r.idx != idx && r.owner != owner && r.added && AliasAny(a, r.domains))
  ensures AliasDecision(a, idx, owner, explicit, rows, pins, project) == AliasKeep <==>
    !AliasAny(a, project) &&
    (forall r :: r in rows && r.idx != idx && r.owner != owner ==>
      !AliasAny(a, r.domains) && (!(explicit || !r.stated) || !AliasAny(a, r.curated))) &&
    (forall p :: p in pins && p.owner != owner ==> !AliasAny(a, p.names))
  ensures AliasDecision(a, idx, owner, explicit, rows, pins, project) == AliasReject ==> explicit
  ensures AliasDecision(a, idx, owner, explicit, rows, pins, project) == AliasDrop ==> !explicit
{
  var blocked := AliasBlocked(a, idx, owner, explicit, rows);
  if |blocked| > 0 {
    var r := blocked[0];
    assert r in blocked;
    AliasBlockedAdds(a, idx, owner, explicit, rows, r);
    assert AliasKind(a, idx, owner, explicit, r) == AliasDomain;
  } else if !explicit && (exists r :: r in rows && r.idx != idx && r.owner != owner && r.added && AliasAny(a, r.domains)) {
    var r :| r in rows && r.idx != idx && r.owner != owner && r.added && AliasAny(a, r.domains);
    AliasBlockedAdds(a, idx, owner, explicit, rows, r);
    assert r in blocked;
  }
}

// Both plans must reject the same project, pin and foreign curated/domain
// claims. The auto policy additionally gates blocks and own-name matches.
lemma AliasAutoPolicy(a: AliasKey, idx: int, owner: AliasKey, stored: bool, blocked: bool, own: bool, ownPin: bool,
                      rows: seq<AliasRow>, pins: seq<AliasPin>, project: seq<AliasName>)
  ensures AliasAutoEligible(a, idx, owner, stored, blocked, own, ownPin, project, rows, pins) <==>
    !blocked && !own && (stored || !ownPin) && AliasDecision(a, idx, owner, true, rows, pins, project) == AliasKeep
{
  AliasManual(a, idx, owner, true, rows, pins, project);
}

lemma AliasAutoPair(x: AliasFresh, y: AliasFresh, xs: seq<AliasFresh>)
  ensures x in xs && y in xs && x.idx != y.idx && x.owner != y.owner && |x.key| >= 4 && |y.key| >= 4 &&
          (AliasContains(x.key, y.key) || AliasContains(y.key, x.key)) ==>
          !AliasAccepted(x, xs) && !AliasAccepted(y, xs)
  ensures (forall z :: z in xs ==> z.owner == x.owner) ==> AliasAccepted(x, xs)
  ensures |x.key| >= 4 && (forall z :: z in xs ==> |z.key| >= 4) ==>
    (AliasAccepted(x, xs) <==> (forall z :: z in xs && z.owner != x.owner && z.idx != x.idx ==>
      !AliasContains(z.key, x.key) && !AliasContains(x.key, z.key)))
{
  AliasShort(x.key, false, y.key, false, false, false);
}

// The same reader walks all accepted aliases. For any spelling of an identity,
// no complete-word match can credit a conflicting non-wordsOnly identity, and
// an accepted curated alias of length >=3 can never be read in any spelling of
// a conflicting identity (including wordsOnly domain labels). Short and
// wordsOnly exceptions stay with AliasShort.
lemma AliasIsolation(a: AliasKey, b: AliasName, idx: int, owner: AliasKey, explicit: bool,
                     rows: seq<AliasRow>, pins: seq<AliasPin>, project: seq<AliasName>,
                     ws: seq<AliasKey>, cap: nat,
                     tight: nat -> bool, endsHyphen: (nat, nat) -> bool, caps: (nat, nat) -> bool)
  ensures (|a| >= 3 && |b.key| >= 3 &&
    AliasDecision(a, idx, owner, explicit, rows, pins, project) == AliasKeep &&
    (b in project ||
     (exists p :: p in pins && p.owner != owner && b in p.names) ||
     (exists r :: r in rows && r.idx != idx && r.owner != owner &&
                  (b in r.domains || ((explicit || !r.stated) && b in r.curated))))) ==>
    ((!b.wordsOnly && AliasJoin(ws) == a) ==> !AliasReads(ws, {b.key}, cap, tight, endsHyphen, caps)) &&
    (AliasJoin(ws) == b.key ==> !AliasReads(ws, {a}, cap, tight, endsHyphen, caps))
{
  AliasManual(a, idx, owner, explicit, rows, pins, project);
  AliasSpelling(ws, {a}, cap, tight, endsHyphen, caps, b.wordsOnly, b.ab, b.ba);
  AliasSpelling(ws, {b.key}, cap, tight, endsHyphen, caps, false, b.ba, b.ab);
  if |a| >= 3 && AliasDecision(a, idx, owner, explicit, rows, pins, project) == AliasKeep {
    if b in project {
      AliasSelection(a, project);
      assert !AliasOverlap(a, false, b.key, b.wordsOnly, b.ab, b.ba);
    }
    if exists p :: p in pins && p.owner != owner && b in p.names {
      var p :| p in pins && p.owner != owner && b in p.names;
      AliasSelection(a, p.names);
      assert !AliasOverlap(a, false, b.key, b.wordsOnly, b.ab, b.ba);
    }
    if exists r :: r in rows && r.idx != idx && r.owner != owner &&
                  (b in r.domains || ((explicit || !r.stated) && b in r.curated)) {
      var r :| r in rows && r.idx != idx && r.owner != owner &&
               (b in r.domains || ((explicit || !r.stated) && b in r.curated));
      AliasSelection(a, r.domains);
      AliasSelection(a, r.curated);
      assert !AliasOverlap(a, false, b.key, b.wordsOnly, b.ab, b.ba);
    }
  }
}

// Each row represents the observed JS projections of one input. The
// abstract functions need no relationship between lowercase and brand key.
datatype AliasInput = AliasInput(isString: bool, trimmed: AliasKey, folded: AliasKey, brand: AliasKey)

ghost function AliasFirst(xs: seq<AliasInput>, key: AliasKey, blocked: set<AliasKey>): seq<AliasInput> {
  if |xs| == 0 then [] else
  var x := xs[0];
  if x.isString && |x.trimmed| != 0 && x.folded == key && x.brand !in blocked then [x]
  else AliasFirst(xs[1..], key, blocked)
}

ghost predicate AliasHasFold(xs: seq<AliasInput>, key: AliasKey) {
  exists r :: r in xs && r.folded == key
}

ghost function AliasMatchesFold(xs: seq<AliasInput>, key: AliasKey): seq<AliasInput> {
  if |xs| == 0 then [] else (if xs[0].folded == key then [xs[0]] else []) + AliasMatchesFold(xs[1..], key)
}

// For any comparison key, normalization emits exactly one row iff an
// eligible row exists. The emitted spelling is the first eligible one.
lemma AliasFirstWins(xs: seq<AliasInput>, seen: set<AliasKey>, key: AliasKey)
  ensures AliasMatchesFold(AliasUnique(xs, seen), key) ==
    (if key in seen then [] else AliasFirst(xs, key, {}))
  ensures AliasFirst(AliasUnique(xs, seen), key, {}) == AliasMatchesFold(AliasUnique(xs, seen), key)
  ensures AliasHasFold(AliasUnique(xs, seen), key) <==> AliasMatchesFold(AliasUnique(xs, seen), key) != []
{
  if |xs| > 0 {
    var x := xs[0];
    AliasFirstWins(xs[1..], seen, key);
    AliasFirstWins(xs[1..], seen + {x.folded}, key);
    var rest := AliasUnique(xs[1..], seen + {x.folded});
    assert ([x] + rest)[1..] == rest;
    assert AliasHasFold([x] + rest, key) <==> x.folded == key || AliasHasFold(rest, key);
  }
}

lemma AliasConcat(xs: seq<AliasInput>, ys: seq<AliasInput>, key: AliasKey)
  ensures AliasFirst(xs + ys, key, {}) ==
    (if AliasFirst(xs, key, {}) != [] then AliasFirst(xs, key, {}) else AliasFirst(ys, key, {}))
{
  if |xs| > 0 {
    assert (xs + ys)[1..] == xs[1..] + ys;
    AliasConcat(xs[1..], ys, key);
  } else {
    assert xs + ys == ys;
  }
}

lemma AliasAllowedFirst(xs: seq<AliasInput>, blocked: set<AliasKey>, key: AliasKey)
  ensures AliasFirst(AliasAllowed(xs, blocked), key, {}) == AliasFirst(xs, key, blocked)
  ensures !(exists x :: x in xs && x.isString) ==> AliasFirst(xs, key, blocked) == []
{
  if |xs| > 0 {
    var rest := AliasAllowed(xs[1..], blocked);
    assert [] + rest == rest;
    assert ([xs[0]] + rest)[1..] == rest;
    assert ([xs[0]] + rest)[0] == xs[0];
    assert xs == [xs[0]] + xs[1..];
    AliasAllowedFirst(xs[1..], blocked, key);
  }
}

lemma AliasDisplayedFirst(xs: seq<AliasInput>, curated: seq<AliasInput>, key: AliasKey)
  ensures AliasMatchesFold(AliasDisplayed(xs, curated), key) ==
    (if AliasHasFold(curated, key) then [] else AliasMatchesFold(xs, key))
{
  if |xs| > 0 {
    var rest := AliasDisplayed(xs[1..], curated);
    assert [] + rest == rest;
    assert ([xs[0]] + rest)[1..] == rest;
    assert ([xs[0]] + rest)[0] == xs[0];
    AliasDisplayedFirst(xs[1..], curated, key);
  }
}

lemma AliasPrecedence(manual: seq<AliasInput>, incoming: seq<AliasInput>, blocked: set<AliasKey>, key: AliasKey)
  ensures AliasMatchesFold(AliasMerge(manual, incoming, blocked), key) ==
    (if AliasFirst(manual, key, {}) != [] then AliasFirst(manual, key, {}) else AliasFirst(incoming, key, blocked))
  ensures AliasMatchesFold(AliasDisplayed(AliasMerge(manual, incoming, blocked), AliasUnique(manual, {})), key) ==
    (if AliasFirst(manual, key, {}) != [] then [] else AliasFirst(incoming, key, blocked))
{
  var curated := AliasUnique(manual, {});
  var allowed := AliasAllowed(incoming, blocked);
  AliasFirstWins(manual, {}, key);
  AliasAllowedFirst(incoming, blocked, key);
  AliasConcat(curated, allowed, key);
  AliasFirstWins(curated + allowed, {}, key);
  AliasDisplayedFirst(AliasMerge(manual, incoming, blocked), curated, key);
}
