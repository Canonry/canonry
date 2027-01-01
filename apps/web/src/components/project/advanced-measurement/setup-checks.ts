import { MEASUREMENT_DRAFT_MAX_TARGETS, measurementNameKey } from '@canonry/canonry-contracts'
import type {
  MeasurementDraftAuthoring,
  MeasurementDraftCompileCheck,
  MeasurementDraftDiff,
  MeasurementPlanV2,
} from '@canonry/canonry-contracts'
import type { MeasurementPlanResponse } from '@canonry/canonry-api-client'

import { counted, countedProperties, listed } from './setup-text.js'

/** One thing the server's check found, in the operator's words and beside the step that fixes it. */
export interface SetupIssue {
  id: string
  /** `setup` is the project or the setup as a whole, which no step fixes on its own. */
  step: 'properties' | 'queries' | 'setup'
  /** Stops publishing. The rest is worth a look and can be published as it is. */
  blocking: boolean
  title: string
  detail: string
  /** Properties whose names fix it, so their names can be edited where the issue is shown. */
  propertyIds?: readonly string[]
  /** Counting those Properties' own names as mentions fixes it too. */
  canCount?: true
}

/** A name that counts as a mention for more than one Property. */
export interface SharedPropertyName {
  name: string
  propertyIds: readonly string[]
}

interface CheckContext {
  authoring: MeasurementDraftAuthoring
  queries: readonly { id: string; query: string }[]
}

interface RuleCopy {
  step: SetupIssue['step']
  title: string
  detail: string
  /** What the rule counts, for a rule that is reported once per item. */
  count?: (count: number) => string
  /** Saving the Property's names fixes it. */
  names?: true
  /** So does saying that its own name counts as a mention. */
  canCount?: true
}

function leftOutOfMentioned(count: number): string {
  return `Until then, Mentioned leaves ${count === 1 ? 'this Property' : `these ${countedProperties(count)}`} out.`
}

