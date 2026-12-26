import {
  formatPercent,
  RatioUnits,
  SITE_CRAWL_URL_VERSION_AUDIT_STATE,
  type SiteCrawlAuditFactorDto,
  type SiteCrawlEntityMentionDto,
  type SiteCrawlPageAuditDto,
} from '@canonry/canonry-contracts'
import { useState } from 'react'
import { isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { plainFactorName } from '../../lib/audit-words.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { Button } from '../ui/button.js'

const INITIAL_WEAK_CHECKS = 3

/**
 * Where on the page another Property's name was found, in the words a page
 * editor uses. An FAQ entry's own heading is just "FAQ", as the audit engine
 * labels it; an answer names the entry it answers. A place a newer engine
 * reports is still shown, as page text.
 */
export function mentionPlace(mention: SiteCrawlEntityMentionDto): string {
  switch (mention.field) {
    case 'faq-answer': return mention.question ? `FAQ answer to “${mention.question}”` : 'FAQ answer'
    case 'faq-question': return 'FAQ'
    case 'title': return 'Title'
    case 'h1': return 'H1'
    default: return 'Page text'
  }
}

/**
 * "Worth 9.7% of the page score": a factor's share of the score as the audit
 * engine recorded it. Never built from the factor's weight, which is relative
 * (the core weights add up to 111), so a weight read as a percent overstates
 * every factor.
 */
export function factorShareOfScoreLabel(sharePct: number, of: 'page' | 'site'): string {
  return `Worth ${formatPercent(sharePct, RatioUnits.percent)} of the ${of} score`
}

function problemFindings(factor: SiteCrawlAuditFactorDto) {
  const missing = factor.findings.filter(
    finding => finding.type === 'missing' || finding.type === 'timeout' || finding.type === 'unreachable',
  )
  if (missing.length > 0) return missing
  return factor.findings.filter(finding => finding.type !== 'found')
}

function isWeakFactor(factor: SiteCrawlAuditFactorDto, focusFactor?: string): boolean {
  if (factor.applicable === false) return false
  if (factor.id === focusFactor) return true
  if (factor.status !== 'pass' || factor.score < 70) return true
  return factor.findings.some(
    finding => finding.type === 'missing' || finding.type === 'timeout' || finding.type === 'unreachable',
  )
}

function DotList({ items, quote = false }: { items: readonly string[]; quote?: boolean }) {
  return (
    <ul className="space-y-1.5">
      {items.map((item, index) => (
        <li key={`${index}-${item}`} className="relative pl-4 leading-snug [overflow-wrap:anywhere]">
          <span aria-hidden="true" className="absolute left-0 top-[0.5em] size-[5px] rounded-full bg-current opacity-65" />
          {quote ? <span data-quote="">{item}</span> : item}
        </li>
      ))}
    </ul>
  )
}

export function PageAuditEvidence({
  audit,
  isLoading,
  error,
  onRetry,
  focusFactor,
  pageUrl,
}: {
  focusFactor?: string
  audit: SiteCrawlPageAuditDto | undefined
  isLoading: boolean
  error: unknown
  onRetry: () => void
  pageUrl?: string
}) {
  if (isLoading) {
    return <p className="py-2 text-copy-14 text-secondary" role="status">Loading findings…</p>
  }
  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-3 py-2" role="alert">
        <p className="text-copy-14 text-negative">Findings could not be loaded.</p>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>Try again</Button>
      </div>
    )
  }
  if (!audit) {
    return <p className="py-2 text-copy-14 text-secondary">No findings are available for this page.</p>
  }
  if (audit.state === 'no-crawl') {
    return <p className="py-2 text-copy-14 text-secondary">No Agent Readiness audit scan is available.</p>
  }
  if (audit.state === 'details-unavailable') {
    return <p className="py-2 text-copy-14 text-secondary">This scan saved its summary, but not the findings for each page.</p>
  }
  if (audit.state === 'not-found') {
    return <p className="py-2 text-copy-14 text-secondary">This page is not present in the selected scan.</p>
  }
  if (audit.state === 'not-audited') {
    return (
      <p className="py-2 text-copy-14 text-secondary">
        {audit.auditState === SITE_CRAWL_URL_VERSION_AUDIT_STATE
          ? 'This address is a URL version of another page, so it was not scored.'
          : 'This page was found, but it was not scored.'}
      </p>
    )
  }
  return <ReadyPageAudit audit={audit} focusFactor={focusFactor} pageUrl={pageUrl} />
}

