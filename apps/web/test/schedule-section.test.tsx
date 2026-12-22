import { MANAGED_SCANS_COPY, MANAGED_SWEEPS_COPY } from '../src/components/project/ManagedSweepStatus.js'
import { scheduleUpsertRequestSchema, WILDCARD_SCOPE } from '@canonry/canonry-contracts'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { getApiV1ProjectsByNameSchedulesQueryKey } from '@canonry/canonry-api-client/react-query'

import { ScheduleSection, SCHEDULE_COPY } from '../src/components/project/ScheduleSection.js'
import { heyClient, type ApiSchedule } from '../src/api.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { jsonResponse, mockFetch as baseMockFetch } from './mock-fetch.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  focusManager.setFocused(undefined)
})

function mockFetch(handler: Parameters<typeof baseMockFetch>[0]) {
  return baseMockFetch((url, init) => {
    if (url.includes('/schedule/preview')) {
      const timing = JSON.parse(String(init?.body)) as { timezone: string }
      return jsonResponse({ cronExpr: '0 6 * * *', recurrence: null, timezone: timing.timezone, nextRunAt: '2026-08-07T06:00:00.000Z' })
    }
    return handler(url, init)
  })
}

function makeSchedule(overrides: Partial<ApiSchedule> = {}): ApiSchedule {
  return {
    id: 'schedule-1',
    projectId: 'project-1',
    kind: 'answer-visibility',
    cronExpr: '0 6 * * *',
    preset: 'daily',
    timezone: 'UTC',
    enabled: true,
    providers: [],
    nextRunAt: '2026-08-07T06:00:00.000Z',
    lastRunAt: null,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  }
}

test.each(['absent', 'active', 'paused'] as const)('managed %s schedule stays readable without mutation controls', async state => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedSweeps: true } }
  const restore = mockFetch((_url, init) => {
    expect(init?.method).toBe('GET')
    return jsonResponse(state === 'absent' ? [] : [makeSchedule({ enabled: state === 'active' })])
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  if (state !== 'absent') {
    expect(await screen.findByText('0 6 * * *')).toBeTruthy()
    expect(screen.getByText(state === 'active' ? 'Active' : 'Paused')).toBeTruthy()
  }
  expect(await screen.findByText(MANAGED_SWEEPS_COPY)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Set schedule|Edit schedule|Pause|Resume|Remove|Save schedule/ })).toBeNull()
  expect(screen.queryByText(/Set one to automatically trigger/)).toBeNull()
  expect(screen.queryByRole('combobox', { name: 'Frequency' })).toBeNull()
})

test.each([
  ['tue', 'Tuesday', 2, '04', 'resume'],
  ['thu', 'Thursday', 4, '06', 'edit'],
  ['sat', 'Saturday', 6, '08', 'resume'],
  ['sun', 'Sunday', 0, '09', 'edit'],
] as const)('keeps the CLI %s preset visible through preview and save', async (day, label, weekday, date, action) => {
  const timing = { preset: `weekly@${day}@7`, timezone: 'America/New_York' }
  const nextRunAt = `2026-08-${date}T11:00:00.000Z`
  const job = makeSchedule({ ...timing, kind: 'gbp-sync', cronExpr: `0 7 * * ${weekday}`, enabled: action === 'edit', nextRunAt: action === 'edit' ? nextRunAt : null })
  let preview: unknown
  let saved: unknown
  onTestFinished(baseMockFetch((url, init) => {
    if (url.endsWith('/schedule/preview')) {
      preview = JSON.parse(String(init?.body))
      return jsonResponse({ cronExpr: job.cronExpr, recurrence: null, timezone: job.timezone, nextRunAt })
    }
    if (init?.method === 'PUT') {
      saved = JSON.parse(String(init.body))
      return jsonResponse({ ...job, enabled: true, nextRunAt })
    }
    return jsonResponse([job])
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText('Scheduled job'), { target: { value: job.kind } })
  fireEvent.click(await screen.findByRole('button', { name: SCHEDULE_COPY[action] }))
  const frequency = screen.getByRole('combobox', { name: 'Frequency' }) as HTMLSelectElement
  expect(frequency.selectedOptions[0]?.label).toBe(`Every ${label}`)
  const submit = screen.getByRole('button', { name: action === 'resume' ? 'Enable schedule' : SCHEDULE_COPY.save })
  await waitFor(() => expect(submit).toHaveProperty('disabled', false))
  expect(preview).toEqual(timing)
  fireEvent.click(submit)
  await waitFor(() => expect(saved).toMatchObject({ ...timing, kind: job.kind, enabled: true, expectedUpdatedAt: job.updatedAt }))
})

test('a managed integration stays read-only while another job can be scheduled', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['ga-sync'] } }
  onTestFinished(mockFetch(() => jsonResponse([makeSchedule({ kind: 'ga-sync' })])))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)
  expect(await screen.findByRole('button', { name: '+ Set schedule' })).toBeTruthy()
  fireEvent.change(screen.getByLabelText('Scheduled job'), { target: { value: 'ga-sync' } })
  expect(await screen.findByText('Active')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Edit schedule|Pause|Remove/ })).toBeNull()
})

