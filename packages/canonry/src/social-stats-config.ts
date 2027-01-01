import { z } from 'zod'
import { socialPlatformSchema, type SocialPlatform } from '@canonry/canonry-contracts'
import { loadConfigRaw, unreadableSocialStats, type CanonryConfig, type SocialStatsConfigEntry, type SocialStatsConnectionConfigEntry } from './config.js'

const savedSection = z.object({
  connections: z.array(z.object({
    projectId: z.string().min(1),
    projectName: z.string(),
    platform: socialPlatformSchema,
    accountId: z.string().min(1),
    accountName: z.string(),
    targetKey: z.string().min(1).optional(),
    credentials: z.record(z.string(), z.string()),
    connectedAt: z.string(),
    updatedAt: z.string(),
  })).optional(),
}).optional()

type Section = Pick<CanonryConfig, 'socialStats'>

/**
 * config.yaml storage for connected social accounts (`socialStats.connections`),
 * one per project, platform and account id. The file is the authority: every
 * call reads it, so a hand-edited key works at once and an edit never writes back
 * an account someone removed. `config` follows it for reads elsewhere.
 */
export function createSocialStatsCredentialStore(
  config: CanonryConfig,
  persist: (patch: Section) => void,
  configPath?: string,
) {
  const current = (): SocialStatsConnectionConfigEntry[] => {
    if (configPath) {
      const disk = loadConfigRaw(configPath)
      const section = disk ? savedSection.safeParse(disk.socialStats) : undefined
      if (!section?.success) {
        throw unreadableSocialStats()
      }
      config.socialStats = section.data
    }
    return config.socialStats?.connections ?? []
  }
  const save = (connections: SocialStatsConnectionConfigEntry[]) => {
    const socialStats: SocialStatsConfigEntry | undefined = connections.length > 0 ? { connections } : undefined
    persist({ socialStats })
    config.socialStats = socialStats
  }
  const isAccount = (entry: SocialStatsConnectionConfigEntry, projectId: string, platform: SocialPlatform, accountId: string) =>
    entry.projectId === projectId && entry.platform === platform && entry.accountId === accountId

  return {
    list: (projectId: string) => structuredClone(current().filter(entry => entry.projectId === projectId)),
    hasConnection: (projectId: string): boolean => {
      try {
        return current().some(entry => entry.projectId === projectId)
      } catch {
        // The file cannot be read: answer with the accounts known before that, which it may never have held.
        return savedSection.safeParse(config.socialStats).data?.connections?.some(entry => entry.projectId === projectId) ?? false
      }
    },
    upsert: (connection: SocialStatsConnectionConfigEntry): void => {
      const others = current().filter(entry => !isAccount(entry, connection.projectId, connection.platform, connection.accountId))
      save([...others, structuredClone(connection)])
    },
    delete: (projectId: string, platform: SocialPlatform, accountId: string): boolean => {
      const connections = current()
      const kept = connections.filter(entry => !isAccount(entry, projectId, platform, accountId))
      if (kept.length === connections.length) return false
      save(kept)
      return true
    },
    /** Removes a project's accounts before the project is deleted. Returns the undo, or nothing when it had none. */
    prepareProjectDelete: (projectId: string): (() => void) | undefined => {
      const connections = current()
      const removed = connections.filter(entry => entry.projectId === projectId)
      if (removed.length === 0) return undefined
      save(connections.filter(entry => entry.projectId !== projectId))
      return () => save([...current(), ...removed])
    },
  }
}
