import type { WebflowPublicHtmlDto, WebflowPublicMetadata, WebflowPublicSeoFinding } from '@canonry/canonry-contracts'

type HtmlEvidence = Pick<WebflowPublicHtmlDto, 'transport' | 'metadata' | 'headings' | 'images' | 'schema'>
type IndexDirective = { crawler: string | null; visibility: 'index' | 'noindex'; id: string }

export function robotsDirectives(rows: readonly WebflowPublicMetadata[]): IndexDirective[] {
  const results: IndexDirective[] = []
  for (const row of rows) {
    if (row.value === null || (row.kind !== 'robots' && row.kind !== 'x-robots-tag')) continue
    let crawler = row.kind === 'robots' && row.name !== 'robots' ? row.name : null
    for (const segment of row.value.toLowerCase().split(',')) {
      let text = segment.trim()
      // A header can prefix directives with a crawler. A known parameterized
      // directive remains a directive, including unavailable_after's date.
      const prefix = row.kind === 'x-robots-tag' && /^([\w-]+):/u.exec(text)
      if (prefix && !['unavailable_after', 'max-snippet', 'max-image-preview', 'max-video-preview'].includes(prefix[1]!)) {
        crawler = prefix[1]!
        text = text.slice(prefix[0].length).trim()
      }
      for (const token of text.split(/\s+/u)) {
        if (token === 'index' || token === 'all') results.push({ crawler, visibility: 'index', id: row.id })
        if (token === 'noindex' || token === 'none') results.push({ crawler, visibility: 'noindex', id: row.id })
      }
    }
  }
  return results
}

function conflictEvidence(directives: readonly IndexDirective[]): string[] {
  const allowed = new Set(directives.filter(row => row.visibility === 'index').map(row => row.crawler))
  const blocked = new Set(directives.filter(row => row.visibility === 'noindex').map(row => row.crawler))
  const conflicts = directives.filter(row => {
    const opposing = row.visibility === 'index' ? blocked : allowed
    return row.crawler === null ? opposing.size > 0 : opposing.has(null) || opposing.has(row.crawler)
  })
  return [...new Set(conflicts.map(row => row.id))]
}

export function webflowPublicHtmlFindings(evidence: HtmlEvidence): WebflowPublicSeoFinding[] {
  const { transport, metadata, headings, images, schema } = evidence
  const completePage = transport.coverage === 'complete' && transport.status !== null
    && transport.status >= 200 && transport.status < 204
  const findings: WebflowPublicSeoFinding[] = []
  function report(code: WebflowPublicSeoFinding['code'], evidenceIds: string[] = []) {
    // A missing element has no DOM node. The full response is the evidence for its absence.
    const ids = !evidenceIds.length && completePage && transport.contentHash ? [transport.contentHash] : evidenceIds
    findings.push({ code, source: 'server-html', evidenceIds: ids })
  }

  const titles = metadata.filter(row => row.kind === 'title')
  const descriptions = metadata.filter(row => row.kind === 'description')
  const canonical = metadata.filter(row => row.kind === 'canonical')
  const usefulTitles = titles.filter(row => row.value?.trim())
  const usefulDescriptions = descriptions.filter(row => row.value?.trim())
  const usableCanonicals = canonical.filter(row => row.resolvedUrl !== null)
  if (completePage && usefulTitles.length === 0) report('missing-title', titles.map(row => row.id))
  if (completePage && usefulDescriptions.length === 0) report('missing-description', descriptions.map(row => row.id))
  if (completePage && canonical.length === 0) report('missing-canonical')
  if (new Set(usefulTitles.map(row => row.value)).size > 1) report('conflicting-title', usefulTitles.map(row => row.id))
  if (new Set(usefulDescriptions.map(row => row.value)).size > 1) report('conflicting-description', usefulDescriptions.map(row => row.id))
  if (new Set(usableCanonicals.map(row => row.resolvedUrl)).size > 1) report('conflicting-canonical', usableCanonicals.map(row => row.id))
  const invalid = canonical.filter(row => row.resolvedUrl === null)
  if (invalid.length > 0) report('invalid-canonical', invalid.map(row => row.id))

  const indexingConflicts = conflictEvidence(robotsDirectives(metadata))
  if (indexingConflicts.length > 0) report('noindex-conflict', indexingConflicts)
  if (transport.status !== null && transport.status >= 200 && transport.status < 300) {
    if (completePage && !headings.some(heading => heading.level === 1 && heading.text)) report('missing-h1')
    for (const [index, heading] of headings.entries()) {
      const previous = index === 0 ? undefined : headings.at(index - 1)
      if (previous && heading.level > previous.level + 1) report('heading-gap', [previous.id, heading.id])
    }
    const missingAlt = images.filter(image => !image.hasAlt).map(image => image.id)
    if (missingAlt.length > 0) report('missing-image-alt', missingAlt)
  }
  if (completePage && schema.length === 0) report('missing-structured-data')
  const invalidSchema = schema.filter(block => block.state === 'invalid').map(block => block.id)
  if (invalidSchema.length > 0) report('invalid-structured-data', invalidSchema)
  return findings
}