test('discovers an existing schedule through the zero-noise collection read', async () => {
  let scheduleReads = 0
  const restore = mockFetch((url) => {
    expect(url).toContain('/api/v1/projects/citypoint/schedules')
    scheduleReads += 1
    return jsonResponse([{
      id: 'schedule-1',
      projectId: 'project-1',
      kind: 'answer-visibility',
      cronExpr: '0 6 * * *',
      preset: 'daily',
      timezone: 'UTC',
      enabled: true,
      providers: [],
      nextRunAt: '2026-08-07T06:00:00.000Z',
      lastRunAt: null,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    }])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )
  expect(await screen.findByText('0 6 * * *')).toBeTruthy()
  expect(screen.getByText('Active')).toBeTruthy()
  expect(scheduleReads).toBe(1)
})

test('does not present a persisted next run for a paused schedule', async () => {
  const restore = mockFetch(() => jsonResponse([makeSchedule({ enabled: false })]))
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText('Paused')).toBeTruthy()
  expect(screen.queryByText(/Next run:/)).toBeNull()
})

test('refreshes a stale cached absence before schedule editing is available', async () => {
  let resolveScheduleRead!: (response: Response) => void
  const scheduleRead = new Promise<Response>((resolve) => {
    resolveScheduleRead = resolve
  })
  const restore = mockFetch((url) => {
    expect(url).toContain('/api/v1/projects/citypoint/schedules')
    return scheduleRead
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path: { name: 'citypoint' } }),
    [],
    { updatedAt: 1 },
  )

  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  expect(screen.getByText('Loading…')).toBeTruthy()
  expect(screen.queryByRole('button', { name: '+ Set schedule' })).toBeNull()
  expect(screen.queryByText(/No schedule configured/)).toBeNull()

  await act(async () => {
    resolveScheduleRead(jsonResponse([{
      id: 'schedule-2',
      projectId: 'project-1',
      kind: 'answer-visibility',
      cronExpr: '0 9 * * 1-5',
      preset: null,
      timezone: 'America/New_York',
      enabled: true,
      providers: [],
      nextRunAt: '2026-08-10T13:00:00.000Z',
      lastRunAt: null,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-07T00:00:00.000Z',
    }]))
    await scheduleRead
  })

  expect(await screen.findByText('0 9 * * 1-5')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Edit schedule' })).toBeTruthy()
  expect(screen.queryByText(/No schedule configured/)).toBeNull()
})

test('renders no schedule from an empty collection without a 404 path', async () => {
  const restore = mockFetch((url) => {
    expect(url).toContain('/api/v1/projects/fresh-site/schedules')
    return jsonResponse([])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="fresh-site" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText(/No schedule configured/)).toBeTruthy()
})

test('does not report schedule absence when the authoritative read fails', async () => {
  let attempts = 0
  const restore = mockFetch(() => {
    attempts += 1
    if (attempts === 1) {
      return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'offline' } }, 503)
    }
    return jsonResponse([])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="offline-site" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText('Canonry could not verify this schedule.')).toBeTruthy()
  expect(screen.queryByText(/No schedule configured/)).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText(/No schedule configured/)).toBeTruthy()
  expect(attempts).toBe(2)
})

