import { useNavigate, useSearch, useRouterState } from '@tanstack/react-router'
import { rootRoute } from '../router/routes.js'

export function useDrawer() {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { runId?: string; evidenceId?: string; evidenceTab?: 'sources' }
  const currentPath = useRouterState({ select: (s) => s.location.pathname })
  const runId = search.runId ?? null
  const evidenceId = search.evidenceId ?? null

  const openRun = (id: string): void => {
    void navigate({ to: currentPath, from: rootRoute.to, search: (prev) => ({ ...prev, runId: id, evidenceId: undefined, evidenceTab: undefined }) })
  }

  const openEvidence = (id: string, evidenceTab?: 'sources'): void => {
    void navigate({ to: currentPath, from: rootRoute.to, search: (prev) => ({ ...prev, evidenceId: id, evidenceTab, runId: undefined }) })
  }

  const closeDrawer = (): void => {
    void navigate({ to: currentPath, from: rootRoute.to, search: (prev) => ({ ...prev, runId: undefined, evidenceId: undefined, evidenceTab: undefined }) })
  }

  return { runId, evidenceId, evidenceTab: search.evidenceTab, openRun, openEvidence, closeDrawer }
}
