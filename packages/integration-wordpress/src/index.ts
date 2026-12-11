export type {
  WordpressClientConnection,
  WordpressConnectionRecord,
  WordpressFetch,
  WordpressRestMedia,
  WordpressRestPage,
  WordpressSiteContext,
  WordpressUploadMediaInput,
} from './types.js'
export { WordpressApiError } from './types.js'
export type { BulkMetaEntry, SeoWriteStrategy } from './wordpress-client.js'
export type {
  BusinessAddress,
  BusinessProfile,
  FaqEntry,
  SchemaPageEntry,
  SchemaProfileFile,
} from './schema-templates.js'
export {
  generateSchema,
  isSupportedSchemaType,
  parseSchemaPageEntry,
} from './schema-templates.js'
export {
  buildManualLlmsTxtUpdate,
  buildManualSchemaUpdate,
  buildManualStagingPush,
  bulkSetSeoMeta,
  createPage,
  deploySchema,
  deploySchemaFromProfile,
  detectSeoWriteStrategy,
  diffPageAcrossEnvironments,
  getLlmsTxt,
  getPageBySlug,
  getPageDetail,
  getPageSchema,
  getSchemaStatus,
  getSiteStatus,
  getWpStagingAdminUrl,
  injectCanonrySchema,
  listActivePlugins,
  listPages,
  parseEnv,
  resolveEnvironment,
  runAudit,
  setSeoMeta,
  stripCanonrySchema,
  updatePageBySlug,
  uploadMedia,
  verifyWordpressConnection,
} from './wordpress-client.js'
export { createPost, getPost, listPosts, updatePost } from './wordpress-posts.js'
