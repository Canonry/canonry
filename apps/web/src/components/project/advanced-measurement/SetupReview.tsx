import { useRef, useState, type ReactNode } from 'react'
import { Diff, RefreshCw } from 'lucide-react'

import { ShowMoreRows } from '../../shared/DataTableControls.js'
import { InfoTooltip } from '../../shared/InfoTooltip.js'
import { Notice } from '../../shared/Notice.js'
import { Button } from '../../ui/button.js'
import { DraftNamesForm } from './DraftNamesForm.js'
import type { SetupIssue } from './setup-checks.js'
import { useFocusAfter } from './setup-forms.js'
import type { SetupGroup, SetupProperty, SetupPropertyNames, SetupQuery } from './setup-model.js'
import { ACTION, StepActions, StepHeading, StepMark, ViewerNotice, type AdvancedMeasurementAccess } from './setup-parts.js'
import type { AdvancedMeasurementSetupStep, SetupStepStatuses } from './setup-steps.js'
import { counted, countedProperties, countNamesLabel } from './setup-text.js'

export interface AdvancedMeasurementReviewStepProps {
  access?: AdvancedMeasurementAccess
  statuses: SetupStepStatuses
  importSummary: string
  properties: readonly SetupProperty[]
  groups: readonly SetupGroup[]
  queries: readonly SetupQuery[]
  brandNames: readonly string[]
  /** The server checks the saved setup on its own after every change. `checked` is about exactly what is shown. */
  check: 'checking' | 'checked' | 'failed'
  onCheckAgain: () => void
  issues: readonly SetupIssue[]
  /** What one run asks for. Null until the setup can be published. */
  eachRun: string | null
  /** What publishing changes in the setup that is live now. With `none` there is nothing to publish. */
  changes: { text: string; none: boolean } | null
  onSaveNames: (names: readonly SetupPropertyNames[]) => Promise<string | null>
  /** Counts the own names of these Properties as mentions. */
  onCountNames: (propertyIds: readonly string[]) => Promise<boolean>
  onEditStep: (step: AdvancedMeasurementSetupStep) => void
  /** A queued or running check uses the published setup, so publishing waits for it. */
  sweepActive: boolean
  canPublish: boolean
  isPublishing: boolean
  isBusy: boolean
  onPublish: () => void
  onBack: () => void
}

/** More Properties than this are edited in their own step, where they can be searched. */
const EDITABLE_IN_PLACE = 3
const ISSUE_ROWS = 10
const GROUPS_NAMED = 6

function propertiesSummary(properties: readonly SetupProperty[], groups: readonly SetupGroup[]): string {
  const included = properties.filter(property => property.state === 'included')
  const undecided = properties.filter(property => property.state === 'new').length
  const ungrouped = included.filter(property => property.groupIds.length === 0).length
  const sizes = groups.map(group => `${group.name} ${included.filter(property => property.groupIds.includes(group.id)).length}`)
  return [
    groups.length === 0 ? `${countedProperties(included.length)}, no groups.`
      : `${countedProperties(included.length)} in ${counted(groups.length, 'group')}: ${sizes.slice(0, GROUPS_NAMED).join(', ')}${sizes.length > GROUPS_NAMED ? ` and ${sizes.length - GROUPS_NAMED} more` : ''}${ungrouped > 0 ? `, ${ungrouped} in no group` : ''}.`,
    ...(undecided > 0 ? [`${counted(undecided, 'new page')} not in the setup yet.`] : []),
  ].join(' ')
}

function queriesSummary(properties: readonly SetupProperty[], queries: readonly SetupQuery[]): string {
  const assigned = queries.filter(query => query.propertyIds.length > 0)
  if (assigned.length === 0) return 'No query is assigned yet.'
  const measured = new Set(assigned.flatMap(query => query.propertyIds))
  const without = properties.filter(property => property.state === 'included' && !measured.has(property.id)).length
  const assignments = assigned.flatMap(query => query.propertyIds).length
  return `${counted(assigned.length, 'query', 'queries')}, ${counted(assignments, 'assignment')}. ${without === 0 ? 'Every Property has at least one query.' : `${countedProperties(without)} ${without === 1 ? 'has' : 'have'} no query.`}`
}

function standing(check: AdvancedMeasurementReviewStepProps['check'], unchanged: boolean, toFix: number, toLookAt: number): string {
  if (check === 'checking') return 'Checking your setup…'
  if (unchanged) return 'This is the setup that is published now.'
  if (toFix > 0) return `${toFix === 1 ? 'One thing' : `${toFix} things`} to fix before you can publish.`
  if (toLookAt > 0) return `You can publish, but look at ${toLookAt === 1 ? 'one thing' : `${toLookAt} things`} first.`
  return 'Ready to publish.'
}

