import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'

import { heyClient, type ApiProject } from '../api.js'
import { getApiV1ProjectsOptions } from '@canonry/canonry-api-client/react-query'
import { Button } from '../components/ui/button.js'
import { Card } from '../components/ui/card.js'
import { ServerTrafficSection } from '../components/project/ServerTrafficSection.js'

export function TrafficPage() {
  const [selectedProject, setSelectedProject] = useState<string>('')

  const projectsQuery = useQuery(getApiV1ProjectsOptions({ client: heyClient }))
  const projects: ApiProject[] = projectsQuery.data ?? []

  const activeProject = useMemo(() => {
    if (projects.some(project => project.name === selectedProject)) return selectedProject
    return projects[0]?.name ?? ''
  }, [selectedProject, projects])

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Traffic sources</h1>
          <p className="page-subtitle">
            AI crawler hits and referral sessions from your server logs · Last 24 hours
          </p>
        </div>
      </div>

      <section>
        {projects.length > 1 && (
          <label className="mb-4 flex w-fit max-w-full items-center gap-2 text-label-14-strong text-secondary" htmlFor="traffic-project">
            Project
            <select
              id="traffic-project"
              className="h-9 min-w-0 max-w-full rounded-md pointer-coarse:min-h-11 sm:min-w-44 border border-base bg-bg px-2 text-label-14 text-heading outline-none transition focus:border-mono-500 focus:ring-1 focus:ring-mono-500"
              value={activeProject}
              onChange={(event) => setSelectedProject(event.target.value)}
            >
              {projects.map((project) => (
                <option key={project.id} value={project.name}>
                  {project.displayName ?? project.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {projectsQuery.isPending ? (
          <p role="status" className="text-copy-14 text-secondary">Loading projects…</p>
        ) : projectsQuery.isError && !activeProject ? (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p className="text-copy-14 text-negative">Could not load projects.</p>
            <Button variant="outline" size="sm" onClick={() => { void projectsQuery.refetch() }}>Retry</Button>
          </div>
        ) : !activeProject ? (
          <Card className="p-6 text-center text-label-14 text-muted">No projects yet.</Card>
        ) : (
          <ServerTrafficSection key={activeProject} projectName={activeProject} view="sources" />
        )}
      </section>
    </div>
  )
}
