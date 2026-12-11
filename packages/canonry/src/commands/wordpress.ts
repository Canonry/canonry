import {
  WORDPRESS_MEDIA_MAX_BYTES,
  validateWordpressMediaBytes,
  type WordpressAuditIssueDto,
  type WordpressDiffDto,
  type WordpressEnv,
  type WordpressCreatePostInput,
  type WordpressUpdatePostInput,
  type WordpressListPostsInput,
  type WordpressPostDetailDto,
  type WordpressPostCreateDto,
  type WordpressManualAssistDto,
  type WordpressPageDetailDto,
  type WordpressPageSummaryDto,
  type WordpressSchemaBlockDto,
  type WordpressSchemaDeployEntryResultDto,
  type WordpressSiteStatusDto,
  type WordpressStatusDto,
} from '@canonry/canonry-contracts'
import { batchIncompleteError, failedItemOutcome, type FailedBatchItem } from '../batch-item-failures.js'
import { createApiClient } from '../client.js'
import { CliError, isMachineFormat, type CliFormat } from '../cli-error.js'
import { emitJsonl, printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

interface YamlModule {
  parse(input: string): unknown
}

async function loadYamlModule(): Promise<YamlModule | null> {
  return (await import('yaml' as string).catch(() => null)) as YamlModule | null
}


function printSiteStatus(label: string, status: WordpressSiteStatusDto | null): void {
  if (!status) {
    console.log(`  ${label}: not configured`)
    return
  }

  console.log(`  ${label}: ${status.url}`)
  console.log(`    Reachable: ${status.reachable ? 'yes' : 'no'}`)
  console.log(`    WordPress: ${status.version ?? 'unknown'}`)
  console.log(`    Pages:     ${status.pageCount ?? 'unknown'}`)
  console.log(`    Plugins:   ${status.plugins?.length ? status.plugins.join(', ') : '(not visible)'}`)
  if (status.error) {
    console.log(`    Error:     ${status.error}`)
  }
}

function printWordpressStatus(project: string, status: WordpressStatusDto): void {
  if (!status.connected) {
    console.log(`No WordPress connection for project "${project}".`)
    console.log(`Run "canonry wordpress connect ${project} --url <url> --user <user> --app-password <password>" to connect.`)
    return
  }

  console.log(`WordPress for "${project}":\n`)
  console.log(`  Default env: ${status.defaultEnv}`)
  printSiteStatus('Live', status.live)
  if (status.staging || status.defaultEnv === 'staging') {
    printSiteStatus('Staging', status.staging)
  }
  if (status.adminUrl) {
    console.log(`\n  WP STAGING admin: ${status.adminUrl}`)
  }
}

function printPost(post: WordpressPostDetailDto | WordpressPostCreateDto, format: CliFormat): void {
  if (isMachineFormat(format)) return printJson(post)
  if ('adopted' in post) console.log(post.adopted ? 'Adopted existing post.' : 'Created draft.')
  console.log('#' + post.id, post.title, '(' + post.env + ', ' + post.status + ')')
  console.log('Slug:', post.slug)
  console.log('Reference:', post.reference ?? '-')
  console.log('Modified:', post.modifiedAt ?? '-')
  console.log('Revision:', post.revision ?? 'Guarded editing unavailable')
  console.log('Link:', post.link ?? '-')
  console.log('Author:', post.author, 'Featured media:', post.featuredMedia)
  console.log('Categories:', post.categories.join(', ') || '-', 'Tags:', post.tags.join(', ') || '-')
  console.log('Excerpt:', post.excerpt)
  console.log('\n' + post.content)
}

export async function wordpressPosts(project: string, filters: WordpressListPostsInput & { env?: WordpressEnv }, format: CliFormat) {
  const page = await getClient().wordpressListPosts(project, filters)
  if (format === 'jsonl') return emitJsonl(page.posts.map(post => ({ project, env: page.env, nextCursor: page.nextCursor, ...post })))
  if (isMachineFormat(format)) return printJson(page)
  console.log('WordPress posts for', project, '(' + page.env + ')')
  if (!page.posts.length) console.log('No matching posts.')
  for (const post of page.posts) console.log('#' + post.id, post.status, post.modifiedAt ?? '-', post.reference ?? '-', post.slug, post.title)
  if (page.nextCursor) console.log('Next cursor:', page.nextCursor)
}

export async function wordpressPost(project: string, id: number, env: WordpressEnv | undefined, format: CliFormat) {
  printPost(await getClient().wordpressGetPost(project, id, env), format)
}

export async function wordpressCreatePost(project: string, fields: WordpressCreatePostInput & { env?: WordpressEnv }, format: CliFormat) {
  printPost(await getClient().wordpressCreatePost(project, fields), format)
}

export async function wordpressUpdatePost(project: string, id: number, fields: WordpressUpdatePostInput & { env?: WordpressEnv }, format: CliFormat) {
  printPost(await getClient().wordpressUpdatePost(project, id, fields), format)
}

function printPages(project: string, env: WordpressEnv, pages: WordpressPageSummaryDto[]): void {
  if (pages.length === 0) {
    console.log(`No WordPress pages found for "${project}" (${env}).`)
    return
  }

  const slugWidth = Math.max(4, ...pages.map((page) => page.slug.length))
  const statusWidth = Math.max(6, ...pages.map((page) => page.status.length))
  console.log(`WordPress pages for "${project}" (${env}):\n`)
  console.log(`  ${'SLUG'.padEnd(slugWidth)}  ${'STATUS'.padEnd(statusWidth)}  MODIFIED`)
  console.log(`  ${'─'.repeat(slugWidth)}  ${'─'.repeat(statusWidth)}  ${'─'.repeat(20)}`)
  for (const page of pages) {
    console.log(`  ${page.slug.padEnd(slugWidth)}  ${page.status.padEnd(statusWidth)}  ${page.modifiedAt ?? '-'}`)
  }
}

function printSchemaBlocks(blocks: WordpressSchemaBlockDto[]): void {
  if (blocks.length === 0) {
    console.log('No JSON-LD schema blocks detected.')
    return
  }

  console.log(`Detected ${blocks.length} JSON-LD block(s):\n`)
  for (const [index, block] of blocks.entries()) {
    console.log(`  [${index + 1}] ${block.type}`)
    // Part of the text report, for a person to read wherever it is printed;
    // not a JSON document, so printJson's compact-when-piped rule does not apply.
    console.log(JSON.stringify(block.json, null, 2))
    if (index < blocks.length - 1) {
      console.log()
    }
  }
}

function printPageDetail(page: WordpressPageDetailDto): void {
  console.log(`Title:    ${page.title}`)
  console.log(`Slug:     ${page.slug}`)
  console.log(`Status:   ${page.status}`)
  console.log(`Env:      ${page.env}`)
  console.log(`Modified: ${page.modifiedAt ?? '-'}`)
  console.log(`Link:     ${page.link ?? '-'}`)
  if (page.featuredMedia !== undefined && page.featuredMedia !== null) {
    console.log(`Featured media:  ${page.featuredMedia}`)
  }
  console.log(`SEO title:       ${page.seo.title ?? '-'}`)
  console.log(`SEO description: ${page.seo.description ?? '-'}`)
  console.log(`Noindex:         ${page.seo.noindex == null ? '-' : page.seo.noindex ? 'yes' : 'no'}`)
  console.log(`Writable SEO:    ${page.seo.writable ? 'yes' : 'no'}`)
  console.log(`Schema blocks:   ${page.schemaBlocks.length}`)
  console.log('\nContent:\n')
  console.log(page.content)
}

function printManualAssist(label: string, payload: WordpressManualAssistDto): void {
  console.log(`${label} requires a manual step.\n`)
  console.log(`Target URL: ${payload.targetUrl}`)
  if (payload.adminUrl) {
    console.log(`Admin URL:  ${payload.adminUrl}`)
  }
  console.log(`\nContent:\n`)
  console.log(payload.content)
  if (payload.nextSteps.length > 0) {
    console.log('\nNext steps:')
    for (const step of payload.nextSteps) {
      console.log(`  - ${step}`)
    }
  }
}

function printAuditIssues(issues: WordpressAuditIssueDto[]): void {
  if (issues.length === 0) {
    console.log('No audit issues found.')
    return
  }

  for (const issue of issues) {
    console.log(`  [${issue.severity.toUpperCase()}] ${issue.slug}: ${issue.message}`)
  }
}

function printDiff(diff: WordpressDiffDto): void {
  const changed = Object.entries(diff.differences)
    .filter(([, value]) => value)
    .map(([key]) => key)

  console.log(`WordPress diff for "${diff.slug}":\n`)
  console.log(`  Has differences: ${diff.hasDifferences ? 'yes' : 'no'}`)
  console.log(`  Changed fields:  ${changed.length > 0 ? changed.join(', ') : 'none'}`)
  console.log(`\nLive:`)
  console.log(`  Title:        ${diff.live.title}`)
  console.log(`  Slug:         ${diff.live.slug}`)
  console.log(`  Content hash: ${diff.live.contentHash}`)
  console.log(`  SEO title:    ${diff.live.seo.title ?? '-'}`)
  console.log(`  Description:  ${diff.live.seo.description ?? '-'}`)
  console.log(`  Noindex:      ${diff.live.seo.noindex == null ? '-' : diff.live.seo.noindex ? 'yes' : 'no'}`)
  console.log(`  Schema:       ${diff.live.schemaBlocks.length} block(s)`)
  console.log(`  Snippet:      ${diff.live.contentSnippet || '(empty)'}`)
  console.log(`\nStaging:`)
  console.log(`  Title:        ${diff.staging.title}`)
  console.log(`  Slug:         ${diff.staging.slug}`)
  console.log(`  Content hash: ${diff.staging.contentHash}`)
  console.log(`  SEO title:    ${diff.staging.seo.title ?? '-'}`)
  console.log(`  Description:  ${diff.staging.seo.description ?? '-'}`)
  console.log(`  Noindex:      ${diff.staging.seo.noindex == null ? '-' : diff.staging.seo.noindex ? 'yes' : 'no'}`)
  console.log(`  Schema:       ${diff.staging.schemaBlocks.length} block(s)`)
  console.log(`  Snippet:      ${diff.staging.contentSnippet || '(empty)'}`)
}

export async function wordpressConnect(
  project: string,
  opts: {
    url: string
    user: string
    appPassword?: string
    stagingUrl?: string
    defaultEnv?: WordpressEnv
    format?: string
  },
): Promise<void> {
  const appPassword = opts.appPassword
  if (!appPassword) {
    throw new CliError({
      code: 'WORDPRESS_APP_PASSWORD_REQUIRED',
      message: 'WordPress Application Password is required',
      displayMessage: 'Error: WordPress Application Password is required. Pass --app-password <password>.',
      details: { project },
    })
  }

  const client = getClient()
  const result = await client.wordpressConnect(project, {
    url: opts.url,
    stagingUrl: opts.stagingUrl,
    username: opts.user,
    appPassword,
    defaultEnv: opts.defaultEnv,
  })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`WordPress connected for project "${project}".\n`)
  printWordpressStatus(project, result)
}

