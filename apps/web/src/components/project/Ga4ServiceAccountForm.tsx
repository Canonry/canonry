import { useCallback, useRef, useState } from 'react'
import { Upload } from 'lucide-react'

import { connectGa, triggerGaSync } from '../../api.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { Button } from '../ui/button.js'

/** Connects Analytics with a key file from Google Cloud instead of a Google sign-in. */
export function Ga4ServiceAccountForm({ projectName, onConnected }: { projectName: string; onConnected: () => void }) {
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
      await connectGa(projectName, { propertyId: propertyId.trim(), keyJson })
      // Trigger an initial sync so the user sees data immediately
      try {
        await triggerGaSync(projectName)
      } catch {
        // Sync failure is non-fatal — the connection succeeded and user can retry
      }
      onConnected()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect Google Analytics')
    } finally {
      setConnecting(false)
    }
  }

  return (
    <div>
      {error && (
        <div className="mb-4 px-4 py-2 rounded-md bg-negative-900/20 border border-negative-800/60 text-label-14 text-negative">
          {error}
        </div>
      )}

      {/* Step 1 — Property ID */}
      <div className="mb-4">
        <label htmlFor="ga4-property-id" className="block text-label-12-strong text-secondary mb-1.5">
          Analytics property ID
        </label>
        <input
          id="ga4-property-id"
          type="text"
          placeholder="e.g. 123456789"
          value={propertyId}
          onChange={(e) => setPropertyId(e.target.value)}
          className="w-full rounded-md bg-bg-elevated/60 border border-default px-3 py-2 text-label-14 text-strong placeholder-mono-400 focus:outline-none focus:ring-1 focus:ring-mono-600"
        />
        <p className="mt-1 text-copy-13 text-muted">
          In Google Analytics, open Admin, then Property details. Use the number, not the Measurement ID (G-XXXXXX).
        </p>
      </div>

      {/* Step 2 — Service account key file */}
      <div className="mb-5">
        <label className="block text-label-12-strong text-secondary mb-1.5">
          Service account key file
        </label>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleFileSelect}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-2 w-full rounded-md bg-bg-elevated/60 border border-default border-dashed px-4 py-3 text-button-14 text-secondary hover:border-mono-600 hover:text-neutral transition-colors cursor-pointer"
        >
          <Upload className="w-4 h-4 shrink-0" />
          {fileName ? (
            <span className="text-strong truncate">{fileName}</span>
          ) : (
            <span>Upload .json key file</span>
          )}
        </button>
        <p className="mt-1 text-copy-13 text-muted">
          In Google Cloud, open IAM & Admin, Service Accounts, Keys, then add a JSON key.
          Give the service account <span className="text-secondary">Viewer</span> access to the Analytics property.
        </p>
      </div>

      {/* Connect button */}
      <Button
        variant="default"
        size="sm"
        disabled={connecting || !propertyId.trim() || !keyJson}
        onClick={asyncHandler(handleConnect)}
      >
        {connecting ? 'Connecting & syncing…' : 'Connect Analytics'}
      </Button>
    </div>
  )
}
