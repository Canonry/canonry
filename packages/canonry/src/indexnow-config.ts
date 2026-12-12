import type { IndexNowKeyRecord, IndexNowKeyStore } from '@canonry/canonry-api-routes'
import { conflict, indexNowKeySchema } from '@canonry/canonry-contracts'
import { z } from 'zod'
import { loadConfigRaw } from './config.js'
import type { CanonryConfig, IndexNowConfigEntry, IndexNowKeyConfigEntry } from './config.js'

const savedKeys = z.object({
  indexnow: z.object({
    keys: z.array(z.object({
      projectId: z.string().min(1),
      key: indexNowKeySchema,
      keyLocation: z.url().nullish(),
      createdAt: z.string(),
      updatedAt: z.string(),
    })).optional(),
  }).optional(),
})

/** Recheck the file on every authorization check and before editing a sibling project. */
export function refreshIndexNowKeys(config: CanonryConfig, configPath: string | undefined): void {
  if (!configPath) return
  const disk = loadConfigRaw(configPath)
  const keys = disk?.indexnow?.keys ?? []
  if (!disk || !savedKeys.safeParse(disk).success ||
      new Set(keys.map(entry => entry.projectId)).size !== keys.length) {
    throw conflict('Cannot read IndexNow settings. Check the server configuration before retrying.', {
      reason: 'indexnow-config-invalid',
    })
  }
  config.indexnow = disk.indexnow
}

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
  configPath: string | undefined,
  persist: (patch: Partial<CanonryConfig>) => void,
): IndexNowKeyStore {
  const save = (next: IndexNowConfigEntry) => {
    persist({ indexnow: next })
    config.indexnow = next
  }
  return {
    get: (projectId) => {
      refreshIndexNowKeys(config, configPath)
      const entry = config.indexnow?.keys?.find((candidate) => candidate.projectId === projectId)
      return entry ? toRecord(entry) : undefined
    },
    set: (record) => {
      refreshIndexNowKeys(config, configPath)
      const others = (config.indexnow?.keys ?? []).filter((entry) => entry.projectId !== record.projectId)
      save({ ...config.indexnow, keys: [...others, { ...record }] })
    },
    delete: (projectId) => {
      refreshIndexNowKeys(config, configPath)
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