export async function wordpressDisconnect(project: string, format?: string): Promise<void> {
  const client = getClient()
  await client.wordpressDisconnect(project)

  if (isMachineFormat(format)) {
    printJson({ project, disconnected: true })
    return
  }

  console.log(`WordPress disconnected from project "${project}".`)
}

export async function wordpressStatus(project: string, format?: string): Promise<void> {
  const client = getClient()
  const result = await client.wordpressStatus(project)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  printWordpressStatus(project, result)
}

export async function wordpressPages(project: string, opts: { env?: WordpressEnv; format?: string }): Promise<void> {
  const client = getClient()
  const result = await client.wordpressPages(project, opts.env)

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  printPages(project, result.env, result.pages)
}

export async function wordpressPage(project: string, slug: string, opts: { env?: WordpressEnv; format?: string }): Promise<void> {
  const client = getClient()
  const result = await client.wordpressPage(project, slug, opts.env)

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  printPageDetail(result)
}

export async function wordpressCreatePage(
  project: string,
  body: {
    title: string
    slug: string
    content: string
    status?: string
    featuredMedia?: number
    env?: WordpressEnv
    format?: string
  },
): Promise<void> {
  const client = getClient()
  const { format, ...payload } = body
  const result = await client.wordpressCreatePage(project, payload)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  console.log(`Created WordPress page "${result.slug}" in ${result.env}.\n`)
  printPageDetail(result)
}

