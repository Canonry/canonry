import type { SocialPlatform } from '@canonry/canonry-contracts'
import type { SocialStatsProvider } from '../core/types.js'
import { facebookProvider } from './facebook/index.js'

/** The single registration list: a new platform is its folder here and one entry. */
export const SOCIAL_STATS_PROVIDERS: readonly SocialStatsProvider[] = [facebookProvider]

export function findSocialStatsProvider(platform: SocialPlatform): SocialStatsProvider | undefined {
  return SOCIAL_STATS_PROVIDERS.find(provider => provider.platform === platform)
}