export function AdvancedMeasurementReviewStep({
  access,
  statuses,
  importSummary,
  properties,
  groups,
  queries,
  brandNames,
  check,
  onCheckAgain,
  issues,
  eachRun,
  changes,
  onSaveNames,
  onCountNames,
  onEditStep,
  sweepActive,
  canPublish,
  isPublishing,
  isBusy,
  onPublish,
  onBack,
}: AdvancedMeasurementReviewStepProps) {
  const [openedIssue, setOpenedIssue] = useState<SetupIssue | null>(null)
  const rowsRef = useRef<HTMLUListElement>(null)
  const viewer = access === 'viewer'
  const unchanged = changes?.none ?? false
  const toFix = issues.filter(issue => issue.blocking).length
  // Someone else can change the setup while names are typed for a problem. The problem stays as it was opened until
  // the names are saved or cancelled, unless none of its Properties is left.
  const openIssue = openedIssue && properties.some(property => openedIssue.propertyIds?.includes(property.id)) ? openedIssue : null
  const shownIssues = !openIssue ? issues
    : issues.some(issue => issue.id === openIssue.id) ? issues.map(issue => issue.id === openIssue.id ? openIssue : issue) : [openIssue, ...issues]

  async function saveNames(names: readonly SetupPropertyNames[]): Promise<string | null> {
    const failure = await onSaveNames(names)
    if (failure !== null) return failure
    // The next check takes a solved problem away, so the list it was in keeps the place.
    setOpenedIssue(null)
    rowsRef.current?.focus()
    return null
  }

  async function countNames(propertyIds: readonly string[]) {
    if (await onCountNames(propertyIds)) rowsRef.current?.focus()
  }

  function issuesOf(step: SetupIssue['step']): ReactNode {
    return (
      <Issues
        issues={shownIssues.filter(issue => issue.step === step)}
        properties={properties}
        brandNames={brandNames}
        openIssue={openIssue}
        isBusy={isBusy}
        onOpen={setOpenedIssue}
        onSaveNames={saveNames}
        onCountNames={ids => { void countNames(ids) }}
      />
    )
  }

  function editStep(step: Exclude<AdvancedMeasurementSetupStep, 'review'>, label: string): ReactNode {
    if (viewer) return null
    return <Button type="button" size="sm" variant="outline" disabled={isBusy} aria-label={`Edit ${label}`} onClick={() => onEditStep(step)}>Edit</Button>
  }

  return (
    <section aria-labelledby="advanced-measurement-review-title" className="space-y-8">
      <StepHeading id="advanced-measurement-review-title" description={viewer || check === 'failed' ? undefined : <span role="status">{standing(check, unchanged, toFix, issues.length - toFix)}</span>}>
        {viewer ? 'Review' : 'Review and publish'}
      </StepHeading>
      {viewer ? <ViewerNotice /> : null}
      {viewer || check !== 'failed' ? null : (
        <Notice tone="negative" role="alert" action={<Button type="button" variant="outline" className={ACTION} onClick={onCheckAgain}>Check again</Button>}>
          <p>Could not check this setup.</p>
        </Notice>
      )}

      <ul ref={rowsRef} tabIndex={-1} aria-label="Setup" className="border-t border-(--line-control) outline-none">
        <ReviewRow mark={<StepMark state={statuses.import.state} number={1} />} title="Import" summary={importSummary} action={editStep('import', 'Import')} />
        <ReviewRow mark={<StepMark state={statuses.properties.state} number={2} />} title="Properties" summary={propertiesSummary(properties, groups)} action={editStep('properties', 'Properties')}>
          {issuesOf('properties')}
        </ReviewRow>
        <ReviewRow
          mark={<StepMark state={statuses.queries.state} number={3} />}
          title="Queries"
          summary={<>{queriesSummary(properties, queries)} <InfoTooltip text="An assignment is one query checked for one Property." /></>}
          action={editStep('queries', 'Queries')}
        >
          {issuesOf('queries')}
        </ReviewRow>
        {issues.some(issue => issue.step === 'setup') ? (
          <ReviewRow mark={<StepMark state={issues.some(issue => issue.step === 'setup' && issue.blocking) ? 'fix' : 'open'} />} title="Setup" summary="About the project, or the setup as a whole.">
            {issuesOf('setup')}
          </ReviewRow>
        ) : null}
        {viewer ? null : (
          <ReviewRow
            mark={<RefreshCw className="size-5 text-secondary" strokeWidth={1.5} aria-hidden="true" />}
            title="Each run"
            summary={eachRun ?? (toFix > 0 ? 'Counted once nothing is left to fix.' : check === 'checking' ? 'Counting…' : 'Not counted.')}
          />
        )}
        {viewer || changes === null ? null : (
          <ReviewRow
            mark={<Diff className="size-5 text-secondary" strokeWidth={1.5} aria-hidden="true" />}
            title="What publishing changes"
            summary={changes.text}
          />
        )}
      </ul>

      {viewer ? null : (
        <StepActions>
          <Button type="button" variant="outline" className={ACTION} disabled={isBusy} onClick={onBack}>Back</Button>
          <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-3">
            {sweepActive ? <p role="status" className="text-copy-15 text-secondary">A check is queued or running. Publish after it finishes.</p>
              : toFix > 0 ? <p className="text-copy-15 text-secondary">Fix {toFix === 1 ? '1 thing' : `${toFix} things`} to publish</p>
                : openIssue ? <p className="text-copy-15 text-secondary">Save or cancel the names to publish</p>
                  : unchanged ? <p className="text-copy-15 text-secondary">Nothing to publish</p> : null}
            <Button type="button" className={ACTION} disabled={!canPublish || unchanged || isPublishing || openIssue !== null} onClick={onPublish}>
              {isPublishing ? 'Publishing setup…' : 'Publish setup'}
            </Button>
          </div>
        </StepActions>
      )}
    </section>
  )
}

