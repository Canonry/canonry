import type { ReactNode } from 'react'
import { Link, useRouter } from '@tanstack/react-router'

/** To the connections of a project. A plain link where the page stands without a router, as in an embed. */
export function ConnectionsLink({ projectName, className, children }: { projectName: string; className?: string; children: ReactNode }) {
  if (!(useRouter({ warn: false }) as unknown)) {
    return <a href={`/projects/${encodeURIComponent(projectName)}/settings#connections`} className={className}>{children}</a>
  }
  return <Link to="/projects/$projectName/settings" params={{ projectName }} hash="connections" className={className}>{children}</Link>
}
