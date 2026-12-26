import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { SiteHealthScanSettingsSection } from '../src/components/project/ProjectEngineSettingsSection.js'
import { AccountProvider, type ApiKeyAccess, type SignedInAccount } from '../src/contexts/account-context.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

// Independent literals, not the exported copy constant: a copy change must show up here.
const HELP = "Used by every scan, scheduled or manual, unless the scan sets its own. The quick scan in setup respects smaller limits and caps the main domain at 100 pages."
const CUSTOM_ERROR = 'Enter a whole number from 1 to 50,000.'
const OPTIONS = [
  ['full', 'Full site (up to 50,000 pages)'],
  ['100', '100 pages (quick look)'],
  ['500', '500 pages'],
  ['2500', '2,500 pages'],
  ['10000', '10,000 pages'],
  ['custom', 'Custom number...'],
]

const PROJECT_WRITER: ApiKeyAccess = { id: 'project-writer', scopes: ['*'], projectId: 'project-1', readOnly: false }

function renderSection(
  siteAuditMaxPages: number | null | undefined,
  options: {
    onSave?: (settings: { siteAuditMaxPages: number | null; siteAuditDomains?: string[] }) => Promise<void>
    account?: SignedInAccount | null
    apiKey?: ApiKeyAccess
  } = {},
) {
  const onSave = vi.fn(options.onSave ?? (async () => {}))
  const view = render(
    <AccountProvider account={options.account ?? null} apiKey={options.apiKey}>
      <SiteHealthScanSettingsSection project={{ siteAuditMaxPages }} onSave={onSave} />
    </AccountProvider>,
  )
  const rerender = (next: number | null | undefined) => view.rerender(
    <AccountProvider account={options.account ?? null} apiKey={options.apiKey}>
      <SiteHealthScanSettingsSection project={{ siteAuditMaxPages: next }} onSave={onSave} />
    </AccountProvider>,
  )
  return { onSave, rerender }
}

function section() {
  return screen.getByRole('region', { name: 'Agent Readiness audit scans' })
}
function budgetSelect() {
  return screen.getByRole('combobox', { name: 'Page budget' }) as HTMLSelectElement
}
function saveButton() {
  return screen.getByRole('button', { name: 'Save scan settings' }) as HTMLButtonElement
}

function expectSavedBudget(choice: string, custom?: string) {
  expect(budgetSelect().value).toBe(choice)
  const input = screen.queryByRole('spinbutton', { name: 'Custom page budget' }) as HTMLInputElement | null
  expect(input?.value).toBe(custom)
  expect(saveButton().disabled).toBe(true)
  expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true)
}

test('an unset budget opens on Full site and a saved preset settles without a project refetch', async () => {
  const { onSave } = renderSection(undefined)

  expectSavedBudget('full')
  expect(screen.getByRole('heading', { level: 2, name: 'Agent Readiness audit scans' })).not.toBeNull()
  expect(within(section()).getByRole('button', { name: HELP })).not.toBeNull()
  const options = within(budgetSelect()).getAllByRole('option') as HTMLOptionElement[]
  expect(options.map(option => [option.value, option.textContent])).toEqual(OPTIONS)

  fireEvent.change(budgetSelect(), { target: { value: '2500' } })
  expect(saveButton().disabled).toBe(false)
  fireEvent.click(saveButton())

  expect((await screen.findByRole('status')).textContent).toBe('Scan settings saved.')
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ siteAuditMaxPages: 2_500 })
  expectSavedBudget('2500')
})

test('choosing Full site saves null, which clears a saved budget', async () => {
  const { onSave } = renderSection(2_500)
  expectSavedBudget('2500')

  fireEvent.change(budgetSelect(), { target: { value: 'full' } })
  fireEvent.click(saveButton())

  await screen.findByRole('status')
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ siteAuditMaxPages: null })
  expectSavedBudget('full')
})

