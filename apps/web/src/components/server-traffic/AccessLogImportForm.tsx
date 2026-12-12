import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Upload } from 'lucide-react'

import { activateServerTrafficSource, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { useTrafficLogUpload } from '../../hooks/use-traffic-log-upload.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { Button } from '../ui/button.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'

const FILE_STATUS = {
  queued: { label: 'Queued', tone: 'neutral' },
  reading: { label: 'Reading', tone: 'neutral' },
  importing: { label: 'Importing', tone: 'neutral' },
  complete: { label: 'Done', tone: 'positive' },
  failed: { label: 'Failed', tone: 'negative' },
  stopped: { label: 'Stopped', tone: 'caution' },
} as const

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes.toLocaleString('en-US')} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toLocaleString('en-US', { maximumFractionDigits: 1 })} KB`
  return `${(bytes / (1024 * 1024)).toLocaleString('en-US', { maximumFractionDigits: 1 })} MB`
}

/** Shared by the global source list, project traffic report and source detail. */
export function AccessLogImportForm({ projectName, onBack, onClose, onDone }: {
  projectName: string
  onBack?: () => void
  onClose: () => void
  onDone: (sourceId: string) => void
}) {
  const { canWrite } = useAccount()
  const canImport = canWrite && !isEmbed() && !isPublicDemo()
  const upload = useTrafficLogUpload({ projectName, canImport })
  const inputId = useId()
  const confirmationId = useId()
  const switchOpener = useRef<HTMLButtonElement>(null)
  const cancelSwitch = useRef<HTMLButtonElement>(null)
  const switchedNotice = useRef<HTMLParagraphElement>(null)
  const switchingRef = useRef(false)
  const mounted = useRef(false)
  const context = useRef({ projectName, canImport })
  context.current = { projectName, canImport }
  const [firstSourceId, setFirstSourceId] = useState<string | null>(null)
  const [confirmSwitch, setConfirmSwitch] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [activation, setActivation] = useState<typeof upload.stagedSource>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const acknowledgedSourceId = upload.files.find(entry => entry.summary?.sourceId)?.summary?.sourceId
  useLayoutEffect(() => {
    setFirstSourceId(null)
    setConfirmSwitch(false)
    setActivation(null)
    setSwitchError(null)
  }, [projectName, canImport])
  useEffect(() => {
    if (canImport && acknowledgedSourceId) setFirstSourceId(previous => previous ?? acknowledgedSourceId)
  }, [acknowledgedSourceId, canImport])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (confirmSwitch) cancelSwitch.current?.focus()
  }, [confirmSwitch])
  useEffect(() => {
    if (activation) switchedNotice.current?.focus()
  }, [activation])

  const stagedSourceId = upload.stagedSource?.id
  const stagedFile = upload.stagedSource && upload.files.find(entry => entry.error?.code === 'VALIDATION_ERROR'
    && entry.error.details?.reason === 'traffic-log-source-staged'
    && entry.error.details.sourceId === stagedSourceId)
  const stageAcknowledged = activation === upload.stagedSource
  const hasQueued = upload.files.some(entry => entry.status === 'queued')
  const allComplete = upload.files.length > 0 && upload.files.every(entry => entry.status === 'complete')
  const locked = upload.busy || switching
  const wasStopped = upload.files.some(entry => entry.status === 'stopped')

  async function switchToLogImports() {
    if (!canImport || upload.busy || switchingRef.current || !confirmSwitch || typeof stagedSourceId !== 'string') return
    const targetProject = projectName
    switchingRef.current = true
    setSwitching(true)
    setSwitchError(null)
    try {
      await activateServerTrafficSource(targetProject, stagedSourceId)
      if (mounted.current && context.current.projectName === targetProject && context.current.canImport) {
        setActivation(upload.stagedSource)
        setConfirmSwitch(false)
      }
    } catch (error) {
      if (mounted.current && context.current.projectName === targetProject && context.current.canImport) {
        setSwitchError(extractErrorMessage(error))
      }
    } finally {
      switchingRef.current = false
      if (mounted.current) setSwitching(false)
    }
  }

  return (
    <>
      <SheetHeader>
        {onBack && <button
          type="button"
          onClick={onBack}
          disabled={locked}
          className="mb-1 inline-flex w-fit items-center gap-1 rounded text-button-14 text-secondary hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 disabled:pointer-events-none disabled:opacity-50"
        >
          <ArrowLeft className="size-3" /> Choose a different source
        </button>}
        <SheetTitle>Import access logs</SheetTitle>
        <SheetDescription>Read AI traffic and social referrals from nginx or Apache Combined logs. Select plain text or gzip files.</SheetDescription>
      </SheetHeader>

      <div className="mt-5 min-h-0 flex-1 overflow-y-auto">
        <p className="mb-4 text-label-14 text-secondary">Project: <span className="text-heading">{projectName}</span></p>
        <p role="status" className="sr-only">
          {upload.files.length > 0 && `${upload.busy ? 'Import in progress. ' : ''}Completed files: ${upload.files.filter(entry => entry.status === 'complete').length} of ${upload.files.length}. Files needing retry: ${upload.files.filter(entry => entry.status === 'failed' || entry.status === 'stopped').length}.`}
        </p>
        {!canImport ? (
          <p role="status" className="text-copy-14 text-secondary">Log imports require write access outside a demo or embedded dashboard.</p>
        ) : <>
          <label htmlFor={inputId} className="mb-2 block text-label-14-strong text-heading">Access-log files</label>
          <input
            id={inputId}
            type="file"
            multiple
            accept=".log,.txt,.gz,text/plain,application/gzip,application/x-gzip"
            disabled={locked}
            className="setup-input w-full text-label-14 transition-[border-color,box-shadow,opacity] file:mr-3 file:rounded-md file:border-0 file:bg-bg-elevated file:px-3 file:py-1 file:text-button-14 file:text-heading disabled:opacity-50"
            onChange={event => {
              if (!locked && event.currentTarget.files) upload.addFiles(Array.from(event.currentTarget.files))
              event.currentTarget.value = ''
            }}
          />
          <p className="mt-2 text-copy-13 text-secondary">Files are processed one at a time. This list lasts until you close this window.</p>

          {stagedFile && <div className="mt-5 border-y border-default py-4">
            {stageAcknowledged ? (
              <p ref={switchedNotice} tabIndex={-1} role="status" className="text-copy-14 text-secondary">Log imports are now the recording source. Retry the failed file when ready.</p>
            ) : <>
              <p className="text-copy-14 text-heading">Log imports are paused.</p>
              {!confirmSwitch ? <Button
                ref={switchOpener}
                type="button"
                variant="outline"
                size="sm"
                className="mt-3"
                disabled={locked}
                aria-expanded={false}
                aria-controls={confirmationId}
                onClick={() => { setSwitchError(null); setConfirmSwitch(true) }}
              >Switch to log imports…</Button> : <div id={confirmationId} role="group" aria-label="Switch to log imports" className="mt-3">
                <p className="text-copy-14 text-secondary">This pauses any other recording source and removes the project’s traffic sync schedule, if present. New traffic will come from log files you import.</p>
                {switchError && <p role="alert" className="mt-2 break-words text-copy-14 text-negative">{switchError}</p>}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button type="button" size="sm" disabled={locked} onClick={() => { void switchToLogImports() }}>
                    {switching ? 'Switching…' : 'Switch to log imports'}
                  </Button>
                  <Button ref={cancelSwitch} type="button" size="sm" variant="outline" disabled={locked} onClick={() => {
                    setConfirmSwitch(false)
                    requestAnimationFrame(() => switchOpener.current?.focus())
                  }}>Cancel</Button>
                </div>
              </div>}
            </>}
          </div>}

          {upload.files.length > 0 && <div className="mt-5 overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-label-13">
              <caption className="sr-only">Selected access-log files</caption>
              <thead className="border-b border-default text-secondary">
                <tr>
                  <th scope="col" className="pb-2 pr-3 text-label-13">File</th>
                  <th scope="col" className="pb-2 pr-3 text-label-13">Status</th>
                  <th scope="col" className="pb-2 pr-3 text-label-13">Confirmed results</th>
                  <th scope="col" className="pb-2 text-right text-label-13"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-default">
                {upload.files.map(entry => {
                  const status = FILE_STATUS[entry.status]
                  const summary = entry.summary
                  const canRetry = entry.status === 'failed' || entry.status === 'stopped'
                  const staged = entry.error?.code === 'VALIDATION_ERROR' && entry.error.details?.reason === 'traffic-log-source-staged'
                  return <tr key={entry.id} className="align-top">
                    <td className="max-w-52 py-3 pr-3">
                      <p className="break-words text-label-14-strong text-heading">{entry.file.name}</p>
                      <p className="mt-1 text-label-13 text-secondary">{fileSize(entry.bytesRead)} of {fileSize(entry.file.size)} read</p>
                      {entry.attempt > 1 && <p className="mt-1 text-label-13 text-secondary">Attempt {entry.attempt}</p>}
                    </td>
                    <td className="py-3 pr-3"><ToneBadge tone={status.tone}>{status.label}</ToneBadge></td>
                    <td className="max-w-64 py-3 pr-3 text-secondary">
                      {summary && summary.parts > 0 ? <>
                        <p className="text-label-14 text-heading">{summary.linesImported.toLocaleString('en-US')} added · {summary.linesDuplicate.toLocaleString('en-US')} duplicates</p>
                        <details className="mt-1">
                          <summary className="cursor-pointer text-label-13">{summary.linesRead.toLocaleString('en-US')} lines checked</summary>
                          <div className="mt-2 space-y-1 text-copy-13">
                            <p>{summary.linesSkipped.toLocaleString('en-US')} skipped · {summary.linesCoveredByOtherSource.toLocaleString('en-US')} covered by another source</p>
                            {summary.socialReferralHits !== undefined && <p>{summary.socialReferralHits.toLocaleString('en-US')} social referral requests</p>}
                            <p>{summary.linesWithoutAiEvidence.toLocaleString('en-US')} without AI or social evidence · {summary.selfTrafficExcluded.toLocaleString('en-US')} own traffic excluded</p>
                          </div>
                        </details>
                      </> : <p>No confirmed results yet.</p>}
                      {entry.error && <div role="alert" className="mt-2 break-words text-copy-13 text-negative">
                        <p>{staged ? 'Log imports were paused when this file was submitted.' : entry.error.message}</p>
                        {entry.error.code && <details className="mt-1 text-secondary">
                          <summary className="cursor-pointer">Error details</summary>
                          <p className="mt-1">{entry.error.code}{typeof entry.error.details?.reason === 'string' ? ` · ${entry.error.details.reason}` : ''}</p>
                        </details>}
                      </div>}
                      {(entry.status === 'failed' || entry.status === 'stopped') && summary && summary.parts > 0 && <p className="mt-2 text-copy-13">Confirmed so far; this file did not finish.</p>}
                    </td>
                    <td className="py-3 text-right">
                      <div className="flex flex-col items-end gap-1">
                        {canRetry && <Button type="button" size="sm" variant="outline" disabled={locked || confirmSwitch} aria-label={`Retry ${entry.file.name}`} onClick={() => upload.retry(entry.id)}>Retry</Button>}
                        <Button type="button" size="sm" variant="ghost" disabled={locked || confirmSwitch} aria-label={`Remove ${entry.file.name}`} onClick={() => upload.removeFile(entry.id)}>Remove</Button>
                      </div>
                    </td>
                  </tr>
                })}
              </tbody>
            </table>
          </div>}

          {upload.files.length > 0 && <div className="mt-4 flex items-start gap-2 text-copy-13 text-secondary">
            <span>Counts are for the current attempt.</span>
            <InfoTooltip text="Only results confirmed by the server appear here. A retry reads the file again, so previously saved lines can count as duplicates. Closing this window clears this list, not saved traffic." />
          </div>}
          {(upload.busy || wasStopped) && <p role="status" className="mt-3 text-copy-13 text-secondary">Stopping keeps saved traffic. The last request may still have been saved even if its result is not confirmed here.</p>}
        </>}
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-default pt-4">
        <div className="flex gap-2">
          {canImport && upload.busy ? <Button type="button" variant="outline" onClick={upload.stop}>Stop import</Button>
            : canImport && !allComplete && <Button type="button" disabled={locked || !hasQueued || confirmSwitch} onClick={() => upload.start()}>
              <Upload className="size-4" />{upload.files.some(entry => entry.status !== 'queued') ? 'Import remaining' : 'Import files'}
            </Button>}
          {canImport && upload.files.length > 0 && <Button type="button" variant="ghost" disabled={locked || confirmSwitch} onClick={() => upload.clear()}>Clear list</Button>}
        </div>
        {canImport && firstSourceId ? <Button type="button" variant={allComplete ? 'default' : 'outline'} disabled={locked || confirmSwitch} onClick={() => { if (!upload.busy) onDone(firstSourceId) }}>View traffic</Button>
          : <Button type="button" variant="outline" disabled={locked} onClick={onClose}>Close</Button>}
      </div>
    </>
  )
}

export function AccessLogImportButton({ projectName }: { projectName: string }) {
  const { canWrite } = useAccount()
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  if (!canWrite || isEmbed() || isPublicDemo()) return null
  return <>
    <Button ref={opener} type="button" size="sm" variant="outline" onClick={() => setOpen(true)}><Upload className="size-3.5" />Import logs</Button>
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetContent onCloseAutoFocus={event => { event.preventDefault(); opener.current?.focus() }}>
        <AccessLogImportForm key={projectName} projectName={projectName} onClose={() => setOpen(false)} onDone={() => setOpen(false)} />
      </SheetContent>
    </Sheet>
  </>
}
