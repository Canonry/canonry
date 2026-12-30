import { useId, useState } from 'react'
import { Check, Copy } from 'lucide-react'

import { asyncHandler } from '../../lib/async-handler.js'
import { trackUiAction } from '../../lib/ui-telemetry.js'
import { Button } from '../ui/button.js'

/** A prompt to paste into an AI agent. The text shows when the browser refuses the clipboard, and always unless `compact`. */
export function CopyPrompt({ title, detail, prompt, compact = false }: { title: string; detail?: string; prompt: string; compact?: boolean }) {
  const id = useId()
  const [result, setResult] = useState<'copied' | 'refused' | null>(null)

  const showText = !compact || result === 'refused'

  async function copy() {
    try {
      await navigator.clipboard.writeText(prompt)
      trackUiAction('agent_setup.copy')
      setResult('copied')
    } catch {
      setResult('refused')
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 grow basis-52">
          {showText ? <label htmlFor={id} className="block text-label-14 text-heading">{title}</label> : <p className="text-label-14 text-heading">{title}</p>}
          {detail && <p className="mt-0.5 text-copy-14 text-secondary">{detail}</p>}
        </div>
        <Button type="button" variant="outline" size="sm" onClick={asyncHandler(copy)}>
          {result === 'copied' ? <Check className="size-4" aria-hidden="true" /> : <Copy className="size-4" aria-hidden="true" />}
          {result === 'copied' ? 'Copied' : 'Copy prompt'}
          {compact && <span className="sr-only">: {title}</span>}
        </Button>
      </div>
      <p role="status" className={result === 'refused' ? 'mt-2 text-copy-13 text-secondary' : 'sr-only'}>
        {result === 'refused' ? 'Your browser did not allow copying. Select the text below.' : result === 'copied' ? 'Prompt copied.' : ''}
      </p>
      {showText && <textarea id={id} readOnly rows={6} value={prompt} className="mt-2 block w-full resize-y rounded-md border border-default bg-bg-elevated px-3 py-2 text-copy-13 text-secondary" />}
    </>
  )
}
