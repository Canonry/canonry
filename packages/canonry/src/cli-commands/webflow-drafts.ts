import { constants } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import { extname } from 'node:path'
import {
  webflowCreateDraftSchema, webflowDraftPreviewQuerySchema, webflowResourceIdSchema, webflowUpdateDraftSchema,
} from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { getString, getStringArray, multiStringOption, requirePositional, requireProject, stringOption } from '../cli-command-helpers.js'
import type { CliCommandInput, CliCommandSpec, CliValues } from '../cli-dispatch.js'
import { parseCliInput, usageError } from '../cli-error.js'
import { printJson } from '../cli-output.js'

const commonOptions = {
  title: stringOption(), slug: stringOption(), 'body-file': stringOption(), 'structured-data-file': stringOption(), summary: stringOption(),
  'published-date': stringOption(), locale: stringOption(), field: multiStringOption(), image: multiStringOption(), 'image-alt': multiStringOption(),
}
const createUsage = 'canonry webflow create-item <project> --reference <ref> --title <t> --slug <s> --body-file <file.md|file.html> [--summary <text>] [--published-date <iso>] [--field <slug>=<value> ...] [--structured-data-file <file.json>] [--image <field-slug>=asset:<id> ...] [--image-alt <field-slug>=<text> ...] [--locale <id>]'
const updateUsage = 'canonry webflow update-item <project> <item-id> --expected-updated <iso> [--title <t>] [--slug <s>] [--body-file <file.md|file.html>] [--summary <text>] [--published-date <iso>] [--field <slug>=<value> ...] [--structured-data-file <file.json>] [--image <field-slug>=asset:<id> ...] [--image-alt <field-slug>=<text> ...] [--locale <id>]'
const previewUsage = 'canonry webflow preview <project> <item-id> [--out <file.html>] [--locale <id>]'
const bodyFileLimit = 192 * 1024

async function readDraftFile(path: string, structured = false) {
  const extension = extname(path).toLowerCase()
  if (structured && extension !== '.json') throw usageError('Use a .json file for structured data.')
  if (!structured && !['.md', '.html'].includes(extension)) throw usageError('Use a .md or .html file for the draft body.')
  const bytes = Buffer.alloc(bodyFileLimit + 1)
  let length = 0
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      if (!(await handle.stat()).isFile()) throw new Error('Expected a regular file')
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, null)
        if (!bytesRead) break
        length += bytesRead
      }
    } finally {
      await handle.close()
    }
    if (length > bodyFileLimit) throw new Error('Body file exceeds limit')
    return { format: extension === '.md' ? 'markdown' : 'html', content: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)) }
  } catch {
    throw usageError('Use a readable UTF-8 input file no larger than 192 KiB.')
  }
}

function draftImages(values: CliValues) {
  const pairs = (flag: string) => (getStringArray(values, flag) ?? []).map(entry => {
    const delimiter = entry.indexOf('=')
    if (delimiter < 1) throw usageError('Use an exact image field slug and value separated by =.')
    return [entry.slice(0, delimiter), entry.slice(delimiter + 1)] as const
  })
  const images = new Map(pairs('image'))
  const alt = new Map(pairs('image-alt'))
  if (images.size !== pairs('image').length || alt.size !== pairs('image-alt').length
    || [...alt.keys()].some(field => !images.has(field))) throw usageError('Supply each image and its optional alt text once.')
  return images.size ? [...images].map(([slug, value]) => {
    if (!value.startsWith('asset:')) throw usageError('Use --image <field-slug>=asset:<id>.')
    return { slug, assetId: value.slice(6), alt: alt.get(slug) }
  }) : undefined
}

async function draftFields(values: CliValues) {
  const path = getString(values, 'body-file')
  const schema = getString(values, 'structured-data-file')
  const fields = getStringArray(values, 'field')?.map(entry => {
    const separator = entry.indexOf('=')
    if (separator < 1) throw usageError('Use --field with an exact Webflow field slug and value, separated by =.')
    return { slug: entry.slice(0, separator), value: entry.slice(separator + 1) }
  })
  return {
    images: draftImages(values),
    title: getString(values, 'title'), slug: getString(values, 'slug'), localeId: getString(values, 'locale'),
    body: path === undefined ? undefined : await readDraftFile(path),
    structuredData: schema === undefined ? undefined : (await readDraftFile(schema, true)).content,
    summary: getString(values, 'summary'), publishedDate: getString(values, 'published-date'), fields,
  }
}

function item(input: CliCommandInput, command: string, usage: string) {
  if (input.positionals.length > 2) throw usageError('Use one project and one Webflow CMS item ID.')
  const project = requireProject(input, command, usage)
  const id = requirePositional(input, 1, { command, usage, message: 'A Webflow CMS item ID is required.' })
  return { project, id: parseCliInput(webflowResourceIdSchema, id, 'Webflow CMS item ID') }
}

export const WEBFLOW_DRAFT_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['webflow', 'create-item'], usage: createUsage, access: 'write', redactParseErrors: true,
    options: { ...commonOptions, reference: stringOption() },
    run: async input => {
      const project = requireProject(input, 'webflow.create-item', createUsage)
      if (input.positionals.length > 1) throw usageError('Use one Webflow project.')
      const request = parseCliInput(webflowCreateDraftSchema, {
        ...await draftFields(input.values), reference: getString(input.values, 'reference'),
      }, 'Webflow create draft input')
      printJson(await createApiClient().createWebflowDraft(project, request))
    },
  },
  {
    path: ['webflow', 'update-item'], usage: updateUsage, access: 'write', redactParseErrors: true,
    options: { ...commonOptions, 'expected-updated': stringOption() },
    run: async input => {
      const { project, id } = item(input, 'webflow.update-item', updateUsage)
      const request = parseCliInput(webflowUpdateDraftSchema, {
        ...await draftFields(input.values), expectedUpdated: getString(input.values, 'expected-updated'),
      }, 'Webflow update draft input')
      printJson(await createApiClient().updateWebflowDraft(project, id, request))
    },
  },
  {
    path: ['webflow', 'preview'], usage: previewUsage, access: 'live', redactParseErrors: true,
    options: { locale: stringOption(), out: stringOption() },
    run: async input => {
      const { project, id } = item(input, 'webflow.preview', previewUsage)
      const query = parseCliInput(webflowDraftPreviewQuerySchema, { localeId: getString(input.values, 'locale') }, 'Webflow draft preview')
      const preview = await createApiClient().previewWebflowDraft(project, id, query)
      const out = getString(input.values, 'out')
      if (out !== undefined) {
        try { await writeFile(out, preview.html, { flag: 'wx', mode: 0o600 }) }
        catch { throw usageError('Use a new, writable path for the private preview HTML file.') }
      }
      printJson(preview)
    },
  },
]