function ReadyPageAudit({ audit, focusFactor, pageUrl }: {
  focusFactor?: string
  audit: Extract<SiteCrawlPageAuditDto, { state: 'ready' }>
  pageUrl?: string
}) {
  const { canWrite } = useAccount()
  const [showAllChecks, setShowAllChecks] = useState(false)

  const weakFactors = audit.factors
    .filter(factor => isWeakFactor(factor, focusFactor))
    .sort((left, right) => left.score - right.score)

  const focusIndex = focusFactor ? weakFactors.findIndex(factor => factor.id === focusFactor) : -1
  const expanded = showAllChecks || focusIndex >= INITIAL_WEAK_CHECKS
  const visibleWeakFactors = expanded ? weakFactors : weakFactors.slice(0, INITIAL_WEAK_CHECKS)
  const hasRows = audit.criticalDefects.length > 0 || visibleWeakFactors.length > 0
  const externalPageHref = safeExternalUrl(pageUrl ?? audit.url)

  return (
    <div className="@container space-y-4">
      {audit.evidenceState === 'scores-only' && (
        <p className="text-copy-14 text-caution">
          This older scan saved only the scores, not the findings or fixes.
        </p>
      )}

      {focusFactor && focusIndex < 0 && (
        <p role="status" className="text-copy-14 text-secondary">
          This page has no saved evidence for the selected check.
        </p>
      )}

      {hasRows ? (
        <ul className="fixes list-none p-0 text-copy-14">
          <li
            aria-hidden="true"
            className="cap flex gap-6 pb-2.5 text-copy-14 text-secondary @[960px]:grid @[960px]:grid-cols-[230px_minmax(0,1fr)_minmax(0,1fr)] @[960px]:gap-10"
          >
            <span className="hidden @[960px]:inline">Check</span>
            <span className="inline-flex items-center gap-2 @[960px]:block">
              <i className="inline-block size-[5px] rounded-full bg-current @[960px]:hidden" />
              What is wrong
            </span>
            <span className="inline-flex items-center gap-2 text-primary @[960px]:block @[960px]:text-secondary">
              <i className="inline-block size-[5px] rounded-full bg-current @[960px]:hidden" />
              What to do
            </span>
          </li>

          {audit.criticalDefects.map(defect => (
            <li
              key={defect.id}
              className="grid grid-cols-1 gap-1.5 border-t border-(--line-row) py-3.5 @[960px]:grid-cols-[230px_minmax(0,1fr)_minmax(0,1fr)] @[960px]:gap-10"
            >
              <span>
                <b className="block font-medium text-primary">
                  {defect.severity === 'critical' ? 'Critical problem' : 'Problem'}
                </b>
                <em className="not-italic text-copy-14 text-secondary">Not part of the score</em>
              </span>
              <span className="text-secondary [overflow-wrap:anywhere]">
                <span data-quote="">{defect.detail}</span>
                {(defect.evidence ?? []).map((mention, index) => (
                  <small key={`${mention.field}-${index}`} data-quote="" className="mt-1 block text-copy-14 text-secondary [overflow-wrap:anywhere]">
                    {mentionPlace(mention)} “{mention.snippet}”
                  </small>
                ))}
              </span>
              <span className="text-primary [overflow-wrap:anywhere]">{defect.recommendation}</span>
            </li>
          ))}

          {visibleWeakFactors.map(factor => {
            const findings = problemFindings(factor)
            const plain = plainFactorName(factor.id, factor.name)
            return (
              <li
                key={factor.id}
                className="grid grid-cols-1 gap-1.5 border-t border-(--line-row) py-3.5 @[960px]:grid-cols-[230px_minmax(0,1fr)_minmax(0,1fr)] @[960px]:gap-10"
              >
                <span>
                  <b className="block font-medium text-primary" title={factor.name}>{plain}</b>
                  <em className="not-italic text-copy-14 text-secondary tabular-nums">
                    {Math.round(factor.score)} of 100
                  </em>
                </span>
                <span className="text-secondary">
                  {findings.length > 0 ? (
                    <DotList items={findings.map(finding => finding.message)} quote />
                  ) : (
                    <span>
                      {audit.evidenceState === 'scores-only'
                        ? 'This scan did not save the findings here.'
                        : 'No specific problems listed'}
                    </span>
                  )}
                </span>
                <span className="text-primary">
                  {factor.recommendations.length > 0 ? (
                    <DotList items={factor.recommendations} />
                  ) : (
                    <span className="text-secondary">
                      {audit.evidenceState === 'scores-only'
                        ? 'This scan did not save a fix here.'
                        : 'The scan gives no advice'}
                    </span>
                  )}
                </span>
              </li>
            )
          })}
        </ul>
      ) : audit.evidenceState === 'complete' ? (
        <p className="py-2 text-copy-14 text-secondary">Every check passes or does not apply</p>
      ) : (
        <p className="py-2 text-copy-14 text-secondary">
          This scan saved only the score.
          {canWrite && !isEmbed() && !isPublicDemo() ? ' Scan again to see findings.' : ''}
        </p>
      )}

      {(weakFactors.length > INITIAL_WEAK_CHECKS || externalPageHref) && (
        <div className="flex flex-wrap items-center gap-5 pt-1">
          {weakFactors.length > INITIAL_WEAK_CHECKS && (
            <button
              type="button"
              onClick={() => setShowAllChecks(current => !current)}
              className="text-copy-15-strong text-primary underline decoration-(--line-control) underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
            >
              {expanded ? 'Show fewer' : `Show all ${weakFactors.length} checks`}
            </button>
          )}
          {externalPageHref && (
            <a
              href={externalPageHref}
              target="_blank"
              rel="noreferrer"
              className="text-copy-15-strong text-primary underline decoration-(--line-control) underline-offset-4 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
            >
              Open the page
            </a>
          )}
        </div>
      )}
    </div>
  )
}
