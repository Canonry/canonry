// Inputs are the indexes of a compiled plan and normalized query strings.
// Equal execution keys may occur on many edges. An edge's baseline target
// is arbitrary so a missing kind check cannot pass by sentinel convention.
datatype PlanUse = PlanUse(baseline: bool, target: string, execution: string, query: string)
datatype PlanNode = PlanNode(key: string, text: string, context: int)

ghost function PlanExpand(groups: seq<string>, direct: set<string>, members: map<string,set<string>>): set<string>
  decreases |groups|
{
  if |groups| == 0 then @SEED@ else
    var n := |groups|-1;
    var key := groups[n];
    var prev := PlanExpand(groups[..n], direct, members);
    if key in members then prev + (set t | t in members[key] :: @ADD@) else prev
}

ghost predicate PlanNames(groups: seq<string>, direct: set<string>, members: map<string,set<string>>, target: string) {
  target in direct || exists g :: g in groups && g in members && target in members[g]
}

lemma PlanTargetExpansion(groups: seq<string>, direct: set<string>, members: map<string,set<string>>, target: string)
  ensures target in PlanExpand(groups, direct, members) <==> PlanNames(groups, direct, members, target)
  decreases |groups|
{
  if |groups| > 0 {
    var n := |groups|-1;
    PlanTargetExpansion(groups[..n], direct, members, target);
    assert groups == groups[..n] + [groups[n]];
    assert forall g :: g in groups <==> g in groups[..n] || g == groups[n];
  }
}

ghost function PlanUsed(edges: set<PlanUse>, selected: set<string>): set<string> {
  set edge | edge in edges && @ACCEPT@ :: @PROJECT@
}

// The original position determines multiplicity. Filtering the node list
// must never bill an execution twice just because two targets selected it.
ghost predicate PlanKeep(node: PlanNode, keys: set<string>, byText: bool) {
  if byText then @TEXT@ else @NODE@
}

ghost function PlanSlice(nodes: seq<PlanNode>, keys: set<string>, byText: bool): seq<PlanNode>
  decreases |nodes|
{
  if |nodes| == 0 then [] else
    (if PlanKeep(nodes[0], keys, byText) then [nodes[0]] else []) + PlanSlice(nodes[1..], keys, byText)
}

lemma PlanMultiplicity(nodes: seq<PlanNode>, keys: set<string>, byText: bool, node: PlanNode)
  ensures multiset(PlanSlice(nodes, keys, byText))[node] ==
    (if PlanKeep(node, keys, byText) then multiset(nodes)[node] else 0)
  ensures var result := PlanSlice(nodes, keys, byText);
    !byText ==> (@EMPTY@ <==> !(exists n :: n in nodes && PlanKeep(n, keys, byText)))
  decreases |nodes|
{
  if |nodes| > 0 {
    PlanMultiplicity(nodes[1..], keys, byText, node);
    assert nodes == [nodes[0]] + nodes[1..];
    assert forall n :: n in nodes <==> n == nodes[0] || n in nodes[1..];
  }
}

// Demand an actual target edge. A baseline-only node never qualifies,
// even when the same query appears on another node in a different context.
lemma PlanTargetSlice(groups: seq<string>, direct: set<string>, members: map<string,set<string>>,
    edges: set<PlanUse>, nodes: seq<PlanNode>, node: PlanNode)
  ensures var keys := PlanUsed(edges, PlanExpand(groups, direct, members));
    var reachable := exists e ::
      e in edges && e.execution == node.key && !e.baseline && PlanNames(groups, direct, members, e.target);
    multiset(PlanSlice(nodes, keys, false))[node] == (if reachable then multiset(nodes)[node] else 0)
{
  var selected := PlanExpand(groups, direct, members);
  forall e | e in edges
    ensures e.target in selected <==> PlanNames(groups, direct, members, e.target)
  { PlanTargetExpansion(groups, direct, members, e.target); }
  var keys := PlanUsed(edges, selected);
  assert node.key in keys <==> exists e :: e in edges && e.execution == node.key && !e.baseline && e.target in selected;
  PlanMultiplicity(nodes, keys, false, node);
}

// Filtered requests can only be used as a whole. An unknown member must
// fail a mixed request even when its other members are valid.
lemma PlanUnknownKeys(groups: set<string>, direct: set<string>, knownGroups: set<string>, knownTargets: set<string>)
  ensures var badGroups := set k | k in groups && @GROUP_MISSING@;
    var badTargets := set k | k in direct && @TARGET_MISSING@;
    badGroups == groups - knownGroups && badTargets == direct - knownTargets &&
      (@UNKNOWN@ <==> !(groups <= knownGroups && direct <= knownTargets))
{
  if groups - knownGroups == {} {
    forall k | k in groups ensures k in knownGroups { assert k !in groups - knownGroups; }
  }
  if direct - knownTargets == {} {
    forall k | k in direct ensures k in knownTargets { assert k !in direct - knownTargets; }
  }
}

// The map's values are not observed, only the domain of the writes.
ghost function PlanTextIndex(nodes: seq<PlanNode>): set<string>
  decreases |nodes|
{
  if |nodes| == 0 then {} else
    var node := nodes[|nodes|-1];
    PlanTextIndex(nodes[..|nodes|-1]) + {@INDEX@}
}

lemma PlanQuerySlice(nodes: seq<PlanNode>, requested: set<string>, node: PlanNode)
  ensures var known := PlanTextIndex(nodes);
    var bad := set k | k in requested && @QUERY_MISSING@;
    known == (set n | n in nodes :: n.text) && bad == requested - known &&
      (@UNKNOWN_QUERY@ <==> !(requested <= known))
  ensures multiset(PlanSlice(nodes, requested, true))[node] ==
    (if node.text in requested then multiset(nodes)[node] else 0)
  decreases |nodes|
{
  if |nodes| > 0 {
    var n := |nodes|-1;
    PlanQuerySlice(nodes[..n], requested, node);
    assert nodes == nodes[..n] + [nodes[n]];
    assert forall x :: x in nodes <==> x in nodes[..n] || x == nodes[n];
  }
  PlanMultiplicity(nodes, requested, true, node);
}
