import { useEffect, useState } from 'react'

import { cn } from '../../../lib/utils.js'
import { Fold } from '../../shared/Fold.js'
import { Field, Tick } from '../../shared/SettingRows.js'
import { ToneBadge } from '../../shared/ToneBadge.js'
import { Button } from '../../ui/button.js'
import type { GroupMembershipMatchStatus, GroupMembershipPreview, GroupMembershipPreviewRow } from './service.js'
import { ACTION, CELL, HEAD_CELL, HEAD_ROW, ListFoot, ROW, TABLE } from './setup-parts.js'

export interface GroupMembershipImport {
  csv: string
  preview: GroupMembershipPreview | null
  isReviewing: boolean
  isApplying: boolean
  error: string | null
  notice: string | null
  onCsvChange: (csv: string) => void
  onReview: () => void | Promise<void>
  onApply: (acceptedRows: readonly number[]) => void | Promise<void>
}

const PAGE_ROWS = 50

function membershipTone(status: GroupMembershipMatchStatus): 'positive' | 'caution' | 'negative' | 'neutral' {
  if (status === 'matched') return 'positive'
  if (status === 'duplicate') return 'neutral'
  if (status === 'ambiguous' || status === 'proposed' || status === 'excluded') return 'caution'
  return 'negative'
}

function membershipLabel(status: GroupMembershipMatchStatus): string {
  if (status === 'matched') return 'Matched'
  if (status === 'duplicate') return 'Duplicate'
  if (status === 'ambiguous') return 'Ambiguous'
  if (status === 'proposed') return 'New page'
  if (status === 'excluded') return 'Property left out'
  if (status === 'invalid') return 'Invalid row'
  return 'Not matched'
}

function membershipMessage(row: GroupMembershipPreviewRow): string | null {
  if (row.status === 'matched') return null
  if (row.status === 'duplicate') return `Duplicates row ${row.duplicateOfRow}.`
  if (row.reason === 'group-label-ambiguous') return `More than one group matches “${row.group}”. Rename duplicate groups, then review the CSV again.`
  if (row.status === 'ambiguous') return 'More than one Property matches this row. Add an exact URL to choose one.'
  if (row.status === 'unmatched') return 'No included Property matches this row.'
  if (row.reason === 'group-key-conflict') return `The group name “${row.group}” conflicts with an existing setup identity. Rename the group, then review the CSV again.`
  if (row.status === 'invalid') return 'Check the Property, group, and optional URL fields.'
  if (row.status === 'proposed') return 'Add this new page as a Property before importing it.'
  return 'Include this Property before importing it.'
}

