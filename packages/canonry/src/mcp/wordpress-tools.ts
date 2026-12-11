import { z } from 'zod'
import {
  WORDPRESS_MEDIA_MAX_BASE64_LENGTH,
  WORDPRESS_MEDIA_MAX_FILENAME_LENGTH,
  wordpressAuditDtoSchema,
  wordpressBulkMetaResultDtoSchema,
  wordpressDiffDtoSchema,
  wordpressEnvSchema,
  wordpressListPostsInputSchema, wordpressCreatePostRequestSchema, wordpressUpdatePostRequestSchema,
  wordpressPostListDtoSchema, wordpressPostSummaryDtoSchema, wordpressPostDetailDtoSchema, wordpressPostCreateDtoSchema,
  wordpressLlmsTxtDtoSchema,
  wordpressManualAssistDtoSchema,
  wordpressMediaDtoSchema,
  wordpressMediaMimeTypeSchema,
  wordpressPageDetailDtoSchema,
  wordpressPageListDtoSchema,
  wordpressPageSchemaDtoSchema,
  wordpressSchemaDeployResultDtoSchema,
  wordpressSchemaStatusResultDtoSchema,
  wordpressStagingStatusDtoSchema,
  wordpressStatusDtoSchema,
} from '@canonry/canonry-contracts'
import { projectNameSchema } from './schema.js'
import { defineTool, readAnnotations, writeAnnotations } from './tool-definition.js'

const read = { tier: 'wordpress', access: 'read', annotations: readAnnotations(true) } as const
const write = { tier: 'wordpress', access: 'write', annotations: writeAnnotations({ idempotentHint: false, destructiveHint: true }) } as const
// These are POSTs under the API's write gate. They return instructions only.
const manual = { ...write, annotations: writeAnnotations({ idempotentHint: true }) }
const projectInput = z.strictObject({ project: projectNameSchema })
const slug = z.string().trim().min(1)
const site = projectInput.extend({ env: wordpressEnvSchema.optional().describe('Defaults to the connected site’s configured environment.') })
const page = site.extend({ slug })
const confirm = z.literal(true).describe('Set only after the operator approves this action and its target.')
// A missing environment on a mutation must never silently choose the live site.
const approved = projectInput.extend({ env: wordpressEnvSchema, confirm })
const pageFields = {
  title: z.string().min(1), slug, content: z.string().min(1),
  status: z.string().min(1).optional().describe('WordPress status, such as draft or publish. Creating defaults to draft. Updating preserves the existing status.'),
  featuredMedia: z.number().int().nonnegative().optional().describe('WordPress media ID, or zero to clear.'),
}
const meta = z.strictObject({ slug, title: z.string().optional(), description: z.string().optional(), noindex: z.boolean().optional() })
const profile = z.strictObject({
  business: z.strictObject({
    name: z.string().min(1), url: z.string().optional(), description: z.string().optional(),
    phone: z.string().optional(), email: z.string().optional(),
    address: z.strictObject({
      street: z.string().optional(), city: z.string().optional(), state: z.string().optional(),
      zip: z.string().optional(), country: z.string().optional(),
    }).optional(),
  }),
  pages: z.record(z.string().min(1), z.array(z.union([
    z.string().min(1),
    z.strictObject({ type: z.string().min(1), faqs: z.array(z.strictObject({ q: z.string(), a: z.string() })).optional() }),
  ])).min(1)).describe('Map each approved page slug to schema types or FAQPage entries with faqs.'),
})