export async function wordpressUpdatePage(
  project: string,
  body: {
    currentSlug: string
    title?: string
    slug?: string
    content?: string
    status?: string
    featuredMedia?: number
    env?: WordpressEnv
    format?: string
  },
): Promise<void> {
  const client = getClient()
  const { format, ...payload } = body
  const result = await client.wordpressUpdatePage(project, payload)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  console.log(`Updated WordPress page "${body.currentSlug}" in ${result.env}.\n`)
  printPageDetail(result)
}

export async function wordpressUploadMedia(
  project: string,
  opts: {
    file: string
    filename?: string
    title?: string
    alt?: string
    env?: WordpressEnv
    format?: string
  },
): Promise<void> {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')

  const filePath = path.resolve(opts.file)
  let stat: Awaited<ReturnType<typeof fs.stat>>
  try {
    stat = await fs.stat(filePath)
  } catch {
    throw new CliError({
      code: 'FILE_READ_ERROR',
      message: `Cannot read file: ${filePath}`,
      displayMessage: `Error: cannot read file "${opts.file}". Check the path and permissions.`,
      details: { path: filePath },
    })
  }

  if (!stat.isFile()) {
    throw new CliError({
      code: 'FILE_READ_ERROR',
      message: `Not a regular file: ${filePath}`,
      displayMessage: `Error: "${opts.file}" is not a regular file.`,
      details: { path: filePath },
    })
  }

  if (stat.size === 0) {
    throw new CliError({
      code: 'INVALID_MEDIA_FILE',
      message: `Media file is empty: ${filePath}`,
      displayMessage: `Error: media file "${opts.file}" is empty.`,
      details: { path: filePath },
    })
  }

  if (stat.size > WORDPRESS_MEDIA_MAX_BYTES) {
    throw new CliError({
      code: 'FILE_TOO_LARGE',
      message: `Media file exceeds maximum allowed size of 10 MB: ${filePath}`,
      displayMessage: `Error: media file "${opts.file}" exceeds the maximum allowed size of 10 MB.`,
      details: { path: filePath, size: stat.size, maxBytes: WORDPRESS_MEDIA_MAX_BYTES },
    })
  }

  let bytes: Buffer
  try {
    bytes = await fs.readFile(filePath)
  } catch {
    throw new CliError({
      code: 'FILE_READ_ERROR',
      message: `Cannot read file: ${filePath}`,
      displayMessage: `Error: cannot read file "${opts.file}". Check the path and permissions.`,
      details: { path: filePath },
    })
  }

  const filename = opts.filename !== undefined ? opts.filename : path.basename(filePath)
  const validated = validateWordpressMediaBytes(bytes, { filename })
  if (!validated.ok) {
    throw new CliError({
      code: 'INVALID_MEDIA_FILE',
      message: validated.message,
      displayMessage: `Error: ${validated.message}`,
      details: { path: filePath, filename },
    })
  }

  const client = getClient()
  const result = await client.wordpressUploadMedia(project, {
    filename: validated.filename,
    mimeType: validated.mimeType,
    dataBase64: bytes.toString('base64'),
    title: opts.title,
    altText: opts.alt,
    env: opts.env,
  })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`Uploaded media #${result.id}: ${result.sourceUrl}`)
}

