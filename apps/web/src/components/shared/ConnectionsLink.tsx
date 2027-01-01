import type { ReactNode } from 'react'
import { Link, useRouter } from '@tanstack/react-router'

/**
 * To the connections of a project, or to the setup of one `source` there. A plain link where the page
 * stands without a router, as in an embed.
 */
export function ConnectionsLink({ projectName, source = 'connections', children, ...link }: {
  projectName: string
  source?: 'connections' | 'analytics' | 'search-console'
  className?: string
  'aria-label'?: string
  children: ReactNode
}) {
  if (!(useRouter({ warn: false }) as unknown)) {
    return <a href={`/projects/${encodeURIComponent(projectName)}/settings#${source}`} {...link}>{children}</a>
  }
  return <Link to="/projects/$projectName/settings" params={{ projectName }} hash={source} {...link}>{children}</Link>
}
