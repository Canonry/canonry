import fs from 'node:fs'
import { wordpressCreatePostInputSchema, wordpressUpdatePostInputSchema, wordpressListPostsInputSchema, wordpressPostSummaryDtoSchema, type WordpressEnv } from '@canonry/canonry-contracts'
import type { CliCommandInput, CliCommandSpec } from '../cli-dispatch.js'
import { getBoolean, getString, getStringArray, multiStringOption, requirePositional, requireProject, requireStringOption, stringOption, unknownSubcommand } from '../cli-command-helpers.js'
import { CliError, isMachineFormat, parseCliInput, usageError } from '../cli-error.js'
import { readStdinLine } from '../cli-input.js'
import { describeError } from '@canonry/canonry-contracts'

function resolveEnv(input: CliCommandInput, command: string, usage: string): WordpressEnv | undefined {
  const live = getBoolean(input.values, 'live')
  const staging = getBoolean(input.values, 'staging')
  if (live && staging) {
    throw usageError('Error: choose only one of --live or --staging', {
      message: 'choose only one of --live or --staging',
      details: { command, usage },
    })
  }
  if (live) return 'live'
  if (staging) return 'staging'
  return undefined
}

function resolveNoindex(input: CliCommandInput, command: string, usage: string): boolean | undefined {
  const noindex = getBoolean(input.values, 'noindex')
  const index = getBoolean(input.values, 'index')
  if (noindex && index) {
    throw usageError('Error: choose only one of --noindex or --index', {
      message: 'choose only one of --noindex or --index',
      details: { command, usage },
    })
  }
  if (noindex) return true
  if (index) return false
  return undefined
}

function resolveFeaturedMedia(input: CliCommandInput, command: string, usage: string): number | undefined {
  const raw = getString(input.values, 'featured-media')
  if (raw === undefined) return undefined
  if (!/^\d+$/u.test(raw)) {
    throw usageError(`Error: --featured-media must be a non-negative integer\nUsage: ${usage}`, {
      message: '--featured-media must be a non-negative integer',
      details: { command, usage, option: 'featured-media', value: raw },
    })
  }
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed)) {
    throw usageError(`Error: --featured-media must be a non-negative integer\nUsage: ${usage}`, {
      message: '--featured-media must be a non-negative integer',
      details: { command, usage, option: 'featured-media', value: raw },
    })
  }
  return parsed
}

function resolveContent(
  input: CliCommandInput,
  command: string,
  usage: string,
  options?: { required?: boolean },
): string | undefined {
  const content = getString(input.values, 'content')
  const contentFile = getString(input.values, 'content-file')

  if (content && contentFile) {
    throw usageError('Error: choose only one of --content or --content-file', {
      message: 'choose only one of --content or --content-file',
      details: { command, usage },
    })
  }

  if (contentFile) {
    try {
      return fs.readFileSync(contentFile, 'utf-8')
    } catch (error) {
      const message = describeError(error)
      throw usageError(`Error: could not read --content-file "${contentFile}": ${message}`, {
        message: `could not read --content-file "${contentFile}": ${message}`,
        details: { command, usage },
      })
    }
  }

  if (content != null) return content
  if (!options?.required) return undefined

  throw usageError('Error: one of --content or --content-file is required', {
    message: 'one of --content or --content-file is required',
    details: { command, usage },
  })
}

const PASSWORD_USAGE = '(--app-password-stdin | --app-password-env <VAR> | --app-password <password>)'
const CONNECT_USAGE = `canonry wordpress connect <project> --url <url> --user <user> ${PASSWORD_USAGE} [--staging-url <url>] [--default-env live|staging] [--format json]`
const ONBOARD_USAGE = `canonry wordpress onboard <project> --url <url> --user <user> ${PASSWORD_USAGE} [--staging-url <url>] [--profile <file>] [--skip-schema] [--skip-submit] [--live|--staging] [--format json]`
const PASSWORD_DEPRECATION = '--app-password is deprecated and will be removed in the next minor release. Use --app-password-stdin or --app-password-env <VAR>.'

const passwordOptions = {
  'app-password-stdin': { type: 'boolean' },
  'app-password-env': stringOption(),
  'app-password': stringOption(),
} as const

function passwordRequired(project: string, message: string): CliError {
  return new CliError({ code: 'WORDPRESS_APP_PASSWORD_REQUIRED', message, details: { project } })
}