/** One part of the setup in a line: how it stands, what is in it, and what is wrong with it. */
function ReviewRow({ mark, title, summary, action, children }: { mark: ReactNode; title: string; summary: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex gap-3.5 border-b border-(--line-row) py-5">
      <span className="flex h-6 w-5 shrink-0 items-center">{mark}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-x-6">
          <div className="min-w-0">
            <h3 className="text-copy-15-strong text-primary">{title}</h3>
            <p className="mt-0.5 text-copy-15 text-secondary wrap-anywhere">{summary}</p>
          </div>
          {action}
        </div>
        {children}
      </div>
    </li>
  )
}

function Issues({ issues, properties, brandNames, openIssue, isBusy, onOpen, onSaveNames, onCountNames }: {
  issues: readonly SetupIssue[]
  properties: readonly SetupProperty[]
  brandNames: readonly string[]
  openIssue: SetupIssue | null
  isBusy: boolean
  onOpen: (issue: SetupIssue | null) => void
  onSaveNames: (names: readonly SetupPropertyNames[]) => Promise<string | null>
  onCountNames: (propertyIds: readonly string[]) => void
}) {
  const [limit, setLimit] = useState(ISSUE_ROWS)
  if (issues.length === 0) return null
  return (
    <div className="mt-4 space-y-3">
      {[...issues.filter(issue => issue.blocking), ...issues.filter(issue => !issue.blocking)].slice(0, limit).map(issue => (
        <Issue
          key={issue.id}
          issue={issue}
          properties={properties.filter(property => issue.propertyIds?.includes(property.id))}
          brandNames={brandNames}
          open={openIssue?.id === issue.id}
          canOpen={openIssue === null}
          isBusy={isBusy}
          onOpen={() => onOpen(issue)}
          onClose={() => onOpen(null)}
          onSaveNames={onSaveNames}
          onCountNames={onCountNames}
        />
      ))}
      <ShowMoreRows visibleCount={Math.min(limit, issues.length)} totalCount={issues.length} itemLabel="problems" initialLimit={ISSUE_ROWS} onShowMore={() => setLimit(count => count + 100)} />
    </div>
  )
}

function Issue({ issue, properties, brandNames, open, canOpen, isBusy, onOpen, onClose, onSaveNames, onCountNames }: {
  issue: SetupIssue
  properties: readonly SetupProperty[]
  brandNames: readonly string[]
  open: boolean
  canOpen: boolean
  isBusy: boolean
  onOpen: () => void
  onClose: () => void
  onSaveNames: (names: readonly SetupPropertyNames[]) => Promise<string | null>
  onCountNames: (propertyIds: readonly string[]) => void
}) {
  const editRef = useRef<HTMLButtonElement>(null)
  const editable = properties.length > 0 && properties.length <= EDITABLE_IN_PLACE
  const uncountedIds = issue.canCount ? properties.filter(property => property.isUncounted).map(property => property.id) : []
  useFocusAfter(open, editRef)

  return (
    <div className={issue.blocking ? 'rounded-xl border border-caution bg-caution-soft px-5 py-4' : 'rounded-xl border border-(--line-control) px-5 py-4'}>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-[640px]">
          <p className="text-copy-15-strong text-primary wrap-anywhere">{issue.title}</p>
          <p className="mt-0.5 text-copy-15 text-secondary wrap-anywhere">{issue.detail}</p>
        </div>
        {open || !(editable || uncountedIds.length > 0) ? null : (
          <div className="flex flex-wrap gap-2">
            {uncountedIds.length > 0 ? <Button type="button" size="sm" variant="outline" disabled={!canOpen || isBusy} onClick={() => onCountNames(uncountedIds)}>{countNamesLabel(uncountedIds.length)}</Button> : null}
            {editable ? <Button ref={editRef} type="button" size="sm" variant={issue.blocking ? 'default' : 'outline'} disabled={!canOpen} onClick={onOpen}>Edit names</Button> : null}
          </div>
        )}
      </div>
      {editable && open ? <div className="mt-6"><DraftNamesForm properties={properties} brandNames={brandNames} onSave={onSaveNames} onCancel={onClose} /></div> : null}
    </div>
  )
}
