import { measurementTargetNameIssueMessage, type MeasurementTargetNameIssue } from '@canonry/canonry-contracts'

/** What to know about the names typed in the field above. None of it stops a save. */
export function NameIssues({ id, issues }: { id: string; issues: readonly MeasurementTargetNameIssue[] }) {
  if (issues.length === 0) return null
  return (
    <ul id={id} className="mt-2 space-y-1" aria-label="Name warnings">
      {issues.map(issue => (
        <li key={`${issue.field}:${issue.index}`} className="text-label-14 text-caution">{measurementTargetNameIssueMessage(issue)}</li>
      ))}
    </ul>
  )
}
