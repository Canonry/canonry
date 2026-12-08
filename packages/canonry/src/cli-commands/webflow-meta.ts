import { parseCsvRecords, webflowMetaRequestSchema, webflowMetaUpdateSchema } from '@canonry/canonry-contracts'
import { batchIncompleteError } from '../batch-item-failures.js'
import { requireProject, getString, stringOption } from '../cli-command-helpers.js'
import type { CliCommandSpec } from '../cli-dispatch.js'
import { type CliExitCode, EXIT_SYSTEM_ERROR, EXIT_USER_ERROR, parseCliInput, usageError } from '../cli-error.js'
import { readInputDocument, readInputText } from '../cli-input.js'
import { printJson } from '../cli-output.js'
import { createApiClient } from '../client.js'

const command = 'webflow.set-meta'
const usage = [
  'canonry webflow set-meta <project> <page-id|slug> [--title <t>] [--slug <s>] [--seo-title <t>] [--description <d>] [--og-title <t>] [--og-description <d>] [--og-title-copied true|false] [--og-description-copied true|false] [--locale <id>] [--host <host>] [--expected-last-updated <iso>] [--dry-run]',
  'canonry webflow set-meta <project> --from <file.json|file.csv> [--dry-run]',
].join('\n')

const editOptions = {
  title: 'title', slug: 'slug', 'seo-title': 'seoTitle', description: 'description',
  'og-title': 'ogTitle', 'og-description': 'ogDescription', 'og-title-copied': 'ogTitleCopied',
  'og-description-copied': 'ogDescriptionCopied', locale: 'localeId', host: 'host',
  'expected-last-updated': 'expectedLastUpdated', body: 'body',
} as const

function fieldValue(field: string, value: string) {
  if (field !== 'ogTitleCopied' && field !== 'ogDescriptionCopied') return value
  if (value === 'true') return true
  if (value === 'false') return false
  throw usageError('Open Graph copy flags must be true or false.')
}

function readMetaFile(file: string): unknown {
  if (/\.json$/i.test(file)) {
    const doc = readInputDocument(file, 'Webflow metadata file', 'json')
    return Array.isArray(doc) ? { pages: doc } : doc
  }
  if (!/\.csv$/i.test(file)) throw usageError('Use a Webflow metadata file ending in .json or .csv.')
  const csv = readInputText(file, 'Webflow metadata file')
  const [header, ...records] = parseCsvRecords(csv, message => { throw usageError(message) })
  const keys = header?.fields.map(field => field.trim()) ?? []
  if (!keys.includes('page') || new Set(keys).size !== keys.length
    || keys.some(field => !Object.hasOwn(webflowMetaUpdateSchema.shape, field))) {
    throw usageError('CSV requires a page column and unique metadata field names.')
  }
  return { pages: records.map(record => {
    if (record.fields.length !== keys.length) throw usageError('Each CSV row must match the header width.')
    return Object.fromEntries(record.fields.flatMap((value, index) => {
      const field = keys[index]!
      return value === '' ? [] : [[field, fieldValue(field, value)]]
    }))
  }) }
}

export const WEBFLOW_META_CLI_COMMAND: CliCommandSpec = {
  path: ['webflow', 'set-meta'], usage, access: 'write',
  accessFor: input => input.dryRun ? 'live' : 'write',
  supportsDryRun: true,
  redactParseErrors: true,
  help: 'Preview live configuration first with --dry-run. Applying settings never publishes the site.',
  options: { from: stringOption(), ...Object.fromEntries(Object.keys(editOptions).map(flag => [flag, stringOption()])) },
  run: async input => {
    const project = requireProject(input, command, usage)
    const file = getString(input.values, 'from')
    const page = input.positionals[1]
    const values = Object.entries(editOptions).flatMap(([option, field]) => {
      const value = getString(input.values, option)
      return value === undefined ? [] : [[field, fieldValue(field, value)]]
    })
    if (input.positionals.length > 2 || (file && (page || values.length))
      || (!file && (!page || values.length === 0))) {
      throw usageError('Provide one page and its edits, or use --from with a JSON or CSV file.')
    }
    const request = parseCliInput(webflowMetaRequestSchema,
      file ? readMetaFile(file) : { pages: [{ page, ...Object.fromEntries(values) }] }, 'Webflow metadata changes')
    const client = createApiClient()
    const receipt = input.dryRun ? await client.previewWebflowPageMeta(project, request) : await client.setWebflowPageMeta(project, request)
    printJson(receipt)
    const failed = receipt.rows.filter(row => !['preview', 'updated', 'unchanged', 'ignored'].includes(row.status))
      .map((row): { page: string; code: string; error: string; exitCode: CliExitCode } => ({
        page: row.page, code: row.status, error: row.message ?? 'The page update could not be verified.',
        exitCode: row.status === 'failed' || row.status === 'unverified' ? EXIT_SYSTEM_ERROR : EXIT_USER_ERROR,
      }))
    if (failed.length) throw batchIncompleteError({
      code: 'WEBFLOW_PAGE_META_INCOMPLETE', project, total: receipt.rows.length,
      failed, labelOf: row => row.page, noun: ['page metadata edit', 'page metadata edits'],
    })
  },
}
