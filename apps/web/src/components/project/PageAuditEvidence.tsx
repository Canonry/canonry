import {
  formatPercent,
  RatioUnits,
  SITE_CRAWL_URL_VERSION_AUDIT_STATE,
  type SiteAuditFactorStatus,
  type SiteCrawlEntityMentionDto,
  type SiteCrawlPageAuditDto,
} from '@canonry/canonry-contracts'
import { useEffect, useRef } from 'react'
import { useAccount } from '../../contexts/account-context.js'
import { isEmbed, isPublicDemo } from '../../api.js'
import { ChevronRight } from 'lucide-react'

import type { MetricTone } from '../../view-models.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { Button } from '../ui/button.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { SITE_HEALTH_CHECK_HELP } from './site-health-check-help.js'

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

function scoreTone(score: number): MetricTone {
  if (score >= 70) return 'positive'
  if (score >= 40) return 'caution'
  return 'negative'
}

function scoreStatus(score: number): SiteAuditFactorStatus {
  if (score >= 70) return 'pass'
  if (score >= 40) return 'partial'
  return 'fail'
}

function factorTone(status: SiteAuditFactorStatus): MetricTone {
  if (status === 'pass') return 'positive'
  if (status === 'partial') return 'caution'
  return 'negative'
}

function stateLabel(status: SiteAuditFactorStatus): string {
  if (status === 'pass') return 'Pass'
  if (status === 'partial') return 'Partial'
  return 'Fail'
}

export function PageAuditEvidence({
  audit,
  isLoading,
  error,
  onRetry,
  focusFactor,
}: {
  focusFactor?: string
  audit: SiteCrawlPageAuditDto | undefined
  isLoading: boolean
  error: unknown
  onRetry: () => void
}) {
  return (
    <section className="border-t border-default pt-5" aria-labelledby="site-health-page-audit-heading">
      <div>
        {/* "Findings and fixes" sits directly under the SITE score and repeats
            the same check names against one page, with different numbers. Say
            whose numbers these are, or the two lists read as a contradiction. */}
        <h3 id="site-health-page-audit-heading" className="text-heading-16 text-heading">
          Findings and fixes for this page
        </h3>
      </div>

      {isLoading ? (
        <p className="mt-4 text-copy-14 text-secondary" role="status">Loading findings…</p>
      ) : error ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-y border-negative bg-negative-soft px-4 py-3" role="alert">
          <p className="text-copy-14 text-negative">Findings could not be loaded.</p>
          <Button type="button" variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
        </div>
      ) : !audit ? (
        <p className="mt-4 text-copy-14 text-secondary">No findings are available for this page.</p>
      ) : audit.state === 'no-crawl' ? (
        <p className="mt-4 text-copy-14 text-secondary">No Agent Readiness audit scan is available.</p>
      ) : audit.state === 'details-unavailable' ? (
        <p className="mt-4 text-copy-14 text-secondary">This scan saved its summary, but not the findings for each page.</p>
      ) : audit.state === 'not-found' ? (
        <p className="mt-4 text-copy-14 text-secondary">This page is not present in the selected scan.</p>
      ) : audit.state === 'not-audited' ? (
        <p className="mt-4 text-copy-14 text-secondary">
          {audit.auditState === SITE_CRAWL_URL_VERSION_AUDIT_STATE
            ? 'This address is a URL version of another page, so it was not scored.'
            : 'This page was found, but it was not scored.'}
        </p>
      ) : (
        <ReadyPageAudit audit={audit} focusFactor={focusFactor} />
      )}
    </section>
  )
}

