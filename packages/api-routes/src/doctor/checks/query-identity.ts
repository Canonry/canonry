import {
  CheckCategories,
  CheckNotificationPolicies,
  CheckScopes,
  CheckStatuses,
  shellQuote,
} from '@canonry/canonry-contracts'
import { readUnmergedCaseVariants } from '../../query-identity.js'
import type { CheckDefinition } from '../types.js'

/** `"Root canal" / "root canal"` for each group, so the summary names the spellings. */
function listGroups(groups: ReadonlyArray<{ spellings: string[] }>): string {
  return groups.map(group => group.spellings.map(spelling => `"${spelling}"`).join(' / ')).join('; ')
}

/**
 * A tracked query is one row per `normalizeQueryText` key. Pairs stored before
 * that rule merge on their own (at startup and hourly); this check names the
 * ones that cannot, and why. It reads stored rows only and never writes.
 */
export const QUERY_IDENTITY_CHECKS: readonly CheckDefinition[] = [
  {
    id: 'queries.identity.case-variants',
    category: CheckCategories.config,
    scope: CheckScopes.project,
    title: 'Each tracked query stored once',
    // An advisory about stored rows, never an outage: it stays out of health alerts.
    notificationPolicy: CheckNotificationPolicies.silent,
    run: (ctx) => {
      if (!ctx.project) {
        return { status: CheckStatuses.skipped, code: 'queries.identity.no-project', summary: 'Project context required.' }
      }
      const project = ctx.project.name
      const groups = readUnmergedCaseVariants(ctx.db, ctx.project.id)
      if (groups.length === 0) {
        return {
          status: CheckStatuses.ok,
          code: 'queries.identity.unique',
          summary: `Every tracked query in ${project} is stored once, ignoring case and surrounding spaces.`,
        }
      }
      const details = { groups }
      const held = groups.filter(group => group.reason === 'measurement')
      if (held.length > 0) {
        return {
          status: CheckStatuses.warn,
          code: 'queries.identity.case-variants-held',
          summary: `${held.length} ${held.length === 1 ? 'query is' : 'queries are'} tracked in more than one spelling, and the measurement setup holds more than one of them, so they cannot merge on their own: ${listGroups(held)}.`,
          remediation: `In Queries, keep one spelling of each and remove the others from the measurement setup; they then merge within the hour. From the CLI: \`canonry measurement-plan advanced ${shellQuote(project)} query-preview <change.json>\`, then \`canonry measurement-plan advanced ${shellQuote(project)} query-commit <change.json>\`.`,
          details,
        }
      }
      const unchecked = groups.filter(group => group.reason === 'unreadable-plan')
      if (unchecked.length > 0) {
        return {
          status: CheckStatuses.warn,
          code: 'queries.identity.case-variants-unchecked',
          summary: `${unchecked.length} ${unchecked.length === 1 ? 'query is' : 'queries are'} tracked in more than one spelling, and the measurement plan or draft could not be read to see which it holds: ${listGroups(unchecked)}.`,
          remediation: `Check the measurement setup with \`canonry measurement-plan show ${shellQuote(project)}\`; the spellings merge once the plan and draft read cleanly.`,
          details,
        }
      }
      return {
        status: CheckStatuses.warn,
        code: 'queries.identity.case-variants-pending',
        summary: `${groups.length} ${groups.length === 1 ? 'query is' : 'queries are'} tracked in more than one spelling and will merge within the hour, once no sweep is running: ${listGroups(groups)}.`,
        remediation: 'Nothing to do: each merges into one row with all its answers.',
        details,
      }
    },
  },
]
