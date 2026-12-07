import type { WebflowConnectionStore } from '@canonry/canonry-api-routes'
import { sameWebflowConnection, type WebflowConnectionRecord } from '@canonry/canonry-contracts'
import type { CanonryConfig, WebflowConnectionConfigEntry } from './config.js'

export function createWebflowConnectionStore(
  config: CanonryConfig,
  persist: (webflow: CanonryConfig['webflow']) => void,
): WebflowConnectionStore {
  const connections = () => config.webflow?.connections ?? []

  function save(entries: WebflowConnectionConfigEntry[]): void {
    const webflow = entries.length ? { connections: entries } : undefined
    persist(webflow)
    if (webflow) config.webflow = webflow
    else delete config.webflow
  }

  function get(projectName: string): WebflowConnectionRecord | undefined {
    const entry = connections().find(record => record.projectName === projectName)
    if (!entry) return undefined
    const { projectName: _, ...record } = entry
    return record
  }

  function set(projectName: string, record: WebflowConnectionRecord): void {
    const next = [...connections()]
    const index = next.findIndex(entry => entry.projectName === projectName)
    const entry = { ...record, projectName }
    if (index === -1) next.push(entry)
    else next[index] = entry
    save(next)
  }

  return {
    get,
    set,
    remove(projectName) {
      const current = connections()
      const next = current.filter(record => record.projectName !== projectName)
      if (next.length === current.length) return false
      save(next)
      return true
    },
    markRead(projectName, expected, readAt) {
      const current = get(projectName)
      if (!current || !sameWebflowConnection(current, expected)) return
      const observed = Date.parse(readAt)
      if (!Number.isFinite(observed) || current.lastReadAt && observed <= Date.parse(current.lastReadAt)) return
      set(projectName, { ...current, lastReadAt: readAt })
    },
  }
}
