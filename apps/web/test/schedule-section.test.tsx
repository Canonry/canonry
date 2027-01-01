import { MANAGED_SWEEPS_COPY } from '../src/components/project/ManagedSweepStatus.js'
import { afterEach, expect, onTestFinished, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { getApiV1ProjectsByNameSchedulesQueryKey } from '@canonry/canonry-api-client/react-query'

import { ScheduleSection } from '../src/components/project/ScheduleSection.js'
import { heyClient, type ApiSchedule } from '../src/api.js'
import { formatSweepDay } from '../src/lib/format-helpers.js'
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
      return jsonResponse({ cronExpr: '0 6 * * *', recurrence: null, timezone: timing.timezone, nextRunAt: '2026-08-07T12:00:00.000Z' })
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
    nextRunAt: '2026-08-07T12:00:00.000Z',
    lastRunAt: null,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  }
}

function rowTrigger(id: string): HTMLButtonElement {
  return document.querySelector(`#${id} > button`) as HTMLButtonElement
}

function rowPanel(id: string): HTMLElement {
  return document.querySelector(`#${id} [data-opened]`) as HTMLElement
}

test.each(['absent', 'active', 'paused'] as const)('managed %s schedule stays readable without mutation controls', async state => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedSweeps: true } }
  const restore = mockFetch((_url, init) => {
    expect(init?.method).toBe('GET')
    return jsonResponse(state === 'absent' ? [] : [makeSchedule({ enabled: state === 'active' })])
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  const trigger = await waitFor(() => rowTrigger('t-answer-visibility'))
  if (state === 'active') {
    await waitFor(() => expect(trigger.textContent).toContain('Every day'))
    expect(trigger.textContent).toContain(`Next ${formatSweepDay('2026-08-07T12:00:00.000Z')}`)
  } else if (state === 'paused') {
    await waitFor(() => expect(trigger.textContent).toContain('Paused'))
  } else {
    await waitFor(() => expect(trigger.textContent).toContain('Not scheduled'))
  }

  fireEvent.click(trigger)
  const panel = rowPanel('t-answer-visibility')
  expect(within(panel).getByText(MANAGED_SWEEPS_COPY)).toBeTruthy()
  expect(within(panel).queryByRole('combobox', { name: 'Repeats' })).toBeNull()
  expect(within(panel).queryByRole('button', { name: /Save|Pause|Turn on|Run now/ })).toBeNull()
})

test.each([
  ['tue', 'Tuesday', 2, '04', 'resume'],
  ['thu', 'Thursday', 4, '06', 'edit'],
  ['sat', 'Saturday', 6, '08', 'resume'],
  ['sun', 'Sunday', 0, '09', 'edit'],
] as const)('keeps the CLI %s preset visible through preview and save', async (day, label, weekday, date, action) => {
  const timing = { preset: `weekly@${day}@7`, timezone: 'America/New_York' }
  const nextRunAt = `2026-08-${date}T12:00:00.000Z`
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

  const trigger = await screen.findByRole('button', { name: /Business Profile sync/ })
  fireEvent.click(trigger)
  const panel = rowPanel('t-gbp-sync')
  const repeats = within(panel).getByRole('combobox', { name: 'Repeats' }) as HTMLSelectElement
  expect(repeats.value).toBe('weekly')
  const daySelect = within(panel).getByRole('combobox', { name: 'Day' }) as HTMLSelectElement
  expect(daySelect.selectedOptions[0]?.label).toBe(label)
  expect((within(panel).getByLabelText('Time') as HTMLInputElement).value).toBe('07:00')
  expect((within(panel).getByRole('combobox', { name: 'Time zone' }) as HTMLSelectElement).value).toBe('America/New_York')

  const saveBtn = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  await waitFor(() => expect(saveBtn.disabled).toBe(false))
  expect(preview).toEqual(timing)

  if (action === 'resume') {
    fireEvent.click(within(panel).getByRole('button', { name: 'Turn on' }))
  } else {
    fireEvent.click(saveBtn)
  }
  await waitFor(() => expect(saved).toMatchObject({ ...timing, kind: job.kind, enabled: true, expectedUpdatedAt: job.updatedAt }))
})

