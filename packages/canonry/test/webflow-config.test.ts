import { describe, expect, it, vi } from 'vitest'
import type { WebflowConnectionRecord } from '@canonry/canonry-contracts'
import type { CanonryConfig } from '../src/config.js'
import { createWebflowConnectionStore } from '../src/webflow-config.js'

const previous: WebflowConnectionRecord = {
  projectId: 'project-id',
  siteId: 'site-id',
  token: 'previous-test-token',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  lastReadAt: null,
  lastWriteAt: null,
  mappedCollection: null,
  writeScopeLastUsedAt: {},
}

describe('Webflow connection activity tracking', () => {
  it('keeps the newest read for the current credential and ignores responses after reauth or disconnect', () => {
    const config: CanonryConfig = {
      apiUrl: 'http://127.0.0.1:4100',
      database: ':memory:',
      apiKey: 'fixture',
    }
    const persist = vi.fn()
    const store = createWebflowConnectionStore(config, persist)
    const projectName = 'project'
    store.set(projectName, previous)
    store.markRead(projectName, previous, '2026-12-05T00:00:00.000Z')
    store.markRead(projectName, previous, '2026-12-04T00:00:00.000Z')
    expect(store.get(projectName)?.lastReadAt).toBe('2026-12-05T00:00:00.000Z')

    const current = { ...previous, token: 'current-test-token', lastReadAt: '2026-12-06T00:00:00.000Z' }
    store.set(projectName, current)
    store.markRead(projectName, previous, '2026-12-07T00:00:00.000Z')
    expect(store.get(projectName)).toMatchObject(current)

    store.remove(projectName)
    store.markRead(projectName, current, '2026-12-08T00:00:00.000Z')
    expect(store.get(projectName)).toBeUndefined()
    expect(persist).toHaveBeenLastCalledWith(undefined)
  })
})