async function resolvePassword(input: CliCommandInput, project: string): Promise<string> {
  const legacy = getString(input.values, 'app-password')
  const variable = getString(input.values, 'app-password-env')
  const fromStdin = getBoolean(input.values, 'app-password-stdin')
  const sources = Number(legacy !== undefined) + Number(variable !== undefined) + Number(fromStdin)
  if (sources > 1) {
    throw usageError('Error: choose only one WordPress Application Password source')
  }
  if (!legacy && !variable && !fromStdin) {
    throw passwordRequired(project, 'WordPress Application Password is required. Use --app-password-stdin or --app-password-env <VAR>.')
  }
  if (fromStdin) {
    if (process.stdin.isTTY) {
      throw usageError('Error: pipe the WordPress Application Password to --app-password-stdin or use --app-password-env <VAR>')
    }
    const password = await readStdinLine('WordPress Application Password')
    if (!password?.trim()) {
      throw passwordRequired(project, 'WordPress Application Password is required on the first line of stdin.')
    }
    return password
  }
  if (variable !== undefined) {
    const password = Object.hasOwn(process.env, variable) ? process.env[variable] : undefined
    if (!password?.trim()) {
      throw passwordRequired(project, 'WordPress Application Password is required in the environment variable named by --app-password-env.')
    }
    return password
  }
  if (!legacy?.trim()) {
    throw passwordRequired(project, 'WordPress Application Password is required. Use --app-password-stdin or --app-password-env <VAR>.')
  }
  const notice = isMachineFormat(input.format)
    ? JSON.stringify({ notice: { code: 'DEPRECATED_OPTION', message: PASSWORD_DEPRECATION } })
    : `Warning: ${PASSWORD_DEPRECATION}`
  process.stderr.write(`${notice}\n`)
  return legacy
}

// One page by slug, or many from a file: the two forms take different arguments.
const SET_META_USAGE = 'canonry wordpress set-meta <project> <slug> [--title <title>] [--description <text>] [--noindex|--index] [--live|--staging] [--format json]'
const SET_META_FROM_USAGE = 'canonry wordpress set-meta <project> --from <file> [--live|--staging] [--format json]'

const envOptions = {
  live: { type: 'boolean', default: false },
  staging: { type: 'boolean', default: false },
} as const

const postFieldOptions = {
  ...envOptions, title: stringOption(), slug: stringOption(), 'content-file': stringOption(),
  excerpt: stringOption(), category: multiStringOption(), tag: multiStringOption(),
  author: stringOption(), 'featured-media': stringOption(),
}
const postFieldsUsage = '[--content-file <path>] [--excerpt <text>] [--category <id> ...] [--tag <id> ...] [--author <id>] [--featured-media <id>] [--live|--staging] [--format json]'
const createPostUsage = 'canonry wordpress create-post <project> (--reference <ref>|--no-reference) --title <title> --slug <slug> ' + postFieldsUsage
const updatePostUsage = 'canonry wordpress update-post <project> <id> --expected-revision <digest> [--title <title>] [--slug <slug>] ' + postFieldsUsage
const postsUsage = 'canonry wordpress posts <project> [--status draft|pending|future|publish] [--reference <ref>] [--cursor <cursor>] [--live|--staging] [--format json]'
const postUsage = 'canonry wordpress post <project> <id> [--live|--staging] [--format json]'

function postId(value: string | undefined): number {
  return parseCliInput(wordpressPostSummaryDtoSchema.shape.id,
    value && /^\d+$/u.test(value) ? Number(value) : undefined, 'WordPress ID')
}

function postFields(input: CliCommandInput, command: string, usage: string) {
  const author = getString(input.values, 'author')
  return {
    title: getString(input.values, 'title'),
    slug: getString(input.values, 'slug'),
    content: resolveContent(input, command, usage),
    excerpt: getString(input.values, 'excerpt'),
    categories: getStringArray(input.values, 'category')?.map(postId),
    tags: getStringArray(input.values, 'tag')?.map(postId),
    author: author === undefined ? undefined : postId(author),
    featuredMedia: resolveFeaturedMedia(input, command, usage),
  }
}

