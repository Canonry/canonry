import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'

import { InfoTooltip } from '../src/components/shared/InfoTooltip.js'
import { Hint } from '../src/components/shared/Hint.js'
import { cn } from '../src/lib/utils.js'

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

test.each([
  ['text-label-13 text-secondary', 'text-copy-14 text-primary', 'text-copy-14 text-primary'],
  ['text-sm font-bold leading-8 tracking-wide', 'text-heading-16 text-heading', 'text-heading-16 text-heading'],
  ['material-base p-4', 'material-menu', 'p-4 material-menu'],
  ['rounded-xl border border-base bg-bg shadow-xl', 'material-tooltip', 'material-tooltip'],
])('later design roles replace conflicting styling: %s', (base, next, expected) => {
  expect(cn(base, next)).toBe(expected)
})

test.each(['top', 'bottom'] as const)('help retains its embed theme scope when opened at %s', placement => {
  const text = 'Citations count source links separately from brand mentions.'
  render(<section className="app-shell-embed" data-theme="light" aria-label="Embedded report"><InfoTooltip text={text} placement={placement} /></section>)
  fireEvent.focus(screen.getByRole('button', { name: text }))
  const embeddedReport = screen.getByRole('region', { name: 'Embedded report' })
  expect(within(embeddedReport).getByText(text).closest('[data-theme]')).toBe(embeddedReport)
  fireEvent.keyDown(screen.getByRole('button', { name: text }), { key: 'Escape' })
  expect(screen.queryByText(text)).toBeNull()
})

test.each([
  ['plain', 'top', 1400, 0, 224, 80, 1208, 8],
  ['plain', 'bottom', 0, 980, 224, 80, 8, 912],
  ['rich', 'top', 1400, 0, 256, 984, 1176, 8],
  ['rich', 'bottom', 0, 980, 256, 984, 8, 8],
] as const)('%s help stays within the viewport at the %s edge', (kind, placement, x, y, width, height, left, top) => {
  vi.stubGlobal('innerWidth', 1440)
  vi.stubGlobal('innerHeight', 1000)
  // jsdom has no layout. Supply the trigger and already constrained bubble
  // measurements a browser reports; the component must position those boxes.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    return this.tagName === 'BUTTON' ? new DOMRect(x, y, 16, 16) : new DOMRect(0, 0, width, height)
  })
  const text = 'Keep the complete explanation readable.'
  render(<section className="app-shell-embed" data-theme="light" aria-label="Report help">
    {kind === 'plain' ? <InfoTooltip text={text} placement={placement} /> : <Hint label={text} placement={placement}><span>Complete rich explanation</span></Hint>}
  </section>)
  const trigger = screen.getByRole('button', { name: text })
  fireEvent.focus(trigger)
  const bubble = kind === 'plain' ? screen.getByText(text) : screen.getByRole('tooltip')
  expect(bubble.closest('[data-theme]')).toBe(screen.getByRole('region', { name: 'Report help' }))
  expect(bubble.style.left).toBe(`${left}px`)
  expect(bubble.style.top).toBe(`${top}px`)
  expect(bubble.style.maxHeight).toBe('calc(100vh - 1rem)')
  expect(bubble.style.overflowY).toBe('auto')
  fireEvent.keyDown(trigger, { key: 'Escape' })
  expect(bubble.isConnected).toBe(false)
})
