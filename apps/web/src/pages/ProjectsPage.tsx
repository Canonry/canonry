import { formatPercent } from '@canonry/canonry-contracts'
import { Plus } from 'lucide-react'
import { Link, useNavigate } from '@tanstack/react-router'

import { Button } from '../components/ui/button.js'
import { isEmbed } from '../api.js'
import { shouldNavigateFromRowClick } from '../lib/row-navigation.js'
import { Card } from '../components/ui/card.js'
import { StatusBadge } from '../components/shared/StatusBadge.js'
import { YamlApplyPanel } from '../components/project/YamlApplyPanel.js'
import { useAccount } from '../contexts/account-context.js'
import { useDashboardOverview as useDashboard } from '../queries/use-dashboard-overview.js'

export function ProjectsPage() {
  const { dashboard, isLoading, pendingProjectIds, refetch } = useDashboard(undefined, { includeSettings: false, includeActivity: false })
  const { canWrite, isAdmin } = useAccount()

  // Hooks run before the skeleton return for the reason described in
  // OverviewPage: React counts them by call order, so a return placed between
  // two of them changes the count between renders and throws.
  const navigate = useNavigate()

  if (!dashboard || isLoading) {
    return (
      <div className="page-skeleton">
        <div className="page-skeleton-header">
          <div className="skeleton-text h-6 w-28" />
          <div className="skeleton-text-sm w-40" />
        </div>
        <div className="material-base overflow-hidden">
          <div className="p-3 border-b border-default flex gap-8">
            {['Name', 'Domain', 'Mentions', 'Last run', 'Country'].map((h) => (
              <div key={h} className="skeleton-text-sm w-16" />
            ))}
          </div>
          {[1, 2, 3].map((i) => (
            <div key={i} className="p-3 border-b border-subtle flex gap-8 items-center">
              <div className="flex-1 space-y-1">
                <div className="skeleton-text w-28" />
                <div className="skeleton-text-sm w-16" />
              </div>
              <div className="skeleton-text w-24" />
              <div className="skeleton-text w-14" />
              <div className="skeleton h-5 w-16 rounded-full" />
              <div className="skeleton-text-sm w-8" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  const projects = dashboard.projects

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Projects</h1>
          <p className="page-subtitle">{projects.length} project{projects.length !== 1 ? 's' : ''} tracked</p>
        </div>
        {isAdmin ? <div className="page-header-right">
          <Button
            type="button"
            onClick={() => {
              void navigate({
                to: '/setup',
                search: { experience: 'platform' },
              })
            }}
          >
            <Plus className="size-4 mr-1.5" />
            Add project
          </Button>
        </div> : null}
      </div>

      {projects.length > 0 ? (
        <div className="data-table-wrapper">
          <table className="data-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Domain</th>
                {!isEmbed() && <th>Mentions · non-brand</th>}
                <th>Last run</th>
                <th className="text-right">Country</th>
              </tr>
            </thead>
            <tbody>
              {projects.map((p) => {
                const latestRun = p.recentRuns[0]
                const population = p.mentionCoverage?.populations.find(item => item.queryClass === 'non-brand')
                const branded = p.mentionCoverage?.populations.find(item => item.queryClass === 'branded')
                const coverage = population?.mentionCoverage
                return (
                  <tr
                    key={p.project.id}
                    className="cursor-pointer"
                    onClick={(event) => {
                      if (!shouldNavigateFromRowClick(event)) return
                      void navigate({ to: '/projects/$projectName', params: { projectName: p.project.name } })
                    }}
                  >
                    <td>
                      <Link
                        to="/projects/$projectName"
                        params={{ projectName: p.project.name }}
                        className="text-heading text-label-14-strong hover:underline"
                      >
                        {p.project.displayName || p.project.name}
                      </Link>
                      {p.project.displayName && p.project.displayName !== p.project.name && <p className="text-copy-13 text-muted">{p.project.name}</p>}
                    </td>
                    <td className="text-secondary">{p.project.canonicalDomain}</td>
                    {!isEmbed() && <td>
                      {pendingProjectIds.has(p.project.id) ? <div className="skeleton-text w-16" aria-busy="true" /> : <>
                        <span className="tabular-nums text-strong">{coverage?.rate == null ? '—' : formatPercent(coverage.rate, 'fraction')}<span className="sr-only"> · non-brand queries</span></span>
                        <p className="mt-1 text-label-12 text-muted">{coverage?.numerator != null && coverage.denominator != null ? `${coverage.numerator} of ${coverage.denominator} answers` : 'Not measured'}</p>
                        {branded && branded.answerCount > 0 && <details className="mt-1 text-label-12 text-muted"><summary className="cursor-pointer">Branded queries</summary><p className="mt-1">{branded.mentionCoverage.rate == null ? 'Not measured' : formatPercent(branded.mentionCoverage.rate, 'fraction')}{branded.mentionCoverage.numerator != null && branded.mentionCoverage.denominator != null ? ` · ${branded.mentionCoverage.numerator} of ${branded.mentionCoverage.denominator} answers` : ''}</p></details>}
                      </>}
                    </td>}
                    <td className="text-muted text-label-14">
                      {latestRun ? (
                        <StatusBadge status={latestRun.status} />
                      ) : (
                        <span className="text-faint">No runs</span>
                      )}
                    </td>
                    <td className="text-right text-muted">{p.project.country}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <Card className="surface-card empty-card">
          <h3>No projects yet</h3>
          <p className="supporting-copy">Add your site to track how AI answers mention and cite your brand.</p>
          {isAdmin ? (
            <Button
              type="button"
              onClick={() => {
                void navigate({
                  to: '/setup',
                  search: { experience: 'platform' },
                })
              }}
            >
              <Plus className="size-4 mr-1.5" />
              Add a project
            </Button>
          ) : null}
        </Card>
      )}

      {/* Not gated on having projects: a FRESH install is exactly where pasting
          an existing canonry.yaml matters, and it is also where the inline
          create form is gone and "Add a project" is admin-only, so gating this
          left a non-admin writer with no way to create a project at all. */}
      {canWrite ? <details className="border-t border-default pt-4" open={!isAdmin && projects.length === 0}><summary className="cursor-pointer text-label-14 text-secondary">Import configuration</summary><div className="mt-4"><YamlApplyPanel onApplied={() => { void refetch() }} /></div></details> : null}
    </div>
  )
}
