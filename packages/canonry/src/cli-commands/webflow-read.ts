import {
  parseDecimalInteger,
  webflowAssetsQuerySchema,
  webflowSchemaCheckQuerySchema,
  webflowCollectionsQuerySchema,
  webflowInventoryQuerySchema,
  webflowItemDetailQuerySchema,
  webflowItemsQuerySchema,
  webflowPageDetailQuerySchema,
  webflowPagesQuerySchema,
  webflowSeoPageQuerySchema,
} from '@canonry/canonry-contracts'
import type { CliCommandInput, CliCommandSpec, CliValues } from '../cli-dispatch.js'
import { getString, requirePositional, requireProject, stringOption } from '../cli-command-helpers.js'
import { parseCliInput, usageError } from '../cli-error.js'
import { printWebflowResponse } from '../commands/webflow.js'

const schemaUsage = 'canonry webflow schema-check <project> <item-id> [--host <host>] [--locale <id>]'
export const pagingOptions = { cursor: stringOption(), limit: stringOption() }
const localeOptions = { locale: stringOption() }
const locationOptions = { ...localeOptions, host: stringOption() }
const lookupOptions = { id: stringOption(), url: stringOption() }
const collectionOptions = { collection: stringOption() }
const sourceOptions = { source: stringOption() }

const pagingHelp = '[--cursor <c>] [--limit <n>]'
const localeHelp = '[--locale <id>]'
const locationHelp = `${localeHelp} [--host <host>]`
const lookupHelp = '[--id <id>] [--url <url>]'
const sourceHelp = '[--source staged|live|both]'
const collectionHelp = '[--collection <id|slug>]'
const itemsHelp = `${collectionHelp} [--state draft|published|changed|archived] [--reference <ref>] ${sourceHelp}`

export function paging(values: CliValues) {
  const limit = getString(values, 'limit')
  return { cursor: getString(values, 'cursor'), limit: limit === undefined ? undefined : parseDecimalInteger(limit) }
}

function location(values: CliValues) {
  return { localeId: getString(values, 'locale'), host: getString(values, 'host') }
}

function lookup(values: CliValues) {
  return { id: getString(values, 'id'), url: getString(values, 'url') }
}

function readProject(input: CliCommandInput, command: string, usage: string, positionalCount = 1) {
  if (input.positionals.length > positionalCount) throw usageError('Unexpected positional arguments. Check the Webflow command help.')
  return requireProject(input, command, usage)
}

const pagesUsage = `canonry webflow pages <project> ${locationHelp} ${lookupHelp} ${pagingHelp}`
const pageUsage = `canonry webflow page <project> <page-id> ${locationHelp} [--include components] ${pagingHelp}`
const collectionsUsage = `canonry webflow collections <project> ${collectionHelp} ${pagingHelp}`
const itemsUsage = `canonry webflow items <project> ${itemsHelp} ${locationHelp} ${lookupHelp} ${pagingHelp}`
const itemUsage = `canonry webflow item <project> <item-id> ${collectionHelp} ${sourceHelp} ${locationHelp} [--include references]`
const assetsUsage = `canonry webflow assets <project> ${localeHelp} [--id <id>] ${pagingHelp}`
const inventoryUsage = `canonry webflow inventory <project> [--section urls|pages|collections|items|assets|locales] ${collectionHelp} ${locationHelp} ${lookupHelp} ${pagingHelp}`

const seoPageUsage = `canonry webflow seo-page <project> (--url <url> | --id <identity>) ${locationHelp} [--include <sections>] ${pagingHelp}`

