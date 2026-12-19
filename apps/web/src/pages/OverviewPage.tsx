import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { formatDate, formatPercent, RatioUnits } from '@canonry/canonry-contracts'

import { Button } from '../components/ui/button.js'
import { Card } from '../components/ui/card.js'
import { SentimentOverviewMetric, showsSentimentOverview } from '../components/shared/SentimentOverviewMetric.js'
import { StatusBadge } from '../components/shared/StatusBadge.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { CHECKING_HEALTH_SNAPSHOT, buildSystemHealthCards, serviceStatusTooltip, systemHealthNeedingAttention } from '../lib/health-helpers.js'
import { isEmbed } from '../api.js'
import { useDashboardOverview as useDashboard } from '../queries/use-dashboard-overview.js'
import { useHealth } from '../queries/use-health.js'
import { RunDetailLink } from '../components/shared/RunDetailLink.js'
import { useAccount } from '../contexts/account-context.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'
import type { PortfolioProjectVm } from '../view-models.js'

function OverviewProjectCard({
  project,
  sentimentColumn,
  competitorsSet,
  pending,
}: {
  pending: boolean
  project: PortfolioProjectVm
  /** The list reserves the Sentiment column for every row when any row shows it, so Mentioned and Competitor pressure line up across rows. */
  sentimentColumn: boolean
  /**
   * Whether the project tracks any competitors, from the same overview read as
   * its pressure figure; undefined when unknown. With none, the API's "None"
   * would read as no threat rather than nothing to compare.
   */
  competitorsSet: boolean | undefined
}) {
  const coverage = project.mentionPopulations?.find(population => population.queryClass === 'non-brand')?.mentionCoverage
  const otherPopulations = project.mentionPopulations?.filter(population => population.queryClass !== 'non-brand' && population.answerCount > 0) ?? []
  const counts = coverage?.numerator != null && coverage.denominator != null ? `${coverage.numerator} of ${coverage.denominator} answers` : 'Not measured'
  const caption = project.providerCoverage ? `${counts} · ${project.providerCoverage}` : counts
  return (
    <div className={`project-row relative${sentimentColumn ? ' project-row-with-sentiment' : ''}`}>
      <div className="project-row-primary">
        <Link
          to="/projects/$projectName"
          params={{ projectName: project.project.name }}
          className="after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-mono-400"
        >
          <p className="project-name">{project.project.displayName || project.project.name}</p>
          <p className="project-domain">{project.project.canonicalDomain}</p>
        </Link>
        {!isEmbed() && otherPopulations.map(population => <details key={population.queryClass} className="relative z-10 mt-2 w-fit text-copy-13 text-secondary">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400">{population.queryClass === 'branded' ? 'Branded queries' : 'Unclassified queries'}</summary>
          <p className="mt-1">{population.mentionCoverage.rate === null ? 'Not measured' : formatPercent(population.mentionCoverage.rate, RatioUnits.fraction)}<span className="sr-only"> · {population.queryClass} queries</span>{population.mentionCoverage.numerator !== null && population.mentionCoverage.denominator !== null ? ` · ${population.mentionCoverage.numerator} of ${population.mentionCoverage.denominator} answers` : ''}</p>
        </details>)}
      </div>
      {pending ? Array.from({ length: sentimentColumn ? 3 : 2 }, (_, index) => (
        <div key={index} className="project-row-stat" aria-busy="true">
          <div className="metric-inline-block">
            <div className="skeleton-text-sm w-24" />
            <div className="skeleton-text w-16" />
          </div>
        </div>
      )) : <>
        <div className="project-row-stat">
          {isEmbed() ? <div className="metric-inline-block">
            {/* The run list covers 30 days. Before that only the latest check's date is known, not its run's status. */}
            {!project.lastRun.createdAt && project.latestCheckAt ? <>
              <p className="metric-inline-label">Latest check</p>
              <p className="text-label-14 text-secondary">{formatDate(project.latestCheckAt)}</p>
            </> : <>
              <p className="metric-inline-label">Last run</p>
              {project.lastRun.createdAt ? <StatusBadge status={project.lastRun.status} /> : <p className="text-label-14 text-secondary">No runs yet</p>}
            </>}
          </div> : <div className="metric-inline-block">
            <p className="metric-inline-label">Mentioned · non-brand</p>
            <p className={`metric-inline-value${project.providerCoverage ? ' text-caution-400' : ''}`}>{coverage?.rate == null ? 'Not measured' : formatPercent(coverage.rate, RatioUnits.fraction)}<span className="sr-only"> · non-brand queries</span></p>
            <p
              className={`metric-inline-caption${project.providerCoverage ? ' text-caution' : ''}`}
              title={caption}
            >
              {project.providerCoverage && <span className="sr-only">Partial check: </span>}{caption}
            </p>
          </div>}
        </div>
        <div className="project-row-stat">
          <div className="metric-inline-block">
            <p className="metric-inline-label">Competitor pressure</p>
            {/* A state, not a figure: the smaller label preset keeps it on one
                line in the 9rem column. */}
            {project.hasMeasurement !== false && competitorsSet === false
              ? <p className="metric-inline-value text-label-14 text-secondary">No competitors set</p>
              : <p className="metric-inline-value">{project.hasMeasurement === false ? 'Not measured' : project.competitorPressureLabel}</p>}
            {/* Empty caption slot, always rendered (not conditionally omitted) so
                this cell keeps the same three-row template as the "Mentioned"
                cell above — that's what keeps the two VALUES on a shared
                baseline when `.project-row` centers each stat cell. */}
            <p className="metric-inline-caption" aria-hidden="true"></p>
          </div>
        </div>
        {showsSentimentOverview(project.sentiment)
          ? <SentimentOverviewMetric value={project.sentiment} />
          : sentimentColumn && <div className="project-row-stat" aria-hidden="true" data-sentiment-placeholder />}
      </>}
      <span className="project-row-link">
        <ChevronRight className="h-4 w-4 text-muted" />
      </span>
    </div>
  )
}

