import fs from 'node:fs'
import { queryTextMatcher, uniqueQueryTexts, untrackedQueryTexts } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { CliError, isMachineFormat } from '../cli-error.js'
import { emitJsonl } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

export async function addKeywords(project: string, keywords: string[], format?: string): Promise<void> {
  const client = getClient()
  // A phrase tracked before, in any spelling, or listed twice is not added
  // again, so count only the ones the basket did not hold.
  const tracked = (await client.listKeywords(project)).map(row => row.keyword)
  await client.appendKeywords(project, keywords)
  const addedCount = untrackedQueryTexts(tracked, keywords).length

  if (isMachineFormat(format)) {
    console.log(JSON.stringify({
      project,
      keywords,
      addedCount,
    }, null, 2))
    return
  }

  console.log(`Added ${addedCount} key phrase(s) to "${project}".`)
}

export async function replaceKeywords(project: string, keywords: string[], format?: string): Promise<void> {
  const client = getClient()
  await client.putKeywords(project, keywords)
  // A replace stores each phrase once, trimmed, and drops a blank one.
  const replacedCount = uniqueQueryTexts(keywords).length

  if (isMachineFormat(format)) {
    console.log(JSON.stringify({
      project,
      keywords,
      replacedCount,
    }, null, 2))
    return
  }

  console.log(`Set ${replacedCount} key phrase(s) for "${project}".`)
}

export async function removeKeywords(project: string, keywords: string[], format?: string): Promise<void> {
  const client = getClient()
  // The server removes a phrase named in any spelling, so report each stored
  // spelling it removes: "root canal" removes, and names, "Root canal".
  const named = queryTextMatcher(keywords)
  const removedKeywords = (await client.listKeywords(project)).map(row => row.keyword).filter(named)
  await client.deleteKeywords(project, keywords)

  if (isMachineFormat(format)) {
    console.log(JSON.stringify({
      project,
      keywords,
      removedKeywords,
      removedCount: removedKeywords.length,
    }, null, 2))
    return
  }

  console.log(`Removed ${removedKeywords.length} key phrase(s) from "${project}".`)
  for (const keyword of removedKeywords) console.log(`  ${keyword}`)
}

export async function listKeywords(project: string, format?: string): Promise<void> {
  const client = getClient()
  const kws = await client.listKeywords(project) as Array<{
    id: string
    keyword: string
    createdAt: string
  }>

  if (format === 'json') {
    console.log(JSON.stringify(kws, null, 2))
    return
  } else if (format === 'jsonl') {
    // One self-contained key phrase per line. Prepend `project` so a line
    // lifted out of the array still says which project it belongs to; spread
    // the record last so its own fields win.
    emitJsonl(kws.map(kw => ({ project, ...kw })))
    return
  }

  if (kws.length === 0) {
    console.log(`No key phrases found for "${project}".`)
    return
  }

  console.log(`Key phrases for "${project}" (${kws.length}):\n`)
  for (const kw of kws) {
    console.log(`  ${kw.keyword}`)
  }
}

export async function importKeywords(project: string, filePath: string, format?: string): Promise<void> {
  if (!fs.existsSync(filePath)) {
    throw new CliError({
      code: 'KEYWORD_IMPORT_FILE_NOT_FOUND',
      message: `File not found: ${filePath}`,
      displayMessage: `Error: file not found: ${filePath}`,
      details: {
        project,
        filePath,
      },
    })
  }

  const content = fs.readFileSync(filePath, 'utf-8')
  const keywords = content
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'))

  if (keywords.length === 0) {
    if (isMachineFormat(format)) {
      console.log(JSON.stringify({
        project,
        filePath,
        keywords: [],
        importedCount: 0,
      }, null, 2))
      return
    }

    console.log('No key phrases found in file.')
    return
  }

  const client = getClient()
  // The append skips a phrase the basket holds in any spelling, so count only
  // the ones it did not hold.
  const tracked = (await client.listKeywords(project)).map(row => row.keyword)
  await client.appendKeywords(project, keywords)
  const importedCount = untrackedQueryTexts(tracked, keywords).length

  if (isMachineFormat(format)) {
    console.log(JSON.stringify({
      project,
      filePath,
      keywords,
      importedCount,
    }, null, 2))
    return
  }

  console.log(`Imported ${importedCount} key phrase(s) to "${project}".`)
}

export async function generateKeywords(
  project: string,
  provider: string,
  opts: { count?: number; save?: boolean; format?: string },
): Promise<void> {
  const client = getClient()
  const result = await client.generateKeywords(project, provider, opts.count)
  const saved = Boolean(opts.save && result.keywords.length > 0)

  if (!isMachineFormat(opts.format)) {
    console.log(`Generated ${result.keywords.length} key phrase(s) using ${result.provider}:\n`)
    for (const kw of result.keywords) {
      console.log(`  ${kw}`)
    }

    if (result.keywords.length > 0 && !saved) {
      console.log(`\nTo add these, run: canonry keyword add ${project} <phrase>...`)
    }
  }

  let savedCount = 0
  if (saved) {
    // The append skips a phrase the basket already holds, in any spelling.
    const tracked = (await client.listKeywords(project)).map(row => row.keyword)
    await client.appendKeywords(project, result.keywords)
    savedCount = untrackedQueryTexts(tracked, result.keywords).length
    if (!isMachineFormat(opts.format)) {
      console.log(`\nSaved ${savedCount} key phrase(s) to "${project}".`)
    }
  }

  if (isMachineFormat(opts.format)) {
    console.log(JSON.stringify({
      project,
      provider: result.provider,
      keywords: result.keywords,
      generatedCount: result.keywords.length,
      saved,
      savedCount,
    }, null, 2))
  }
}