test('refreshes the mounted schedule on focus before editing is available', async () => {
  let scheduleReads = 0
  const restore = mockFetch((url, init) => {
    expect(url).toContain('/api/v1/projects/citypoint/schedules')
    expect(init?.method).toBe('GET')
    scheduleReads += 1
    return jsonResponse([makeSchedule(scheduleReads === 1
      ? {}
      : {
          cronExpr: '0 9 * * 3',
          preset: 'weekly@wed@9',
          updatedAt: '2026-08-08T00:00:00.000Z',
        })])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText('0 6 * * *')).toBeTruthy()

  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })

  expect(await screen.findByText('0 9 * * 3')).toBeTruthy()
  expect(scheduleReads).toBe(2)

  fireEvent.click(screen.getByRole('button', { name: 'Edit schedule' }))
  expect((screen.getByRole('combobox', { name: 'Frequency' }) as HTMLSelectElement).value).toBe('weekly@wed')
})

test('blocks an open editor when focus finds a newer schedule', async () => {
  let scheduleReads = 0
  const restore = mockFetch((_url, init) => {
    expect(init?.method).toBe('GET')
    scheduleReads += 1
    return jsonResponse([makeSchedule(scheduleReads === 1
      ? {}
      : {
          cronExpr: '0 11 * * 1-5',
          preset: null,
          timezone: 'America/New_York',
          updatedAt: '2026-08-08T00:00:00.000Z',
        })])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText('0 6 * * *')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Edit schedule' }))
  const frequency = screen.getByRole('combobox', { name: 'Frequency' }) as HTMLSelectElement
  fireEvent.change(frequency, { target: { value: 'weekly@fri' } })

  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })

  expect((await screen.findByRole('alert')).textContent).toContain('This schedule changed elsewhere.')
  expect(frequency.value).toBe('weekly@fri')
  expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(true)

  fireEvent.click(screen.getByRole('button', { name: 'Load latest schedule' }))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(frequency.value).toBe('custom')
  expect((screen.getByPlaceholderText('0 9 * * 1-5') as HTMLInputElement).value).toBe('0 11 * * 1-5')
  await waitFor(() => expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(false))
})