export async function wordpressSetMeta(
  project: string,
  body: { slug: string; title?: string; description?: string; noindex?: boolean; env?: WordpressEnv; format?: string },
): Promise<void> {
  const client = getClient()
  const result = await client.wordpressSetMeta(project, body)

  if (isMachineFormat(body.format)) {
    printJson(result)
    return
  }

  console.log(`Updated SEO meta for "${body.slug}" in ${result.env}.\n`)
  printPageDetail(result)
}

export async function wordpressBulkSetMeta(
  project: string,
  opts: { from: string; env?: WordpressEnv; format?: string },
): Promise<void> {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')

  const filePath = path.resolve(opts.from)
  let raw: string
  try {
    raw = await fs.readFile(filePath, 'utf8')
  } catch {
    throw new CliError({
      code: 'FILE_READ_ERROR',
      message: `Cannot read file: ${filePath}`,
      displayMessage: `Error: cannot read file "${opts.from}". Check the path and permissions.`,
      details: { path: filePath },
    })
  }

  let parsed: Record<string, { title?: string; description?: string; noindex?: boolean }>
  try {
    parsed = JSON.parse(raw) as typeof parsed
  } catch {
    throw new CliError({
      code: 'INVALID_JSON',
      message: `File is not valid JSON: ${filePath}`,
      displayMessage: `Error: "${opts.from}" is not valid JSON.`,
      details: { path: filePath },
    })
  }

  const entries = Object.entries(parsed).map(([slug, meta]) => ({
    slug,
    title: meta.title,
    description: meta.description,
    noindex: meta.noindex,
  }))

  if (entries.length === 0) {
    throw new CliError({
      code: 'EMPTY_META_FILE',
      message: 'Meta file contains no entries',
      displayMessage: `Error: "${opts.from}" contains no entries. Expected JSON object keyed by slug.`,
      details: { path: filePath },
    })
  }

  const client = getClient()
  const result = await client.wordpressBulkSetMeta(project, { entries, env: opts.env })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  const applied = result.results.filter((r) => r.status === 'applied')
  const skipped = result.results.filter((r) => r.status === 'skipped')
  const manual = result.results.filter((r) => r.status === 'manual')

  console.log(`Bulk SEO meta update (${result.env}, strategy: ${result.strategy}):\n`)

  if (applied.length > 0) {
    console.log(`  Applied (${applied.length}):`)
    for (const r of applied) {
      console.log(`    ${r.slug}`)
    }
  }

  if (skipped.length > 0) {
    console.log(`\n  Skipped (${skipped.length}):`)
    for (const r of skipped) {
      console.log(`    ${r.slug}: ${r.error ?? 'unknown reason'}`)
    }
  }

  if (manual.length > 0) {
    console.log(`\n  Manual action required (${manual.length}):`)
    console.log('  No SEO plugin with REST-writable meta fields was detected.')
    console.log('  Install Yoast SEO, Rank Math, or AIOSEO, or update these pages manually:\n')
    for (const r of manual) {
      if (r.manualAssist) {
        console.log(`    ${r.slug}:`)
        console.log(`      Admin: ${r.manualAssist.adminUrl ?? '-'}`)
        console.log(`      Values: ${r.manualAssist.content}`)
      } else {
        console.log(`    ${r.slug}`)
      }
    }
  }

  console.log(`\nTotal: ${applied.length} applied, ${skipped.length} skipped, ${manual.length} manual`)
}

