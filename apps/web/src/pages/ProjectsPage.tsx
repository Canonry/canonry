import { formatPercent } from '@canonry/canonry-contracts'
import { useState } from 'react'
import { DataTablePagination, DataTableSearch, useClientTable } from '../components/shared/DataTableControls.js'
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
  const [order, setOrder] = useState('default')
  const projects = dashboard?.projects ?? []
  const sorted = order === 'default' ? projects : [...projects].sort(({ project: a }, { project: b }) => {
    const byName = (a.displayName || a.name).localeCompare(b.displayName || b.name)
    if (order === 'domain') return a.canonicalDomain.localeCompare(b.canonicalDomain) || byName
    if (order === 'country') return a.country.localeCompare(b.country) || byName
    return byName
  })
  const table = useClientTable({
    rows: sorted,
    pageSize: 10,
    getSearchText: ({ project }) => [project.name, project.displayName, project.canonicalDomain, project.country].join(' '),
  })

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

      {canWrite && <details className="mb-5 border-y border-default py-3" open={!isAdmin && projects.length === 0}>
        <summary className="w-fit cursor-pointer text-label-14-strong text-secondary hover:text-heading">Import configuration</summary>
        <div className="mt-4"><YamlApplyPanel onApplied={() => { void refetch() }} /></div>
      </details>}

      {projects.length > 0 ? (
        <>
        <div className="mb-3 flex flex-wrap gap-2">
          <DataTableSearch label="Filter project list" placeholder="Find a project, domain or country" value={table.query} onChange={table.setQuery} className="min-w-0 grow max-sm:basis-full sm:max-w-sm" />
          <select aria-label="Sort projects" className="h-9 rounded-md border border-default bg-bg px-2 text-label-14 text-primary pointer-coarse:min-h-11"
            value={order} onChange={e => { setOrder(e.currentTarget.value); table.setPage(1) }}>
            <option value="default">Sort by</option>
            <option value="name">Project name</option>
            <option value="domain">Domain</option>
            <option value="country">Country</option>
          </select>
        </div>
        <div className="data-table-wrapper relative">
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
              {table.totalRows === 0 && <tr><td colSpan={5}><p role="status">No projects match your search.</p></td></tr>}
              {table.rows.map((p) => {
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
                        <span className="tabular-nums text-strong">{coverage?.rate == null ? <span className="text-label-12 text-muted">Not measured</span> : formatPercent(coverage.rate, 'fraction')}<span className="sr-only"> · non-brand queries</span></span>
                        {coverage?.rate != null && <p className="mt-1 text-label-12 text-muted">{coverage.numerator != null && coverage.denominator != null ? `${coverage.numerator} of ${coverage.denominator} answers` : 'Not measured'}</p>}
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
        {table.totalPages > 1 && <DataTablePagination page={table.page} pageSize={table.pageSize} visibleRows={table.rows.length}
          totalRows={table.totalRows} onPageChange={table.setPage} itemLabel="projects" />}
        </>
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

    </div>
  )
}
