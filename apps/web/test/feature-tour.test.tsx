import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'

vi.mock('@tanstack/react-router', async importOriginal => ({
  ...await importOriginal<typeof import('@tanstack/react-router')>(),
  Link: ({ children, to, params, onClick, className }: { children: ReactNode; to: string; params?: { projectName: string }; onClick?: () => void; className?: string }) =>
    <a href={to.replace('$projectName', params?.projectName ?? '')} className={className} onClick={event => { event.preventDefault(); onClick?.() }}>{children}</a>,
}))

import { FeatureTour } from '../src/components/setup/FeatureTour.js'
import { AGENT_WORKFLOWS } from '../src/lib/agent-workflows.js'
import { openFeatureTour, resetFeatureTour, showFeatureTourOnce } from '../src/lib/feature-tour.js'

const project = { projectName: 'acme', domain: 'acme.example' }

beforeEach(() => {
  window.localStorage.clear()
  resetFeatureTour()
})
afterEach(() => {
  cleanup()
  resetFeatureTour()
  window.localStorage.clear()
  delete window.__CANONRY_CONFIG__
})

const open = () => { act(() => { showFeatureTourOnce(project) }) }

test('shows the features and agent prompts once per browser', () => {
  render(<FeatureTour />)
  expect(screen.queryByRole('dialog')).toBeNull()
  open()

  const dialog = screen.getByRole('dialog', { name: 'What you can do with Canonry' })
  expect(within(dialog).getByText('Your agent can do all of this and more. Think of the UI as secondary.')).toBeTruthy()
  // The project's features come first, the agent workflows second.
  expect(within(dialog).getAllByRole('region').map(region => region.querySelector('h3')!.textContent)).toEqual(['In your project', 'Workflows for your agent'])
  const features = within(dialog).getByRole('region', { name: 'In your project' })
  expect(within(features).getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    '/projects/acme', '/projects/acme/seo-data', '/projects/acme/search-console', '/projects/acme/agent-readiness', '/projects/acme/activity',
    '/projects/acme/traffic', '/projects/acme/conversions', '/projects/acme/local', '/projects/acme/backlinks',
  ])
  const agent = within(dialog).getByRole('region', { name: 'Workflows for your agent' })
  expect(within(agent).getAllByRole('button', { name: /^Copy prompt/ })).toHaveLength(AGENT_WORKFLOWS.length)

  fireEvent.click(within(dialog).getByRole('button', { name: 'Got it' }))
  expect(screen.queryByRole('dialog')).toBeNull()

  // The same page, then a later visit from the same browser.
  open()
  expect(screen.queryByRole('dialog')).toBeNull()
  resetFeatureTour()
  open()
  expect(screen.queryByRole('dialog')).toBeNull()
})

test.each(['Close', 'Got it'])('the %s button closes it', async (name) => {
  render(<><button type="button" onClick={() => { openFeatureTour(project) }}>Opener</button><FeatureTour /></>)
  const opener = screen.getByRole('button', { name: 'Opener' })
  opener.focus()
  fireEvent.click(opener)
  fireEvent.click(screen.getByRole('button', { name }))
  expect(screen.queryByRole('dialog')).toBeNull()
  // Focus goes back to where the person was.
  await waitFor(() => expect(document.activeElement).toBe(opener))
})

test('closes when a feature is opened', () => {
  render(<FeatureTour />)
  open()
  fireEvent.click(screen.getByRole('link', { name: /^Backlinks/ }))
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('copies a prompt about this project that only reads', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue()
  const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  onTestFinished(() => {
    if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard)
    else Reflect.deleteProperty(navigator, 'clipboard')
  })
  render(<FeatureTour />)
  open()
  fireEvent.click(screen.getByRole('button', { name: 'Copy prompt: See where your competitors get cited' }))
  expect(await screen.findByText('Prompt copied.')).toBeTruthy()
  const prompt = writeText.mock.calls[0]![0]
  expect(prompt).toContain('Use my Canonry project "acme" (acme.example)')
  expect(prompt).toContain('change nothing')
})

test('stays away from embeds and the public demo', () => {
  render(<FeatureTour />)
  window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  open()
  expect(screen.queryByRole('dialog')).toBeNull()
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  open()
  expect(screen.queryByRole('dialog')).toBeNull()
  // Neither counted as the one showing.
  delete window.__CANONRY_CONFIG__
  open()
  expect(screen.getByRole('dialog')).toBeTruthy()
})
