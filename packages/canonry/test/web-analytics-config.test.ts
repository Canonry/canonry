import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { stringify } from 'yaml'
import type { CanonryConfig, WebAnalyticsConnectionConfigEntry } from '../src/config.js'
import { createWebAnalyticsCredentialStore } from '../src/web-analytics-config.js'

const NOW = '2026-11-30T12:00:00.000Z'

function connection(apiKey: string): WebAnalyticsConnectionConfigEntry {
  return {
    projectId: 'project-1',
    projectName: 'site',
    provider: 'amplitude',
    credentials: { apiKey, secretKey: 'secret' },
    settings: { region: 'us' },
    connectedAt: NOW,
    updatedAt: NOW,
  }
}

function setup() {
  const config: CanonryConfig = { apiUrl: 'http://127.0.0.1:4100', database: ':memory:', apiKey: 'cnry_test' }
  const saved: unknown[] = []
  const state = { failWrites: false }
  const store = createWebAnalyticsCredentialStore(config, (patch) => {
    if (state.failWrites) throw new Error('config.yaml could not be written')
    saved.push(structuredClone(patch))
  })
  return { config, saved, state, store }
}

describe('createWebAnalyticsCredentialStore', () => {
  it('keeps the active account when saving a new one fails, so a retry sees the old account', () => {
    const { config, saved, state, store } = setup()
    store.upsert(connection('account-a'))
    state.failWrites = true
    expect(() => store.upsert(connection('account-b'))).toThrow('config.yaml could not be written')
    expect(store.get('project-1', 'amplitude')?.credentials.apiKey).toBe('account-a')
    expect(config.webAnalytics?.connections?.map(entry => entry.credentials.apiKey)).toEqual(['account-a'])

    state.failWrites = false
    store.upsert(connection('account-b'))
    expect(store.get('project-1', 'amplitude')?.credentials.apiKey).toBe('account-b')
    expect(saved.at(-1)).toEqual({ webAnalytics: { connections: [connection('account-b')] } })
  })

  it('keeps one connection per Property beside the project-wide one, so connecting another Property replaces nothing', () => {
    const { store } = setup()
    store.upsert(connection('project-account'))
    store.upsert({ ...connection('harbor-account'), targetKey: 'harbor' })
    store.upsert({ ...connection('bayside-account'), targetKey: 'bayside' })
    expect(store.list('project-1').map(entry => [entry.targetKey ?? null, entry.credentials.apiKey])).toEqual([
      [null, 'project-account'],
      ['harbor', 'harbor-account'],
      ['bayside', 'bayside-account'],
    ])
    expect(store.get('project-1', 'amplitude', 'harbor')?.credentials.apiKey).toBe('harbor-account')
    expect(store.get('project-1', 'amplitude')?.credentials.apiKey).toBe('project-account')
    expect(store.delete('project-1', 'amplitude', 'harbor')).toBe(true)
    expect(store.list('project-1').map(entry => entry.targetKey ?? null)).toEqual([null, 'bayside'])
  })

  it('keeps a connection whose removal could not be saved', () => {
    const { state, store } = setup()
    store.upsert(connection('account-a'))
    state.failWrites = true
    expect(() => store.delete('project-1', 'amplitude')).toThrow('config.yaml could not be written')
    expect(store.list('project-1').map(entry => entry.credentials.apiKey)).toEqual(['account-a'])
  })

  it('still knows a project is connected once the config file is edited or broken under the running server', () => {
    const folder = mkdtempSync(join(tmpdir(), 'canonry-web-analytics-'))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    const path = join(folder, 'config.yaml')
    const file = (...connections: WebAnalyticsConnectionConfigEntry[]) => ({ apiUrl: 'http://127.0.0.1:4100', database: ':memory:', apiKey: 'cnry_test', webAnalytics: { connections } })
    writeFileSync(path, stringify(file(connection('account-a'))))
    const store = createWebAnalyticsCredentialStore(file(connection('account-a')), () => undefined, path)
    // Another process connected a second project in the file.
    const other = { ...connection('account-c'), projectId: 'project-2' }
    writeFileSync(path, stringify(file(connection('account-a'), other)))
    expect(['project-1', 'project-2', 'project-3'].map(id => store.hasConnection(id))).toEqual([true, true, false])

    for (const [text, refusal] of [[stringify(file(connection('account-b'))), 'connection changed'], [stringify(file()), 'connection changed'], ['webAnalytics: [', 'Cannot read web analytics settings']]) {
      writeFileSync(path, text!)
      expect(() => store.list('project-1')).toThrow(refusal)
      expect([store.hasConnection('project-1'), store.hasConnection('project-3')]).toEqual([true, false])
    }
  })
})