export function OverviewPage() {
  const { isAdmin } = useAccount()
  const contextDashboard = useInitialDashboard()
  const { dashboard, isLoading, isError, pendingProjectIds, activityLoading, activityError, refetch } = useDashboard()
  const safeDashboard = dashboard ?? contextDashboard?.dashboard

  // Every hook has to run on every render, so they all sit above the skeleton
  // return. React identifies hooks by call order, so a return placed between
  // two of them changes the count from one render to the next and throws
  // "rendered more hooks than during the previous render". The embed shell has
  // no server-rendered dashboard to fall back on, so it always takes the
  // skeleton branch first and hit this on every cold load.
  const enableLiveStatus = !contextDashboard
  const healthQuery = useHealth(enableLiveStatus, contextDashboard?.health, Boolean(safeDashboard) && !isLoading)
  // TanStack Query clears a failed read's error while it retries, so keep the
  // failure on screen until data arrives. Otherwise each retry, the polling
  // ones included, swaps it for the skeleton and drops focus from Retry.
  const [loadFailed, setLoadFailed] = useState(false)
  useEffect(() => {
    if (safeDashboard) setLoadFailed(false)
    else if (isError) setLoadFailed(true)
  }, [isError, safeDashboard])

  if ((isError || loadFailed) && !safeDashboard) {
    return (
      <div className="page-container">
        <div className="page-header">
          <div className="page-header-left">
            <h1 className="page-title">Overview unavailable</h1>
            <p className="page-subtitle">Canonry could not load the project list.</p>
          </div>
        </div>
        <div className="max-w-xl rounded-md border border-negative bg-negative-soft p-4" role="alert">
          <p className="text-copy-14-strong text-heading">Your projects have not been changed.</p>
          <p className="mt-1 text-copy-14 text-secondary">Check the connection or sign in again, then retry.</p>
          <Button type="button" variant="secondary" className="mt-4" onClick={() => { void refetch() }}>
            Retry loading projects
          </Button>
        </div>
      </div>
    )
  }

  if (!safeDashboard || isLoading) {
    return (
      <div className="page-skeleton">
        <div className="page-skeleton-header">
          <div className="skeleton-text h-6 w-32" />
          <div className="skeleton-text-sm w-64" />
        </div>
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="material-base p-4 flex items-center gap-4">
              <div className="flex-1 space-y-2">
                <div className="skeleton-text w-36" />
                <div className="skeleton-text-sm w-48" />
              </div>
              <div className="skeleton-text w-16" />
              <div className="skeleton-text w-16" />
              <div className="skeleton h-8 w-20 rounded" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  const model = safeDashboard.portfolioOverview
  const waitingForSummaries = pendingProjectIds.size > 0
  const sentimentColumn = waitingForSummaries || model.projects.some(project => showsSentimentOverview(project.sentiment))
  // Each project's tracked competitors come from the same overview read as
  // its pressure figure, one row per competitor the project tracks.
  const competitorsByProject = new Map(safeDashboard.projects.map(entry => [entry.project.id, entry.competitors]))
  // "What changed" rows arrive built from each project's overview `whatChanged`
  // and the run list's runs in progress (`build-dashboard.ts`).
  const attentionItems = model.attentionItems

  const healthSnapshot = healthQuery.data ?? contextDashboard?.health ?? CHECKING_HEALTH_SNAPSHOT
  // Infrastructure shows only what needs a person; Settings lists every service.
  const systemHealth = systemHealthNeedingAttention(
    buildSystemHealthCards(model.systemHealth.filter(card => isAdmin || card.id === 'api' || card.id === 'worker'), healthSnapshot, safeDashboard.settings),
    healthSnapshot,
  )

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Overview</h1>
          <p className="page-subtitle">Visibility across all projects.</p>
        </div>
      </div>

      {model.projects.length > 0 ? (
        <div className="project-list project-list-scrollable">
          {model.projects.map((project) => {
            const competitors = competitorsByProject.get(project.project.id)
            return (
              <OverviewProjectCard
                key={project.project.id}
                project={project}
                pending={pendingProjectIds.has(project.project.id)}
                sentimentColumn={sentimentColumn}
                competitorsSet={project.competitorCount !== undefined ? project.competitorCount > 0 : competitors ? competitors.length > 0 : undefined}
              />
            )
          })}
        </div>
      ) : (
        <Card className="surface-card empty-card">
          <h3>{model.emptyState?.title ?? 'No projects yet'}</h3>
          <p className="supporting-copy">{model.emptyState?.detail}</p>
          <Button size="sm" asChild>
            <Link to={model.emptyState?.ctaHref === '/setup' || !model.emptyState?.ctaHref ? '/setup' : '/'}>
              {model.emptyState?.ctaLabel ?? 'Launch setup'}
            </Link>
          </Button>
        </Card>
      )}

      <div className="overview-secondary-grid">
        {waitingForSummaries ? (
          <section className="overview-secondary-section" aria-busy="true"><div className="skeleton-text w-32" /></section>
        ) : attentionItems.length > 0 && (
          <section className="overview-secondary-section">
            <div className="section-head section-head-inline">
              <div>
                <h2 className="section-title-sm">What changed</h2>
              </div>
            </div>
            <div className="attention-list attention-list-scrollable">
              {attentionItems.map((item) =>
                item.href ? (
                  <Link
                    key={item.id}
                    to={item.href}
                    className={`attention-item attention-item-${item.tone}`}
                  >
                    <div>
                      <p className="attention-title">{item.title}</p>
                      <p className="attention-detail">{item.detail}</p>
                    </div>
                    {item.actionLabel && <span className="attention-action">{item.actionLabel}</span>}
                  </Link>
                ) : (
                  <div
                    key={item.id}
                    className={`attention-item attention-item-static attention-item-${item.tone}`}
                  >
                    <div>
                      <p className="attention-title">{item.title}</p>
                      <p className="attention-detail">{item.detail}</p>
                    </div>
                    {item.actionLabel && <span className="attention-action">{item.actionLabel}</span>}
                  </div>
                ),
              )}
            </div>
          </section>
        )}

        <section className="overview-secondary-section">
          <div className="section-head section-head-inline">
            <div>
              <h2 className="section-title-sm">Activity</h2>
            </div>
          </div>
          <div className="compact-stack compact-stack-scrollable">
            {activityError ? (
              <div role="alert">
                <p className="text-copy-14 text-secondary">Recent jobs could not be loaded.</p>
                <Button type="button" variant="secondary" className="mt-3" onClick={() => { void refetch() }}>Retry loading activity</Button>
              </div>
            ) : activityLoading ? (
              <p className="supporting-copy" role="status">Loading recent jobs…</p>
            ) : model.recentRuns.length > 0 ? (
              model.recentRuns.map((run) => (
                <RunDetailLink key={run.id} run={run} projectName={model.projects.find(project => project.project.id === run.projectId)?.project.name} className="compact-run">
                  <div>
                    <p className="compact-run-title">{run.projectName}</p>
                    {/* Each location's sweep is its own job, so its row names the location. */}
                    <p className="compact-run-detail">{!isEmbed() && run.location ? `${run.summary} · ${run.location}` : run.summary}</p>
                  </div>
                  <StatusBadge status={run.status} />
                </RunDetailLink>
              ))
            ) : (
              <p className="supporting-copy">
                {model.activitySince ? `No failed or running jobs since ${formatDate(model.activitySince)}.` : 'No failed or running jobs.'}
                {/* An embed may not allow the Runs view. */}
                {!isEmbed() && <> <Link to="/runs" className="text-link">All runs</Link></>}
              </p>
            )}
          </div>
        </section>
      </div>

      {systemHealth.length > 0 && <section className="page-section">
        <div className="section-head section-head-inline">
          <div>
            <h2 className="section-title-sm">Infrastructure</h2>
          </div>
        </div>
        <div className="divide-y divide-default border-y border-default">
          {systemHealth.map(({ card: item, serviceStatus }) => {
            const visibleDetail = serviceStatus ? serviceStatusTooltip(serviceStatus) : item.meta

            return (
              <div key={item.id} className="flex items-start justify-between gap-4 py-3">
                <div>
                  <p className="text-copy-14-strong text-heading">{item.label}</p>
                  {visibleDetail && <p className="mt-1 text-copy-14 text-secondary">{visibleDetail}</p>}
                </div>
                <ToneBadge tone={item.tone} title={serviceStatus ? serviceStatusTooltip(serviceStatus) : item.meta}>
                  {item.detail}
                </ToneBadge>
              </div>
            )
          })}
        </div>
      </section>}
    </div>
  )
}