function ReadyPageAudit({ audit, focusFactor }: {
  focusFactor?: string
  audit: Extract<SiteCrawlPageAuditDto, { state: 'ready' }>
}) {
  const { canWrite } = useAccount()
  const requestedCheck = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const check = requestedCheck.current
    if (!check || !focusFactor) return
    check.open = true
    check.querySelector('summary')?.focus({ preventScroll: true })
    check.scrollIntoView?.({ block: 'start' })
  }, [audit.nodeKey, focusFactor])
  const actionableFactors = audit.factors.filter((factor) => (
    factor.applicable !== false
    && (factor.id === focusFactor || factor.status !== 'pass' || factor.findings.some((finding) => (
      finding.type === 'missing' || finding.type === 'timeout' || finding.type === 'unreachable'
    )))
  ))

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <span
          aria-label={`Score ${Math.round(audit.auditScore)} out of 100`}
          className="text-heading-24 tabular-nums text-heading"
        >
          {Math.round(audit.auditScore)}<span className="text-label-14 text-muted">/100</span>
        </span>
        <ToneBadge tone={scoreTone(audit.auditScore)}>{stateLabel(scoreStatus(audit.auditScore))}</ToneBadge>
      </div>

      {audit.evidenceState === 'scores-only' && (
        <p className="mt-3 border border-caution bg-caution-soft px-3 py-2 text-copy-14 text-caution">
          This older scan saved only the scores, not the findings or fixes.
        </p>
      )}

      {audit.criticalDefects.length > 0 && (
        <section className="mt-5" aria-labelledby="site-health-critical-defects-heading">
          <div className="flex flex-wrap items-center gap-2">
            <h4 id="site-health-critical-defects-heading" className="text-heading-14 text-heading">Problems outside the score</h4>
            <ToneBadge tone={audit.criticalDefects.some((defect) => defect.severity === 'critical') ? 'negative' : 'caution'}>
              {audit.criticalDefects.length}
            </ToneBadge>
            <span className="text-label-12 text-muted">Not counted in the score</span>
          </div>
          <ul className="mt-2 divide-y divide-default border-y border-default">
            {audit.criticalDefects.map((defect) => (
              <li key={defect.id} className="py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-copy-14-strong text-heading">{defect.detail}</p>
                  <ToneBadge tone={defect.severity === 'critical' ? 'negative' : 'caution'}>
                    {defect.severity === 'critical' ? 'Critical' : 'Warning'}
                  </ToneBadge>
                </div>
                {/* Each place the page names another Property, quoted, so an editor can find it. */}
                {(defect.evidence ?? []).length > 0 && (
                  <ul className="mt-2 space-y-1.5" aria-label="Where the page names it">
                    {(defect.evidence ?? []).map((mention, index) => (
                      <li key={`${mention.field}-${index}`} className="text-copy-14 text-secondary">
                        <span className="text-copy-14-strong text-heading">{mentionPlace(mention)}</span>
                        {' '}<q className="[overflow-wrap:anywhere]">{mention.snippet}</q>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-1 text-copy-14 text-secondary"><span className="text-copy-14-strong text-heading">Fix:</span> {defect.recommendation}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {focusFactor && !actionableFactors.some(factor => factor.id === focusFactor) && (
        <p role="status" className="mt-3 text-copy-14 text-secondary">This page has no saved evidence for the selected check.</p>
      )}
      {actionableFactors.length > 0 ? (
        <div className="mt-5 divide-y divide-default border-y border-default">
          {/*
            Only an explicitly requested check starts open: the summary
            row below carries the factor name, its score, and its pass/partial/
            fail badge, which is everything a reader needs to decide what to
            open. Critical defects are NOT in here: they render above in their
            own always-visible section, so collapsing these hides nothing that
            demands attention.

            Native <details> is the disclosure primitive this file already used,
            so the toggle stays a real button with browser-managed expanded
            state and the closed content is genuinely out of the tab order.
          */}
          {actionableFactors.map((factor) => (
            <div key={factor.id} className="flex items-start gap-2">
              <details ref={focusFactor === factor.id ? requestedCheck : undefined} className="group min-w-0 flex-1 scroll-mt-32 py-1">
                <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 rounded-sm px-1 py-2 outline-none marker:hidden focus-visible:ring-2 focus-visible:ring-mono-400 [&::-webkit-details-marker]:hidden">
                  <span className="flex min-w-0 items-center gap-2 text-label-14-strong text-heading">
                    <ChevronRight className="size-4 shrink-0 text-muted transition-transform group-open:rotate-90" aria-hidden="true" />
                    {factor.name}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="text-label-14 tabular-nums text-heading">{Math.round(factor.score)}/100</span>
                    <ToneBadge tone={factorTone(factor.status)}>{stateLabel(factor.status)}</ToneBadge>
                  </span>
                </summary>
                <div className="grid gap-4 px-1 pb-4 pt-1 md:grid-cols-2">
                  <div>
                    <h5 className="text-heading-14 normal-case text-muted">Evidence</h5>
                    {factor.findings.length > 0 ? (
                      <ul className="mt-2 space-y-1.5 text-label-14 text-secondary">
                        {factor.findings.map((finding, findingIndex) => (
                          <li key={`${finding.code}:${findingIndex}`}>{finding.message}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="mt-2 text-copy-14 text-secondary">
                        {audit.evidenceState === 'scores-only'
                          ? 'This scan did not save the findings here.'
                          : 'Nothing to report here.'}
                      </p>
                    )}
                  </div>
                  <div>
                    <h5 className="text-heading-14 normal-case text-muted">Recommended fix</h5>
                    {factor.recommendations.length > 0 ? (
                      <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-label-14 text-secondary marker:text-muted">
                        {factor.recommendations.map((recommendation) => <li key={recommendation}>{recommendation}</li>)}
                      </ol>
                    ) : (
                      <p className="mt-2 text-copy-14 text-secondary">
                        {audit.evidenceState === 'scores-only'
                          ? 'This scan did not save a fix here.'
                          : 'No fix suggested here.'}
                      </p>
                    )}
                    {/* A scan that did not record the share shows none: the weight is not one. */}
                    {typeof factor.sharePct === 'number' ? (
                      <p className="mt-3 text-copy-13 text-muted">{factorShareOfScoreLabel(factor.sharePct, 'page')}</p>
                    ) : null}
                  </div>
                </div>
              </details>
              {SITE_HEALTH_CHECK_HELP[factor.id] && (
                <div className="flex min-h-14 items-center">
                  <InfoTooltip text={SITE_HEALTH_CHECK_HELP[factor.id]!} placement="bottom" />
                </div>
              )}
            </div>
          ))}
        </div>
      ) : audit.criticalDefects.length === 0 && audit.evidenceState === 'complete' ? (
        <p className="mt-4 border-y border-positive bg-positive-soft px-4 py-3 text-copy-14 text-positive">
          Nothing needs attention on this page.
        </p>
      ) : audit.criticalDefects.length === 0 ? (
        <p className="mt-4 border-y border-default px-4 py-3 text-copy-14 text-secondary">
          This scan saved only the score.{canWrite && !isEmbed() && !isPublicDemo() ? ' Run a new scan to see findings.' : null}
        </p>
      ) : null}
    </div>
  )
}
