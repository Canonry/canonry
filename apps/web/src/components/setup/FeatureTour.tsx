import { useRef, useSyncExternalStore } from 'react'
import { Link } from '@tanstack/react-router'
import * as Dialog from '@radix-ui/react-dialog'
import { MousePointerClick, X } from 'lucide-react'

import { getPublicBase, shouldShowDashboardLocalAgentSetup } from '../../api.js'
import { AGENT_WORKFLOWS, agentWorkflowPrompt } from '../../lib/agent-workflows.js'
import { closeFeatureTour, readFeatureTour, subscribeFeatureTour } from '../../lib/feature-tour.js'
import { PROJECT_FEATURES } from '../../lib/project-features.js'
import { sectionIcons } from '../layout/ProjectSidebarLinks.js'
import { CopyPrompt } from '../shared/CopyPrompt.js'
import { Button } from '../ui/button.js'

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
          className="material-modal fixed left-1/2 top-1/2 z-50 flex max-h-[min(92dvh,820px)] w-[min(calc(100vw-24px),1040px)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden focus:outline-none"
        >
          <header className="flex shrink-0 items-start justify-between gap-4 px-5 pb-5 pt-6 sm:px-7">
            <div className="min-w-0">
              <Dialog.Title className="text-heading-20 text-primary">What you can do with Canonry</Dialog.Title>
              <Dialog.Description className="mt-1 text-copy-15 text-secondary">Your agent can do all of this and more. Think of the UI as secondary.</Dialog.Description>
            </div>
            <Dialog.Close asChild>
              <Button type="button" variant="ghost" size="icon" className="-mr-2 -mt-1 shrink-0 pointer-coarse:size-11" aria-label="Close">
                <X className="size-4" aria-hidden="true" />
              </Button>
            </Dialog.Close>
          </header>
          <div className="grid min-h-0 gap-x-12 gap-y-8 overflow-y-auto px-5 pb-6 sm:px-7 md:grid-cols-[5fr_6fr]">
            <section aria-labelledby="tour-dashboard">
              <h3 id="tour-dashboard" className="text-label-13 font-medium text-secondary">In your project</h3>
              <ul className="-mx-2.5 mt-2">
                {PROJECT_FEATURES.map(({ id, label, detail, to }) => {
                  const Icon = sectionIcons[id] ?? MousePointerClick
                  return (
                    <li key={id}>
                      <Link to={to} params={{ projectName }} onClick={closeFeatureTour}
                        className="flex items-start gap-3 rounded-lg px-2.5 py-1.5 transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--you)">
                        <Icon className="mt-[3px] size-[18px] shrink-0 text-secondary" strokeWidth={1.5} aria-hidden="true" />
                        <span className="min-w-0">
                          <span className="block text-copy-15-strong text-primary">{label}</span>
                          <span className="block text-copy-14 text-secondary">{detail}</span>
                        </span>
                      </Link>
                    </li>
                  )
                })}
              </ul>
            </section>
            <section aria-labelledby="tour-agent">
              <h3 id="tour-agent" className="text-label-13 font-medium text-secondary">Workflows for your agent</h3>
              <ul className="divide-y divide-(--line-row)">
                {AGENT_WORKFLOWS.map(workflow => (
                  <li key={workflow.id} className="py-3.5">
                    <CopyPrompt title={workflow.title} detail={workflow.detail} prompt={agentWorkflowPrompt(workflow, scope)} compact />
                  </li>
                ))}
              </ul>
              <p className="border-t border-(--line-row) pt-4 text-copy-14 text-secondary">
                Works with Claude, ChatGPT, Codex and others.{' '}
                <Link to="/agent-setup" onClick={closeFeatureTour} className="text-link hover:underline">Connect your agent</Link>
              </p>
            </section>
          </div>
          <footer className="flex shrink-0 justify-end border-t border-(--line-row) px-5 py-4 sm:px-7">
            <Dialog.Close asChild><Button type="button" size="lg">Got it</Button></Dialog.Close>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
