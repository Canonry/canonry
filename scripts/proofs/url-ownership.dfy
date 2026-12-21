// URL parts use a sequence element per UTF-16 code unit. No assumption
// about the alphabet, length or syntactic validity of a domain is needed.
ghost predicate EndsInPart(s: string, end: string) {
  |s| >= |end| && s[|s|-|end|..] == end
}

ghost predicate LabelSuffix(candidate: string, domain: string) {
  |candidate| > |domain| &&
  candidate[|candidate|-|domain|-1] == '.' &&
  candidate[|candidate|-|domain|..] == domain
}

ghost predicate PathChild(candidate: string, path: string) {
  path < candidate && candidate[|path|] == '/'
}

lemma DomainBoundary(candidate: string, domain: string)
  ensures EndsInPart(candidate, "." + domain) <==> LabelSuffix(candidate, domain)
{
  if |candidate| > |domain| {
    var i := |candidate| - |domain| - 1;
    assert candidate[i..] == [candidate[i]] + candidate[i+1..];
    assert candidate[i..][1..] == candidate[i+1..];
  }
}

lemma PageBoundary(candidate: string, path: string)
  ensures path + "/" <= candidate <==> PathChild(candidate, path)
{
  if path < candidate {
    assert candidate[..|path|+1] == path + [candidate[|path|]];
  }
  if path + "/" <= candidate { assert path < candidate; }
}

lemma OwnershipPredicates(k: string, d: string, whole: bool, subdomains: bool)
  @CONTRACTS@
{
  DomainBoundary(k, d);
  PageBoundary(k, d);
  DomainBoundary(k, "startpage.com");
  DomainBoundary(k, "qwant.com");
}

datatype ResolvedHost = Unresolved | Resolved(host: string)

lemma SitemapAuthority(project: ResolvedHost, source: ResolvedHost, k: string, d: string)
  ensures @NUMERIC@ <==> (project.Resolved? && source.Resolved? &&
    project.host != "" && project.host == source.host)
  ensures @PATH@ <==> (k == d ||
    (if |d| > 0 && d[|d|-1] == '/' then d < k else PathChild(k, d)))
{
  PageBoundary(k, d);
  if |d| > 0 { assert d[|d|-1..] == [d[|d|-1]]; }
}