export async function wordpressSchema(project: string, slug: string, opts: { env?: WordpressEnv; format?: string }): Promise<void> {
  const client = getClient()
  const result = await client.wordpressSchema(project, slug, opts.env)

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`Schema for "${slug}" (${result.env}):\n`)
  printSchemaBlocks(result.blocks)
}

export async function wordpressSetSchema(
  project: string,
  body: { slug: string; type?: string; json: string; env?: WordpressEnv; format?: string },
): Promise<void> {
  const client = getClient()
  const result = await client.wordpressSetSchema(project, body)

  if (isMachineFormat(body.format)) {
    printJson(result)
    return
  }

  printManualAssist(`Schema update for "${body.slug}"`, result)
}

type FailedSchemaDeploy = FailedBatchItem & { slug: string; status: WordpressSchemaDeployEntryResultDto['status'] }

/** Why a page was not deployed. A stripped page carries manual steps rather than error text. */
function notDeployedReason(entry: WordpressSchemaDeployEntryResultDto): string {
  if (entry.error) return entry.error
  if (entry.status === 'stripped') {
    return 'WordPress removed the schema <script> tags; the connected user likely lacks the unfiltered_html capability'
  }
  if (entry.status === 'skipped') return `Page "${entry.slug}" not found`
  return 'The schema was not deployed'
}

