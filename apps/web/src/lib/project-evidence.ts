import { compileQueryClassifier, effectiveBrandNames, normalizeProjectDomain } from '@canonry/canonry-contracts'
import { buildEvidenceFromTimeline, projectRunItems, projectSummary, type EvidenceScope, type ProjectData } from '../build-dashboard.js'
import type { CitationInsightVm, CitationState, DashboardVm, ProjectCommandCenterVm } from '../view-models.js'

export function buildProjectCommandCenter(data: ProjectData, scope: EvidenceScope = 'history'): ProjectCommandCenterVm {
  // The project-wide timeline has no Target assignments. Advanced Measurement
  // uses the frozen assignment classes in its scoped overview adapters.
  const evidence = data.queries.length || data.timeline.length || data.latestRunDetails.length
    ? buildEvidenceFromTimeline(data.project.name, data.timeline, data.latestRunDetails, data.queries,
        compileQueryClassifier(effectiveBrandNames(data.project)), scope, data)
    : []
  return projectSummary(data, projectRunItems(data), evidence)
}

/** Prefer the open project's full evidence. Injected dashboards can also supply cross-project deep links. */
export function findEvidenceForModal(
  commandCenter: ProjectCommandCenterVm | null | undefined,
  dashboard: DashboardVm | null | undefined,
  evidenceId: string,
): { project: ProjectCommandCenterVm; evidence: CitationInsightVm } | undefined {
  const selected = commandCenter?.visibilityEvidence.find(entry => entry.id === evidenceId)
  if (commandCenter && selected) return { project: commandCenter, evidence: selected }
  for (const project of dashboard?.projects ?? []) {
    const evidence = project.visibilityEvidence.find(entry => entry.id === evidenceId)
    if (evidence) return { project, evidence }
  }
  return undefined
}

/**
 * The older site-wide cited flag (`citationState`: any page on the project's
 * domain in the sources), named for what it reads. Advanced views put it beside
 * per-property numbers, which credit only a property's own pages, so a bare
 * "Cited" there reads as a property result it never was.
 */
export function siteCitationLabel(domain: string, state: CitationState): string {
  const site = normalizeProjectDomain(domain)
  switch (state) {
    case 'cited': return `${site} cited (any page)`
    case 'emerging': return `${site} newly cited (any page)`
    case 'lost': return `${site} citation lost (any page)`
    case 'not-cited': return `${site} not cited (any page)`
    case 'not-measured': return `${site} citation not measured`
    case 'pending': return 'Pending'
  }
}
