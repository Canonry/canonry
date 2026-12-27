import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useRouter } from '@tanstack/react-router'
import { Bot, Check, Copy } from 'lucide-react'
import { getPublicBase, isEmbed, isPublicDemo, shouldShowDashboardLocalAgentSetup } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { settingAgentHelp, type SettingAgentHelp, type SettingAgentScope } from '../../lib/setting-agent-prompts.js'
import { trackUiAction } from '../../lib/ui-telemetry.js'
import { cn } from '../../lib/utils.js'

const AgentScope = createContext<SettingAgentScope | null>(null)

/** Gives every `SettingRow` inside it a prompt for the person's own agent. Nothing shows to someone who can't change settings. */
export function SettingAgentProvider({ projectName, children }: { projectName?: string; children: ReactNode }) {
  const { canWrite } = useAccount()
  const shown = canWrite && !isEmbed() && !isPublicDemo()
  const commandLine = shouldShowDashboardLocalAgentSetup()
  const instanceUrl = typeof window === 'undefined' ? '' : `${window.location.origin}${getPublicBase()}`.replace(/\/$/, '')
  const scope = useMemo(() => shown ? { projectName, instanceUrl, commandLine } : null, [shown, projectName, instanceUrl, commandLine])
  return <AgentScope.Provider value={scope}>{children}</AgentScope.Provider>
}

export function useSettingAgentHelp(rowId: string | undefined): SettingAgentHelp | null {
  const scope = useContext(AgentScope)
  return scope && rowId ? settingAgentHelp(rowId, scope) : null
}

function ConnectAgentLink({ children }: { children: ReactNode }) {
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  const className = 'text-link hover:underline'
  return hasRouter
    ? <Link to="/settings" hash="agents" className={className}>{children}</Link>
    : <a href="/settings#agents" className={className}>{children}</a>
}

/** One line above the rows: the agent does these too, and where to connect it. */
export function SettingAgentIntro() {
  if (!useContext(AgentScope)) return null
  return (
    <p className="mb-6 flex items-start gap-2.5 text-copy-14 text-secondary">
      <Bot className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span>Your agent can do these for you. Copy the prompt of any setting, or <ConnectAgentLink>connect your agent</ConnectAgentLink> first.</span>
    </p>
  )
}

function useCopyPrompt(prompt: string) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state !== 'copied') return undefined
    const timer = setTimeout(() => setState('idle'), 1800)
    return () => clearTimeout(timer)
  }, [state])
  const copy = asyncHandler(async () => {
    try {
      await navigator.clipboard.writeText(prompt)
      trackUiAction('agent_setup.copy')
      setState('copied')
    } catch {
      setState('failed')
    }
  })
  return { state, copy }
}

/** The quiet button on a closed row. `onFailed` opens the row, where the text can be selected. The row's own button says which setting it is. */
export function SettingAgentRowButton({ prompt, describedBy, onFailed }: { prompt: string; describedBy: string; onFailed: () => void }) {
  const { state, copy } = useCopyPrompt(prompt)
  useEffect(() => { if (state === 'failed') onFailed() }, [state])
  return (
    <button
      type="button"
      aria-describedby={describedBy}
      onClick={copy}
      className="absolute top-1/2 right-10 inline-flex h-9 -translate-y-1/2 items-center gap-2 rounded-lg px-2.5 text-copy-14 whitespace-nowrap text-secondary transition-colors hover:bg-(--picked) hover:text-primary focus-visible:outline-2 focus-visible:outline-(--you) pointer-coarse:h-11 max-sm:top-0.5 max-sm:h-11 max-sm:w-11 max-sm:translate-y-0 max-sm:justify-center max-sm:px-0"
    >
      {state === 'copied' ? <Check className="size-4 text-positive" aria-hidden="true" /> : <Bot className="size-4" aria-hidden="true" />}
      <span className="max-sm:sr-only" aria-live="polite">{state === 'copied' ? 'Copied' : 'Copy prompt'}</span>
    </button>
  )
}

/** The first thing in an open row: the prompt for this setting, or why an agent can't do it. */
export function SettingAgentPanel({ help }: { help: SettingAgentHelp }) {
  if (!help.available) {
    return (
      <div className="flex max-w-[664px] items-start gap-2.5 text-copy-14 text-secondary">
        <Bot className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{help.reason}</span>
      </div>
    )
  }
  return <PromptPanel prompt={help.prompt} />
}

function PromptPanel({ prompt }: { prompt: string }) {
  const { state, copy } = useCopyPrompt(prompt)
  return (
    <div className="grid max-w-[664px] min-w-0 gap-2 rounded-lg bg-(--card) p-3.5">
      <div className="flex flex-wrap items-center gap-3">
        <Bot className="size-5 shrink-0 text-secondary" aria-hidden="true" />
        <div className="min-w-0 flex-1 basis-52">
          <p className="text-copy-15-strong text-primary">Have your agent do this</p>
          <p className="text-copy-14 text-secondary">Paste the prompt into your agent, or <ConnectAgentLink>connect one</ConnectAgentLink></p>
        </div>
        <button
          type="button"
          onClick={copy}
          className={cn(
            'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-transparent px-4 text-copy-15-strong text-primary transition-colors',
            'hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:h-11',
          )}
        >
          {state === 'copied' ? <Check className="size-4 text-positive" aria-hidden="true" /> : <Copy className="size-4 text-secondary" aria-hidden="true" />}
          <span aria-live="polite">{state === 'copied' ? 'Copied' : 'Copy prompt'}</span>
        </button>
      </div>
      {state === 'failed' ? <p role="status" className="text-copy-14 text-secondary">Copy unavailable. Select the text below.</p> : null}
      <details open={state === 'failed' || undefined} className="min-w-0 text-copy-14 text-secondary">
        <summary className="w-fit cursor-pointer rounded py-1 hover:text-primary focus-visible:outline-2 focus-visible:outline-(--you)">See the prompt</summary>
        <pre className="mt-2 max-h-80 overflow-y-auto font-mono text-copy-13 whitespace-pre-wrap text-primary [overflow-wrap:anywhere]">{prompt}</pre>
      </details>
    </div>
  )
}
