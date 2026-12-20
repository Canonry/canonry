import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureJsonl, captureLog } from './helpers/command-output.js'

const mockListNotifications = vi.fn()
const mockCreateNotification = vi.fn()
const mockDeleteNotification = vi.fn()
const mockTestNotification = vi.fn()

mockApiClient(() => ({
  listNotifications: mockListNotifications,
  createNotification: mockCreateNotification,
  deleteNotification: mockDeleteNotification,
  testNotification: mockTestNotification,
}))

const { listNotifications, addNotification, removeNotification, testNotification } = await import('../src/commands/notify.js')

const notificationRows = [
  {
    id: 'ntf_1',
    projectId: 'proj_demo',
    channel: 'webhook',
    url: 'https://example.com/hook-1',
    urlDisplay: 'https://example.com/hook-1',
    urlHost: 'example.com',
    events: ['run.completed', 'run.failed'],
    enabled: true,
  },
  {
    id: 'ntf_2',
    projectId: 'proj_demo',
    channel: 'webhook',
    url: 'https://example.com/hook-2',
    events: ['insight.critical'],
    enabled: false,
  },
]

describe('listNotifications jsonl', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('format=jsonl emits one self-contained notification per line', async () => {
    mockListNotifications.mockResolvedValue(notificationRows)
    const lines = await captureJsonl(() => listNotifications('demo', 'jsonl'))
    expect(lines).toHaveLength(2)
    const records = lines.map(l => JSON.parse(l))
    // Records self-identify via projectId — emitted BARE, no `project` tag injected.
    expect(records[0]).toEqual(notificationRows[0])
    expect(records[1]).toEqual(notificationRows[1])
  })

  it('format=jsonl: empty collection writes nothing', async () => {
    mockListNotifications.mockResolvedValue([])
    const lines = await captureJsonl(() => listNotifications('demo', 'jsonl'))
    expect(lines).toHaveLength(0)
  })

  it('format=json is unchanged — emits the full envelope exactly as before', async () => {
    mockListNotifications.mockResolvedValue(notificationRows)
    const output = await captureLog(() => listNotifications('demo', 'json'))
    expect(JSON.parse(output)).toEqual(notificationRows)
  })
})

const created = {
  id: 'n1',
  projectId: 'p1',
  channel: 'webhook',
  url: 'https://example.com/hook',
  events: ['run.completed'],
  enabled: true,
}

describe('addNotification (mutation) — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockCreateNotification.mockResolvedValue(created)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() =>
      addNotification('demo', { webhook: created.url, events: created.events, format: 'json' }),
    )
    const jsonlOut = await captureLog(() =>
      addNotification('demo', { webhook: created.url, events: created.events, format: 'jsonl' }),
    )

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual(created)
    expect(jsonlOut).not.toMatch(/Notification created for/)
  })

  it('no format → human text output is unchanged', async () => {
    const out = await captureLog(() =>
      addNotification('demo', { webhook: created.url, events: created.events }),
    )
    expect(out).toMatch(/Notification created for "demo":/)
    expect(() => JSON.parse(out)).toThrow()
  })
})

describe('removeNotification (mutation) — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDeleteNotification.mockResolvedValue(undefined)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => removeNotification('demo', 'n1', 'json'))
    const jsonlOut = await captureLog(() => removeNotification('demo', 'n1', 'jsonl'))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual({ project: 'demo', id: 'n1', removed: true })
  })

  it('no format → human text output is unchanged', async () => {
    const out = await captureLog(() => removeNotification('demo', 'n1', undefined))
    expect(out).toMatch(/Notification n1 removed from "demo"/)
    expect(() => JSON.parse(out)).toThrow()
  })
})

describe('testNotification (mutation) — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockTestNotification.mockResolvedValue({ status: 200, ok: true })
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => testNotification('demo', 'n1', 'json'))
    const jsonlOut = await captureLog(() => testNotification('demo', 'n1', 'jsonl'))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual({ project: 'demo', id: 'n1', status: 200, ok: true })
  })

  it('no format → human text output is unchanged', async () => {
    const out = await captureLog(() => testNotification('demo', 'n1', undefined))
    expect(out).toMatch(/Test webhook delivered successfully \(HTTP 200\)/)
    expect(() => JSON.parse(out)).toThrow()
  })
})