/** Every page whose schema is not live (stripped, skipped, or failed), with the code and exit code it counts as. */
function failedSchemaDeploys(results: readonly WordpressSchemaDeployEntryResultDto[]): FailedSchemaDeploy[] {
  return results.filter((r) => r.status !== 'deployed').map((r) => {
    const error = notDeployedReason(r)
    return { slug: r.slug, status: r.status, ...failedItemOutcome(r.code, error), error }
  })
}

/**
 * Deploys the profile's schema page by page and prints each page's result.
 * When a page's schema is not live (WordPress stripped it, the page was not
 * found, or the write failed) it then exits with the most severe such page's
 * code (`WORDPRESS_SCHEMA_DEPLOY_INCOMPLETE`): 2 if any may pass on a retry,
 * otherwise 1.
 */
export async function wordpressSchemaDeploy(
  project: string,
  opts: { profile: string; env?: WordpressEnv; format?: string },
): Promise<void> {
  const fs = await import('node:fs/promises')
  const path = await import('node:path')
  const yaml = await loadYamlModule()

  const filePath = path.resolve(opts.profile)
  let raw: string
  try {
    raw = await fs.readFile(filePath, 'utf8')
  } catch {
    throw new CliError({
      code: 'FILE_READ_ERROR',
      message: `Cannot read file: ${filePath}`,
      displayMessage: `Error: cannot read file "${opts.profile}". Check the path and permissions.`,
      details: { path: filePath },
    })
  }

  let parsed: unknown
  try {
    if (yaml) {
      parsed = yaml.parse(raw)
    } else {
      parsed = JSON.parse(raw)
    }
  } catch {
    throw new CliError({
      code: 'INVALID_PROFILE',
      message: `File is not valid YAML or JSON: ${filePath}`,
      displayMessage: `Error: "${opts.profile}" is not valid YAML or JSON.`,
      details: { path: filePath },
    })
  }

  const profile = parsed as { business?: { name?: string }; pages?: Record<string, unknown> }
  if (!profile?.business?.name || !profile?.pages || Object.keys(profile.pages).length === 0) {
    throw new CliError({
      code: 'INVALID_PROFILE',
      message: 'Profile must have business.name and non-empty pages',
      displayMessage: 'Error: profile file must contain business.name and at least one page entry.',
      details: { path: filePath },
    })
  }

  const client = getClient()
  const result = await client.wordpressSchemaDeploy(project, { profile: parsed, env: opts.env })
  const notDeployed = failedSchemaDeploys(result.results)
  const incomplete = notDeployed.length > 0
    ? batchIncompleteError({
      code: 'WORDPRESS_SCHEMA_DEPLOY_INCOMPLETE',
      project,
      total: result.results.length,
      failed: notDeployed,
      labelOf: (item) => item.slug,
      noun: ['page deploy', 'page deploys'],
    })
    : undefined

  if (isMachineFormat(opts.format)) {
    printJson(result)
    if (incomplete) throw incomplete
    return
  }

  const codeOf = (r: WordpressSchemaDeployEntryResultDto) => failedItemOutcome(r.code, notDeployedReason(r)).code
  console.log(`Schema deploy (${result.env}):\n`)
  for (const r of result.results) {
    const types = r.schemasInjected?.join(', ') ?? ''
    switch (r.status) {
      case 'deployed':
        console.log(`  ${r.slug}: deployed (${types})`)
        break
      case 'stripped':
        console.log(`  ${r.slug}: STRIPPED (${codeOf(r)}) — WordPress removed <script> tags. Manual action required.`)
        if (r.manualAssist) {
          console.log(`    Admin: ${r.manualAssist.adminUrl ?? '-'}`)
          for (const step of r.manualAssist.nextSteps) {
            console.log(`    - ${step}`)
          }
        }
        break
      case 'skipped':
        console.log(`  ${r.slug}: skipped (${codeOf(r)}) — ${r.error ?? 'unknown'}`)
        break
      case 'failed':
        console.log(`  ${r.slug}: FAILED (${codeOf(r)}) — ${r.error ?? 'unknown'}`)
        break
    }
  }

  const deployed = result.results.filter((r) => r.status === 'deployed').length
  const stripped = result.results.filter((r) => r.status === 'stripped').length
  const skipped = result.results.filter((r) => r.status === 'skipped').length
  const failed = result.results.filter((r) => r.status === 'failed').length
  console.log(`\nTotal: ${deployed} deployed, ${stripped} stripped, ${skipped} skipped, ${failed} failed`)
  if (incomplete) throw incomplete
}

