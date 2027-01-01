import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const { mockDownloadResultsExport } = vi.hoisted(() => ({ mockDownloadResultsExport: vi.fn() }))

vi.mock('../src/api.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/api.js')>()
  return {
    ...actual,
    addLocation: vi.fn(),
    downloadResultsExport: mockDownloadResultsExport,
    isEmbed: vi.fn(() => false),
    isPublicDemo: vi.fn(() => false),
    removeLocation: vi.fn(),
    setDefaultLocation: vi.fn(),
  }
})

import { ProjectSettingsSection } from '../src/components/project/ProjectSettingsSection.js'

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

test('offers explicit CSV and JSON answers downloads in Project Settings', async () => {
  mockDownloadResultsExport.mockResolvedValue(undefined)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ProjectSettingsSection
        project={{
          name: 'acme',
          configRevision: 1,
          displayName: 'Acme',
          canonicalDomain: 'acme.example',
          ownedDomains: [],
          aliases: [],
          country: 'US',
          language: 'en',
          locations: [],
          defaultLocation: null,
        }}
        onUpdateProject={vi.fn().mockResolvedValue(undefined)}
      />
    </QueryClientProvider>,
  )

  fireEvent.click(screen.getByRole('button', { name: /Download answers/ }))
  expect(screen.getByText('One line for each query and AI engine.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'CSV' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'JSON' })).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'CSV' }))
  await waitFor(() => {
    expect(mockDownloadResultsExport).toHaveBeenCalledWith('acme', 'csv')
  })
})
