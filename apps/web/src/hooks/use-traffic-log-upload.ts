import { useLayoutEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { addTrafficImportResponse, emptyTrafficImportSummary, TrafficLogFormats, type TrafficImportSummary } from '@canonry/canonry-contracts'
import { extractApiErrorInfo, type ApiErrorInfo } from '../lib/extract-error-message.js'
import { uploadTrafficLogFile } from '../lib/traffic-log-upload.js'
import { createUuid } from '../lib/onboarding-telemetry.js'
import { invalidateProjectQueryDomain } from '../queries/query-invalidation.js'

export type TrafficLogUploadStatus = 'queued' | 'reading' | 'importing' | 'complete' | 'failed' | 'stopped'

export interface TrafficLogUploadFile {
  id: string
  file: File
  status: TrafficLogUploadStatus
  bytesRead: number
  summary: TrafficImportSummary | null
  error: ApiErrorInfo | null
  attempt: number
}

interface UploadRun {
  controller: AbortController
  projectName: string
  fileId: string | null
}

/** Session queue; only acknowledged parts contribute to the current attempt's counts. */
export function useTrafficLogUpload({ projectName, canImport }: { projectName: string; canImport: boolean }) {
  const queryClient = useQueryClient()
  const [files, setFiles] = useState<TrafficLogUploadFile[]>([])
  const [busy, setBusy] = useState(false)
  // Each refusal is a new observation, even for a retry against the same source.
  // Keep it independent of the row so removing a file cannot undo a refusal.
  const [stagedSource, setStagedSource] = useState<{ id: string } | null>(null)
  const queue = useRef<TrafficLogUploadFile[]>([])
  const run = useRef<UploadRun | null>(null)
  const scope = useRef({ projectName, canImport })

  function publish(next: TrafficLogUploadFile[]) {
    queue.current = next
    setFiles(next)
  }

  function stop() {
    const current = run.current
    if (!current) return
    run.current = null
    current.controller.abort()
    publish(queue.current.map(entry => entry.id === current.fileId ? {
      ...entry,
      status: 'stopped',
      error: { message: 'Stopped. The last submitted part may already have been saved. Retry checks for duplicates.' },
    } : entry))
    setBusy(false)
  }

  useLayoutEffect(() => {
    scope.current = { projectName, canImport }
    // Files and receipts belong to the captured project and authority lifetime.
    queue.current = []
    setFiles([])
    setStagedSource(null)
    setBusy(false)
    return () => {
      scope.current = { projectName, canImport: false }
      const current = run.current
      run.current = null
      current?.controller.abort()
    }
  }, [projectName, canImport])

  async function execute(current: UploadRun, ids: readonly string[]) {
    const isCurrent = () => run.current === current && !current.controller.signal.aborted
    const update = (id: string, change: (entry: TrafficLogUploadFile) => TrafficLogUploadFile) => {
      if (isCurrent()) publish(queue.current.map(entry => entry.id === id ? change(entry) : entry))
    }
    try {
      for (const id of ids) {
        if (!isCurrent()) return
        const entry = queue.current.find(item => item.id === id)
        if (!entry) continue
        current.fileId = id
        update(id, item => ({ ...item, status: 'reading', bytesRead: 0, error: null, attempt: item.attempt + 1, summary: emptyTrafficImportSummary(item.file.name, TrafficLogFormats.combined) }))
        try {
          await uploadTrafficLogFile(entry.file, {
            projectName: current.projectName,
            signal: current.controller.signal,
            onBytesRead: bytesRead => update(id, item => ({ ...item, bytesRead })),
            onStatus: status => update(id, item => ({ ...item, status })),
            onResponse: response => {
              // Parser-only responses can succeed even while the source is paused.
              if (isCurrent() && response.linesParsed > 0) setStagedSource(null)
              update(id, item => ({ ...item, summary: addTrafficImportResponse(item.summary!, response) }))
            },
          })
          update(id, item => ({ ...item, status: 'complete' }))
        } catch (error) {
          if (!isCurrent()) return
          const info = extractApiErrorInfo(error)
          update(id, item => ({ ...item, status: 'failed', error: info }))
          // This refusal can create a paused log source despite its non-2xx response.
          if (info.code === 'VALIDATION_ERROR' && info.details?.reason === 'traffic-log-source-staged') {
            const sourceId = info.details.sourceId
            setStagedSource(typeof sourceId === 'string' ? { id: sourceId } : null)
            void invalidateProjectQueryDomain(queryClient, 'traffic', { projectName: current.projectName })
          }
          return
        }
      }
    } finally {
      if (run.current === current) {
        run.current = null
        setBusy(false)
      }
    }
  }

  function begin(ids: readonly string[]) {
    if (run.current || !canImport || !scope.current.canImport || scope.current.projectName !== projectName || ids.length === 0) return
    const current: UploadRun = { controller: new AbortController(), projectName, fileId: null }
    run.current = current
    setBusy(true)
    void execute(current, ids)
  }

  return {
    files: files as readonly TrafficLogUploadFile[],
    stagedSource,
    busy,
    addFiles(selected: readonly File[]) {
      if (run.current || !canImport || !scope.current.canImport || scope.current.projectName !== projectName) return
      publish([...queue.current, ...selected.map(file => ({ id: createUuid(), file, status: 'queued' as const, bytesRead: 0, summary: null, error: null, attempt: 0 }))])
    },
    removeFile(id: string) {
      if (!run.current) publish(queue.current.filter(entry => entry.id !== id))
    },
    start() { begin(queue.current.filter(entry => entry.status === 'queued').map(entry => entry.id)) },
    retry(id: string) {
      const entry = queue.current.find(item => item.id === id)
      if (entry?.status === 'failed' || entry?.status === 'stopped') begin([id])
    },
    stop,
    clear() { if (!run.current) publish([]) },
  }
}
