import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { SeoSettingsDto } from '@canonry/canonry-contracts'
import { afterEach, expect, onTestFinished, test } from 'vitest'
import { SeoAccountsPanel } from '../src/components/settings/SeoAccountsPanel.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { resetToasts } from '../src/lib/toast-store.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(() => { cleanup(); resetToasts() })

const LIMITS = { maxRunCostMicros: 5_000_000, accountDailyLimitMicros: 10_000_000, accountMonthlyLimitMicros: 50_000_000, projectMonthlyLimitMicros: 25_000_000 }
const EMPTY: SeoSettingsDto = {
  enabled: false, editable: true, notEditableReason: null, aiAnswersAllowed: true, revision: 'r1', limits: null, accounts: [],
  providers: [
    { id: 'dataforseo', displayName: 'DataForSEO', keyUrl: 'https://one.example', reports: ['ranked-keywords', 'market-rankings'], keySavedForAiAnswers: false, fields: [{ key: 'login', label: 'API login', kind: 'text' }, { key: 'password', label: 'API password', kind: 'secret' }] },
    { id: 'cloro', displayName: 'cloro', keyUrl: 'https://two.example', reports: ['market-rankings'], keySavedForAiAnswers: true, fields: [{ key: 'apiKey', label: 'API key', kind: 'secret' }, { key: 'creditMicros', label: 'Price of one credit in USD', kind: 'usd-micros' }] },
  ],
}
const SEARCH: SeoSettingsDto['accounts'][number] = { id: 'dataforseo', provider: 'dataforseo', label: 'Main', enabled: true, source: 'own', aiAnswers: false, aiAnswerProjectCount: 0, savedFields: ['login', 'password'], prices: {}, reports: ['ranked-keywords'], projectCount: 2 }

function open(initial: SeoSettingsDto) {
  let settings = initial
  const writes: Record<string, unknown>[] = []
  let refusal: string | null = null
  onTestFinished(mockFetch((url, init) => {
    if (pathOf(url) !== '/api/v1/settings/seo') throw new Error(`Unexpected fetch: ${url}`)
    if (init?.method !== 'PUT') return jsonResponse(settings)
    writes.push(JSON.parse(String(init.body)) as Record<string, unknown>)
    return refusal ? jsonResponse({ error: { code: 'OPERATION_IN_PROGRESS', message: refusal } }, 409) : jsonResponse(settings)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><AccountProvider account={{ name: 'Admin', role: 'admin' }}><SeoAccountsPanel /></AccountProvider></QueryClientProvider>)
  return { writes, refuse: (message: string | null, latest = settings) => { refusal = message; settings = latest } }
}
// A field's help text sits inside its label.
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(new RegExp(`^${label}`))
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } })

test('the first account is saved with its limits in one step, and AI answers stay off unless ticked', async () => {
  const { writes } = open(EMPTY)
  fireEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
  type('API login', 'ops@example.test')
  type('API password', 'secret')
  type('One update', '2.5')
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Also use this account for AI answers' }).checked).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
  await waitFor(() => expect(writes).toEqual([{
    expectedRevision: 'r1', limits: { ...LIMITS, maxRunCostMicros: 2_500_000 },
    accounts: { dataforseo: { provider: 'dataforseo', label: 'DataForSEO', aiAnswers: false, values: { login: 'ops@example.test', password: 'secret' } } },
  }]))
})

test('a provider with a key under AI engines needs only its price, unless another account is picked', async () => {
  const { writes } = open({ ...EMPTY, enabled: true, limits: LIMITS, accounts: [{ ...SEARCH, id: 'cloro', label: 'Old cloro' }] })
  fireEvent.click(await screen.findByRole('button', { name: 'Add an account' }))
  type('Provider', 'cloro')
  expect(screen.queryByLabelText(/^API key/)).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  type('Price of one credit in USD', '0.0008')
  fireEvent.click(screen.getByRole('button', { name: 'Add account' }))
  // The limits are set already, and the first id is taken.
  await waitFor(() => expect(writes).toEqual([{ expectedRevision: 'r1', accounts: { 'cloro-2': { provider: 'cloro', label: 'cloro', aiAnswers: false, values: { creditMicros: 800 } } } }]))
})