export function GroupMembershipImportPanel({ value }: { value: GroupMembershipImport }) {
  const [rowPage, setRowPage] = useState(0)
  const [attentionPage, setAttentionPage] = useState(0)
  const [acknowledgedPreview, setAcknowledgedPreview] = useState<string | null>(null)
  const preview = value.preview
  const attentionCount = preview?.counts.needsAttention ?? 0
  const matchedRows = preview?.rows.filter(row => row.status === 'matched') ?? []
  const previewRows = preview?.rows ?? []
  const attentionRows = previewRows.filter(row => row.status !== 'matched')
  const rowPageCount = Math.max(1, Math.ceil(previewRows.length / PAGE_ROWS))
  const shownRowPage = Math.min(rowPage, rowPageCount - 1)
  const shownRows = previewRows.slice(shownRowPage * PAGE_ROWS, (shownRowPage + 1) * PAGE_ROWS)
  const attentionPageCount = Math.max(1, Math.ceil(attentionRows.length / PAGE_ROWS))
  const shownAttentionPage = Math.min(attentionPage, attentionPageCount - 1)
  const shownAttentionRows = attentionRows.slice(shownAttentionPage * PAGE_ROWS, (shownAttentionPage + 1) * PAGE_ROWS)
  const canReview = value.csv.trim().length > 0 && !value.isReviewing && !value.isApplying
  const canApply = matchedRows.length > 0 && !value.isApplying
  const skippedRowsAcknowledged = preview !== null && acknowledgedPreview === preview.previewChecksum
  const reviewedAllAttentionRows = attentionRows.length > 0 && shownAttentionPage === attentionPageCount - 1

  useEffect(() => {
    setRowPage(0)
    setAttentionPage(0)
    setAcknowledgedPreview(null)
  }, [preview?.previewChecksum])

  async function readCsvFile(file: File | undefined): Promise<void> {
    if (!file) return
    try {
      value.onCsvChange(await file.text())
    } catch {
      // File.text() is the only browser read here. The controlled textarea keeps
      // the prior input intact if the browser refuses the read.
    }
  }

  return (
    <section aria-label="Import groups from CSV">
      <p className="max-w-[640px] text-copy-15 text-secondary">One row per Property puts it in a group. New groups are created for you.</p>
      <div className="mt-5 max-w-[664px] space-y-5">
        <label className="block">
          <span className="text-copy-15-strong text-primary">CSV file</span>
          <input
            aria-label="Group membership CSV file"
            type="file"
            accept=".csv,text/csv"
            disabled={value.isReviewing || value.isApplying}
            onChange={event => { void readCsvFile(event.currentTarget.files?.[0]) }}
            className="mt-1.5 block w-full text-copy-15 text-secondary file:mr-3 file:h-10 file:cursor-pointer file:rounded-lg file:border file:border-solid file:border-(--line-control) file:bg-transparent file:px-4 file:text-copy-15-strong file:text-primary hover:file:bg-(--picked) disabled:opacity-50 pointer-coarse:file:h-11"
          />
        </label>
        <Field size="wide" label="Or paste CSV" help="Use columns named property and group. URL is optional.">
          <textarea
            aria-label="Group membership CSV"
            rows={5}
            value={value.csv}
            disabled={value.isReviewing || value.isApplying}
            onChange={event => value.onCsvChange(event.currentTarget.value)}
            placeholder={'property,group,url\nHarbor House,Dallas,https://example.com/harbor-house'}
          />
        </Field>
        <Button type="button" variant="outline" className={ACTION} disabled={!canReview} onClick={() => { void value.onReview() }}>
          {value.isReviewing ? 'Reviewing CSV…' : 'Review CSV'}
        </Button>
        {value.error ? <p role="alert" className="text-copy-15 text-negative">{value.error}</p> : null}
        {value.notice ? <p role="status" className="text-copy-15 text-secondary">{value.notice}</p> : null}
      </div>

      {preview ? (
        <div className="mt-10" aria-live="polite">
          <h3 className="text-heading-18 text-primary">Review group membership</h3>
          <p className="mt-1 text-copy-15 text-secondary">
            {preview.counts.matchedRows} matched · {preview.counts.groupsReady} group{preview.counts.groupsReady === 1 ? '' : 's'} ready
            {attentionCount > 0 ? ` · ${attentionCount} need${attentionCount === 1 ? 's' : ''} attention` : ''}
          </p>
          {preview.groupChanges.length > 0 ? (
            <div className="stack-table mt-3 overflow-x-auto">
              <table className={TABLE}>
                <caption className="sr-only">Groups and memberships ready to apply</caption>
                <thead><tr className={HEAD_ROW}><th scope="col" className={HEAD_CELL}>Group</th><th scope="col" className={HEAD_CELL}>Change</th><th scope="col" className={cn(HEAD_CELL, 'w-[130px]')}>Properties</th><th scope="col" className={cn(HEAD_CELL, 'w-[240px]')}>New memberships</th></tr></thead>
                <tbody>
                  {preview.groupChanges.map(change => (
                    <tr key={change.groupKey} className={ROW}>
                      <td className={cn(CELL, 'font-medium')}>{change.label}</td>
                      <td data-label="Change" className={cn(CELL, 'text-secondary')}>{change.action === 'create' ? 'Create group' : 'Add to existing group'}</td>
                      <td data-label="Properties" className={cn(CELL, 'tabular-nums')}>{change.targetKeys.length}</td>
                      <td data-label="New memberships" className={cn(CELL, 'tabular-nums')}>{change.addedTargetKeys.length}{change.unchangedTargetKeys.length > 0 ? ` · ${change.unchangedTargetKeys.length} already members` : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
          {preview.rows.length > 0 ? (
            <Fold strong className="mt-6" summary={`Review CSV rows (${preview.counts.dataRows})`}>
              <div className="stack-table mt-3 overflow-x-auto">
                <table className={TABLE}>
                  <caption className="sr-only">CSV group membership review</caption>
                  <thead><tr className={HEAD_ROW}><th scope="col" className={cn(HEAD_CELL, 'w-16')}>Row</th><th scope="col" className={HEAD_CELL}>Property</th><th scope="col" className={HEAD_CELL}>Group</th><th scope="col" className={cn(HEAD_CELL, 'w-[36%]')}>Status</th></tr></thead>
                  <tbody>
                    {shownRows.map(row => (
                      <tr key={row.dataRow} className={ROW}>
                        <td className={cn(CELL, 'tabular-nums text-secondary')}>{row.dataRow}</td>
                        <td data-label="Property" className={cn(CELL, 'font-medium')}>{row.property}</td>
                        <td data-label="Group" className={cn(CELL, 'text-secondary')}>{row.group}</td>
                        <td data-label="Status" className={CELL}>
                          <ToneBadge tone={membershipTone(row.status)}>{membershipLabel(row.status)}</ToneBadge>
                          {membershipMessage(row) ? <p className="mt-1 text-copy-14 text-secondary">{membershipMessage(row)}</p> : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {rowPageCount > 1 ? (
                <ListFoot>
                  <span>Page {shownRowPage + 1} of {rowPageCount} · {preview.rows.length} rows</span>
                  <Button type="button" size="sm" variant="outline" disabled={shownRowPage === 0} onClick={() => setRowPage(page => Math.max(0, page - 1))}>Previous 50 rows</Button>
                  <Button type="button" size="sm" variant="outline" disabled={shownRowPage === rowPageCount - 1} onClick={() => setRowPage(page => Math.min(rowPageCount - 1, page + 1))}>Next 50 rows</Button>
                </ListFoot>
              ) : null}
            </Fold>
          ) : null}
          {attentionCount > 0 ? (
            <Fold strong className="mt-6" summary={`Fix ${attentionCount} row${attentionCount === 1 ? '' : 's'} before applying`}>
              <p className="max-w-[640px] text-copy-15 text-secondary">Correct these rows, or explicitly continue with only the reviewed matches. Rows needing attention are not added.</p>
              <div className="stack-table mt-3 overflow-x-auto">
                <table className={TABLE}>
                  <caption className="sr-only">CSV rows that need attention</caption>
                  <thead><tr className={HEAD_ROW}><th scope="col" className={cn(HEAD_CELL, 'w-16')}>Row</th><th scope="col" className={HEAD_CELL}>Property</th><th scope="col" className={HEAD_CELL}>Group</th><th scope="col" className={cn(HEAD_CELL, 'w-[36%]')}>Issue</th></tr></thead>
                  <tbody>
                    {shownAttentionRows.map(row => (
                      <tr key={row.dataRow} className={ROW}>
                        <td className={cn(CELL, 'tabular-nums text-secondary')}>{row.dataRow}</td>
                        <td data-label="Property" className={cn(CELL, 'font-medium')}>{row.property}</td>
                        <td data-label="Group" className={cn(CELL, 'text-secondary')}>{row.group}</td>
                        <td data-label="Issue" className={CELL}><ToneBadge tone={membershipTone(row.status)}>{membershipLabel(row.status)}</ToneBadge>{membershipMessage(row) ? <p className="mt-1 text-copy-14 text-secondary">{membershipMessage(row)}</p> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {attentionPageCount > 1 ? (
                <ListFoot>
                  <span>Exception page {shownAttentionPage + 1} of {attentionPageCount}</span>
                  <Button type="button" size="sm" variant="outline" disabled={shownAttentionPage === 0} onClick={() => setAttentionPage(page => Math.max(0, page - 1))}>Previous 50 exceptions</Button>
                  <Button type="button" size="sm" variant="outline" disabled={shownAttentionPage === attentionPageCount - 1} onClick={() => setAttentionPage(page => Math.min(attentionPageCount - 1, page + 1))}>Review next 50 exceptions</Button>
                </ListFoot>
              ) : null}
              <Tick
                className="mt-4 max-w-[640px]"
                label={`I reviewed the exceptions and understand that ${attentionCount} row${attentionCount === 1 ? '' : 's'} will be skipped.`}
                checked={skippedRowsAcknowledged}
                disabled={value.isApplying || !reviewedAllAttentionRows}
                onChange={checked => setAcknowledgedPreview(checked ? preview.previewChecksum : null)}
              />
              <Button type="button" className={cn(ACTION, 'mt-4')} disabled={!canApply || !skippedRowsAcknowledged} onClick={() => { void value.onApply(matchedRows.map(row => row.dataRow)) }}>
                {value.isApplying ? 'Applying groups…' : `Apply ${matchedRows.length} matched row${matchedRows.length === 1 ? '' : 's'}`}
              </Button>
            </Fold>
          ) : (
            <Button type="button" className={cn(ACTION, 'mt-6')} disabled={!canApply} onClick={() => { void value.onApply(matchedRows.map(row => row.dataRow)) }}>
              {value.isApplying ? 'Creating groups…' : `Create ${preview.counts.groupsReady} group${preview.counts.groupsReady === 1 ? '' : 's'} with ${matchedRows.length} membership${matchedRows.length === 1 ? '' : 's'}`}
            </Button>
          )}
        </div>
      ) : null}
    </section>
  )
}
