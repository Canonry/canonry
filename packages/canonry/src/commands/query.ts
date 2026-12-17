import fs from 'node:fs'
import { queryTextMatcher, reportedQueryClasses, uniqueQueryTexts, untrackedQueryTexts, type QueryClass } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { CliError, isMachineFormat } from '../cli-error.js'
import { readInputText } from '../cli-input.js'
import { emitJsonl, printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

/** Shown where the server reports no class. The CLI never fills one in. */
const NO_CLASS = '-'
const CLASS_COLUMN_WIDTH = 'non-brand'.length
const NO_CLASS_NOTE = `${NO_CLASS} = no class: the project has no usable brand name, or its measurement plan holds no single class for that query (\`canonry query workspace <project>\` shows the class per Property).`
const CLASS_NOT_REPORTED_NOTE = `${NO_CLASS} = class not reported: this server version does not send a query class. Upgrade the server to see it.`

function classCell(queryClass: QueryClass | null | undefined): string {
  return (queryClass ?? NO_CLASS).padEnd(CLASS_COLUMN_WIDTH)
}

/**
 * What a dash stands for in the rows just printed. `null` is the server saying
 * no single class exists; a row with no `queryClass` at all comes from a server
 * older than the field, which says nothing about the class.
 */
function dashNotes(rows: ReadonlyArray<{ queryClass?: QueryClass | null }>): string[] {
  return [
    ...(rows.some(row => row.queryClass === null) ? [NO_CLASS_NOTE] : []),
    ...(rows.some(row => row.queryClass === undefined) ? [CLASS_NOT_REPORTED_NOTE] : []),
  ]
}

export async function removeQueryById(project: string, id: string, format?: string): Promise<void> {
  await createApiClient().deleteQueryById(project, id)
  if (isMachineFormat(format)) return printJson({ ok: true })
  console.log(`Removed query ${id} from ${project}.`)
}

export async function addQueries(project: string, queries: string[], format?: string): Promise<void> {
  const client = getClient()
  // The append answers with the whole list, which cannot tell a query this
  // add stored from one already tracked in the same spelling, so read first.
  const tracked = (await client.listQueries(project)).map(row => row.query)
  // The API answers an append with the project's query list, already classed.
  const queryClasses = reportedQueryClasses(queries, await client.appendQueries(project, queries))

  // A query tracked before, in any spelling, is that query, not a new one.
  const added = new Set(untrackedQueryTexts(tracked, queries))
  const addedCount = added.size

  if (isMachineFormat(format)) {
    printJson({
      project,
      queries,
      addedCount,
      queryClasses,
    })
    return
  }

  console.log(`Added ${addedCount} ${addedCount === 1 ? 'query' : 'queries'} to "${project}".`)
  for (const entry of queryClasses) {
    const note = entry.trackedAs !== undefined ? `  (already tracked as "${entry.trackedAs}")`
      : added.has(entry.query) ? '' : '  (already tracked)'
    console.log(`  ${classCell(entry.queryClass)}  ${entry.query}${note}`)
  }
  for (const note of dashNotes(queryClasses)) console.log(`  ${note}`)
}

export async function replaceQueries(
  project: string,
  queries: string[],
  opts?: { dryRun?: boolean; format?: string; expectedQueries?: string[] },
): Promise<void> {
  const client = getClient()
  const isJson = isMachineFormat(opts?.format)

  if (opts?.dryRun) {
    const preview = await client.previewReplaceQueries(project, queries)
    if (isJson) {
      printJson({ dryRun: true, ...preview })
      return
    }
    const { diff, snapshotImpact } = preview
    console.log(`Query replace preview for "${project}":`)
    console.log(`  Current: ${preview.current.length} ${preview.current.length === 1 ? 'query' : 'queries'}`)
    console.log(`  Proposed: ${preview.proposed.length} ${preview.proposed.length === 1 ? 'query' : 'queries'}`)
    console.log(`  Diff:`)
    console.log(`    + added:     ${diff.added.length}${diff.added.length ? `  (${diff.added.join(', ')})` : ''}`)
    console.log(`    - removed:   ${diff.removed.length}${diff.removed.length ? `  (${diff.removed.join(', ')})` : ''}`)
    console.log(`    = unchanged: ${diff.unchanged.length}${diff.unchanged.length ? `  (${diff.unchanged.join(', ')})` : ''}`)
    const merged = diff.merged ?? []
    const respelled = diff.respelled ?? []
    if (merged.length) console.log(`    ~ merged:    ${merged.length}  (${merged.map(entry => `"${entry.query}" into "${entry.into}"`).join(', ')})`)
    if (respelled.length) console.log(`    ~ respelled: ${respelled.length}  (${respelled.map(entry => `"${entry.from}" as "${entry.to}"`).join(', ')})`)
    console.log(`  Snapshot impact:`)
    console.log(`    Kept and merged queries keep their snapshots; a removed query's snapshots`)
    console.log(`    are detached (queryId → NULL; queryText preserved).`)
    console.log(`    Snapshots detached: ${snapshotImpact.snapshotsDetached} across ${snapshotImpact.affectedQueries} ${snapshotImpact.affectedQueries === 1 ? 'query' : 'queries'}`)
    console.log(``)
    console.log(`No DB writes performed. Re-run without --dry-run to apply.`)
    return
  }

  await client.putQueries(project, queries, opts?.expectedQueries)
  // A replace stores each query once, trimmed, and drops a blank one.
  const replacedCount = uniqueQueryTexts(queries).length

  if (isJson) {
    printJson({
      project,
      queries,
      replacedCount,
    })
    return
  }

  console.log(`Set ${replacedCount} ${replacedCount === 1 ? 'query' : 'queries'} for "${project}".`)
}

export async function removeQueries(project: string, queries: string[], format?: string): Promise<void> {
  const client = getClient()
  // The server removes a query named in any spelling, so report each stored
  // spelling it removes: "root canal" removes, and names, "Root canal".
  const named = queryTextMatcher(queries)
  const removedQueries = (await client.listQueries(project)).map(row => row.query).filter(named)
  await client.deleteQueries(project, queries)

  if (isMachineFormat(format)) {
    printJson({
      project,
      queries,
      removedQueries,
      removedCount: removedQueries.length,
    })
    return
  }

  console.log(`Removed ${removedQueries.length} ${removedQueries.length === 1 ? 'query' : 'queries'} from "${project}".`)
  for (const query of removedQueries) console.log(`  ${query}`)
}

export async function listQueries(project: string, format?: string): Promise<void> {
  const client = getClient()
  const qs = await client.listQueries(project)

  if (format === 'json') {
    printJson(qs)
    return
  } else if (format === 'jsonl') {
    // One self-contained query per line. Each line carries `project` so a line
    // lifted out of the array still says which project it belongs to.
    emitJsonl(qs.map(q => ({ project, ...q })))
    return
  }

  if (qs.length === 0) {
    console.log(`No queries found for "${project}".`)
    return
  }

  console.log(`Queries for "${project}" (${qs.length}):\n`)
  console.log(`  ${'CLASS'.padEnd(CLASS_COLUMN_WIDTH)}  QUERY`)
  for (const q of qs) {
    console.log(`  ${classCell(q.queryClass)}  ${q.query}`)
  }
  const notes = dashNotes(qs)
  if (notes.length > 0) console.log(`\n${notes.map(note => `  ${note}`).join('\n')}`)
}

export async function importQueries(project: string, filePath: string, format?: string): Promise<void> {
  if (!fs.existsSync(filePath)) {
    throw new CliError({
      code: 'QUERY_IMPORT_FILE_NOT_FOUND',
      message: `File not found: ${filePath}`,
      displayMessage: `Error: file not found: ${filePath}`,
      details: {
        project,
        filePath,
      },
    })
  }

  const content = readInputText(filePath, `The query import file ${filePath}`)
  const queries = content
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'))

  if (queries.length === 0) {
    if (isMachineFormat(format)) {
      printJson({
        project,
        filePath,
        queries: [],
        importedCount: 0,
      })
      return
    }

    console.log('No queries found in file.')
    return
  }

  const client = getClient()
  // The append skips a query the basket holds in any spelling, so count only
  // the ones it did not hold.
  const tracked = (await client.listQueries(project)).map(row => row.query)
  await client.appendQueries(project, queries)
  const importedCount = untrackedQueryTexts(tracked, queries).length

  if (isMachineFormat(format)) {
    printJson({
      project,
      filePath,
      queries,
      importedCount,
    })
    return
  }

  console.log(`Imported ${importedCount} ${importedCount === 1 ? 'query' : 'queries'} to "${project}".`)
}

export async function generateQueries(
  project: string,
  provider: string,
  opts: { count?: number; save?: boolean; format?: string },
): Promise<void> {
  const client = getClient()
  const result = await client.generateQueries(project, provider, opts.count)
  const saved = Boolean(opts.save && result.queries.length > 0)

  if (!isMachineFormat(opts.format)) {
    console.log(`Generated ${result.queries.length} ${result.queries.length === 1 ? 'query' : 'queries'} using ${result.provider}:\n`)
    for (const q of result.queries) {
      console.log(`  ${q}`)
    }

    if (result.queries.length > 0 && !saved) {
      console.log(`\nTo add these, run: canonry query add ${project} <query>...`)
    }
  }

  let savedCount = 0
  if (saved) {
    // The append skips a query the basket already holds, in any spelling.
    const tracked = (await client.listQueries(project)).map(row => row.query)
    await client.appendQueries(project, result.queries)
    savedCount = untrackedQueryTexts(tracked, result.queries).length
    if (!isMachineFormat(opts.format)) {
      console.log(`\nSaved ${savedCount} ${savedCount === 1 ? 'query' : 'queries'} to "${project}".`)
    }
  }

  if (isMachineFormat(opts.format)) {
    printJson({
      project,
      provider: result.provider,
      queries: result.queries,
      generatedCount: result.queries.length,
      saved,
      savedCount,
    })
  }
}