const RULES: Readonly<Record<string, RuleCopy>> = {
  'invalid-project-identity': {
    step: 'setup', title: 'Fix the project domain',
    detail: 'The project domain is not valid. Update it in project settings.',
  },
  'invalid-compiled-plan': {
    step: 'setup', title: 'Fix setup details',
    detail: 'A setup value could not be validated. Check the affected item.',
  },
  'compiled-plan-too-large': {
    step: 'setup', title: 'Reduce setup size',
    detail: 'This setup is too large to publish. Remove Properties, queries or groups.',
  },
  'target-limit-exceeded': {
    step: 'properties', title: 'Reduce Properties',
    detail: `A setup measures up to ${countedProperties(MEASUREMENT_DRAFT_MAX_TARGETS)}. Leave some out.`,
  },
  'duplicate-target-key': {
    step: 'properties', title: 'Resolve duplicate Properties',
    detail: 'Two Properties use the same setup identifier. Leave one out and add it again.',
  },
  'no-included-targets': {
    step: 'properties', title: 'Include a Property',
    detail: 'Every Property is left out. Include at least one.',
  },
  'target-url-matcher-invalid': {
    step: 'properties', title: 'Fix a Property page',
    detail: 'Its page is not a valid web address. Leave the Property out, or add it again with the right address.',
  },
  'target-url-matcher-unowned': {
    step: 'properties', title: 'Use a page on the project domain',
    detail: 'Its page must be on the project domain or one of its subdomains. Leave the Property out, or add its domain in project settings.',
  },
  'target-url-matcher-ambiguous': {
    step: 'properties', title: 'Two Properties use the same page',
    detail: 'A citation of that page could count for either of them. Leave one of them out.',
  },
  'target-identity-alias-unqualified': {
    step: 'properties', title: 'Fix a qualified name', names: true,
    detail: 'A qualified name must include one of the Property’s names plus more words, such as a street or city.',
  },
  'target-name-unconfirmed': {
    step: 'properties', title: 'Names without your brand do not count as mentions yet', names: true, canCount: true,
    detail: 'An answer about another business can use the same name. Count the names that only mean you.',
    count: leftOutOfMentioned,
  },
  'target-without-aliases': {
    step: 'properties', title: 'Add names that count as a mention', names: true,
    detail: 'Without a name a Property can be cited, but never mentioned.',
    count: leftOutOfMentioned,
  },
  'duplicate-group-key': {
    step: 'properties', title: 'Resolve duplicate groups',
    detail: 'Two groups use the same setup identifier. Remove one and create it again.',
  },
  'group-unknown-target': {
    step: 'properties', title: 'Fix group Properties',
    detail: 'A group contains a Property that is no longer in this setup. Add the Property again, or remove the group.',
  },
  'group-excluded-target': {
    step: 'properties', title: 'Include or remove a grouped Property',
    detail: 'A group contains a Property that is left out. Include it, or take it out of the group.',
  },
  'competitor-invalid-domain': {
    step: 'properties', title: 'Fix a competitor domain',
    detail: 'Enter a valid competitor domain in the group.',
  },
  'competitor-matches-project': {
    step: 'properties', title: 'Remove a project domain',
    detail: 'A competitor cannot use the project domain.',
  },
  'competitor-duplicate': {
    step: 'properties', title: 'Remove a duplicate competitor',
    detail: 'List each competitor domain only once in a group.',
  },
  'duplicate-assignment': {
    step: 'queries', title: 'Remove a duplicate query',
    detail: 'A query can be assigned to a Property only once. Unassign it, then assign it again.',
  },
  'assignment-unknown-target': {
    step: 'queries', title: 'Fix a query assignment',
    detail: 'A query is assigned to a Property that is no longer in this setup. Unassign it, or add the Property again.',
  },
  'assignment-excluded-target': {
    step: 'queries', title: 'Include or unassign a Property',
    detail: 'A query is assigned to a Property that is left out. Include the Property, or change the query’s Properties.',
  },
  'assignment-unknown-query': {
    step: 'queries', title: 'Unassign an unavailable query',
    detail: 'This setup uses a query the project no longer tracks. Unassign it, or add the query back to the project.',
  },
  'assignment-unclassified': {
    step: 'queries', title: 'Assign a query again',
    detail: 'It is not known whether this query names your brand. Unassign it, then assign it again.',
  },
  'assignment-query-provenance-conflict': {
    step: 'queries', title: 'Assign a query again',
    detail: 'The saved assignments of one query do not agree. Unassign it, then assign it again.',
  },
  'query-limit-exceeded': {
    step: 'queries', title: 'Reduce queries',
    detail: 'This setup has more different queries than can be published. Unassign some.',
  },
  'target-without-assignments': {
    step: 'queries', title: 'Some Properties have no queries',
    detail: 'Nothing is measured for a Property without a query.',
  },
  'execution-context-no-provider': {
    step: 'queries', title: 'Choose an answer engine',
    detail: 'Connect an engine to the project, or choose one when you assign.',
    count: count => `${counted(count, 'query assignment')} need${count === 1 ? 's' : ''} an engine.`,
  },
  'invalid-provider-model': {
    step: 'queries', title: 'Fix an answer engine',
    detail: 'The engine cannot run the model saved with these assignments. Assign them again on another engine.',
  },
  'invalid-location': {
    step: 'queries', title: 'Fix a location',
    detail: 'These assignments use a location the project no longer has. Add the location back in project settings.',
  },
  'execution-context-location-mismatch': {
    step: 'queries', title: 'Fix a location',
    detail: 'A location changed after these assignments were published. Restore it in project settings, or unassign the queries and assign them again.',
  },
  'duplicate-execution-context': {
    step: 'queries', title: 'Assign a query again',
    detail: 'A query runs twice on the same engine and location. Unassign it, then assign it again.',
  },
  'execution-key-conflict': {
    step: 'queries', title: 'Assign a query again',
    detail: 'Two saved assignments use the same run for different queries. Unassign them, then assign them again.',
  },
  'reporting-scope-duplicate-key': {
    step: 'queries', title: 'Resolve duplicate markets',
    detail: 'Two markets use the same setup identifier. Edit one of them.',
  },
  'reporting-scope-duplicate-edge': {
    step: 'queries', title: 'Fix a market',
    detail: 'A market lists the same assignment twice. Edit the market and choose its assignments again.',
  },
  'reporting-scope-edge-rebuilt': {
    step: 'queries', title: 'A market changed',
    detail: 'Some of its assignments moved to another engine or location. The market follows them.',
  },
  'reporting-scope-edge-pruned': {
    step: 'queries', title: 'A market changed',
    detail: 'Some of its assignments were removed, so the market no longer counts them.',
  },
}

const BLOCKED: RuleCopy = {
  step: 'setup', title: 'An unexpected setup issue blocks publishing',
  detail: 'Check the affected item. If it stays blocked, contact support.',
}
const UNUSUAL: RuleCopy = {
  step: 'setup', title: 'An unexpected setup issue needs a look',
  detail: 'Check the affected item before publishing. If it stays, contact support.',
}

