import { createContext, useContext } from 'react'
import type { DashboardVm, HealthSnapshot } from '../view-models.js'

interface DashboardContextValue {
  dashboard: DashboardVm
  health: HealthSnapshot
}

const DashboardContext = createContext<DashboardContextValue | null>(null)
export const DashboardProvider = DashboardContext.Provider
export function useInitialDashboard() { return useContext(DashboardContext) }

/** Session selection, resolved against the projects still available to this account. */
export const WorkspaceProjectName = createContext<string | undefined>(undefined)

/** Project pages own the destinations rendered in the shell's navigation slot. */
export const ProjectNavigationSlot = createContext<HTMLDivElement | null>(null)