const wordpressPostKey = { project: projectNameSchema, id: wordpressPostSummaryDtoSchema.shape.id }
export const wordpressTools = [
  defineTool({
    name: 'canonry_wordpress_posts', title: 'Find WordPress posts',
    description: 'Read one page of posts from the connected site. Filter by status or exact caller reference. Continue with nextCursor and the same filters.',
    ...read,
    inputSchema: wordpressListPostsInputSchema.extend({ project: projectNameSchema, env: wordpressEnvSchema.optional() }),
    outputSchema: wordpressPostListDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/posts'],
    handler: (client, { project, ...filters }) => client.wordpressListPosts(project, filters),
  }),
  defineTool({
    name: 'canonry_wordpress_post', title: 'Read a WordPress post',
    description: 'Read the editable post fields and modifiedAt from the connected site. Use the same environment for subsequent edits.',
    ...read,
    inputSchema: z.strictObject({ ...wordpressPostKey, env: wordpressEnvSchema.optional() }),
    outputSchema: wordpressPostDetailDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/posts/{id}'],
    handler: (client, { project, id, env }) => client.wordpressGetPost(project, id, env),
  }),
  defineTool({
    name: 'canonry_wordpress_create_post', title: 'Create a WordPress draft',
    description: 'Create a draft or adopt an existing post by reference. Supply a unique reference or explicitly set noReference to true. After an uncertain write, inspect WordPress before retrying.',
    ...write,
    inputSchema: wordpressCreatePostRequestSchema.safeExtend(approved.shape),
    outputSchema: wordpressPostCreateDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/posts'],
    handler: (client, { project, confirm: _confirm, ...request }) => client.wordpressCreatePost(project, request),
  }),
  defineTool({
    name: 'canonry_wordpress_update_post', title: 'Edit a WordPress draft',
    description: 'Send only changed fields and the reviewed modifiedAt as expectedModified. Inspect conflicts and unknown outcomes before further edits. Never publishes.',
    ...write,
    inputSchema: wordpressUpdatePostRequestSchema.safeExtend({ ...wordpressPostKey, ...approved.shape }),
    outputSchema: wordpressPostDetailDtoSchema,
    openApiOperations: ['PATCH /api/v1/projects/{name}/wordpress/posts/{id}'],
    handler: (client, { project, id, confirm: _confirm, ...request }) => client.wordpressUpdatePost(project, id, request),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_status', title: 'Check WordPress connection',
    description: 'Check reachability, authentication and the default environment for the connected live and staging sites.',
    inputSchema: projectInput, outputSchema: wordpressStatusDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/status'],
    handler: (client, { project }) => client.wordpressStatus(project),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_pages', title: 'List WordPress pages',
    description: 'List page IDs, slugs, titles, status and links. Use canonry_wordpress_page for one page’s content.',
    inputSchema: site, outputSchema: wordpressPageListDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/pages'],
    handler: (client, { project, env }) => client.wordpressPages(project, env),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_page', title: 'Read a WordPress page',
    description: 'Read one page by slug, including content, SEO metadata, media and rendered structured data.',
    inputSchema: page, outputSchema: wordpressPageDetailDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/page'],
    handler: (client, { project, slug, env }) => client.wordpressPage(project, slug, env),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_schema', title: 'Read WordPress structured data',
    description: 'Read the rendered JSON-LD blocks for a single page by slug.',
    inputSchema: page, outputSchema: wordpressPageSchemaDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/schema'],
    handler: (client, { project, slug, env }) => client.wordpressSchema(project, slug, env),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_schema_status', title: 'Check WordPress structured data sitewide',
    description: 'Scan every page for Canonry and third-party schema types. For one page use canonry_wordpress_schema.',
    inputSchema: site, outputSchema: wordpressSchemaStatusResultDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/schema/status'],
    handler: (client, { project, env }) => client.wordpressSchemaStatus(project, env),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_llms_txt', title: 'Read WordPress llms.txt',
    description: 'Fetch llms.txt. Null content can mean a missing file or an unsuccessful fetch.',
    inputSchema: site, outputSchema: wordpressLlmsTxtDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/llms-txt'],
    handler: (client, { project, env }) => client.wordpressLlmsTxt(project, env),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_audit', title: 'Audit WordPress pages',
    description: 'Check every page for indexability, metadata, structured data and thin content. This fetches rendered pages.',
    inputSchema: site, outputSchema: wordpressAuditDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/audit'],
    handler: (client, { project, env }) => client.wordpressAudit(project, env),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_diff', title: 'Compare live and staging WordPress pages',
    description: 'Compare content, metadata and structured data for the same slug in both environments.',
    inputSchema: projectInput.extend({ slug }), outputSchema: wordpressDiffDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/diff'],
    handler: (client, { project, slug }) => client.wordpressDiff(project, slug),
  }),
  defineTool({
    ...read, name: 'canonry_wordpress_staging_status', title: 'Check WordPress staging',
    description: 'Check staging URL configuration and WP STAGING plugin availability.',
    inputSchema: projectInput, outputSchema: wordpressStagingStatusDtoSchema,
    openApiOperations: ['GET /api/v1/projects/{name}/wordpress/staging/status'],
    handler: (client, { project }) => client.wordpressStagingStatus(project),
  }),
  defineTool({
    ...write, name: 'canonry_wordpress_disconnect', title: 'Disconnect WordPress',
    description: 'After approval, remove the project’s saved publishing connection. Reconnection requires private setup.',
    inputSchema: projectInput.extend({ confirm }),
    openApiOperations: ['DELETE /api/v1/projects/{name}/wordpress/disconnect'],
    handler: async (client, { project }) => {
      await client.wordpressDisconnect(project)
      return { project, disconnected: true }
    },
  }),
  defineTool({
    ...write, name: 'canonry_wordpress_upload_media', title: 'Upload WordPress media',
    description: 'Upload approved image bytes to one environment. Use the returned media ID for the featured image.',
    inputSchema: approved.extend({
      filename: z.string().min(1).max(WORDPRESS_MEDIA_MAX_FILENAME_LENGTH), mimeType: wordpressMediaMimeTypeSchema,
      dataBase64: z.string().min(1).max(WORDPRESS_MEDIA_MAX_BASE64_LENGTH), title: z.string().optional(), altText: z.string().optional(),
    }),
    outputSchema: wordpressMediaDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/media'],
    handler: (client, { project, confirm: _confirm, ...body }) => client.wordpressUploadMedia(project, body),
  }),
  defineTool({
    ...write, name: 'canonry_wordpress_create_page', title: 'Create a WordPress page',
    description: 'Create an approved page. Use publish only with explicit publication approval. Check the slug before retrying.',
    inputSchema: approved.extend(pageFields), outputSchema: wordpressPageDetailDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/pages'],
    handler: (client, { project, confirm: _confirm, ...body }) => client.wordpressCreatePage(project, body),
  }),
  defineTool({
    ...write, name: 'canonry_wordpress_update_page', title: 'Update a WordPress page',
    description: 'Change approved fields of the page at currentSlug. Editing a published page can immediately change the live site.',
    inputSchema: approved.extend({
      currentSlug: slug, ...pageFields, title: z.string().optional(), slug: slug.optional(), content: z.string().optional(),
    }), outputSchema: wordpressPageDetailDtoSchema,
    openApiOperations: ['PUT /api/v1/projects/{name}/wordpress/page'],
    handler: (client, { project, confirm: _confirm, ...body }) => client.wordpressUpdatePage(project, body),
  }),
  defineTool({
    ...write, name: 'canonry_wordpress_set_meta', title: 'Update WordPress SEO metadata',
    description: 'Apply approved title, description or noindex changes to one page through its SEO plugin.',
    inputSchema: approved.extend(meta.shape), outputSchema: wordpressPageDetailDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/page/meta'],
    handler: (client, { project, confirm: _confirm, ...body }) => client.wordpressSetMeta(project, body),
  }),
  defineTool({
    ...write, name: 'canonry_wordpress_bulk_set_meta', title: 'Update WordPress metadata in bulk',
    description: 'Apply approved metadata to multiple slugs in one request. Inspect each result for skipped or manual changes.',
    inputSchema: approved.extend({ entries: z.array(meta).min(1) }), outputSchema: wordpressBulkMetaResultDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/pages/meta/bulk'],
    handler: (client, { project, confirm: _confirm, ...body }) => client.wordpressBulkSetMeta(project, body),
  }),
  defineTool({
    ...write, name: 'canonry_wordpress_schema_deploy', title: 'Deploy WordPress structured data',
    description: 'Write approved JSON-LD to the selected pages. Check every result for failed, skipped or stripped data.',
    inputSchema: approved.extend({ profile }), outputSchema: wordpressSchemaDeployResultDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/schema/deploy'],
    handler: (client, { project, confirm: _confirm, ...body }) => client.wordpressSchemaDeploy(project, body),
  }),
  defineTool({
    ...manual, name: 'canonry_wordpress_schema_manual', title: 'Prepare manual WordPress schema instructions',
    description: 'Prepare instructions for adding JSON-LD to one page. The operator must apply the change.',
    inputSchema: page.extend({ json: z.string().min(1), type: z.string().optional() }), outputSchema: wordpressManualAssistDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/schema/manual'],
    handler: (client, { project, ...body }) => client.wordpressSetSchema(project, body),
  }),
  defineTool({
    ...manual, name: 'canonry_wordpress_llms_txt_manual', title: 'Prepare manual WordPress llms.txt instructions',
    description: 'Prepare content and installation steps for the operator. The site file stays unchanged.',
    inputSchema: site.extend({ content: z.string().min(1) }), outputSchema: wordpressManualAssistDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/llms-txt/manual'],
    handler: (client, { project, ...body }) => client.wordpressSetLlmsTxt(project, body),
  }),
  defineTool({
    ...manual, name: 'canonry_wordpress_staging_push', title: 'Prepare manual WordPress staging push instructions',
    description: 'Return the WP STAGING steps for the operator. This does not push changes to the live site.',
    inputSchema: projectInput, outputSchema: wordpressManualAssistDtoSchema,
    openApiOperations: ['POST /api/v1/projects/{name}/wordpress/staging/push'],
    handler: (client, { project }) => client.wordpressStagingPush(project),
  }),
] as const