/** Rules that describe the publish itself, not something to fix. */
const HISTORY_RULE = 'active-revision-schema-v1'

function itemAt<Item extends { stableKey: string }>(items: readonly Item[], reference: string | number | undefined): Item | undefined {
  return typeof reference === 'number' ? items[reference] : items.find(item => item.stableKey === reference)
}

function propertyName(authoring: MeasurementDraftAuthoring, propertyId: string | undefined): string {
  return authoring.targets.find(target => target.stableKey === propertyId)?.label ?? 'a Property'
}

/** The Property, group, assignment or market a check points at, in names the operator knows. */
function affectedBy(check: MeasurementDraftCompileCheck, { authoring, queries }: CheckContext): string | undefined {
  const [kind, reference, field, index] = check.path
  if (kind === 'identities') return 'Project domain'
  if (kind === 'targets') {
    const target = itemAt(authoring.targets, reference)
    const value = typeof index !== 'number' ? undefined
      : field === 'urlMatchers' ? target?.urlMatchers[index]
        : field === 'aliases' ? target?.aliases[index]
          : field === 'identityAliases' ? target?.identityAliases?.[index] : undefined
    return target && (value ? `${target.label} · ${value}` : target.label)
  }
  if (kind === 'groups') {
    const group = itemAt(authoring.groups, reference)
    const value = typeof index !== 'number' ? undefined
      : field === 'competitors' ? group?.competitors.at(index)?.domain
        : field === 'targetKeys' ? propertyName(authoring, group?.targetKeys[index]) : undefined
    return group && (value ? `${group.label} · ${value}` : group.label)
  }
  if (kind === 'reportingScopes') return itemAt(authoring.reportingScopes ?? [], reference)?.label
  if (kind !== 'assignments' || typeof reference !== 'number') return undefined
  const assignment = authoring.assignments[reference]
  if (!assignment) return undefined
  const context = { ...authoring.defaultContext, ...assignment.contextOverride }
  const last = check.path.at(-1)
  return [
    propertyName(authoring, assignment.targetKey),
    queries.find(query => query.id === assignment.queryId)?.query ?? 'an unavailable query',
    check.ruleId === 'invalid-provider-model' && typeof last === 'string' ? context.models?.[last]
      : check.ruleId === 'invalid-location' && typeof last === 'number' ? context.locations?.[last] : undefined,
  ].filter(Boolean).join(' · ')
}

function affectedLine(affected: ReadonlySet<string>): string {
  return affected.size > 0 ? ` Affected: ${listed([...affected])}.` : ''
}

/** Names shared by several Properties. The server reports each one only on the Properties after the first. */
export function sharedPropertyNames(checks: readonly MeasurementDraftCompileCheck[], authoring: MeasurementDraftAuthoring): SharedPropertyName[] {
  const shared = new Map<string, string>()
  for (const check of checks) {
    if (check.ruleId !== 'target-alias-ambiguous') continue
    const [, reference, , index] = check.path
    const name = typeof index === 'number' ? itemAt(authoring.targets, reference)?.aliases[index] : undefined
    if (name && !shared.has(measurementNameKey(name))) shared.set(measurementNameKey(name), name)
  }
  if (shared.size === 0) return []

  const owners = new Map<string, Set<string>>()
  for (const target of authoring.targets) {
    if (target.status !== 'included') continue
    for (const alias of target.aliases) {
      const key = measurementNameKey(alias)
      if (shared.has(key)) owners.set(key, (owners.get(key) ?? new Set()).add(target.stableKey))
    }
  }
  return [...shared].map(([key, name]) => ({ name, propertyIds: [...owners.get(key) ?? []] }))
}

function sharedNameIssue({ name, propertyIds }: SharedPropertyName, authoring: MeasurementDraftAuthoring): SetupIssue {
  const count = propertyIds.length
  return {
    id: `shared-name:${measurementNameKey(name)}`,
    step: 'properties',
    blocking: true,
    title: `“${name}” counts as a mention for ${count === 2 ? 'two' : count} Properties`,
    detail: `${listed(propertyIds.map(id => propertyName(authoring, id)))} ${count === 2 ? 'both' : 'all'} use it. Keep it on one of them.`,
    propertyIds,
  }
}