export const WEBFLOW_READ_CLI_COMMANDS: readonly CliCommandSpec[] = [
  {
    path: ['webflow', 'pages'],
    usage: pagesUsage,
    access: 'live',
    redactParseErrors: true,
    options: { ...pagingOptions, ...locationOptions, ...lookupOptions },
    run: input => {
      const project = readProject(input, 'webflow.pages', pagesUsage)
      const values = input.values
      const query = parseCliInput(webflowPagesQuerySchema, { ...paging(values), ...location(values), ...lookup(values) }, 'Webflow page filters')
      return printWebflowResponse(client => client.listWebflowPages(project, query))
    },
  },
  {
    path: ['webflow', 'page'],
    usage: pageUsage,
    access: 'live',
    redactParseErrors: true,
    options: { ...pagingOptions, ...locationOptions, include: stringOption() },
    run: input => {
      const project = readProject(input, 'webflow.page', pageUsage, 2)
      const pageId = requirePositional(input, 1, { command: 'webflow.page', usage: pageUsage, message: 'Webflow page ID is required' })
      const values = input.values
      const query = parseCliInput(webflowPageDetailQuerySchema, {
        ...paging(values), ...location(values), include: getString(values, 'include'),
      }, 'Webflow page detail filters')
      return printWebflowResponse(client => client.getWebflowPage(project, pageId, query))
    },
  },
  {
    path: ['webflow', 'collections'],
    usage: collectionsUsage,
    access: 'live',
    redactParseErrors: true,
    options: { ...pagingOptions, ...collectionOptions },
    run: input => {
      const project = readProject(input, 'webflow.collections', collectionsUsage)
      const values = input.values
      const query = parseCliInput(webflowCollectionsQuerySchema, {
        ...paging(values), collection: getString(values, 'collection'),
      }, 'Webflow collection filters')
      return printWebflowResponse(client => client.listWebflowCollections(project, query))
    },
  },
  {
    path: ['webflow', 'items'],
    usage: itemsUsage,
    access: 'live',
    redactParseErrors: true,
    options: {
      ...pagingOptions, ...locationOptions, ...lookupOptions, ...collectionOptions, ...sourceOptions,
      state: stringOption(), reference: stringOption(),
    },
    run: input => {
      const project = readProject(input, 'webflow.items', itemsUsage)
      const values = input.values
      const query = parseCliInput(webflowItemsQuerySchema, {
        ...paging(values), ...location(values), ...lookup(values), collection: getString(values, 'collection'),
        state: getString(values, 'state'), reference: getString(values, 'reference'), source: getString(values, 'source'),
      }, 'Webflow item filters')
      return printWebflowResponse(client => client.listWebflowItems(project, query))
    },
  },
  {
    path: ['webflow', 'item'],
    usage: itemUsage,
    access: 'live',
    redactParseErrors: true,
    options: { ...locationOptions, ...collectionOptions, ...sourceOptions, include: stringOption() },
    run: input => {
      const project = readProject(input, 'webflow.item', itemUsage, 2)
      const itemId = requirePositional(input, 1, { command: 'webflow.item', usage: itemUsage, message: 'Webflow item ID is required' })
      const values = input.values
      const query = parseCliInput(webflowItemDetailQuerySchema, {
        ...location(values), collection: getString(values, 'collection'), source: getString(values, 'source'),
        include: getString(values, 'include'),
      }, 'Webflow item detail filters')
      return printWebflowResponse(client => client.getWebflowItem(project, itemId, query))
    },
  },
  {
    path: ['webflow', 'schema-check'],
    usage: schemaUsage,
    access: 'live',
    redactParseErrors: true,
    options: locationOptions,
    run: input => {
      const project = readProject(input, 'webflow.schema-check', schemaUsage, 2)
      const itemId = requirePositional(input, 1, { command: 'webflow.schema-check', usage: schemaUsage, message: 'Webflow item ID is required' })
      const query = parseCliInput(webflowSchemaCheckQuerySchema, location(input.values), 'Webflow schema location')
      return printWebflowResponse(client => client.checkWebflowSchema(project, itemId, query))
    },
  },
  {
    path: ['webflow', 'assets'],
    usage: assetsUsage,
    access: 'live',
    redactParseErrors: true,
    options: { ...pagingOptions, ...localeOptions, id: stringOption() },
    run: input => {
      const project = readProject(input, 'webflow.assets', assetsUsage)
      const values = input.values
      const query = parseCliInput(webflowAssetsQuerySchema, {
        ...paging(values), localeId: getString(values, 'locale'), id: getString(values, 'id'),
      }, 'Webflow asset filters')
      return printWebflowResponse(client => client.listWebflowAssets(project, query))
    },
  },
  {
    path: ['webflow', 'seo-page'],
    usage: seoPageUsage,
    help: 'Read editor SEO evidence and stored crawl data. Select a public evidence section to fetch the visitor-facing server HTML.',
    access: 'live',
    redactParseErrors: true,
    options: { ...pagingOptions, ...locationOptions, ...lookupOptions, include: stringOption() },
    run: input => {
      const project = readProject(input, 'webflow.seo-page', seoPageUsage)
      const values = input.values
      const query = parseCliInput(webflowSeoPageQuerySchema, {
        ...paging(values), ...location(values), ...lookup(values), include: getString(values, 'include'),
      }, 'Webflow page evidence filters')
      return printWebflowResponse(client => client.getWebflowSeoPage(project, query))
    },
  },
  {
    path: ['webflow', 'inventory'],
    usage: inventoryUsage,
    access: 'live',
    redactParseErrors: true,
    options: { ...pagingOptions, ...locationOptions, ...lookupOptions, ...collectionOptions, section: stringOption() },
    run: input => {
      const project = readProject(input, 'webflow.inventory', inventoryUsage)
      const values = input.values
      const query = parseCliInput(webflowInventoryQuerySchema, {
        ...paging(values), ...location(values), ...lookup(values),
        collection: getString(values, 'collection'), section: getString(values, 'section'),
      }, 'Webflow inventory filters')
      return printWebflowResponse(client => client.getWebflowInventory(project, query))
    },
  },
]