test('a custom number must be a whole number from 1 to 50,000 before it can be saved', async () => {
  const { onSave } = renderSection(500)

  act(() => { fireEvent.change(budgetSelect(), { target: { value: 'custom' } }) })
  const input = screen.getByRole('spinbutton', { name: 'Custom page budget' }) as HTMLInputElement
  await waitFor(() => expect(document.activeElement).toBe(input))
  // An empty field opened by the select is not an error yet, but cannot be saved.
  expect(input.value).toBe('')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(saveButton().disabled).toBe(true)

  for (const invalid of ['0', '50001', '2.5', '-3']) {
    fireEvent.change(input, { target: { value: invalid } })
    expect(screen.getByRole('alert').textContent, invalid).toBe(CUSTOM_ERROR)
    expect(input.getAttribute('aria-invalid'), invalid).toBe('true')
    expect(input.getAttribute('aria-describedby'), invalid).toBe(screen.getByRole('alert').id)
    expect(saveButton().disabled, invalid).toBe(true)
  }
  // Clearing a typed number is an error too: the field was touched.
  fireEvent.change(input, { target: { value: '' } })
  expect(screen.getByRole('alert').textContent).toBe(CUSTOM_ERROR)
  expect(saveButton().disabled).toBe(true)

  for (const valid of ['1', '50000', '750']) {
    fireEvent.change(input, { target: { value: valid } })
    expect(screen.queryByRole('alert'), valid).toBeNull()
    expect(input.getAttribute('aria-invalid'), valid).toBe('false')
    expect(saveButton().disabled, valid).toBe(false)
  }
  fireEvent.click(saveButton())
  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({ siteAuditMaxPages: 750 }))
  expect(budgetSelect().value).toBe('custom')
  expect((screen.getByRole('spinbutton', { name: 'Custom page budget' }) as HTMLInputElement).value).toBe('750')
})

test('a custom number equal to the saved budget is not a change, and one matching a preset saves as it', async () => {
  const { onSave } = renderSection(500)

  fireEvent.change(budgetSelect(), { target: { value: 'custom' } })
  const input = screen.getByRole('spinbutton', { name: 'Custom page budget' })
  fireEvent.change(input, { target: { value: '500' } })
  expect(saveButton().disabled).toBe(true)

  fireEvent.change(input, { target: { value: '10000' } })
  fireEvent.click(saveButton())
  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({ siteAuditMaxPages: 10_000 }))
  await screen.findByRole('status')
  expectSavedBudget('10000')
})

test('Cancel restores the saved budget', () => {
  renderSection(50_000)
  expectSavedBudget('custom', '50000')

  fireEvent.change(budgetSelect(), { target: { value: '100' } })
  expect(screen.queryByRole('spinbutton', { name: 'Custom page budget' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

  expectSavedBudget('custom', '50000')
})

test('a background project refetch does not clobber an edit, and a new stored value shows once idle', () => {
  const { rerender } = renderSection(500)

  fireEvent.change(budgetSelect(), { target: { value: '10000' } })
  rerender(2_500)
  expect(budgetSelect().value).toBe('10000')

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  rerender(100)
  expectSavedBudget('100')
})

test('the section is busy while saving and a refused save keeps the draft with the error', async () => {
  let reject!: (cause: unknown) => void
  const { onSave } = renderSection(null, { onSave: () => new Promise((_, fail) => { reject = fail }) })

  fireEvent.change(budgetSelect(), { target: { value: '500' } })
  fireEvent.click(saveButton())

  expect(section().getAttribute('aria-busy')).toBe('true')
  expect(screen.getByRole('button', { name: 'Saving scan settings…' })).not.toBeNull()
  expect(budgetSelect().disabled).toBe(true)
  await act(async () => { reject(new Error('Page budget must be at most 50000')) })

  expect(onSave).toHaveBeenCalledExactlyOnceWith({ siteAuditMaxPages: 500 })
  expect(screen.getByRole('alert').textContent).toBe('Page budget must be at most 50000')
  expect(section().getAttribute('aria-busy')).toBe('false')
  expect(budgetSelect().value).toBe('500')
  expect(saveButton().disabled).toBe(false)
})

// The same read-only view formats every budget. Exercise each access path
// with a different saved value instead of crossing roles with every label.
test.each([
  { label: 'a viewer', saved: 1, text: '1 page', account: { name: 'viewer', role: 'viewer' as const } },
  { label: 'a read-only key', saved: 750, text: '750 pages', apiKey: { ...PROJECT_WRITER, readOnly: true } },
  { label: 'a managed project writer', saved: 100, text: '100 pages (quick look)', apiKey: PROJECT_WRITER,
    config: { dashboard: { managedRunKinds: ['site-audit' as const] } } },
  { label: 'an embed', saved: 2_500, text: '2,500 pages', config: { embed: { enabled: true } } },
  { label: 'a public demo', saved: 10_000, text: '10,000 pages', config: { demo: { enabled: true, readOnly: true, sampleData: true } } },
])('$label reads the saved budget without a control to change it', ({ saved, text, config, account, apiKey }) => {
  if (config) window.__CANONRY_CONFIG__ = config
  renderSection(saved, { account, apiKey })
  expect(section().textContent).toBe(`Agent Readiness audit scansPage budget: ${text}`)
  expect(screen.queryByRole('combobox')).toBeNull()
  expect(screen.queryByRole('spinbutton')).toBeNull()
  expect(screen.queryByRole('button', { name: /Save|Cancel/ })).toBeNull()
})

test.each([
  { label: 'a project writer when only AI sweeps are managed', account: null, apiKey: PROJECT_WRITER, managed: false },
  { label: 'an administrator when Agent Readiness audit scans are managed', account: { name: 'admin', role: 'admin' as const }, apiKey: undefined, managed: true },
  { label: 'an install without accounts when Agent Readiness audit scans are managed', account: null, apiKey: undefined, managed: true },
])('$label can change the budget', async ({ account, apiKey, managed }) => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: managed ? ['site-audit'] : ['answer-visibility'] } }
  const { onSave } = renderSection(null, { account, apiKey })
  expectSavedBudget('full')

  fireEvent.change(budgetSelect(), { target: { value: '100' } })
  fireEvent.click(saveButton())
  await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({ siteAuditMaxPages: 100 }))
})

