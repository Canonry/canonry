import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'

import { AccountProvider, type SignedInAccount } from '../src/contexts/account-context.js'
import { AuditHistoryPanel } from '../src/components/shared/AuditHistoryPanel.js'
import { ProjectHistorySection } from '../src/components/project/ProjectHistorySection.js'
import { TeamNotes } from '../src/components/project/TeamNotes.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function openHistory(account: SignedInAccount | null = null) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  onTestFinished(() => { cleanup(); queryClient.clear() })
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={account}>
        <ProjectHistorySection projectName="example" />
      </AccountProvider>
    </QueryClientProvider>,
  )
}

test('switches between Made by someone, Automatic daily summary, and Team notes with keyboard navigation', async () => {
  const historyRequests: Array<{ actorClass: string | null }> = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname === '/api/v1/projects/example/history/summary') {
      return jsonResponse({
        total: 29,
        person: 2,
        automatic: 27,
        timeZone: 'UTC',
        automaticDays: [
          {
            day: '2026-12-10',
            total: 27,
            kinds: [
              { action: 'traffic.cloudflare.queue-synced', count: 20 },
              { action: 'traffic.vercel.synced', count: 4 },
              { action: 'notification.sent', count: 2 },
              { action: 'notification.failed', count: 1 },
            ],
          },
        ],
        notes: 1,
      })
    }
    if (url.pathname === '/api/v1/projects/example/history') {
      historyRequests.push({ actorClass: url.searchParams.get('actorClass') })
      return jsonResponse([
        {
          id: 'audit-person-1',
          projectId: 'example',
          actor: 'agent',
          action: 'project.updated',
          entityType: 'project',
          entityId: 'example',
          diff: { aliases: { before: [], after: ['Acme'] } },
          userAgent: 'canonry-mcp/1.0',
          createdAt: '2026-12-10T14:20:00.000Z',
        },
        {
          id: 'audit-person-2',
          projectId: 'example',
          actor: 'user:1',
          action: 'measurement-draft.apply-assignments',
          entityType: 'measurement-draft',
          entityId: 'draft-1',
          diff: { previousEtag: '"mpd_1"', etag: '"mpd_2"' },
          userAgent: 'Mozilla/5.0',
          createdAt: '2026-12-10T13:20:00.000Z',
        },
      ])
    }
    if (url.pathname === '/api/v1/projects/example/notes') {
      return jsonResponse({
        notes: [
          {
            id: 'note-1',
            projectId: 'example',
            occurredOn: '2026-12-10',
            body: 'Published pricing comparison page',
            clientVisible: true,
            authorId: 'user-1',
            authorName: 'Alex',
            createdAt: '2026-12-10T12:00:00.000Z',
            updatedAt: '2026-12-10T12:00:00.000Z',
          },
        ],
      })
    }
    throw new Error(`Unexpected project history request ${url.pathname}`)
  })

  openHistory()

  const made = await screen.findByRole('tab', { name: /Made by someone/ })
  const auto = screen.getByRole('tab', { name: /Automatic/ })
  const notes = screen.getByRole('tab', { name: /Team notes/ })
  expect(made.tabIndex).toBe(0)
  expect(auto.tabIndex).toBe(-1)
  expect(notes.tabIndex).toBe(-1)
  await waitFor(() => expect(made.textContent).toContain('2'))
  expect(auto.textContent).toContain('27')
  expect(notes.textContent).toContain('1')

  expect(await screen.findByText('Updated project settings')).toBeTruthy()
  expect(screen.getByText('Assigned queries to Properties')).toBeTruthy()
  // Only what a person can read opens: the second change recorded nothing but its request keys.
  expect(screen.getAllByRole('button', { name: /^Show details for/ }).map(button => button.getAttribute('aria-label')))
    .toEqual(['Show details for Updated project settings'])
  expect(screen.getByText('AI agent')).toBeTruthy()
  expect(historyRequests).toContainEqual({ actorClass: 'person' })

  made.focus()
  fireEvent.keyDown(made, { key: 'End' })
  expect(document.activeElement).toBe(notes)
  expect(await screen.findByText('Published pricing comparison page')).toBeTruthy()
  expect(screen.getByText('Visible to client')).toBeTruthy()

  fireEvent.keyDown(notes, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(auto)
  expect(await screen.findByText('One row a day')).toBeTruthy()
  expect(screen.getByText('Server logs read, 24. Alerts sent, 2. Alerts not delivered, 1')).toBeTruthy()
  expect(screen.getByText('27', { selector: 'td' })).toBeTruthy()

  fireEvent.keyDown(auto, { key: 'Home' })
  expect(document.activeElement).toBe(made)
})

