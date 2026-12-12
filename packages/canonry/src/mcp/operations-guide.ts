import { OperationAccesses } from '@canonry/canonry-contracts'
import type { HelpResult } from './dynamic-catalog.js'
import { OPERATIONS_GUIDE } from './operations-guide.generated.js'
import { canonryMcpTools, toolOperationAccess } from './tool-registry.js'

export type GuideMode = 'hosted-fixed-catalog' | 'stdio-fixed-catalog' | 'stdio-progressive'
type Workflow = keyof typeof OPERATIONS_GUIDE.workflows
const storedReads = new Set<string>(canonryMcpTools.filter(tool => toolOperationAccess(tool) === OperationAccesses.stored).map(tool => tool.name))

function focusedRead(intent: string, fallback: Workflow) {
  // Keep explicit setup, diagnostic and ownership workflows (including their
  // approval-bound follow-ups). A dimension like "query" alone is ambiguous.
  if (['wordpress', 'webflow', 'connections', 'diagnose', 'prospecting'].includes(fallback)) return
  const question = ' ' + intent.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\ball \d+ projects\b/g, 'all projects') + ' '
  const has = (phrase: string) => question.includes(` ${phrase} `)
  for (const route of OPERATIONS_GUIDE.readRoutes) {
    if (!route.subject.some(has)) continue
    if (route.workflow === 'citations' && ['status', 'overview'].some(has)) continue
    if (route.workflow === 'mentions' && ['rate', 'rates', 'share'].some(has)) continue
    const reads: Readonly<Record<string, readonly string[]>> = route.reads
    const tool = Object.entries(reads).find(([, terms]) => terms.some(has))?.[0]
    if (tool) return { workflow: route.workflow, guidance: route.guidance, tool }
  }
}

/**
 * Local guidance only: never fetch data, load tools, or infer permissions.
 * `playbooks` holds the slugs this install can serve; a route names only those.
 */
export function operationsHelp(catalog: HelpResult, mode: GuideMode, intent = '', includeCatalog = false, playbooks: readonly string[] = []) {
  const workflows = Object.keys(OPERATIONS_GUIDE.workflows) as Workflow[]
  const words = new Set(intent.toLowerCase().split(/[^a-z0-9-]+/))
  const fallback = workflows.find(name => OPERATIONS_GUIDE.workflows[name].keywords.some(word => words.has(word))) ?? 'status'
  const focus = focusedRead(intent, fallback)
  const workflow = focus?.workflow ?? fallback
  const route = OPERATIONS_GUIDE.workflows[workflow]
  const available = new Set([...catalog.coreTools, ...catalog.toolkits.filter(t => t.loaded).flatMap(t => t.tools)])
  const reads = (focus ? [focus.tool, 'canonry_projects_list'] : route.next).filter(name => storedReads.has(name))
  const requestedActions: readonly string[] = !focus && 'actions' in route ? route.actions : []
  const routePlaybooks: readonly string[] = 'playbooks' in route ? route.playbooks : []
  const next = reads.filter(name => available.has(name)).slice(0, 4)
  const actions = requestedActions.filter(name => available.has(name))
  const listedPlaybooks = routePlaybooks.filter(slug => playbooks.includes(slug))
  // Keep project-based routes useful on specialist profiles without sending
  // projectless workflows through project selection.
  if (!focus && reads.includes('canonry_projects_list') && next.length < 2 && available.has('canonry_project_overview') && !next.includes('canonry_project_overview')) {
    next.push('canonry_project_overview')
  }
  const wanted = focus ? reads.filter(name => name === focus.tool) : [...reads, ...requestedActions]
  const loadToolkits = mode === 'stdio-progressive'
    ? catalog.toolkits.filter(t => !t.loaded && t.tools.some(name => wanted.includes(name))).map(t => t.name)
    : []
  const preferredTool = focus && (next.includes(focus.tool) || loadToolkits.length > 0) ? focus.tool : undefined
  const liveTools: string[] = [...catalog.liveTools]
  for (const toolkit of catalog.toolkits) liveTools.push(...toolkit.liveTools)
  return {
    guideVersion: OPERATIONS_GUIDE.guideVersion,
    mode,
    scope: catalog.scope,
    workflow,
    ...(preferredTool ? { preferredTool } : {}),
    next,
    ...(actions.length ? { actions } : {}),
    workflows,
    guidance: focus && !preferredTool ? OPERATIONS_GUIDE.unavailableRead : focus?.guidance ?? route.guidance,
    ...(listedPlaybooks.length ? { playbooks: listedPlaybooks, playbookRule: OPERATIONS_GUIDE.playbookRule } : {}),
    approvalBoundary: OPERATIONS_GUIDE.approvalBoundary,
    approvalRule: OPERATIONS_GUIDE.approvalRule,
    authority: OPERATIONS_GUIDE.authority,
    operationsGuideUrl: OPERATIONS_GUIDE.operationsGuideUrl,
    ...(loadToolkits.length ? { loadToolkits } : {}),
    ...(includeCatalog ? catalog : {}),
    liveTools: [...new Set(liveTools)].sort(),
  }
}