test('revalidates before saving and refuses a version that changed after editing began', async () => {
  let scheduleReads = 0
  let scheduleWrites = 0
  const restore = mockFetch((_url, init) => {
    if (init?.method === 'PUT') {
      scheduleWrites += 1
      return jsonResponse(makeSchedule())
    }
    expect(init?.method).toBe('GET')
    scheduleReads += 1
    return jsonResponse([makeSchedule(scheduleReads === 1
      ? {}
      : {
          cronExpr: '0 8 * * *',
          preset: 'daily@8',
          updatedAt: '2026-08-08T00:00:00.000Z',
        })])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText('0 6 * * *')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Edit schedule' }))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))

  expect((await screen.findByRole('alert')).textContent).toContain('This schedule changed elsewhere.')
  expect(scheduleReads).toBe(2)
  expect(scheduleWrites).toBe(0)
  expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(true)
})

test('does not call its own successful save an external change while the response body is pending', async () => {
  const saved = makeSchedule({
    cronExpr: '0 9 * * *',
    preset: 'daily@9',
    nextRunAt: '2026-08-09T09:00:00.000Z',
    updatedAt: '2026-08-08T00:00:00.001Z',
  })
  let current = makeSchedule()
  let scheduleReads = 0
  let finishWrite: (() => void) | undefined
  const restore = mockFetch((url, init) => {
    if (init?.method === 'PUT') {
      expect(JSON.parse(String(init.body))).toMatchObject({
        preset: 'daily@9',
        expectedUpdatedAt: current.updatedAt,
      })
      current = saved
      return new Response(new ReadableStream({
        start(controller) {
          finishWrite = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(saved)))
            controller.close()
            finishWrite = undefined
          }
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    expect(init?.method).toBe('GET')
    expect(url).toContain('/projects/citypoint/schedules')
    scheduleReads += 1
    return jsonResponse([current])
  })
  onTestFinished(restore)
  onTestFinished(() => finishWrite?.())
  const queryClient = createQueryClient()
  onTestFinished(() => queryClient.clear())
  render(<QueryClientProvider client={queryClient}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  fireEvent.click(await screen.findByRole('button', { name: SCHEDULE_COPY.edit }))
  fireEvent.change(screen.getByRole('combobox', { name: /^Time ·/ }), { target: { value: '9' } })
  await waitFor(() => expect((screen.getByRole('button', { name: SCHEDULE_COPY.save }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: SCHEDULE_COPY.save }))

  await waitFor(() => expect(scheduleReads).toBe(3))
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
  expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy()
  const prematureConflict = screen.queryByRole('alert')?.textContent ?? null
  await act(async () => { finishWrite?.() })

  expect(await screen.findByText('0 9 * * *')).toBeTruthy()
  expect(prematureConflict).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: SCHEDULE_COPY.edit }))
  expect((screen.getByRole('combobox', { name: /^Time ·/ }) as HTMLSelectElement).value).toBe('9')
  expect(screen.queryByRole('alert')).toBeNull()
})

test('sends the editor version and reloads accessibly after an atomic save conflict', async () => {
  let scheduleReads = 0
  let scheduleWrites = 0
  const restore = mockFetch((_url, init) => {
    if (init?.method === 'PUT') {
      scheduleWrites += 1
      expect(JSON.parse(String(init.body))).toMatchObject({
        preset: 'daily@6',
        expectedUpdatedAt: '2026-08-01T00:00:00.000Z',
      })
      return jsonResponse({
        error: {
          code: 'SCHEDULE_VERSION_CONFLICT',
          message: 'The schedule changed since it was loaded. Reload it before saving.',
        },
      }, 409)
    }
    expect(init?.method).toBe('GET')
    scheduleReads += 1
    return jsonResponse([makeSchedule(scheduleReads < 3
      ? {}
      : {
          cronExpr: '0 10 * * 1',
          preset: 'weekly@mon@10',
          updatedAt: '2026-08-09T00:00:00.000Z',
        })])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText('0 6 * * *')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Edit schedule' }))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))

  expect((await screen.findByRole('alert')).textContent).toContain('This schedule changed elsewhere.')
  expect(screen.getByRole('button', { name: 'Load latest schedule' })).toBeTruthy()
  expect(scheduleReads).toBe(3)
  expect(scheduleWrites).toBe(1)

  fireEvent.click(screen.getByRole('button', { name: 'Load latest schedule' }))
  expect((screen.getByRole('combobox', { name: 'Frequency' }) as HTMLSelectElement).value).toBe('weekly@mon')
  expect((screen.getByRole('combobox', { name: /^Time ·/ }) as HTMLSelectElement).value).toBe('10')
})

test('sends the displayed version when toggling and deleting a schedule', async () => {
  let scheduleReads = 0
  let scheduleWrites = 0
  let scheduleDeletes = 0
  const current = makeSchedule()
  const paused = makeSchedule({
    enabled: false,
    updatedAt: '2026-08-02T00:00:00.000Z',
  })
  const restore = mockFetch((url, init) => {
    if (init?.method === 'PUT') {
      scheduleWrites += 1
      expect(JSON.parse(String(init.body))).toMatchObject({
        enabled: false,
        expectedUpdatedAt: current.updatedAt,
      })
      return jsonResponse(paused)
    }
    if (init?.method === 'DELETE') {
      scheduleDeletes += 1
      expect(new URL(url).searchParams.get('expectedUpdatedAt')).toBe(paused.updatedAt)
      return new Response(null, { status: 204 })
    }
    expect(init?.method).toBe('GET')
    scheduleReads += 1
    return jsonResponse([current])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText('Active')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
  expect(await screen.findByText('Paused')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(await screen.findByText(/No schedule configured/)).toBeTruthy()

  expect(scheduleReads).toBe(2)
  expect(scheduleWrites).toBe(1)
  expect(scheduleDeletes).toBe(1)
})

test('keeps an integration edit, pause and deletion scoped to the selected project and job', async () => {
  const sweep = makeSchedule()
  const ga = makeSchedule({ id: 'ga', kind: 'ga-sync', preset: 'daily@11', cronExpr: '0 11 * * *', updatedAt: '2026-10-02T00:00:00.000Z' })
  const paused = { ...ga, enabled: false, updatedAt: '2026-10-03T00:00:00.000Z' }
  const rows = [sweep, ga]
  onTestFinished(mockFetch((url, init) => {
    if (url.includes('/projects/second/')) return jsonResponse([])
    if (init?.method === 'GET') return jsonResponse(rows)
    if (init?.method === 'PUT') {
      expect(JSON.parse(String(init.body))).toMatchObject({ kind: 'ga-sync', enabled: false, expectedUpdatedAt: ga.updatedAt })
      rows[1] = paused
      return jsonResponse(paused)
    }
    expect(init?.method).toBe('DELETE')
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ kind: 'ga-sync', expectedUpdatedAt: paused.updatedAt })
    rows.pop()
    return new Response(null, { status: 204 })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const section = (projectName: string) => <QueryClientProvider client={client}><ScheduleSection projectName={projectName} /></QueryClientProvider>
  const view = render(section('first'))
  fireEvent.click(await screen.findByRole('button', { name: 'Edit schedule' }))
  const job = screen.getByLabelText('Scheduled job')
  job.focus()
  fireEvent.change(job, { target: { value: 'ga-sync' } })
  expect(document.activeElement === screen.getByLabelText('Scheduled job')).toBe(true)
  expect(screen.queryByLabelText('Frequency')).toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: 'Edit schedule' }))
  view.rerender(section('second'))
  expect(await screen.findByText('No schedule configured.')).toBeTruthy()
  expect(screen.queryByLabelText('Frequency')).toBeNull()
  view.rerender(section('first'))
  fireEvent.click(await screen.findByRole('button', { name: 'Pause' }))
  expect(await screen.findByText('Paused')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(await screen.findByText('No schedule configured.')).toBeTruthy()
  expect(client.getQueryData(getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path: { name: 'first' } }))).toEqual([sweep])
})

test('creates a native calendar schedule with its local-day anchor and time', async () => {
  const recurrence = { everyDays: 14, startDate: '2026-09-23', time: '00:00' }
  const saved = makeSchedule({ cronExpr: '', preset: null, recurrence, timezone: 'America/New_York', nextRunAt: '2026-09-23T04:00:00.000Z' })
  let reads = 0
  const restore = mockFetch((_url, init) => {
    if (init?.method === 'PUT') {
      expect(JSON.parse(String(init.body))).toMatchObject({
        recurrence,
        timezone: 'America/New_York',
        expectedUpdatedAt: null,
      })
      return jsonResponse(saved)
    }
    reads += 1
    return jsonResponse([])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  expect(await screen.findByText(/No schedule configured/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '+ Set schedule' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Frequency' }), { target: { value: 'calendar' } })
  expect(screen.queryByRole('combobox', { name: /^Time ·/ })).toBeNull()
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Repeat every days' }), { target: { value: '14' } })
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-09-23' } })
  fireEvent.change(screen.getByLabelText('Recurrence time'), { target: { value: '00:00' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Timezone' }), { target: { value: 'America/New_York' } })
  const NativeDateTimeFormat = Intl.DateTimeFormat
  function MockDateTimeFormat(...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
    return new NativeDateTimeFormat(...args)
  }
  const formatSpy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(MockDateTimeFormat)
  await waitFor(() => expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))

  expect(await screen.findByText('Every 14 days starting Sep 23, 2026 at 12:00 AM · New York')).toBeTruthy()
  expect(formatSpy).toHaveBeenCalledWith('en-US', expect.objectContaining({ hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }))
  formatSpy.mockRestore()
  expect(screen.getByText('Next run: Wed, Sep 23, 2026, 12:00 AM EDT')).toBeTruthy()
  expect(screen.queryByText(/Cron:/)).toBeNull()
  expect(reads).toBe(2)
})

test('edits a calendar schedule without converting it to cron', async () => {
  const initial = makeSchedule({
    cronExpr: '',
    preset: null,
    recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' },
    timezone: 'America/New_York',
  })
  const saved = makeSchedule({
    ...initial,
    recurrence: { everyDays: 21, startDate: '2026-10-14', time: '09:30' },
    updatedAt: '2026-08-02T00:00:00.000Z',
  })
  const restore = mockFetch((_url, init) => {
    if (init?.method === 'PUT') {
      expect(JSON.parse(String(init.body))).toMatchObject({
        recurrence: { everyDays: 21, startDate: '2026-10-14', time: '09:30' },
        expectedUpdatedAt: initial.updatedAt,
      })
      return jsonResponse(saved)
    }
    return jsonResponse([initial])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  expect(await screen.findByText(/Every 14 days starting/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Edit schedule' }))
  expect((screen.getByRole('combobox', { name: 'Frequency' }) as HTMLSelectElement).value).toBe('calendar')
  expect((screen.getByRole('spinbutton', { name: 'Repeat every days' }) as HTMLInputElement).value).toBe('14')
  expect((screen.getByLabelText('Start date') as HTMLInputElement).value).toBe('2026-09-23')
  expect((screen.getByLabelText('Recurrence time') as HTMLInputElement).value).toBe('00:00')

  fireEvent.change(screen.getByRole('spinbutton', { name: 'Repeat every days' }), { target: { value: '21' } })
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-10-14' } })
  fireEvent.change(screen.getByLabelText('Recurrence time'), { target: { value: '09:30' } })
  await waitFor(() => expect((screen.getByRole('button', { name: 'Save schedule' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }))

  expect(await screen.findByText('Every 21 days starting Oct 14, 2026 at 9:30 AM · New York')).toBeTruthy()
  expect(screen.queryByText(/Cron:/)).toBeNull()
})

test('pauses a calendar schedule while preserving its recurrence payload', async () => {
  const recurrence = { everyDays: 14, startDate: '2026-09-23', time: '00:00' }
  const active = makeSchedule({ cronExpr: '', preset: null, recurrence, timezone: 'America/New_York' })
  const paused = makeSchedule({ ...active, enabled: false, updatedAt: '2026-08-02T00:00:00.000Z' })
  const restore = mockFetch((_url, init) => {
    if (init?.method === 'PUT') {
      expect(JSON.parse(String(init.body))).toMatchObject({
        recurrence,
        enabled: false,
        expectedUpdatedAt: active.updatedAt,
      })
      return jsonResponse(paused)
    }
    return jsonResponse([active])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  expect(await screen.findByText(/Every 14 days starting/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
  expect(await screen.findByText('Paused')).toBeTruthy()
  expect(screen.getByText('Every 14 days starting Sep 23, 2026 at 12:00 AM · New York')).toBeTruthy()
  expect(screen.queryByText(/Cron:/)).toBeNull()
})

test.each(['pause', 'edit', 'resume'] as const)('preserves the pinned engines and unrelated state during schedule %s', async action => {
  const initial = makeSchedule({ providers: ['openai'], enabled: action === 'pause', cronExpr: '', preset: null, recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' }, timezone: 'America/New_York' })
  let payload: Record<string, unknown> | undefined
  const restore = mockFetch((_url, init) => {
    if (init?.method === 'PUT') { payload = JSON.parse(String(init.body)); return jsonResponse({ ...initial, ...payload }) }
    return jsonResponse([initial])
  })
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(<QueryClientProvider client={queryClient}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)
  if (action === 'pause') fireEvent.click(await screen.findByRole('button', { name: SCHEDULE_COPY.pause }))
  else if (action === 'resume') {
    fireEvent.click(await screen.findByRole('button', { name: SCHEDULE_COPY.resume }))
    expect(payload).toBeUndefined()
    await waitFor(() => expect((screen.getByRole('button', { name: 'Enable schedule' }) as HTMLButtonElement).disabled).toBe(false))
    expect(screen.getByText(/Next run:/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Enable schedule' }))
  }
  else { fireEvent.click(await screen.findByRole('button', { name: SCHEDULE_COPY.edit })); await waitFor(() => expect((screen.getByRole('button', { name: SCHEDULE_COPY.save }) as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(screen.getByRole('button', { name: SCHEDULE_COPY.save })) }
  await waitFor(() => expect(payload).toBeDefined())
  expect(payload).toMatchObject({ providers: initial.providers, enabled: action === 'resume', recurrence: initial.recurrence, timezone: initial.timezone, expectedUpdatedAt: initial.updatedAt })
})


test('requires a matching server preview before enabling a new local-time schedule', async () => {
  let resolvePreview: ((response: Response) => void) | undefined
  const writes: Array<{ path: string; body: unknown }> = []
  onTestFinished(baseMockFetch((url, init) => {
    if (url.endsWith('/schedules')) return jsonResponse([])
    if (url.endsWith('/schedule/preview')) return new Promise<Response>(resolve => { resolvePreview = resolve })
    if (init?.method === 'PUT') {
      writes.push({ path: url, body: JSON.parse(String(init.body)) })
      return jsonResponse(makeSchedule())
    }
    throw new Error(`Unexpected request ${url}`)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: '+ Set schedule' }))
  const localTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone
  expect((screen.getByLabelText('Timezone') as HTMLSelectElement).value === localTimezone || screen.getByLabelText('Custom timezone').getAttribute('value') === localTimezone).toBe(true)
  expect((screen.getByRole('button', { name: SCHEDULE_COPY.save }) as HTMLButtonElement).disabled).toBe(true)
  await waitFor(() => expect(resolvePreview).toBeDefined())
  await act(async () => resolvePreview?.(jsonResponse({ cronExpr: '0 6 * * *', recurrence: null, timezone: 'UTC', nextRunAt: '2030-02-03T04:05:00.000Z' })))
  expect(await screen.findByText(/Next run:/)).toBeTruthy()
  expect(document.querySelector('time')?.getAttribute('datetime')).toBe('2030-02-03T04:05:00.000Z')
  expect(writes).toEqual([])
  resolvePreview = undefined
  fireEvent.change(screen.getByLabelText('Timezone'), { target: { value: localTimezone === 'America/New_York' ? 'Europe/London' : 'America/New_York' } })
  expect((screen.getByRole('button', { name: SCHEDULE_COPY.save }) as HTMLButtonElement).disabled).toBe(true)
  await waitFor(() => expect(resolvePreview).toBeDefined())
  await act(async () => resolvePreview?.(jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Schedule timing could not be calculated' } }, 400)))
  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Schedule timing could not be calculated')
  expect((screen.getByRole('button', { name: SCHEDULE_COPY.save }) as HTMLButtonElement).disabled).toBe(true)
  expect(writes).toEqual([])
})

test('anchors the scheduled runs section for the NextSteps link', async () => {
  const originalUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`
  const scrollIntoView = vi.fn()
  const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scrollIntoView })
  onTestFinished(() => {
    if (descriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    window.history.replaceState(null, '', originalUrl)
  })
  window.history.replaceState(null, '', '/settings#scheduled-runs')
  const restore = mockFetch(() => jsonResponse([]))
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const { rerender } = render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" initialKind="site-audit" /></QueryClientProvider>)

  const section = document.getElementById('scheduled-runs')
  expect(section?.tagName).toBe('SECTION')
  expect(section?.classList.contains('scroll-mt-24')).toBe(true)
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
  expect((screen.getByLabelText('Scheduled job') as HTMLSelectElement).value).toBe('site-audit')
  expect(screen.getByText('An active schedule scans the full site, or up to the page budget saved under Agent Readiness audit scans.')).toBeTruthy()

  // Router-driven initialKind updates sync the selector in place.
  rerender(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" initialKind="answer-visibility" /></QueryClientProvider>)
  expect((screen.getByLabelText('Scheduled job') as HTMLSelectElement).value).toBe('answer-visibility')
})

test('schedules the Agent Readiness audit scan with its own copy', async () => {
  // A computer that cannot tell its zone names one no calendar has, and a save refuses that name.
  const resolvedOptions = Intl.DateTimeFormat.prototype.resolvedOptions
  const zone = vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
    .mockImplementation(function (this: Intl.DateTimeFormat) { return { ...resolvedOptions.call(this), timeZone: 'Etc/Unknown' } })
  onTestFinished(() => zone.mockRestore())
  const previews: unknown[] = []
  const writes: unknown[] = []
  onTestFinished(baseMockFetch((url, init) => {
    if (url.endsWith('/schedule/preview')) {
      const timing = JSON.parse(String(init?.body)) as { timezone: string }
      previews.push(timing)
      return jsonResponse({ cronExpr: '0 6 * * *', recurrence: null, timezone: timing.timezone, nextRunAt: '2026-08-07T06:00:00.000Z' })
    }
    if (init?.method === 'PUT') {
      writes.push(JSON.parse(String(init.body)))
      return jsonResponse(makeSchedule({ kind: 'site-audit', id: 'schedule-site-audit' }))
    }
    return jsonResponse([])
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  const job = screen.getByLabelText('Scheduled job') as HTMLSelectElement
  expect([...job.options].find(option => option.value === 'site-audit')?.textContent).toBe('Agent Readiness audit scan')
  fireEvent.change(job, { target: { value: 'site-audit' } })
  expect((screen.getByLabelText('Scheduled job') as HTMLSelectElement).selectedOptions[0]?.textContent).toBe('Agent Readiness audit scan')
  // Setup's first look stops at 100 pages; a scheduled scan does not, so the page says what it covers.
  expect(await screen.findByText('An active schedule scans the full site, or up to the page budget saved under Agent Readiness audit scans.')).toBeTruthy()
  expect(await screen.findByText('No schedule configured.')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: '+ Set schedule' }))
  await waitFor(() => expect((screen.getByRole('button', { name: SCHEDULE_COPY.save }) as HTMLButtonElement).disabled).toBe(false))
  expect(previews).toHaveLength(1)
  expect(previews[0]).toMatchObject({ preset: 'daily@6', timezone: 'UTC' })
  fireEvent.click(screen.getByRole('button', { name: SCHEDULE_COPY.save }))
  await waitFor(() => expect(writes).toHaveLength(1))
  expect(writes[0]).toMatchObject({ kind: 'site-audit', enabled: true, expectedUpdatedAt: null })
  expect(scheduleUpsertRequestSchema.safeParse(writes[0]).success).toBe(true)
})

test('a managed Agent Readiness schedule stays read-only for non-admins and says who runs it', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  onTestFinished(mockFetch(() => jsonResponse([])))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  // A project-scoped write key has canWrite=true and isAdmin=false, proving the
  // managedReadOnly gate independently of canWrite.
  render(
    <QueryClientProvider client={client}>
      <AccountProvider
        account={null}
        apiKey={{ id: 'key-1', scopes: [WILDCARD_SCOPE], projectId: 'project-1', readOnly: false }}
      >
        <ScheduleSection projectName="citypoint" />
      </AccountProvider>
    </QueryClientProvider>,
  )
  fireEvent.change(screen.getByLabelText('Scheduled job'), { target: { value: 'site-audit' } })
  expect(await screen.findByText(MANAGED_SCANS_COPY)).toBeTruthy()
  expect(screen.queryByText('An active schedule scans the full site, or up to the page budget saved under Agent Readiness audit scans.')).toBeNull()
  expect(screen.queryByRole('button', { name: /Set schedule|Edit schedule|Pause|Resume|Remove|Save schedule/ })).toBeNull()
})

test('a managed Agent Readiness schedule keeps next-scan settings for administrators', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  onTestFinished(mockFetch(() => jsonResponse([])))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)
  fireEvent.change(screen.getByLabelText('Scheduled job'), { target: { value: 'site-audit' } })
  expect(await screen.findByText('No schedule configured.')).toBeTruthy()
  expect(screen.queryByText(MANAGED_SCANS_COPY)).toBeNull()
  expect(screen.getByRole('button', { name: '+ Set schedule' })).toBeTruthy()
})
