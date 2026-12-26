import { useId, useRef, useState, type ChangeEvent } from 'react'
import { parseAllDocuments } from 'yaml'
import { postApiV1ApplyPreview } from '@canonry/canonry-api-client'
import { describeError, type ApplyPreviewDto } from '@canonry/canonry-contracts'

import { applyProjectConfig, heyClient, isEmbed, type ApiApplyResult } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { addToast } from '../../lib/toast-store.js'
import { Field, Saves } from '../shared/SettingRows.js'
import { Button } from '../ui/button.js'

export interface YamlApplyPanelProps {
  onApplied: (results?: ApiApplyResult[]) => void
  /**
   * `'import'` leads with file upload + dry-run preview inside Add a project / Sheet.
   * `'inline'` shows the Configuration YAML textarea immediately (Projects page).
   */
  mode?: 'inline' | 'import'
  onCancel?: () => void
}

interface ParsedConfigDoc {
  sourceName: string
  config: object
}

interface PreviewEntry {
  sourceName: string
  config: object
  preview?: ApplyPreviewDto
  error?: string
}

function summarizePreview(preview: ApplyPreviewDto): string {
  const headline = preview.action === 'create'
    ? `Creates ${preview.project.name}`
    : preview.action === 'update'
      ? `Updates ${preview.project.name}`
      : `No changes for ${preview.project.name}`
  const parts: string[] = [headline]

  if (preview.queries.added.length > 0 || preview.queries.removed.length > 0) {
    const bits: string[] = []
    if (preview.queries.added.length > 0) bits.push(`${preview.queries.added.length} added`)
    if (preview.queries.removed.length > 0) bits.push(`${preview.queries.removed.length} removed`)
    parts.push(`queries: ${bits.join(', ')}`)
  }
  if (preview.competitors.added.length > 0 || preview.competitors.removed.length > 0) {
    const bits: string[] = []
    if (preview.competitors.added.length > 0) bits.push(`${preview.competitors.added.length} added`)
    if (preview.competitors.removed.length > 0) bits.push(`${preview.competitors.removed.length} removed`)
    parts.push(`competitors: ${bits.join(', ')}`)
  }
  if (preview.schedule.action !== 'none') {
    parts.push(
      preview.schedule.action === 'create'
        ? 'adds schedule'
        : preview.schedule.action === 'update'
          ? 'updates schedule'
          : 'removes schedule',
    )
  }
  return parts.join(' · ')
}

function parseDocumentsFromText(sourceName: string, text: string): {
  docs: ParsedConfigDoc[]
  errors: string[]
} {
  const parsed = parseAllDocuments(text)
  const docs: ParsedConfigDoc[] = []
  const errors: string[] = []
  for (let i = 0; i < parsed.length; i++) {
    const doc = parsed[i]!
    const label = parsed.length > 1 ? `${sourceName} (document ${i + 1})` : sourceName
    if (doc.errors.length > 0) {
      errors.push(`${label}: ${doc.errors[0]?.message ?? 'Invalid YAML'}`)
      continue
    }
    const config: unknown = doc.toJSON()
    if (!config || typeof config !== 'object' || Array.isArray(config)) continue
    docs.push({ sourceName: label, config })
  }
  return { docs, errors }
}

async function previewConfigDoc(item: ParsedConfigDoc): Promise<PreviewEntry> {
  try {
    const response = await postApiV1ApplyPreview({
      client: heyClient,
      body: item.config as never,
    })
    if (response.error !== undefined) {
      return {
        sourceName: item.sourceName,
        config: item.config,
        error: describeError(response.error),
      }
    }
    return {
      sourceName: item.sourceName,
      config: item.config,
      preview: response.data,
    }
  } catch (err) {
    return {
      sourceName: item.sourceName,
      config: item.config,
      error: describeError(err),
    }
  }
}