describe('sites scanned', () => {
  function renderSites(
    project: { canonicalDomain: string; ownedDomains: string[]; siteAuditDomains: string[] },
    options: { apiKey?: ApiKeyAccess; account?: SignedInAccount | null } = { apiKey: PROJECT_WRITER },
  ) {
    const onSave = vi.fn(async (_settings: { siteAuditMaxPages: number | null; siteAuditDomains?: string[] }) => {})
    render(
      <AccountProvider account={options.account ?? null} apiKey={options.apiKey}>
        <SiteHealthScanSettingsSection project={{ siteAuditMaxPages: null, ...project }} onSave={onSave} />
      </AccountProvider>,
    )
    return onSave
  }
  const sites = () => screen.getByRole('group', { name: 'Sites scanned' })
  const tick = (name: string) => within(sites()).getByRole('checkbox', { name }) as HTMLInputElement

  test('saves only changes to owned sites, normalizing their hosts and keeping the main domain checked', async () => {
    const onSave = renderSites({ canonicalDomain: 'example.com', ownedDomains: ['apartments.example.com', 'https://www.example.org/'], siteAuditDomains: ['apartments.example.com'] })

    const main = tick('example.com')
    expect(main.checked).toBe(true)
    expect(main.disabled).toBe(true)
    expect(document.getElementById(main.getAttribute('aria-describedby')!)?.textContent).toBe('Main domain, always scanned')
    expect(tick('apartments.example.com').checked).toBe(true)
    // An owned domain written with a scheme or www is offered as its bare host.
    expect(tick('example.org').checked).toBe(false)
    expect(within(sites()).getByText('Add a site you own under Project settings, Owned domains.')).not.toBeNull()
    expect(screen.getByText('One budget covers every site scanned.')).not.toBeNull()

    expect(saveButton().disabled).toBe(true)
    fireEvent.click(tick('example.org'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({
      siteAuditMaxPages: null,
      siteAuditDomains: ['apartments.example.com', 'example.org'],
    }))
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Scan settings saved.')

    // Unticking back to nothing is a change too: the main domain only.
    fireEvent.click(tick('apartments.example.com'))
    fireEvent.click(tick('example.org'))
    fireEvent.click(saveButton())
    await waitFor(() => expect(onSave).toHaveBeenLastCalledWith({ siteAuditMaxPages: null, siteAuditDomains: [] }))

    onSave.mockClear()
    fireEvent.change(budgetSelect(), { target: { value: '500' } })
    fireEvent.click(saveButton())
    await waitFor(() => expect(onSave).toHaveBeenCalledExactlyOnceWith({ siteAuditMaxPages: 500 }))
  })

  test('Cancel restores the saved ticks', () => {
    renderSites({ canonicalDomain: 'example.com', ownedDomains: ['apartments.example.com'], siteAuditDomains: [] })
    fireEvent.click(tick('apartments.example.com'))
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(tick('apartments.example.com').checked).toBe(false)
    expect(saveButton().disabled).toBe(true)
  })

  test('a project with no owned domains shows its one site and where to add another', () => {
    renderSites({ canonicalDomain: 'www.example.com', ownedDomains: [], siteAuditDomains: [] })
    expect(screen.queryByRole('group', { name: 'Sites scanned' })).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(section().textContent).toContain('Sites scannedexample.comAdd a site you own under Project settings, Owned domains.')
    expect(screen.queryByText('One budget covers every site scanned.')).toBeNull()
  })

  test('a viewer reads the sites scanned beside the budget', () => {
    renderSites(
      { canonicalDomain: 'example.com', ownedDomains: ['apartments.example.com', 'example.org'], siteAuditDomains: ['apartments.example.com'] },
      { account: { name: 'viewer', role: 'viewer' } },
    )
    expect(section().textContent).toBe('Agent Readiness audit scans'
      + 'Sites scanned: example.com, apartments.example.com'
      + 'Page budget: Full site (up to 50,000 pages)')
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
})
