export type {
  SocialPost,
  SocialPostMetrics,
  SocialPostPage,
  SocialStatsAccount,
  SocialStatsConnection,
  SocialStatsOptions,
  SocialStatsProvider,
  SocialStatsRequestContext,
} from './core/types.js'
export { SocialStatsError, type SocialStatsFailureKind } from './core/errors.js'
export { fetchSocialPosts, verifySocialStatsConnection } from './core/read.js'
export { findSocialStatsProvider, SOCIAL_STATS_PROVIDERS } from './providers/index.js'
