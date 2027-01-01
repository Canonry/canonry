import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test } from 'vitest'

import { DashboardPasswordRow } from '../src/components/settings/DashboardPasswordRow.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(cleanup)

function renderRow(session: Record<string, unknown>) {
  const saved: unknown[] = []
  let current = session
  onTestFinished(mockFetch((url, init) => {
    if (url.endsWith('/session/setup') && init?.method === 'POST') {
      saved.push(JSON.parse(String(init.body)))
      current = { authenticated: true, setupRequired: false }
      return jsonResponse({ authenticated: true })
    }
    if (url.endsWith('/session')) return jsonResponse(current)
    throw new Error(`Unexpected fetch: ${url}`)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><DashboardPasswordRow /></QueryClientProvider>)
  return { saved, client }
}

test('sets a password on a dashboard that opens without one, then steps aside', async () => {
  const { saved } = renderRow({ authenticated: true, setupRequired: true, localAccess: true })
  // The closed row says what is missing, and what that means.
  const row = await screen.findByRole('button', { name: /^Dashboard password/ })
  expect(row.textContent).toBe('Dashboard passwordNot setAnyone using this computer can open the dashboard')
  fireEvent.click(row)
  const password = await screen.findByLabelText('New password')
  const confirmation = screen.getByLabelText('Confirm password')
  const submit = screen.getByRole('button', { name: 'Set password' })

  fireEvent.change(password, { target: { value: 'short' } })
  fireEvent.change(confirmation, { target: { value: 'short' } })
  fireEvent.click(submit)
  expect((await screen.findByRole('alert')).textContent).toBe('Use at least 8 characters.')

  fireEvent.change(password, { target: { value: 'a long password' } })
  fireEvent.click(submit)
  expect((await screen.findByRole('alert')).textContent).toBe('Passwords do not match.')
  expect(saved).toEqual([])

  fireEvent.change(confirmation, { target: { value: 'a long password' } })
  fireEvent.click(submit)
  await waitFor(() => expect(screen.queryByText('Dashboard password')).toBeNull())
  expect(saved).toEqual([{ password: 'a long password' }])
})

test('shows nothing where a password or another sign-in is in use', async () => {
  const { client } = renderRow({ authenticated: true, setupRequired: false })
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(screen.queryByText('Dashboard password')).toBeNull()
})