/** Turns the server's checks into one issue per thing to do, however many items each covers. */
export function setupIssues(checks: readonly MeasurementDraftCompileCheck[], context: CheckContext): SetupIssue[] {
  const { authoring } = context
  const issues = sharedPropertyNames(checks, authoring).map(shared => sharedNameIssue(shared, authoring))
  const nothingAssigned = authoring.assignments.length === 0
  if (nothingAssigned && authoring.targets.some(target => target.status === 'included')) {
    issues.push({
      id: 'no-assignments',
      step: 'queries',
      blocking: true,
      title: 'Assign at least one query',
      detail: 'No Property has a query yet, so there is nothing to measure.',
    })
  }

  const grouped = new Map<string, { check: MeasurementDraftCompileCheck; paths: Set<string>; affected: Set<string>; propertyIds: Set<string> }>()
  for (const check of checks) {
    if (check.ruleId === 'target-alias-ambiguous' || check.ruleId === HISTORY_RULE) continue
    if (check.ruleId === 'target-without-assignments' && nothingAssigned) continue
    const key = `${check.ruleId}:${check.severity}`
    const group = grouped.get(key) ?? { check, paths: new Set<string>(), affected: new Set<string>(), propertyIds: new Set<string>() }
    group.paths.add(JSON.stringify(check.path))
    const affected = affectedBy(check, context)
    if (affected) group.affected.add(affected)
    const target = check.path[0] === 'targets' ? itemAt(authoring.targets, check.path[1]) : undefined
    if (target) group.propertyIds.add(target.stableKey)
    grouped.set(key, group)
  }
  for (const [id, { check, paths, affected, propertyIds }] of grouped) {
    const blocking = check.severity === 'fail'
    const rule = RULES[check.ruleId] ?? (blocking ? BLOCKED : UNUSUAL)
    const count = rule.count ? ` ${rule.count(paths.size)}` : ''
    issues.push({
      id,
      step: rule.step,
      blocking,
      title: rule.title,
      detail: `${rule.detail}${count}${affectedLine(affected)}`,
      ...(rule.names ? { propertyIds: [...propertyIds] } : {}),
      ...(rule.canCount ? { canCount: true } : {}),
    })
  }
  return issues
}

/** What one run of the checked setup asks for. The plan is the server's; this only counts what it lists. */
export function eachRun(plan: MeasurementPlanV2): string {
  const requests = plan.executionNodes.reduce((total, node) => total + node.expectedSnapshots, 0)
  const queries = new Set(plan.executionNodes.map(node => node.queryId)).size
  const engines = new Set(plan.executionNodes.flatMap(node => node.context.providers)).size
  const locations = new Set(plan.executionNodes.map(node => node.context.location?.label ?? '')).size
  const upTo = requests === queries * engines * locations ? '' : 'up to '
  return `${counted(requests, 'provider request')}: ${counted(queries, 'query', 'queries')} on ${upTo}${counted(engines, 'answer engine')}`
    + (locations > 1 ? ` from ${upTo}${counted(locations, 'location')}` : '')
}

/** What the server counted as different from the setup that is live now, or null when it counted nothing. */
export function countedChanges(checks: readonly MeasurementDraftCompileCheck[], diff: MeasurementDraftDiff): string | null {
  if (checks.some(check => check.ruleId === HISTORY_RULE)) return 'Existing results stay visible after you publish this setup.'
  if (diff.activeRevision === null) return null
  const properties = diff.targets.added.length + diff.targets.removed.length + diff.targets.changed.length
  const groups = diff.groups.added.length + diff.groups.removed.length + diff.groups.changed.length
  const assignments = diff.assignments.added + diff.assignments.removed + diff.assignments.reclassified
  const changes = [
    ...(properties > 0 ? [counted(properties, 'Property change')] : []),
    ...(assignments > 0 ? [counted(assignments, 'query assignment change')] : []),
    ...(groups > 0 ? [counted(groups, 'group change')] : []),
  ]
  return changes.length > 0 ? changes.join(', ') : null
}

/** What publishing would change, or null when no setup is live or the live one is not known. */
export function publishedChanges(
  reviewed: { baseActiveRevision: number | null; compiledChecksum: string; changes: string | null },
  published: MeasurementPlanResponse['active'] | undefined,
): { text: string; none: boolean } | null {
  if (reviewed.changes) return { text: reviewed.changes, none: false }
  if (!published || published.revision !== reviewed.baseActiveRevision || published.plan.schemaVersion !== 2) return null
  // The counts leave out markets and engines, so only the checksum can tell that nothing changed.
  return published.plan.compiledChecksum === reviewed.compiledChecksum
    ? { text: 'No changes from the published setup.', none: true }
    : { text: 'Changes to markets or answer engines only.', none: false }
}
