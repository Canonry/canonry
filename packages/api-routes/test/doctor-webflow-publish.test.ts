import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as webflow from '../src/webflow.js'
import type { WebflowConnectionRecord } from '@canonry/canonry-contracts'
import { WebflowApiError } from '@canonry/canonry-integration-webflow'
import { ALL_CHECKS } from '../src/doctor/registry.js'
import { runChecks } from '../src/doctor/runner.js'
import type { DoctorContext } from '../src/doctor/types.js'
import { probeWebflowConnection, type WebflowConnectionStore } from '../src/webflow.js'

const id = 'webflow.publish.connection'
const now = '2026-12-07T00:00:00.000Z'
const token = 'doctor-secret-token-canary'
const record: WebflowConnectionRecord = {
  projectId: 'project-id',
  siteId: 'webflow-site-id',
  token,
  createdAt: '2025-12-01T00:00:00.000Z',
  updatedAt: '2026-12-06T00:00:00.000Z',
  lastReadAt: '2026-12-01T00:00:00.000Z',
  lastWriteAt: null,
  mappedCollection: null,
  writeScopeLastUsedAt: {},
}
const project = {
  id: 'project-id',
  name: 'website',
  canonicalDomain: 'example.test',
  displayName: 'Website',
}

function storeFor(connection: WebflowConnectionRecord | undefined) {
  return {
    get: vi.fn((projectName: string) => projectName === project.name ? connection : undefined),
    set: vi.fn(),
    remove: vi.fn(() => false),
    markRead: vi.fn(),
  } satisfies WebflowConnectionStore
}

async function reportFor(store: WebflowConnectionStore) {
  const report = await runChecks({
    db: {} as DoctorContext['db'],
    project,
    webflowConnectionStore: store,
    callerIsInstanceAdministrator: true,
  }, ALL_CHECKS, { checkIds: [id] })
  expect(report.checks).toHaveLength(1)
  expect(JSON.stringify(report)).not.toContain(token)
  return report.checks[0]
}

describe('Webflow publishing doctor check', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(now))
    vi.spyOn(webflow, 'probeWebflowConnection').mockRejectedValue(new Error('Unexpected Webflow probe'))
  })

  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  it.each([undefined, { ...record, projectId: 'deleted-project-id' }])(
    'skips a disconnected project before contacting Webflow (case %#)',
    async (connection) => {
      const store = storeFor(connection)
      expect(await reportFor(store)).toMatchObject({ id, status: 'skipped', code: 'webflow.publish.not-connected' })
      expect(probeWebflowConnection).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['auth', 401, 'webflow.publish.auth'],
    ['scope', 403, 'webflow.publish.scope'],
    ['not_found', 404, 'webflow.publish.site-not-found'],
  ] as const)('reports a distinct %s failure without upstream error content', async (kind, httpStatus, code) => {
    const error = new WebflowApiError(kind, httpStatus)
    error.message = `Untrusted provider response echoed ${token}`
    vi.mocked(probeWebflowConnection).mockRejectedValue(error)
    const store = storeFor(record)
    expect(await reportFor(store)).toMatchObject({ id, status: 'fail', code })
    expect(store.markRead).not.toHaveBeenCalled()
  })

  it('warns at exactly 300 days using successful usage rather than configuration changes', async () => {
    const store = storeFor({ ...record, lastReadAt: '2026-02-10T00:00:00.000Z' })
    expect(await reportFor(store)).toMatchObject({
      id,
      status: 'warn',
      code: 'webflow.publish.token-inactive',
      details: { inactiveDays: 300 },
    })
    expect(probeWebflowConnection).not.toHaveBeenCalled()
    expect(store.markRead).not.toHaveBeenCalled()
  })

  it('distinguishes a successful probe from a config write failure', async () => {
    vi.mocked(probeWebflowConnection).mockResolvedValue({ site: { id: record.siteId }, collectionCount: 0 })
    const store = storeFor(record)
    store.markRead.mockImplementationOnce(() => { throw new Error(`Config write failed for ${token}`) })
    expect(await reportFor(store)).toMatchObject({ id, status: 'warn', code: 'webflow.publish.activity-save-failed' })
  })

  it('validates a recently used credential and records the successful project read', async () => {
    const connection = { ...record, lastReadAt: '2026-02-10T00:00:00.000Z', lastWriteAt: '2026-12-06T00:00:00.000Z' }
    vi.mocked(probeWebflowConnection).mockResolvedValue({ site: { id: connection.siteId }, collectionCount: 0 })
    const store = storeFor(connection)
    expect(await reportFor(store)).toMatchObject({ id, status: 'ok', code: 'webflow.publish.connection-ok' })
    expect(probeWebflowConnection).toHaveBeenCalledTimes(1)
    expect(store.markRead).toHaveBeenCalledExactlyOnceWith(project.name, connection, now)
  })
})