export const WORDPRESS_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['wordpress', 'posts'], usage: postsUsage,
    options: { ...envOptions, status: stringOption(), reference: stringOption(), cursor: stringOption() },
    run: async input => {
      const { wordpressPosts } = await import('../commands/wordpress.js')
      const project = requireProject(input, 'wordpress.posts', postsUsage)
      const filters = parseCliInput(wordpressListPostsInputSchema, {
        status: getString(input.values, 'status'), reference: getString(input.values, 'reference'),
        cursor: getString(input.values, 'cursor'),
      }, 'WordPress post filter')
      await wordpressPosts(project, { ...filters, env: resolveEnv(input, 'wordpress.posts', postsUsage) }, input.format)
    },
  },
  {
    path: ['wordpress', 'post'], usage: postUsage, options: envOptions,
    run: async input => {
      const { wordpressPost } = await import('../commands/wordpress.js')
      const project = requireProject(input, 'wordpress.post', postUsage)
      await wordpressPost(project, postId(input.positionals[1]), resolveEnv(input, 'wordpress.post', postUsage), input.format)
    },
  },
  {
    path: ['wordpress', 'create-post'], usage: createPostUsage,
    help: 'Creates a draft or adopts the post with this reference. With --no-reference, inspect WordPress before retrying an uncertain write.',
    options: { ...postFieldOptions, reference: stringOption(), 'no-reference': { type: 'boolean' } },
    run: async input => {
      const { wordpressCreatePost } = await import('../commands/wordpress.js')
      const command = 'wordpress.create-post'
      const project = requireProject(input, command, createPostUsage)
      const env = resolveEnv(input, command, createPostUsage)
      const fields = parseCliInput(wordpressCreatePostInputSchema, {
        ...postFields(input, command, createPostUsage),
        reference: getString(input.values, 'reference'),
        noReference: getBoolean(input.values, 'no-reference') || undefined,
      }, 'WordPress draft')
      await wordpressCreatePost(project, { ...fields, env }, input.format)
    },
  },
  {
    path: ['wordpress', 'update-post'], usage: updatePostUsage,
    options: { ...postFieldOptions, 'expected-revision': stringOption() },
    run: async input => {
      const { wordpressUpdatePost } = await import('../commands/wordpress.js')
      const command = 'wordpress.update-post'
      const project = requireProject(input, command, updatePostUsage)
      const env = resolveEnv(input, command, updatePostUsage)
      const id = postId(input.positionals[1])
      const fields = parseCliInput(wordpressUpdatePostInputSchema, {
        ...postFields(input, command, updatePostUsage), expectedRevision: getString(input.values, 'expected-revision'),
      }, 'WordPress draft update')
      await wordpressUpdatePost(project, id, { ...fields, env }, input.format)
    },
  },
  {
    path: ['wordpress', 'connect'],
    usage: CONNECT_USAGE,
    help: PASSWORD_DEPRECATION,
    options: {
      url: stringOption(),
      user: stringOption(),
      ...passwordOptions,
      'staging-url': stringOption(),
      'default-env': stringOption(),
    },
    run: async (input) => {
      const { wordpressConnect } = await import('../commands/wordpress.js')
      const usage = CONNECT_USAGE
      const project = requireProject(input, 'wordpress.connect', usage)
      const url = requireStringOption(input, 'url', {
        command: 'wordpress.connect',
        usage,
        message: '--url is required',
      })
      const user = requireStringOption(input, 'user', {
        command: 'wordpress.connect',
        usage,
        message: '--user is required',
      })
      const defaultEnvValue = getString(input.values, 'default-env')
      if (defaultEnvValue && defaultEnvValue !== 'live' && defaultEnvValue !== 'staging') {
        throw usageError('Error: --default-env must be live or staging', {
          message: '--default-env must be live or staging',
          details: { command: 'wordpress.connect', usage },
        })
      }
      await wordpressConnect(project, {
        url,
        user,
        appPassword: await resolvePassword(input, project),
        stagingUrl: getString(input.values, 'staging-url'),
        defaultEnv: defaultEnvValue as WordpressEnv | undefined,
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'disconnect'],
    usage: 'canonry wordpress disconnect <project> [--format json]',
    run: async (input) => {
      const { wordpressDisconnect } = await import('../commands/wordpress.js')
      const project = requireProject(input, 'wordpress.disconnect', 'canonry wordpress disconnect <project> [--format json]')
      await wordpressDisconnect(project, input.format)
    },
  },
  {
    path: ['wordpress', 'status'],
    usage: 'canonry wordpress status <project> [--format json]',
    run: async (input) => {
      const { wordpressStatus } = await import('../commands/wordpress.js')
      const project = requireProject(input, 'wordpress.status', 'canonry wordpress status <project> [--format json]')
      await wordpressStatus(project, input.format)
    },
  },
  {
    path: ['wordpress', 'pages'],
    usage: 'canonry wordpress pages <project> [--live|--staging] [--format json]',
    options: envOptions,
    run: async (input) => {
      const { wordpressPages } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress pages <project> [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.pages', usage)
      await wordpressPages(project, {
        env: resolveEnv(input, 'wordpress.pages', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'page'],
    usage: 'canonry wordpress page <project> <slug> [--live|--staging] [--format json]',
    options: envOptions,
    run: async (input) => {
      const { wordpressPage } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress page <project> <slug> [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.page', usage)
      const slug = requirePositional(input, 1, {
        command: 'wordpress.page',
        usage,
        message: 'project name and slug are required',
      })
      await wordpressPage(project, slug, {
        env: resolveEnv(input, 'wordpress.page', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'create-page'],
    usage: 'canonry wordpress create-page <project> --title <title> --slug <slug> [--content <content>|--content-file <path>] [--status draft|publish] [--featured-media <id>] [--live|--staging] [--format json]',
    options: {
      title: stringOption(),
      slug: stringOption(),
      content: stringOption(),
      'content-file': stringOption(),
      status: stringOption(),
      'featured-media': stringOption(),
      ...envOptions,
    },
    run: async (input) => {
      const { wordpressCreatePage } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress create-page <project> --title <title> --slug <slug> [--content <content>|--content-file <path>] [--status draft|publish] [--featured-media <id>] [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.create-page', usage)
      await wordpressCreatePage(project, {
        title: requireStringOption(input, 'title', {
          command: 'wordpress.create-page',
          usage,
          message: '--title is required',
        }),
        slug: requireStringOption(input, 'slug', {
          command: 'wordpress.create-page',
          usage,
          message: '--slug is required',
        }),
        content: resolveContent(input, 'wordpress.create-page', usage, { required: true })!,
        status: getString(input.values, 'status'),
        featuredMedia: resolveFeaturedMedia(input, 'wordpress.create-page', usage),
        env: resolveEnv(input, 'wordpress.create-page', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'update-page'],
    usage: 'canonry wordpress update-page <project> <slug> [--title <title>] [--slug <slug>] [--content <content>|--content-file <path>] [--status draft|publish] [--featured-media <id>] [--live|--staging] [--format json]',
    options: {
      title: stringOption(),
      slug: stringOption(),
      content: stringOption(),
      'content-file': stringOption(),
      status: stringOption(),
      'featured-media': stringOption(),
      ...envOptions,
    },
    run: async (input) => {
      const { wordpressUpdatePage } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress update-page <project> <slug> [--title <title>] [--slug <slug>] [--content <content>|--content-file <path>] [--status draft|publish] [--featured-media <id>] [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.update-page', usage)
      const currentSlug = requirePositional(input, 1, {
        command: 'wordpress.update-page',
        usage,
        message: 'project name and current slug are required',
      })
      await wordpressUpdatePage(project, {
        currentSlug,
        title: getString(input.values, 'title'),
        slug: getString(input.values, 'slug'),
        content: resolveContent(input, 'wordpress.update-page', usage),
        status: getString(input.values, 'status'),
        featuredMedia: resolveFeaturedMedia(input, 'wordpress.update-page', usage),
        env: resolveEnv(input, 'wordpress.update-page', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'upload-media'],
    usage: 'canonry wordpress upload-media <project> --file <path> [--filename <name>] [--title <title>] [--alt <alt>] [--live|--staging] [--format json]',
    options: {
      file: stringOption(),
      filename: stringOption(),
      title: stringOption(),
      alt: stringOption(),
      ...envOptions,
    },
    run: async (input) => {
      const { wordpressUploadMedia } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress upload-media <project> --file <path> [--filename <name>] [--title <title>] [--alt <alt>] [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.upload-media', usage)
      const file = requireStringOption(input, 'file', {
        command: 'wordpress.upload-media',
        usage,
        message: '--file is required',
      })
      await wordpressUploadMedia(project, {
        file,
        filename: getString(input.values, 'filename'),
        title: getString(input.values, 'title'),
        alt: getString(input.values, 'alt'),
        env: resolveEnv(input, 'wordpress.upload-media', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'set-meta'],
    usage: `${SET_META_USAGE}\n       ${SET_META_FROM_USAGE}`,
    options: {
      title: stringOption(),
      description: stringOption(),
      noindex: { type: 'boolean', default: false },
      index: { type: 'boolean', default: false },
      from: stringOption(),
      ...envOptions,
    },
    run: async (input) => {
      const { wordpressBulkSetMeta, wordpressSetMeta } = await import('../commands/wordpress.js')
      const fromFile = getString(input.values, 'from')
      if (fromFile) {
        const project = requireProject(input, 'wordpress.set-meta', SET_META_FROM_USAGE)
        await wordpressBulkSetMeta(project, {
          from: fromFile,
          env: resolveEnv(input, 'wordpress.set-meta', SET_META_FROM_USAGE),
          format: input.format,
        })
        return
      }
      const usage = SET_META_USAGE
      const project = requireProject(input, 'wordpress.set-meta', usage)
      const slug = requirePositional(input, 1, {
        command: 'wordpress.set-meta',
        usage,
        message: 'project name and slug are required',
      })
      await wordpressSetMeta(project, {
        slug,
        title: getString(input.values, 'title'),
        description: getString(input.values, 'description'),
        noindex: resolveNoindex(input, 'wordpress.set-meta', usage),
        env: resolveEnv(input, 'wordpress.set-meta', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'schema', 'deploy'],
    usage: 'canonry wordpress schema deploy <project> --profile <file> [--live|--staging] [--format json]',
    options: {
      profile: stringOption(),
      ...envOptions,
    },
    run: async (input) => {
      const { wordpressSchemaDeploy } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress schema deploy <project> --profile <file> [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.schema.deploy', usage)
      const profile = requireStringOption(input, 'profile', {
        message: '--profile is required',
        command: 'wordpress.schema.deploy',
        usage,
      })
      await wordpressSchemaDeploy(project, {
        profile,
        env: resolveEnv(input, 'wordpress.schema.deploy', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'schema', 'status'],
    usage: 'canonry wordpress schema status <project> [--live|--staging] [--format json]',
    options: envOptions,
    run: async (input) => {
      const { wordpressSchemaStatus } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress schema status <project> [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.schema.status', usage)
      await wordpressSchemaStatus(project, {
        env: resolveEnv(input, 'wordpress.schema.status', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'schema'],
    usage: 'canonry wordpress schema <project> <slug> [--live|--staging] [--format json]',
    options: envOptions,
    run: async (input) => {
      const { wordpressSchema } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress schema <project> <slug> [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.schema', usage)
      const slug = requirePositional(input, 1, {
        command: 'wordpress.schema',
        usage,
        message: 'project name and slug are required',
      })
      await wordpressSchema(project, slug, {
        env: resolveEnv(input, 'wordpress.schema', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'set-schema'],
    usage: 'canonry wordpress set-schema <project> <slug> --json <json> [--type <type>] [--live|--staging] [--format json]',
    options: {
      json: stringOption(),
      type: stringOption(),
      ...envOptions,
    },
    run: async (input) => {
      const { wordpressSetSchema } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress set-schema <project> <slug> --json <json> [--type <type>] [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.set-schema', usage)
      const slug = requirePositional(input, 1, {
        command: 'wordpress.set-schema',
        usage,
        message: 'project name and slug are required',
      })
      await wordpressSetSchema(project, {
        slug,
        type: getString(input.values, 'type'),
        json: requireStringOption(input, 'json', {
          command: 'wordpress.set-schema',
          usage,
          message: '--json is required',
        }),
        env: resolveEnv(input, 'wordpress.set-schema', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'llms-txt'],
    usage: 'canonry wordpress llms-txt <project> [--live|--staging] [--format json]',
    options: envOptions,
    run: async (input) => {
      const { wordpressLlmsTxt } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress llms-txt <project> [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.llms-txt', usage)
      await wordpressLlmsTxt(project, {
        env: resolveEnv(input, 'wordpress.llms-txt', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'set-llms-txt'],
    usage: 'canonry wordpress set-llms-txt <project> --content <content> [--live|--staging] [--format json]',
    options: {
      content: stringOption(),
      ...envOptions,
    },
    run: async (input) => {
      const { wordpressSetLlmsTxt } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress set-llms-txt <project> --content <content> [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.set-llms-txt', usage)
      await wordpressSetLlmsTxt(project, {
        content: requireStringOption(input, 'content', {
          command: 'wordpress.set-llms-txt',
          usage,
          message: '--content is required',
        }),
        env: resolveEnv(input, 'wordpress.set-llms-txt', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'onboard'],
    usage: ONBOARD_USAGE,
    help: PASSWORD_DEPRECATION,
    options: {
      url: stringOption(),
      user: stringOption(),
      ...passwordOptions,
      'staging-url': stringOption(),
      profile: stringOption(),
      'skip-schema': { type: 'boolean', default: false },
      'skip-submit': { type: 'boolean', default: false },
      ...envOptions,
    },
    run: async (input) => {
      const { wordpressOnboard } = await import('../commands/wordpress.js')
      const usage = ONBOARD_USAGE
      const project = requireProject(input, 'wordpress.onboard', usage)
      const url = requireStringOption(input, 'url', {
        message: '--url is required',
        command: 'wordpress.onboard',
        usage,
      })
      const user = requireStringOption(input, 'user', {
        message: '--user is required',
        command: 'wordpress.onboard',
        usage,
      })
      await wordpressOnboard(project, {
        url,
        user,
        appPassword: await resolvePassword(input, project),
        stagingUrl: getString(input.values, 'staging-url'),
        defaultEnv: resolveEnv(input, 'wordpress.onboard', usage),
        profile: getString(input.values, 'profile'),
        skipSchema: getBoolean(input.values, 'skip-schema'),
        skipSubmit: getBoolean(input.values, 'skip-submit'),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'audit'],
    usage: 'canonry wordpress audit <project> [--live|--staging] [--format json]',
    options: envOptions,
    run: async (input) => {
      const { wordpressAudit } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress audit <project> [--live|--staging] [--format json]'
      const project = requireProject(input, 'wordpress.audit', usage)
      await wordpressAudit(project, {
        env: resolveEnv(input, 'wordpress.audit', usage),
        format: input.format,
      })
    },
  },
  {
    path: ['wordpress', 'diff'],
    usage: 'canonry wordpress diff <project> <slug> [--format json]',
    run: async (input) => {
      const { wordpressDiff } = await import('../commands/wordpress.js')
      const usage = 'canonry wordpress diff <project> <slug> [--format json]'
      const project = requireProject(input, 'wordpress.diff', usage)
      const slug = requirePositional(input, 1, {
        command: 'wordpress.diff',
        usage,
        message: 'project name and slug are required',
      })
      await wordpressDiff(project, slug, input.format)
    },
  },
  {
    path: ['wordpress', 'staging', 'status'],
    usage: 'canonry wordpress staging status <project> [--format json]',
    run: async (input) => {
      const { wordpressStagingStatus } = await import('../commands/wordpress.js')
      const project = requireProject(input, 'wordpress.staging.status', 'canonry wordpress staging status <project> [--format json]')
      await wordpressStagingStatus(project, input.format)
    },
  },
  {
    path: ['wordpress', 'staging', 'push'],
    usage: 'canonry wordpress staging push <project> [--format json]',
    run: async (input) => {
      const { wordpressStagingPush } = await import('../commands/wordpress.js')
      const project = requireProject(input, 'wordpress.staging.push', 'canonry wordpress staging push <project> [--format json]')
      await wordpressStagingPush(project, input.format)
    },
  },
  {
    path: ['wordpress', 'staging'],
    usage: 'canonry wordpress staging <status|push> <project> [--format json]',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'wordpress staging',
        usage: 'canonry wordpress staging <status|push> <project> [--format json]',
        available: ['status', 'push'],
      })
    },
  },
  {
    path: ['wordpress'],
    usage: 'canonry wordpress <connect|disconnect|status|posts|post|create-post|update-post|pages|page|create-page|update-page|upload-media|set-meta|schema|set-schema|llms-txt|set-llms-txt|audit|diff|staging> <project> [args]',
    run: async (input) => {
      unknownSubcommand(input.positionals[0], {
        command: 'wordpress',
        usage: 'canonry wordpress <connect|disconnect|status|posts|post|create-post|update-post|pages|page|create-page|update-page|upload-media|set-meta|schema|set-schema|llms-txt|set-llms-txt|audit|diff|staging> <project> [args]',
        available: ['connect', 'disconnect', 'status', 'posts', 'post', 'create-post', 'update-post', 'pages', 'page', 'create-page', 'update-page', 'upload-media', 'set-meta', 'schema', 'set-schema', 'llms-txt', 'set-llms-txt', 'audit', 'diff', 'staging'],
      })
    },
  },
]