test('TeamNotes supports creating, editing, deleting with Undo restore, and hides writes from viewers', async () => {
  type StoredNote = {
    id: string
    projectId: string
    occurredOn: string
    body: string
    clientVisible: boolean
    authorId: string
    authorName: string
    createdAt: string
    updatedAt: string
  }
  let storedNotes: StoredNote[] = []
  let seq = 0

  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname === '/api/v1/projects/example/notes' && request.method === 'GET') {
      return jsonResponse({ notes: storedNotes })
    }
    if (url.pathname === '/api/v1/projects/example/notes' && request.method === 'POST') {
      const body = await request.json() as { occurredOn: string; body: string; clientVisible?: boolean }
      seq += 1
      const created: StoredNote = {
        id: `note-${seq}`,
        projectId: 'example',
        occurredOn: body.occurredOn,
        body: body.body,
        clientVisible: Boolean(body.clientVisible),
        authorId: 'user-1',
        authorName: 'Alex',
        createdAt: '2026-12-10T12:00:00.000Z',
        updatedAt: '2026-12-10T12:00:00.000Z',
      }
      storedNotes = [created, ...storedNotes]
      return jsonResponse(created, 201)
    }
    if (url.pathname.startsWith('/api/v1/projects/example/notes/') && request.method === 'PATCH') {
      const noteId = url.pathname.split('/').at(-1)!
      const patch = await request.json() as { body?: string; clientVisible?: boolean; occurredOn?: string }
      let updated!: StoredNote
      storedNotes = storedNotes.map(item => {
        if (item.id !== noteId) return item
        updated = { ...item, ...patch, updatedAt: '2026-12-10T13:00:00.000Z' }
        return updated
      })
      return jsonResponse(updated)
    }
    if (url.pathname.startsWith('/api/v1/projects/example/notes/') && request.method === 'DELETE') {
      const noteId = url.pathname.split('/').at(-1)!
      storedNotes = storedNotes.filter(item => item.id !== noteId)
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  onTestFinished(() => { cleanup(); queryClient.clear() })
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={null}>
        <TeamNotes projectName="example" />
      </AccountProvider>
    </QueryClientProvider>,
  )

  expect(await screen.findByText('No team notes yet')).toBeTruthy()
  fireEvent.click(screen.getAllByRole('button', { name: 'Add a note' })[0]!)
  const dialog = await screen.findByRole('dialog', { name: 'Add a note' })
  fireEvent.change(within(dialog).getByLabelText('Date'), { target: { value: '2026-12-08' } })
  fireEvent.change(within(dialog).getByLabelText('Note'), { target: { value: 'Launched schema update' } })
  fireEvent.click(within(dialog).getByRole('button', { name: 'Add note' }))

  expect(await screen.findByText('Launched schema update')).toBeTruthy()

  // Edit in place
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByLabelText('Note'), { target: { value: 'Launched FAQ schema' } })
  fireEvent.click(screen.getByRole('checkbox', { name: 'Show in client view' }))
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Launched FAQ schema')).toBeTruthy()
  expect(screen.getByText('Visible to client')).toBeTruthy()

  // Delete then restore via Undo
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(await screen.findByText('No team notes yet')).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
  expect(await screen.findByText('Launched FAQ schema')).toBeTruthy()

  // Viewer cannot add, edit, or delete notes
  cleanup()
  const viewerClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  onTestFinished(() => viewerClient.clear())
  render(
    <QueryClientProvider client={viewerClient}>
      <AccountProvider account={{ name: 'viewer', role: 'viewer' }}>
        <TeamNotes projectName="example" />
      </AccountProvider>
    </QueryClientProvider>,
  )
  expect(await screen.findByText('Launched FAQ schema')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Add a note' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
})

test('shows retained deleted-project attribution and formatted field diff without raw details', async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/api/v1/history')) {
      return jsonResponse([{
        id: 'audit-1',
        projectId: 'deleted-project-id',
        actor: 'api',
        action: 'project.updated',
        entityType: 'project',
        entityId: 'deleted-project-id',
        diff: { displayName: { before: 'Old', after: 'New' } },
        userAgent: 'Mozilla/5.0',
        actorSession: 'session-123',
        createdAt: '2026-07-14T18:16:33.000Z',
      }])
    }
    if (url.includes('/api/v1/projects')) return jsonResponse([])
    throw new Error(`Unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AuditHistoryPanel />
    </QueryClientProvider>,
  )

  const toggle = await screen.findByRole('button', { name: 'Updated project settings' })
  expect(screen.getByText('Dashboard')).not.toBeNull()
  await waitFor(() => expect(screen.getByText('Deleted project')).not.toBeNull())
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('Name: Old → New')).not.toBeNull()
  expect(screen.queryByText('Session session-123')).toBeNull()
  expect(screen.queryByText('Action · project.updated')).toBeNull()

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  cleanup()
  queryClient.clear()
})

test('a change stored as two whole states shows the settings that changed, never ids or version stamps', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/api/v1/history')) return jsonResponse([])
    return jsonResponse([{
      id: 'audit-1', projectId: null, actor: 'api', action: 'schedule.updated', entityType: 'schedule', entityId: 'schedule-1',
      diff: {
        before: { cronExpr: '0 6 * * *', timezone: 'UTC', sourceId: 'source-before', etag: 'stamp-before' },
        after: { cronExpr: '0 9 * * *', timezone: 'UTC', sourceId: 'source-after', etag: 'stamp-after' },
      },
      userAgent: null, actorSession: null, createdAt: '2026-07-14T18:16:33.000Z',
    }])
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}><AuditHistoryPanel /></QueryClientProvider>)

  fireEvent.click(await screen.findByRole('button', { name: /^Show details for .*schedule/i }))
  const settings = screen.getAllByRole('listitem').map(item => item.textContent)
  expect(settings).toHaveLength(1)
  expect(settings[0]).toContain('0 6 * * * → 0 9 * * *')
  cleanup()
  queryClient.clear()
})
