import { useCallback, useId, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Upload } from 'lucide-react'

import { connectGa, triggerGaSync } from '../../api.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractApiErrorInfo } from '../../lib/extract-error-message.js'
import { addToast } from '../../lib/toast-store.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { Field, Fields } from '../shared/SettingRows.js'
import { Button } from '../ui/button.js'

/** Connects Analytics with a key file from Google Cloud instead of a Google sign-in. */
export function Ga4ServiceAccountForm({ projectName, expectedRevision, onConnected }: {
  projectName: string
  /** The connection the person sees. The server refuses the key if it changed meanwhile. */
  expectedRevision: string | undefined
  onConnected: () => void
}) {
  const id = useId()
  const queryClient = useQueryClient()
  const [propertyId, setPropertyId] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [keyJson, setKeyJson] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setError(null)
    setFileName(file.name)
    const reader = new FileReader()
    reader.onload = () => {
      const text = reader.result as string
      try {
        const parsed = JSON.parse(text) as { client_email?: string; private_key?: string }
        if (!parsed.client_email || !parsed.private_key) {
          setError('JSON file is missing required fields: client_email and private_key. Make sure you downloaded a service account key (not an OAuth client).')
          setKeyJson(null)
          return
        }
        setKeyJson(text)
      } catch {
        setError('File is not valid JSON. Please upload a service account key file (.json) downloaded from Google Cloud Console.')
        setKeyJson(null)
      }
    }
    reader.onerror = () => {
      setError('Failed to read file.')
      setKeyJson(null)
    }
    reader.readAsText(file)
  }, [])

  async function handleConnect() {
    setError(null)
    if (!propertyId.trim()) {
      setError('Property ID is required.')
      return
    }
    if (!keyJson) {
      setError('Please upload a service account key file.')
      return
    }
    setConnecting(true)
    try {
      await connectGa(projectName, { propertyId: propertyId.trim(), keyJson, expectedRevision })
      // Trigger an initial sync so the user sees data immediately
      try {
        await triggerGaSync(projectName)
      } catch {
        // Sync failure is non-fatal — the connection succeeded and user can retry
      }
      onConnected()
    } catch (err) {
      const { message, details } = extractApiErrorInfo(err, 'Failed to connect Google Analytics')
      setError(message)
      if (details?.reason === 'ga4-connection-changed') {
        // The page now shows what someone else connected, and this form can go with it, so the reason stands apart.
        addToast({ title: 'Google Analytics was not connected', detail: message, tone: 'caution' })
        await Promise.all([invalidateProjectQueryDomain(queryClient, 'ga'), invalidateProjectQueryDomain(queryClient, 'google')])
      }
    } finally {
      setConnecting(false)
    }
  }

  return (
    <div className="grid justify-items-start gap-5">
      <Fields>
        <Field label="Analytics property ID" htmlFor={`${id}-property`} help="In Google Analytics, open Admin, then Property details. Use the number, not the Measurement ID (G-XXXXXX).">
          <input id={`${id}-property`} type="text" inputMode="numeric" placeholder="123456789" value={propertyId} onChange={(e) => setPropertyId(e.target.value)} />
        </Field>
        <Field label="Service account key file" htmlFor={`${id}-key`} help="In Google Cloud, open IAM & Admin, Service Accounts, Keys, then add a JSON key. Give the service account Viewer access to the Analytics property.">
          <input ref={fileInputRef} id={`${id}-key`} type="file" accept=".json,application/json" onChange={handleFileSelect} className="hidden" />
          <Button type="button" variant="outline" size="lg" className="w-full justify-start border-dashed" onClick={() => fileInputRef.current?.click()}>
            <Upload className="size-4 shrink-0 text-secondary" aria-hidden="true" />
            <span className="truncate">{fileName ?? 'Upload .json key file'}</span>
          </Button>
        </Field>
      </Fields>
      {error && <p role="alert" className="max-w-[640px] text-copy-14 text-negative">{error}</p>}
      <Button type="button" size="lg" disabled={connecting || !propertyId.trim() || !keyJson} onClick={asyncHandler(handleConnect)}>
        {connecting ? 'Connecting and syncing…' : 'Connect Analytics'}
      </Button>
    </div>
  )
}