export function YamlApplyPanel({ onApplied, mode = 'inline', onCancel }: YamlApplyPanelProps) {
  const { canWrite } = useAccount()
  const inputId = useId()
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [yamlText, setYamlText] = useState('')
  const [showPasteInImport, setShowPasteInImport] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [applying, setApplying] = useState(false)
  const [previews, setPreviews] = useState<PreviewEntry[]>([])
  const [results, setResults] = useState<string[]>([])
  const [errors, setErrors] = useState<string[]>([])

  // The whole panel is a write surface (paste/import config -> apply).
  // Hook order remains stable on every path.
  if (isEmbed() || !canWrite) return null

  const runPreviewForDocs = async (docs: ParsedConfigDoc[], parseErrors: string[]) => {
    setPreviewing(true)
    setResults([])
    setErrors(parseErrors)
    if (docs.length === 0) {
      setPreviews([])
      setPreviewing(false)
      return
    }
    const entries = await Promise.all(docs.map(previewConfigDoc))
    setPreviews(entries)
    setPreviewing(false)
  }

  const handleFilesSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return

    const docs: ParsedConfigDoc[] = []
    const parseErrors: string[] = []
    const texts: string[] = []

    for (const file of files) {
      try {
        const text = await file.text()
        texts.push(text)
        const parsed = parseDocumentsFromText(file.name, text)
        docs.push(...parsed.docs)
        parseErrors.push(...parsed.errors)
      } catch (err) {
        parseErrors.push(`${file.name}: ${describeError(err)}`)
      }
    }

    if (texts.length > 0) {
      setYamlText(texts.join('\n---\n'))
    }
    await runPreviewForDocs(docs, parseErrors)
  }

  const handlePreviewText = async () => {
    if (!yamlText.trim() || previewing || applying) return
    const parsed = parseDocumentsFromText('YAML', yamlText)
    await runPreviewForDocs(parsed.docs, parsed.errors)
  }

  const handleApply = async () => {
    const validPreviewDocs = previews
      .filter((entry): entry is PreviewEntry & { preview: ApplyPreviewDto } => Boolean(entry.preview) && !entry.error)
      .map(entry => ({ sourceName: entry.sourceName, config: entry.config }))

    let docsToApply: ParsedConfigDoc[] = validPreviewDocs
    const parseErrors: string[] = []

    if (docsToApply.length === 0 && yamlText.trim()) {
      const parsed = parseDocumentsFromText('Document', yamlText)
      docsToApply = parsed.docs
      parseErrors.push(...parsed.errors)
    }

    if (docsToApply.length === 0 && parseErrors.length === 0) return

    setApplying(true)
    setResults([])
    setErrors(parseErrors)

    const errs: string[] = [...parseErrors]
    const appliedMessages: string[] = []
    const appliedResults: ApiApplyResult[] = []

    for (let i = 0; i < docsToApply.length; i++) {
      const item = docsToApply[i]!
      try {
        const result = await applyProjectConfig(item.config)
        appliedResults.push(result)
        appliedMessages.push(`Applied "${result.displayName || result.name}" (revision ${result.configRevision})`)
      } catch (err) {
        errs.push(`${item.sourceName}: ${describeError(err)}`)
      }
    }

    setResults(appliedMessages)
    setErrors(errs)
    setApplying(false)

    if (appliedResults.length > 0) {
      addToast({
        title: mode === 'import' ? 'Project file imported' : 'YAML applied',
        detail: `Applied ${appliedResults.length} document${appliedResults.length === 1 ? '' : 's'} successfully.`,
        tone: errs.length > 0 ? 'caution' : 'positive',
        dedupeKey: 'yaml:apply',
        dedupeMode: 'replace',
      })
      onApplied(appliedResults)
    }
  }

  const hasValidPreview = previews.some(entry => Boolean(entry.preview) && !entry.error)
  const canSubmit = !applying && !previewing && (hasValidPreview || Boolean(yamlText.trim()))

  return (
    <section className="grid gap-5">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".yaml,.yml"
        className="sr-only"
        aria-label="Choose YAML files"
        onChange={asyncHandler(handleFilesSelected)}
      />

      {mode === 'import' ? (
        <div className="grid gap-3">
          <p className="text-copy-14 text-secondary">
            canonry.yaml files, with one project or several
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button
              type="button"
              variant="secondary"
              disabled={previewing || applying}
              onClick={() => fileInputRef.current?.click()}
            >
              {previewing ? 'Reading files…' : 'Choose files'}
            </Button>
            <button
              type="button"
              className="text-copy-14 text-link hover:underline"
              onClick={() => setShowPasteInImport(prev => !prev)}
            >
              {showPasteInImport ? 'Hide YAML text' : 'Or paste YAML'}
            </button>
          </div>
        </div>
      ) : null}

      {mode === 'inline' || showPasteInImport ? (
        <Field
          label="Configuration YAML"
          htmlFor={inputId}
          size="wide"
          help={<>Paste <code>canonry.yaml</code> or choose files. Separate multiple projects with <code>---</code>.</>}
        >
          <textarea
            id={inputId}
            className="font-mono text-copy-14"
            rows={10}
            placeholder={'apiVersion: canonry/v1\nkind: Project\nmetadata:\n  name: my-project\nspec:\n  canonicalDomain: example.com\n  country: US\n  language: en\n  queries: []'}
            value={yamlText}
            onChange={(e) => {
              setYamlText(e.target.value)
              setPreviews([])
              setResults([])
              setErrors([])
            }}
          />
        </Field>
      ) : null}

      {previews.length > 0 ? (
        <ul className="grid max-w-[664px] divide-y divide-(--line-row) border-y border-(--line-row)" aria-label="Import preview">
          {previews.map((entry, idx) => (
            <li key={`${entry.sourceName}:${idx}`} className="grid gap-1 py-3">
              <span className="text-copy-15-strong text-primary">{entry.sourceName}</span>
              {entry.error ? (
                <span role="alert" className="text-copy-14 text-negative">{entry.error}</span>
              ) : entry.preview ? (
                <span className="text-copy-14 text-secondary">{summarizePreview(entry.preview)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {results.length > 0 ? (
        <ul className="grid gap-1" aria-label="Applied documents">
          {results.map((r, i) => <li key={i} className="text-copy-14 text-positive">{r}</li>)}
        </ul>
      ) : null}

      {errors.length > 0 ? (
        <ul className="grid gap-1" role="alert">
          {errors.map((e, i) => <li key={i} className="text-copy-14 text-negative">{e}</li>)}
        </ul>
      ) : null}

      <Saves
        primaryLabel={applying ? (mode === 'import' ? 'Importing…' : 'Applying…') : (mode === 'import' ? 'Import' : 'Apply')}
        disabled={!canSubmit}
        saving={applying}
        onSave={asyncHandler(handleApply)}
        cancel={onCancel ? undefined : false}
        onCancel={onCancel}
        extras={
          mode === 'inline' ? (
            <>
              <Button
                type="button"
                variant="outline"
                disabled={previewing || applying}
                onClick={() => fileInputRef.current?.click()}
              >
                Choose files
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!yamlText.trim() || previewing || applying}
                onClick={asyncHandler(handlePreviewText)}
              >
                {previewing ? 'Checking…' : 'Preview'}
              </Button>
            </>
          ) : showPasteInImport ? (
            <Button
              type="button"
              variant="outline"
              disabled={!yamlText.trim() || previewing || applying}
              onClick={asyncHandler(handlePreviewText)}
            >
              {previewing ? 'Checking…' : 'Preview'}
            </Button>
          ) : undefined
        }
      />
    </section>
  )
}