export async function wordpressSchemaStatus(
  project: string,
  opts: { env?: WordpressEnv; format?: string },
): Promise<void> {
  const client = getClient()
  const result = await client.wordpressSchemaStatus(project, opts.env)

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`Schema status (${result.env}):\n`)
  if (result.pages.length === 0) {
    console.log('  No pages found.')
    return
  }

  const slugWidth = Math.max(4, ...result.pages.map((p) => p.slug.length))
  console.log(`  ${'SLUG'.padEnd(slugWidth)}  CANONRY           THIRD-PARTY`)
  console.log(`  ${'─'.repeat(slugWidth)}  ${'─'.repeat(17)}  ${'─'.repeat(20)}`)
  for (const page of result.pages) {
    const canonry = page.canonrySchemas.length > 0 ? page.canonrySchemas.join(', ') : '-'
    const thirdParty = page.thirdPartySchemas.length > 0 ? page.thirdPartySchemas.join(', ') : '-'
    console.log(`  ${page.slug.padEnd(slugWidth)}  ${canonry.padEnd(17)}  ${thirdParty}`)
  }
}

export async function wordpressOnboard(
  project: string,
  opts: {
    url: string
    user: string
    appPassword?: string
    stagingUrl?: string
    defaultEnv?: WordpressEnv
    profile?: string
    skipSchema?: boolean
    skipSubmit?: boolean
    format?: string
  },
): Promise<void> {
  const appPassword = opts.appPassword
  if (!appPassword) {
    throw new CliError({
      code: 'WORDPRESS_APP_PASSWORD_REQUIRED',
      message: 'WordPress Application Password is required',
      displayMessage: 'Error: WordPress Application Password is required. Pass --app-password <password>.',
      details: { project },
    })
  }

  let profileData: unknown | undefined
  if (opts.profile) {
    const fs = await import('node:fs/promises')
    const path = await import('node:path')
    const yaml = await loadYamlModule()

    const filePath = path.resolve(opts.profile)
    let raw: string
    try {
      raw = await fs.readFile(filePath, 'utf8')
    } catch {
      throw new CliError({
        code: 'FILE_READ_ERROR',
        message: `Cannot read file: ${filePath}`,
        displayMessage: `Error: cannot read file "${opts.profile}".`,
        details: { path: filePath },
      })
    }
    try {
      profileData = yaml ? yaml.parse(raw) : (JSON.parse(raw) as unknown)
    } catch {
      throw new CliError({
        code: 'INVALID_PROFILE',
        message: `File is not valid YAML or JSON: ${filePath}`,
        displayMessage: `Error: "${opts.profile}" is not valid YAML or JSON.`,
        details: { path: filePath },
      })
    }
  }

  const client = getClient()
  const result = await client.wordpressOnboard(project, {
    url: opts.url,
    username: opts.user,
    appPassword,
    stagingUrl: opts.stagingUrl,
    defaultEnv: opts.defaultEnv,
    profile: profileData,
    skipSchema: opts.skipSchema,
    skipSubmit: opts.skipSubmit,
  })

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`WordPress onboarding for "${project}":\n`)
  for (const step of result.steps) {
    const icon = step.status === 'completed' ? '+' : step.status === 'skipped' ? '-' : 'x'
    console.log(`  [${icon}] ${step.name}: ${step.status}`)
    if (step.summary) console.log(`      ${step.summary}`)
    if (step.error) console.log(`      Error: ${step.error}`)
  }
}

