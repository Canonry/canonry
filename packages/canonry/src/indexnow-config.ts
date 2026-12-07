import type { IndexNowKeyRecord, IndexNowKeyStore } from '@canonry/canonry-api-routes'
import type { CanonryConfig, IndexNowConfigEntry, IndexNowKeyConfigEntry } from './config.js'

function toRecord(entry: IndexNowKeyConfigEntry): IndexNowKeyRecord {
  return {
    projectId: entry.projectId,
    key: entry.key,
    keyLocation: entry.keyLocation ?? null,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  }
}

/**
 * IndexNow keys in config.yaml, one per project. Each change is written to
 * disk before the in-memory config takes it, so a failed write changes
 * nothing.
 */
export function createIndexNowKeyStore(
  config: CanonryConfig,
  persist: (patch: Partial<CanonryConfig>) => void,
): IndexNowKeyStore {
  const save = (next: IndexNowConfigEntry) => {
    persist({ indexnow: next })
    config.indexnow = next
  }
  return {
    get: (projectId) => {
      const entry = config.indexnow?.keys?.find((candidate) => candidate.projectId === projectId)
      return entry ? toRecord(entry) : undefined
    },
    set: (record) => {
      const others = (config.indexnow?.keys ?? []).filter((entry) => entry.projectId !== record.projectId)
      save({ ...config.indexnow, keys: [...others, { ...record }] })
    },
    delete: (projectId) => {
      const keys = config.indexnow?.keys ?? []
      const next = keys.filter((entry) => entry.projectId !== projectId)
      if (next.length === keys.length) return false
      save({ ...config.indexnow, keys: next })
      return true
    },
  }
}

/** Drop a deleted project's key from the in-memory config; the caller persists. */
export function removeIndexNowKey(config: CanonryConfig, projectId: string): boolean {
  const keys = config.indexnow?.keys
  if (!keys?.length) return false
  const next = keys.filter((entry) => entry.projectId !== projectId)
  if (next.length === keys.length) return false
  config.indexnow = { ...config.indexnow, keys: next }
  return true
}
