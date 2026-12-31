import { useRef, useSyncExternalStore } from 'react'
import { Link } from '@tanstack/react-router'
import * as Dialog from '@radix-ui/react-dialog'
import { Activity, BadgeCheck, ChartNoAxesColumn, Link2, MapPin, Search, Server, Sparkles, Target, X, type LucideIcon } from 'lucide-react'

import { getPublicBase, shouldShowDashboardLocalAgentSetup } from '../../api.js'
import { AGENT_WORKFLOWS, agentWorkflowPrompt } from '../../lib/agent-workflows.js'
import { closeFeatureTour, readFeatureTour, subscribeFeatureTour } from '../../lib/feature-tour.js'
import { PROJECT_FEATURES } from '../../lib/project-features.js'
import { CopyPrompt } from '../shared/CopyPrompt.js'
import { Button } from '../ui/button.js'

const ICONS: Record<(typeof PROJECT_FEATURES)[number]['id'], LucideIcon> = {
  overview: Sparkles,
  'search-console': Search,
  'seo-data': ChartNoAxesColumn,
  activity: Activity,
  'agent-readiness': BadgeCheck,
  traffic: Server,
  conversions: Target,
  local: MapPin,
  backlinks: Link2,
}

/** What Canonry and an AI agent can do, shown once after setup (`showFeatureTourOnce`) and from the button on the setup page. */
export function FeatureTour() {
  const project = useSyncExternalStore(subscribeFeatureTour, readFeatureTour, readFeatureTour)
  const contentRef = useRef<HTMLDivElement>(null)
  /** What had focus before the tour, such as the button that opened it. Without a Radix trigger, the dialog does not go back by itself. */
  const openerRef = useRef<Element | null>(null)
  if (!project) return null
  const { projectName, domain } = project
  const scope = {
    projectName,
    domain,
    instanceUrl: `${window.location.origin}${getPublicBase()}`.replace(/\/$/, ''),
    commandLine: shouldShowDashboardLocalAgentSetup(),
  }
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) closeFeatureTour() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay-scrim/70" />
        <Dialog.Content
          ref={contentRef}
          tabIndex={-1}
          onOpenAutoFocus={event => {
            event.preventDefault()
            openerRef.current = document.activeElement
            contentRef.current?.focus()
          }}
          onCloseAutoFocus={event => {
            event.preventDefault()
            if (openerRef.current instanceof HTMLElement) openerRef.current.focus()
          }}
          className="material-modal fixed left-1/2 top-1/2 z-50 flex max-h-[min(90dvh,760px)] w-[min(calc(100vw-24px),960px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden focus:outline-none"
        >
          <header className="flex shrink-0 items-start justify-between gap-4 px-6 pb-4 pt-5">
            <div className="min-w-0">
              <Dialog.Title className="text-heading-20 text-heading">What you can do with Canonry</Dialog.Title>
              <Dialog.Description className="mt-1 text-copy-14 text-secondary">Your agent can do all of this and more. Think of the UI as secondary.</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="ghost" size="icon" className="-mr-2 -mt-1 size-8 shrink-0" aria-label="Close">
                <X className="size-4" aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </header>
          <div className="grid min-h-0 gap-x-10 gap-y-7 overflow-y-auto px-6 pb-6 md:grid-cols-[5fr_6fr]">
            <section aria-labelledby="tour-dashboard">
              <h3 id="tour-dashboard" className="text-label-14 text-secondary">In your project</h3>
              <ul className="-mx-2 mt-2">
                {PROJECT_FEATURES.map(({ id, label, detail, to }) => {
                  const Icon = ICONS[id]
                  return (
                    <li key={id}>
                      <Link to={to} params={{ projectName }} onClick={closeFeatureTour}
                        className="flex items-start gap-3 rounded-md px-2 py-1.5 hover:bg-bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400">
                        <Icon className="mt-0.5 size-4 shrink-0 text-secondary" aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="block text-label-14 text-heading">{label}</span>
                          <span className="block text-copy-13 text-secondary">{detail}</span>
                        </span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </section>
            <section aria-labelledby="tour-agent">
              <h3 id="tour-agent" className="text-label-14 text-secondary">Workflows for your agent</h3>
              <ul className="mt-1 divide-y divide-default">
                {AGENT_WORKFLOWS.map(workflow => (
                  <li key={workflow.id} className="py-3">
                    <CopyPrompt title={workflow.title} detail={workflow.detail} prompt={agentWorkflowPrompt(workflow, scope)} compact />
                  </li>
                ))}
              </ul>
              <p className="border-t border-default pt-3 text-copy-14 text-secondary">
                Works with Claude, ChatGPT, Codex and others.{' '}
                <Link to="/agent-setup" onClick={closeFeatureTour} className="text-link hover:underline">Connect your agent</Link>
              </p>
            </section>
          </div>
          <footer className="flex shrink-0 justify-end border-t border-default px-6 py-4">
            <Dialog.Close asChild><Button type="button">Got it</Button></Dialog.Close>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
