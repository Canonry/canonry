import { Link } from '@tanstack/react-router'
import { EmptyState } from '../components/shared/EmptyState.js'
import { Button } from '../components/ui/button.js'

export function NotFoundPage() {
  return (
    <div className="page-room">
      <EmptyState
        as="h1"
        title="Page not found"
        action={<Button asChild size="lg"><Link to="/projects">View projects</Link></Button>}
      >
        This page may have moved. Choose a project to continue.
      </EmptyState>
    </div>
  )
}
