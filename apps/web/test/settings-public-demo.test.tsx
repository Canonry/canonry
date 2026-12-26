import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import { ActivitySection, Ga4Management } from '../src/components/project/ActivitySection.js'
import { NotificationsSection } from '../src/components/project/NotificationsSection.js'
import { ProjectSettingsSection } from '../src/components/project/ProjectSettingsSection.js'
import { ScheduleSection } from '../src/components/project/ScheduleSection.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

const DEMO = { enabled: true, readOnly: true, sampleData: true } as const

function trackReads(respond: (path: string) => Response) {
  const methods: string[] = []
  const restore = mockFetch((url, init) => {
    methods.push(init?.method ?? 'GET')
    return respond(pathOf(url).split('?')[0]!)
  })
  onTestFinished(restore)
  return methods
}

function withQueryClient(children: React.ReactNode) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

describe('project settings tab', () => {
  const project = {
    name: 'test-project',
    configRevision: 1,
    displayName: 'Test Project',
    canonicalDomain: 'example.com',
    ownedDomains: [],
    aliases: [],
    country: 'US',
    language: 'en',
    locations: [
      { label: 'nyc', city: 'New York', region: 'NY', country: 'US', timezone: 'America/New_York' },
      { label: 'sf', city: 'San Francisco', region: 'CA', country: 'US', timezone: 'America/Los_Angeles' },
    ],
    defaultLocation: 'nyc',
  }

  function renderSettingsTab() {
    const methods = trackReads((path) => {
      if (path === '/api/v1/projects/test-project/schedules') return jsonResponse([])
      if (path === '/api/v1/projects/test-project/notifications') return jsonResponse([])
      throw new Error(`Unexpected fetch: ${path}`)
    })
    render(withQueryClient(<>
      <ProjectSettingsSection project={project} onUpdateProject={vi.fn()} />
      <ScheduleSection projectName="test-project" />
      <NotificationsSection projectName="test-project" project={project} />
    </>))
    return methods
  }

  test('public demo shows stored settings without any control that would change them', async () => {
    window.__CANONRY_CONFIG__ = { demo: DEMO }
    const methods = renderSettingsTab()
    await waitFor(() => expect(screen.getAllByText('Not scheduled').length).toBeGreaterThanOrEqual(1))
    expect(screen.getByText('3 stars or fewer')).toBeTruthy()
    expect(screen.getByRole('button', { name: /Places/ })).toBeTruthy()
    expect(screen.getByText('nyc, sf')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Add an alert' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete project' })).toBeNull()

    // Open expandable rows and confirm no write controls are rendered.
    fireEvent.click(screen.getByRole('button', { name: /Places/ }))
    expect(screen.getByText('New York, NY, US, America/New_York')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Make default' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Remove nyc' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /AI checks/ }))
    expect(screen.queryByRole('combobox', { name: 'Repeats' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Run now' })).toBeNull()

    expect(methods.every((method) => method === 'GET')).toBe(true)
  })

  test('outside the public demo every settings control stays available', async () => {
    renderSettingsTab()
    await waitFor(() => expect(screen.getAllByText('Not scheduled').length).toBeGreaterThanOrEqual(1))
    expect(screen.getByRole('button', { name: 'Add an alert' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Delete project' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /Places/ }))
    expect(screen.getByRole('button', { name: 'Make default' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove nyc' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Add a place' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /AI checks/ }))
    expect(screen.getByRole('combobox', { name: 'Repeats' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })

  test('a project without search locations offers to add one', () => {
    render(withQueryClient(
      <ProjectSettingsSection project={{ ...project, locations: [], defaultLocation: null }} onUpdateProject={vi.fn()} />,
    ))
    const placesRow = screen.getByRole('button', { name: /Places/ })
    expect(placesRow.textContent).toContain('Not tied to a place')
    fireEvent.click(placesRow)
    expect(screen.getByRole('heading', { name: 'Add a place' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy()
  })
})

describe('Google Analytics on Activity and GA4 management', () => {
  function gaStatus(lastSyncedAt: string | null) {
    return jsonResponse({
      connected: true, propertyId: '999888', clientEmail: null, authMethod: 'service-account',
      revision: 'rev-1', lastSyncedAt, createdAt: '2026-03-31T12:00:00.000Z', updatedAt: '2026-03-31T12:00:00.000Z',
    })
  }

  function renderGa4Management() {
    const methods = trackReads((path) => {
      if (path.endsWith('/ga/status')) return gaStatus('2026-03-31T12:00:00.000Z')
      if (path.endsWith('/ga/traffic')) {
        return jsonResponse({
          totalSessions: 120, totalOrganicSessions: 70, totalDirectSessions: 30, totalUsers: 95,
          topPages: [], aiReferrals: [], aiReferralLandingPages: [], socialReferrals: [],
          aiSessionsDeduped: 0, paidAiSessionsDeduped: 0, organicAiSessionsDeduped: 0,
          aiSessionsBySession: 0, paidAiSessionsBySession: 0, organicAiSessionsBySession: 0,
          socialSessions: 0, socialUsers: 0,
          organicSharePct: 58, aiSharePct: 0, aiSharePctBySession: 0, paidAiSharePct: 0, paidAiSharePctBySession: 0,
          organicAiSharePct: 0, organicAiSharePctBySession: 0, directSharePct: 25, socialSharePct: 0,
          organicSharePctDisplay: '58%', aiSharePctDisplay: '0%', aiSharePctBySessionDisplay: '0%', paidAiSharePctDisplay: '0%',
          paidAiSharePctBySessionDisplay: '0%', organicAiSharePctDisplay: '0%', organicAiSharePctBySessionDisplay: '0%',
          directSharePctDisplay: '25%', socialSharePctDisplay: '0%', otherSessions: 20, otherSharePct: 17, otherSharePctDisplay: '17%',
          lastSyncedAt: '2026-03-31T12:00:00.000Z',
        })
      }
      if (path.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
      if (path.endsWith('/ga/session-history') || path.endsWith('/ga/social-referral-history')) return jsonResponse([])
      if (path.endsWith('/traffic/sources')) return jsonResponse({ sources: [] })
      throw new Error(`Unexpected fetch: ${path}`)
    })
    render(withQueryClient(<Ga4Management projectName="test-project" />))
    return methods
  }

  test('public demo shows the connected property without sync or disconnect', async () => {
    window.__CANONRY_CONFIG__ = { demo: DEMO }
    const methods = renderGa4Management()
    await waitFor(() => expect(screen.getByText('999888')).toBeTruthy())
    expect(screen.queryByRole('button', { name: /sync/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /disconnect/i })).toBeNull()
    expect(methods.every((method) => method === 'GET')).toBe(true)
  })

  test('outside the public demo sync and disconnect stay available', async () => {
    renderGa4Management()
    await waitFor(() => expect(screen.getByText('999888')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Sync' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy()
  })

  test('Activity empty state hides Sync from GA4 in public demo and keeps it outside demo', async () => {
    const respond = (path: string) => {
      if (path.endsWith('/ga/status')) return gaStatus(null)
      if (path.endsWith('/ga/overview')) {
        return jsonResponse({
          window: '30d',
          current: { startDate: '2026-03-01', endDate: '2026-03-30' },
          previous: { startDate: '2026-01-30', endDate: '2026-02-28' },
          totals: {},
          previousTotals: {},
          changePct: {},
          days: [],
          syncedAt: null,
        })
      }
      if (path.endsWith('/ga/traffic')) {
        return jsonResponse({ totalSessions: 0, lastSyncedAt: null })
      }
      if (path.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
      if (path.endsWith('/ga/session-history') || path.endsWith('/ga/social-referral-history')) return jsonResponse([])
      if (path.endsWith('/traffic/sources')) return jsonResponse({ sources: [] })
      if (path.endsWith('/web-analytics/status')) return jsonResponse({ connections: [] })
      if (path === '/api/v1/status') return jsonResponse({ projects: [] })
      return jsonResponse({})
    }

    window.__CANONRY_CONFIG__ = { demo: DEMO }
    trackReads(respond)
    render(withQueryClient(<ActivitySection projectName="test-project" />))
    expect(await screen.findByText('No Google Analytics data yet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Sync from GA4/ })).toBeNull()

    cleanup()
    delete window.__CANONRY_CONFIG__
    trackReads(respond)
    render(withQueryClient(<ActivitySection projectName="test-project" />))
    expect(await screen.findByRole('button', { name: 'Sync from GA4' })).toBeTruthy()
  })
})