export async function wordpressLlmsTxt(project: string, opts: { env?: WordpressEnv; format?: string }): Promise<void> {
  const client = getClient()
  const result = await client.wordpressLlmsTxt(project, opts.env)

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`llms.txt for "${project}" (${result.env}): ${result.url}\n`)
  console.log(result.content ?? '(not found)')
}

export async function wordpressSetLlmsTxt(
  project: string,
  body: { content: string; env?: WordpressEnv; format?: string },
): Promise<void> {
  const client = getClient()
  const result = await client.wordpressSetLlmsTxt(project, body)

  if (isMachineFormat(body.format)) {
    printJson(result)
    return
  }

  printManualAssist(`llms.txt update for "${project}"`, result)
}

export async function wordpressAudit(project: string, opts: { env?: WordpressEnv; format?: string }): Promise<void> {
  const client = getClient()
  const result = await client.wordpressAudit(project, opts.env)

  if (isMachineFormat(opts.format)) {
    printJson(result)
    return
  }

  console.log(`WordPress audit for "${project}" (${result.env}):\n`)
  console.log(`  Pages scanned: ${result.pages.length}`)
  console.log(`  Issues found:  ${result.issues.length}\n`)
  printAuditIssues(result.issues)
}

export async function wordpressDiff(project: string, slug: string, format?: string): Promise<void> {
  const client = getClient()
  const result = await client.wordpressDiff(project, slug)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  printDiff(result)
}

export async function wordpressStagingStatus(project: string, format?: string): Promise<void> {
  const client = getClient()
  const result = await client.wordpressStagingStatus(project)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  console.log(`WordPress staging status for "${project}":\n`)
  console.log(`  Configured:        ${result.stagingConfigured ? 'yes' : 'no'}`)
  console.log(`  Staging URL:       ${result.stagingUrl ?? '-'}`)
  console.log(`  WP STAGING active: ${result.wpStagingActive ? 'yes' : 'no'}`)
  console.log(`  Admin URL:         ${result.adminUrl}`)
}

export async function wordpressStagingPush(project: string, format?: string): Promise<void> {
  const client = getClient()
  const result = await client.wordpressStagingPush(project)

  if (isMachineFormat(format)) {
    printJson(result)
    return
  }

  printManualAssist(`Staging push for "${project}"`, result)
}
