import type { CrawlPageObservation, SiteCrawlReport } from '@canonry/agent-readiness'

function httpAction(status: number): string {
  if (status === 401 || status === 403) return 'Check public access to the pages you want to audit.'
  if (status === 404 || status === 410) return 'Update links or sitemap entries that point to missing pages.'
  if (status === 429) return 'Wait for the site’s rate limit to reset before retrying.'
  if (status >= 500) return 'Check the site’s server logs and retry once it responds normally.'
  return 'Check the requested page addresses and the site’s HTTP response.'
}

function pageEvidence(page: CrawlPageObservation): string | null {
  if (page.state === 'robots-blocked') return 'robots.txt blocked a crawl request. Review the rules for pages you intend crawlers to visit.'
  if (page.state === 'non-html') return 'A response contained no usable HTML. Check that the homepage or sitemap leads to a public HTML page.'
  if (page.state === 'html' && page.error) return 'An HTML page could not be analyzed. Retry the audit. If it fails again, include the run ID when reporting the issue.'
  if (page.state !== 'fetch-error') return null
  switch (page.errorCode) {
    case 'TIMEOUT': return 'A page request timed out. Check the site’s response time and retry.'
    case 'BLOCKED_HOST':
    case 'BLOCKED_IP': return 'A page target was blocked by the public-address check. Verify that the intended site resolves to a public address.'
    case 'REDIRECT_LIMIT': return 'A page exceeded the redirect limit. Check its redirect chain for loops.'
    case 'BODY_TOO_LARGE': return 'A page exceeded the download size limit. Check the size of its response.'
    case 'INVALID_URL':
    case 'UNSUPPORTED_PROTOCOL': return 'A page address could not be fetched. Check the site links and sitemap for valid HTTP or HTTPS addresses.'
    default: return page.statusCode === null ? 'No HTTP status was recorded for a page request. Check that the site is reachable from the Canonry server.' : null
  }
}

/** Use only observations from this run. A mixed crawl can have more than one cause. */
export function describeUnscoredSiteAudit(
  summary: SiteCrawlReport['summary'],
  pages: CrawlPageObservation[],
  hasUrlVersions: boolean,
): string {
  const evidence = new Set<string>()
  // An approved extra site may be a valid redirect destination. The engine
  // records the specific hop it refused, including changes of port.
  const redirect = summary.warnings.find((warning) => warning.code === 'root-host-redirect')
  if (redirect || summary.terminationReason === 'root-host-redirect') {
    const from = URL.parse(redirect?.from ?? summary.rootUrl)
    const destination = redirect?.to ?? summary.finalRootUrl
    const to = destination && URL.parse(destination)
    const detail = from && to ? ` from ${from.host} to ${to.host} (${destination})` : ''
    evidence.add(`The root URL redirected off-host${detail}. Check the project domain and the homepage redirect.`)
  }

  if (hasUrlVersions) evidence.add('The crawl found alternate URLs for canonical pages. Include the canonical page addresses in the sitemap.')

  const statusesByAction = new Map<string, Set<number>>()
  for (const page of pages) {
    if (page.state === 'fetch-error' && page.statusCode !== null && page.statusCode >= 400) {
      const action = httpAction(page.statusCode)
      const statuses = statusesByAction.get(action) ?? new Set<number>()
      statuses.add(page.statusCode)
      statusesByAction.set(action, statuses)
    } else {
      const detail = pageEvidence(page)
      if (detail) evidence.add(detail)
    }
  }
  for (const [action, statuses] of statusesByAction) {
    const observed = [...statuses].sort((a, b) => a - b).map((status) => `HTTP ${status}`)
    evidence.add(`The crawler received ${observed.join(', ')}. ${action}`)
  }
  // A crawl that stopped at one of its limits before scoring a page is
  // explained by that stop, which every surface prints beside this message.
  // Homepage advice would contradict it and send the operator to the wrong fix.
  const stoppedAtLimit = !summary.complete && summary.terminationReason !== null
    && summary.terminationReason !== 'root-host-redirect'
  if (evidence.size === 0 && !stoppedAtLimit) evidence.add('Check that the homepage and sitemap lead to public HTML pages, then retry.')
  const observed = `No pages were scored (${summary.pagesObserved} observed)`
  return [stoppedAtLimit ? `${observed} before the scan stopped.` : `${observed}.`, ...evidence].join(' ')
}