test('an account is edited without retyping its login, and a refused removal says why', async () => {
  const { writes, refuse } = open({ ...EMPTY, enabled: true, limits: LIMITS, accounts: [{ ...SEARCH, enabled: false }] })
  fireEvent.click(await screen.findByRole('button', { name: 'Turn on Main' }))
  await waitFor(() => expect(writes.splice(0)).toEqual([{ expectedRevision: 'r1', accounts: { dataforseo: { enabled: true } } }]))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Main' }))
  expect(field('API password').value).toBe('')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Also use this account for AI answers' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save account' }))
  await waitFor(() => expect(writes).toEqual([{ expectedRevision: 'r1', accounts: { dataforseo: { label: 'Main', aiAnswers: true } } }]))

  refuse('A search data update is running on this account.')
  fireEvent.click(await screen.findByRole('button', { name: 'Remove Main' }))
  expect(screen.getByText(/Reports that read from this account need another one/)).toBeTruthy()
  expect(writes).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Remove account' }))
  expect((await screen.findByRole('alert')).textContent).toBe('A search data update is running on this account.')
  expect(writes[1]).toEqual({ expectedRevision: 'r1', accounts: { dataforseo: null } })
})

test('a form opened before someone else saved is closed, never saved over them', async () => {
  const before = { ...EMPTY, enabled: true, limits: LIMITS, accounts: [SEARCH] }
  const { writes, refuse } = open(before)
  fireEvent.click(await screen.findByRole('button', { name: 'Change limits' }))
  refuse('Search data settings changed.', { ...before, revision: 'r2', limits: { ...LIMITS, accountMonthlyLimitMicros: 10_000_000 } })
  fireEvent.click(screen.getByRole('button', { name: 'Save limits' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Search data settings changed.')
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Save limits' })).toBeNull())
  expect(writes).toEqual([{ expectedRevision: 'r1', limits: LIMITS }])
  // Opening it again starts from what was saved in between.
  fireEvent.click(screen.getByRole('button', { name: 'Change limits' }))
  expect(field('One account, per month').value).toBe('10')
})

test('ending AI answers that projects run on says how many before it is saved', async () => {
  const { writes } = open({ ...EMPTY, enabled: true, limits: LIMITS, accounts: [{ ...SEARCH, projectCount: 0, aiAnswers: true, aiAnswerProjectCount: 3 }] })
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Main' }))
  expect(screen.queryByText(/Saving makes them skip/)).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Also use this account for AI answers' }))
  expect(screen.getByText('3 projects run AI checks through this account. Saving makes them skip those engines.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Remove Main' }))
  expect(screen.getByText('Saved results stay. 3 projects run AI checks through this account, and will skip those engines.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Remove account' }))
  await waitFor(() => expect(writes).toEqual([{ expectedRevision: 'r1', endAiAnswers: true, accounts: { dataforseo: null } }]))
})

test('a hosted install tells its customers only that it manages the accounts', async () => {
  open({ ...EMPTY, enabled: true, editable: false, notEditableReason: 'This hosted install manages its own search data accounts.', aiAnswersAllowed: false, providers: [] })
  expect(await screen.findByText('This hosted install manages its own search data accounts.')).toBeTruthy()
  expect(screen.queryByText(/Spending limits/)).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

test('a host\'s own administrator edits a hosted account, and is not offered AI answers on it', async () => {
  const { writes } = open({ ...EMPTY, enabled: true, aiAnswersAllowed: false, limits: LIMITS, accounts: [SEARCH] })
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Main' }))
  expect(screen.queryByRole('checkbox')).toBeNull()
  type('Name', 'House account')
  fireEvent.click(screen.getByRole('button', { name: 'Save account' }))
  await waitFor(() => expect(writes).toEqual([{ expectedRevision: 'r1', accounts: { dataforseo: { label: 'House account' } } }]))
})