test('a managed integration stays read-only while another job can be scheduled', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['ga-sync'] } }
  onTestFinished(mockFetch(() => jsonResponse([makeSchedule({ kind: 'ga-sync', integrationEnabled: true })])))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  const gaTrigger = await screen.findByRole('button', { name: /GA sync/ })
  expect(gaTrigger.textContent).toContain('Every day')
  fireEvent.click(gaTrigger)
  const gaPanel = rowPanel('t-ga-sync')
  expect(within(gaPanel).queryByRole('combobox', { name: 'Repeats' })).toBeNull()
  expect(within(gaPanel).queryByRole('button', { name: /Save|Pause|Turn on/ })).toBeNull()

  fireEvent.click(rowTrigger('t-answer-visibility'))
  const aiPanel = rowPanel('t-answer-visibility')
  expect(within(aiPanel).getByRole('combobox', { name: 'Repeats' })).toBeTruthy()
  expect(within(aiPanel).getByRole('button', { name: 'Save' })).toBeTruthy()
})

test('discovers an existing schedule through the zero-noise collection read', async () => {
  let scheduleReads = 0
  const restore = mockFetch((url) => {
    expect(url).toContain('/api/v1/projects/citypoint/schedules')
    scheduleReads += 1
    return jsonResponse([makeSchedule()])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every day'))
  expect(rowTrigger('t-answer-visibility').textContent).toContain(`Next ${formatSweepDay('2026-08-07T12:00:00.000Z')}`)
  expect(scheduleReads).toBe(1)
})

test('does not present a persisted next run for a paused schedule', async () => {
  const restore = mockFetch(() => jsonResponse([makeSchedule({ enabled: false })]))
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Paused'))
  expect(rowTrigger('t-answer-visibility').textContent).not.toContain('Next ')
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
  onTestFinished(() => queryClient.clear())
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

  expect(rowTrigger('t-answer-visibility').textContent).toContain('Loading…')
  expect(screen.queryByText('Not scheduled')).toBeNull()

  await act(async () => {
    resolveScheduleRead(jsonResponse([makeSchedule({
      id: 'schedule-2',
      cronExpr: '0 9 * * 1-5',
      preset: null,
      timezone: 'America/New_York',
      nextRunAt: '2026-08-10T13:00:00.000Z',
      updatedAt: '2026-08-07T00:00:00.000Z',
    })]))
    await scheduleRead
  })

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Custom (0 9 * * 1-5)'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  expect((within(rowPanel('t-answer-visibility')).getByRole('combobox', { name: 'Repeats' }) as HTMLSelectElement).value).toBe('custom')
})

test('renders no schedule from an empty collection without a 404 path', async () => {
  const restore = mockFetch((url) => {
    expect(url).toContain('/api/v1/projects/fresh-site/schedules')
    return jsonResponse([])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="fresh-site" />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Not scheduled'))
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
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="offline-site" />
    </QueryClientProvider>,
  )

  expect(await screen.findByText('Canonry could not verify schedules.')).toBeTruthy()
  expect(screen.queryByText('Not scheduled')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Not scheduled'))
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
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every day'))

  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every week'))
  expect(scheduleReads).toBe(2)

  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')
  expect((within(panel).getByRole('combobox', { name: 'Repeats' }) as HTMLSelectElement).value).toBe('weekly')
  expect((within(panel).getByRole('combobox', { name: 'Day' }) as HTMLSelectElement).value).toBe('wed')
  expect((within(panel).getByLabelText('Time') as HTMLInputElement).value).toBe('09:00')
})

test('blocks an open editor when focus finds a newer schedule', async () => {
  let scheduleReads = 0
  const restore = mockFetch((_url, init) => {
    if (init?.method === 'POST') {
      return jsonResponse({ cronExpr: '0 6 * * 5', recurrence: null, timezone: 'UTC', nextRunAt: '2026-08-14T12:00:00.000Z' })
    }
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
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every day'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')
  const repeats = within(panel).getByRole('combobox', { name: 'Repeats' }) as HTMLSelectElement
  fireEvent.change(repeats, { target: { value: 'weekly' } })
  fireEvent.change(within(panel).getByRole('combobox', { name: 'Day' }), { target: { value: 'fri' } })

  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })

  expect((await within(panel).findByRole('alert')).textContent).toContain('This schedule changed elsewhere.')
  expect(repeats.value).toBe('weekly')
  expect((within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true)

  // Close and reopen to reload the latest schedule.
  fireEvent.click(rowTrigger('t-answer-visibility'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const reloaded = rowPanel('t-answer-visibility')
  expect(within(reloaded).queryByRole('alert')).toBeNull()
  expect((within(reloaded).getByRole('combobox', { name: 'Repeats' }) as HTMLSelectElement).value).toBe('custom')
  expect((within(reloaded).getByLabelText('Minute, hour, day, month, weekday') as HTMLInputElement).value).toBe('0 11 * * 1-5')
  await waitFor(() => expect((within(reloaded).getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(false))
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
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every day'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')
  const save = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)

  await waitFor(() => {
    const alerts = within(panel).getAllByRole('alert')
    expect(alerts.some(el => el.textContent?.includes('This schedule changed elsewhere.'))).toBe(true)
  })
  expect(scheduleReads).toBe(2)
  expect(scheduleWrites).toBe(0)
  expect(save.disabled).toBe(true)
})

test('does not call its own successful save an external change while the response body is pending', async () => {
  const saved = makeSchedule({
    cronExpr: '0 9 * * *',
    preset: 'daily@9',
    nextRunAt: '2026-08-09T12:00:00.000Z',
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

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every day'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')
  fireEvent.change(within(panel).getByLabelText('Time'), { target: { value: '09:00' } })
  const save = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)

  await waitFor(() => expect(scheduleReads).toBe(3))
  expect(save.disabled).toBe(true)
  const prematureConflict = within(panel).queryByRole('alert')?.textContent ?? null
  await act(async () => { finishWrite?.() })

  await waitFor(() => expect(rowTrigger('t-answer-visibility').getAttribute('aria-expanded')).toBe('false'))
  expect(prematureConflict).toBeNull()
  fireEvent.click(rowTrigger('t-answer-visibility'))
  expect((within(rowPanel('t-answer-visibility')).getByLabelText('Time') as HTMLInputElement).value).toBe('09:00')
  expect(within(rowPanel('t-answer-visibility')).queryByRole('alert')).toBeNull()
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
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every day'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')
  const save = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)

  await waitFor(() => {
    const alerts = within(panel).getAllByRole('alert')
    expect(alerts.some(el => el.textContent?.includes('This schedule changed elsewhere.'))).toBe(true)
  })
  expect(scheduleReads).toBe(3)
  expect(scheduleWrites).toBe(1)

  fireEvent.click(rowTrigger('t-answer-visibility'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const reloaded = rowPanel('t-answer-visibility')
  expect((within(reloaded).getByRole('combobox', { name: 'Repeats' }) as HTMLSelectElement).value).toBe('weekly')
  expect((within(reloaded).getByRole('combobox', { name: 'Day' }) as HTMLSelectElement).value).toBe('mon')
  expect((within(reloaded).getByLabelText('Time') as HTMLInputElement).value).toBe('10:00')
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
    return jsonResponse([scheduleWrites > 0 ? paused : current])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleSection projectName="citypoint" />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every day'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  fireEvent.click(within(rowPanel('t-answer-visibility')).getByRole('button', { name: 'Pause' }))
  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Paused'))

  fireEvent.change(within(rowPanel('t-answer-visibility')).getByRole('combobox', { name: 'Repeats' }), { target: { value: 'none' } })
  fireEvent.click(within(rowPanel('t-answer-visibility')).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Not scheduled'))

  expect(scheduleReads).toBe(2)
  expect(scheduleWrites).toBe(1)
  expect(scheduleDeletes).toBe(1)
})

test('keeps an integration edit, pause and deletion scoped to the selected project and job', async () => {
  const sweep = makeSchedule()
  const ga = makeSchedule({ id: 'ga', kind: 'ga-sync', integrationEnabled: true, preset: 'daily@11', cronExpr: '0 11 * * *', updatedAt: '2026-10-02T00:00:00.000Z' })
  const paused = { ...ga, enabled: false, integrationEnabled: false, updatedAt: '2026-10-03T00:00:00.000Z' }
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
  const section = (projectName: string) => <QueryClientProvider client={client}><ScheduleSection key={projectName} projectName={projectName} /></QueryClientProvider>
  const view = render(section('first'))

  await screen.findByRole('button', { name: /GA sync/ })
  fireEvent.click(rowTrigger('t-answer-visibility'))
  expect(rowTrigger('t-answer-visibility').getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(rowTrigger('t-ga-sync'))
  expect(rowTrigger('t-answer-visibility').getAttribute('aria-expanded')).toBe('false')
  expect(rowTrigger('t-ga-sync').getAttribute('aria-expanded')).toBe('true')

  view.rerender(section('second'))
  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Not scheduled'))
  expect(screen.queryByRole('button', { name: /GA sync/ })).toBeNull()

  view.rerender(section('first'))
  fireEvent.click(await screen.findByRole('button', { name: /GA sync/ }))
  const gaPanel = rowPanel('t-ga-sync')
  fireEvent.click(within(gaPanel).getByRole('button', { name: 'Pause' }))
  await waitFor(() => expect(rowTrigger('t-ga-sync').textContent).toContain('Paused'))

  fireEvent.change(within(gaPanel).getByRole('combobox', { name: 'Repeats' }), { target: { value: 'none' } })
  fireEvent.click(within(gaPanel).getByRole('button', { name: 'Save' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: /GA sync/ })).toBeNull())
  expect(client.getQueryData(getApiV1ProjectsByNameSchedulesQueryKey({ client: heyClient, path: { name: 'first' } }))).toEqual([sweep])
})

test('creates a native calendar schedule with its local-day anchor and time', async () => {
  const recurrence = { everyDays: 14, startDate: '2026-09-23', time: '00:00' }
  const saved = makeSchedule({ cronExpr: '', preset: null, recurrence, timezone: 'America/New_York', nextRunAt: '2026-09-23T12:00:00.000Z' })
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
  onTestFinished(() => queryClient.clear())
  render(<QueryClientProvider client={queryClient}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Not scheduled'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')
  fireEvent.change(within(panel).getByRole('combobox', { name: 'Repeats' }), { target: { value: 'biweekly' } })
  fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '2026-09-23' } })
  fireEvent.change(within(panel).getByLabelText('Time'), { target: { value: '00:00' } })
  fireEvent.change(within(panel).getByRole('combobox', { name: 'Time zone' }), { target: { value: 'America/New_York' } })
  const save = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every 2 weeks'))
  expect(rowTrigger('t-answer-visibility').textContent).toContain(`Next ${formatSweepDay('2026-09-23T12:00:00.000Z')}`)
  expect(rowTrigger('t-answer-visibility').textContent).not.toContain('Custom (')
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
  onTestFinished(() => queryClient.clear())
  render(<QueryClientProvider client={queryClient}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every 2 weeks'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')
  expect((within(panel).getByRole('combobox', { name: 'Repeats' }) as HTMLSelectElement).value).toBe('biweekly')
  expect((within(panel).getByLabelText('Starts') as HTMLInputElement).value).toBe('2026-09-23')
  expect((within(panel).getByLabelText('Time') as HTMLInputElement).value).toBe('00:00')

  fireEvent.change(within(panel).getByRole('combobox', { name: 'Repeats' }), { target: { value: 'every-few' } })
  fireEvent.change(within(panel).getByRole('spinbutton', { name: 'Days between' }), { target: { value: '21' } })
  fireEvent.change(within(panel).getByLabelText('Starts'), { target: { value: '2026-10-14' } })
  fireEvent.change(within(panel).getByLabelText('Time'), { target: { value: '09:30' } })
  const save = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  await waitFor(() => expect(save.disabled).toBe(false))
  fireEvent.click(save)

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every 21 days'))
  expect(rowTrigger('t-answer-visibility').textContent).not.toContain('Custom (')
})

test('pauses a calendar schedule while preserving its recurrence payload', async () => {
  const recurrence = { everyDays: 14, startDate: '2026-09-23', time: '00:00' }
  const active = makeSchedule({ cronExpr: '', preset: null, recurrence, timezone: 'America/New_York' })
  const paused = makeSchedule({ ...active, enabled: false, updatedAt: '2026-08-02T00:00:00.000Z' })
  let isPaused = false
  const restore = mockFetch((_url, init) => {
    if (init?.method === 'PUT') {
      expect(JSON.parse(String(init.body))).toMatchObject({
        recurrence,
        enabled: false,
        expectedUpdatedAt: active.updatedAt,
      })
      isPaused = true
      return jsonResponse(paused)
    }
    return jsonResponse([isPaused ? paused : active])
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  render(<QueryClientProvider client={queryClient}><ScheduleSection projectName="citypoint" /></QueryClientProvider>)

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Every 2 weeks'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  fireEvent.click(within(rowPanel('t-answer-visibility')).getByRole('button', { name: 'Pause' }))
  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Paused'))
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

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain(action === 'pause' ? 'Every 2 weeks' : 'Paused'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')

  if (action === 'pause') {
    fireEvent.click(within(panel).getByRole('button', { name: 'Pause' }))
  } else if (action === 'resume') {
    fireEvent.click(within(panel).getByRole('button', { name: 'Turn on' }))
  } else {
    const save = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
    await waitFor(() => expect(save.disabled).toBe(false))
    fireEvent.click(save)
  }

  await waitFor(() => expect(payload).toBeDefined())
  expect(payload).toMatchObject({
    providers: initial.providers,
    enabled: action === 'resume',
    recurrence: initial.recurrence,
    timezone: initial.timezone,
    expectedUpdatedAt: initial.updatedAt,
  })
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

  await waitFor(() => expect(rowTrigger('t-answer-visibility').textContent).toContain('Not scheduled'))
  fireEvent.click(rowTrigger('t-answer-visibility'))
  const panel = rowPanel('t-answer-visibility')
  fireEvent.change(within(panel).getByRole('combobox', { name: 'Repeats' }), { target: { value: 'daily' } })
  const save = within(panel).getByRole('button', { name: 'Save' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)

  await waitFor(() => expect(resolvePreview).toBeDefined())
  await act(async () => resolvePreview?.(jsonResponse({ cronExpr: '0 6 * * *', recurrence: null, timezone: 'UTC', nextRunAt: '2030-02-03T12:00:00.000Z' })))
  expect(await within(panel).findByText(new RegExp(`Next ${formatSweepDay('2030-02-03T12:00:00.000Z')}`))).toBeTruthy()
  expect(save.disabled).toBe(false)
  expect(writes).toEqual([])

  resolvePreview = undefined
  const tz = within(panel).getByRole('combobox', { name: 'Time zone' }) as HTMLSelectElement
  fireEvent.change(tz, { target: { value: tz.value === 'America/New_York' ? 'Europe/London' : 'America/New_York' } })
  expect(save.disabled).toBe(true)
  await waitFor(() => expect(resolvePreview).toBeDefined())
  await act(async () => resolvePreview?.(jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Schedule timing could not be calculated' } }, 400)))
  expect(await within(panel).findByRole('alert')).toHaveProperty('textContent', 'Schedule timing could not be calculated')
  expect(save.disabled).toBe(true)
  expect(writes).toEqual([])
})
