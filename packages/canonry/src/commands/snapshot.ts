import fs from 'node:fs'
import path from 'node:path'
import type { SnapshotProviderResultDto, SnapshotReportDto, SnapshotRequestInput } from '@canonry/canonry-contracts'
import { describeError, factorStatusFromScore } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { CliError, isMachineFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'

function getClient() {
  return createApiClient()
}

/** Keeps the letters of every script, so companies named in Japanese or Arabic do not all share one file name. */
function slugify(value: string): string {
  const words = value.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
  // A file name holds 255 bytes, and a letter can take four of them.
  return [...words].slice(0, 50).join('').replace(/^-|-$/g, '')
}

/** Saves a file without ever replacing one, because the answers in that one were paid for as well. */
function createFile(name: () => string, data: string | Uint8Array): string {
  const file = name()
  let handle: number
  try {
    handle = fs.openSync(file, 'wx')
  } catch (err) {
    // Another run may have taken the name since it was found free, and then there is a next one.
    if (name() !== file) return createFile(name, data)
    throw err
  }
  try {
    fs.writeFileSync(handle, data)
    return file
  } catch (err) {
    // Half a report must not keep a name that a whole one could have.
    fs.rmSync(file, { force: true })
    throw err
  } finally {
    fs.closeSync(handle)
  }
}

export async function createSnapshotReport(
  companyName: string,
  opts: Pick<SnapshotRequestInput, 'providers' | 'providerMode'> & {
    domain: string
    queries?: string[]
    competitors?: string[]
    md?: boolean
    pdf?: boolean
    outputPath?: string
    format?: string
  },
): Promise<void> {
  const client = getClient()
  const report = await client.createSnapshot({
    companyName,
    domain: opts.domain,
    ...(opts.providers !== undefined ? { providers: opts.providers } : {}),
    ...(opts.providerMode !== undefined ? { providerMode: opts.providerMode } : {}),
    ...(opts.queries && opts.queries.length > 0 ? { queries: opts.queries } : {}),
    ...(opts.competitors && opts.competitors.length > 0 ? { competitors: opts.competitors } : {}),
  })

  const machine = isMachineFormat(opts.format)
  const saved: Array<{ kind: 'Markdown' | 'PDF' | 'JSON'; file: string }> = []
  const failed: Array<{ file: string; error: string }> = []
  /** Only a file that the user named, `given`, may be replaced. */
  const save = async (
    kind: 'Markdown' | 'PDF' | 'JSON',
    given: string | undefined,
    ownName: () => string,
    content: () => string | Promise<Uint8Array>,
  ): Promise<boolean> => {
    try {
      // A PDF takes a moment to draw, and another run can take a name in that time, so `ownName` comes after this.
      const data = await content()
      fs.mkdirSync(path.dirname(given ?? ownName()), { recursive: true })
      if (given) fs.writeFileSync(given, data)
      saved.push({ kind, file: given ?? createFile(ownName, data) })
      return true
    } catch (err) {
      failed.push({ file: given ?? ownName(), error: describeError(err) })
      return false
    }
  }

  // The answers are paid for, so they are printed before any file is tried: a
  // file that cannot be drawn or written must not take them with it.
  const whole = JSON.stringify(report)
  const printError = machine ? await tryPrint(() => whole, () => printJson(report)) : await tryPrint(() => formatSnapshotText(report))
  if (printError !== undefined) failed.push({ file: 'stdout', error: printError })

  // One name for all files of a report. The first report of a day has the usual name, which scripts may look for.
  // The next ones get a number, because the answers in the files that are already there were paid for.
  const usual = path.resolve(`${slugify(companyName)}-snapshot-${new Date().toISOString().slice(0, 10)}`)
  let nth = 1
  const numbered = (ext: string) => `${usual}${nth > 1 ? `-${nth}` : ''}${ext}`
  // Markdown is saved first, so when the PDF gets its name, that file may be there from this report.
  const isTaken = () => fs.existsSync(numbered('.pdf')) || (fs.existsSync(numbered('.md')) && saved[0]?.file !== numbered('.md'))
  const dayName = (ext: string) => {
    while (isTaken()) nth++
    return numbered(ext)
  }

  const output = opts.outputPath ? path.resolve(opts.outputPath) : undefined
  if (opts.md) await save('Markdown', output, () => dayName('.md'), () => formatSnapshotMarkdown(report))
  if (opts.pdf) {
    // With both, `--output` names the Markdown file.
    await save('PDF', opts.md ? undefined : output, () => dayName('.pdf'), async () => {
      const { drawSnapshotPdf } = await import('../snapshot-pdf.js')
      return drawSnapshotPdf(report)
    })
  }

  // Node ends the process when something is printed to a stdout that has failed before.
  const print = printError === undefined ? console.log : console.error
  for (const { kind, file } of saved) {
    if (!machine) print(`\n${kind} saved: ${file}`)
    // After a failure the error lists them instead, so that stderr is one JSON object.
    else if (failed.length === 0) process.stderr.write(`Saved ${kind === 'PDF' ? kind : 'markdown'}: ${file}\n`)
  }

  if (failed.length > 0) {
    // Text is a summary, and a filter behind stdout may keep one field, so the whole report gets a file of its own.
    const { dir, name } = path.parse(output ?? usual)
    const file = path.join(dir, `${name}-${String(report.generatedAt).replace(/\W/g, '')}.json`)
    const kept = await save('JSON', undefined, () => file, () => `${JSON.stringify(report, null, 2)}\n`)
    const printed = machine && printError === undefined
    if (!kept && !printed && await tryPrint(() => whole) !== undefined) console.error(whole)
    throw new CliError({
      code: 'SNAPSHOT_SAVE_FAILED',
      message: [
        ...failed.map(({ file, error }) => `Could not write ${file}: ${error}.`),
        `The full report is ${kept ? `in ${file}` : 'printed above as JSON'}.`,
        // Exit 1, never 2: an agent reads 2 as "retry", and a retry is not free.
        'Running the command again would pay for new answers.',
      ].join(' '),
      details: { failed, saved: saved.map(({ file }) => file) },
    })
  }
}

/**
 * Prints a text, and returns why that failed. Node keeps quiet about it:
 * `console.log` hides a full disk and a reader that has gone, and a file
 * simply ends where the disk was full.
 */
async function tryPrint(text: () => string, print = () => console.log(text())): Promise<string | undefined> {
  let error: string | undefined
  const onError = (err: unknown) => { error ??= describeError(err) }
  process.stdout.on('error', onError)
  try {
    if (fs.fstatSync(1).isFile()) {
      // Unlike `process.stdout`, this carries on after a part was written, and throws when the rest does not fit.
      fs.writeFileSync(1, `${text()}\n`)
    } else {
      print()
      // Its callback runs once everything printed so far has been written or has failed.
      await new Promise(resolve => { process.stdout.write('', resolve) })
    }
  } catch (err) {
    onError(err)
  }
  process.stdout.off('error', onError)
  return error
}

export function formatSnapshotMarkdown(report: SnapshotReportDto): string {
  const lines: string[] = []

  lines.push(`# AI Perception Snapshot: ${report.companyName}`)
  lines.push('')
  lines.push(`**Domain:** ${report.domain}`)
  lines.push(`**Generated:** ${new Date(report.generatedAt).toLocaleString('en-US', { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`)
  lines.push(`**Agent Readiness score:** ${report.audit.overallScore}/100`)
  lines.push('')

  lines.push('## Visibility Gap (Citations + Mentions)')
  lines.push('')
  lines.push(report.summary.visibilityGap)
  lines.push('')

  if (report.summary.whatThisMeans.length > 0) {
    lines.push('## What This Means')
    lines.push('')
    for (const item of report.summary.whatThisMeans) {
      lines.push(`- ${item}`)
    }
    lines.push('')
  }

  if (report.summary.recommendedActions.length > 0) {
    lines.push('## Recommended Actions')
    lines.push('')
    for (const action of report.summary.recommendedActions) {
      lines.push(`- ${action}`)
    }
    lines.push('')
  }

  if (report.summary.topCompetitors.length > 0) {
    lines.push('## Competitors AI Recommends Instead')
    lines.push('')
    lines.push('| Competitor | Mentions |')
    lines.push('|------------|----------|')
    for (const entry of report.summary.topCompetitors) {
      lines.push(`| ${entry.name} | ${entry.count} |`)
    }
    lines.push('')
  }

  lines.push('## Provider Comparison')
  lines.push('')
  for (const queryResult of report.queryResults) {
    lines.push(`### "${queryResult.query}"`)
    lines.push('')
    lines.push('| Provider | Mentioned | Cited | Accuracy | Competitors Recommended |')
    lines.push('|----------|-----------|-------|----------|------------------------|')
    for (const result of queryResult.providerResults) {
      if (result.error) {
        lines.push(`| ${result.displayName} | ERROR | - | - | ${result.error} |`)
        continue
      }
      const mentioned = result.mentioned ? 'Yes' : 'No'
      // No sources tied to the answer (none at all, or search results only): citation was not measured, which is not "No".
      const cited = result.citationMeasured === false ? 'Not measured' : result.cited ? 'Yes' : 'No'
      const accuracy = result.describedAccurately === 'not-mentioned' ? '-' : result.describedAccurately
      const competitors = result.recommendedCompetitors.length > 0
        ? result.recommendedCompetitors.join(', ')
        : '-'
      lines.push(`| ${result.displayName} | ${mentioned} | ${cited} | ${accuracy} | ${competitors} |`)
    }
    lines.push('')
  }

  if (report.audit.factors.length > 0) {
    lines.push('## Audit Factors')
    lines.push('')
    lines.push(report.audit.summary)
    lines.push('')
    lines.push('| Factor | Score | Weight | Status |')
    lines.push('|--------|-------|--------|--------|')
    const sorted = [...report.audit.factors].sort((a, b) => a.score - b.score)
    for (const factor of sorted) {
      lines.push(`| ${factor.name} | ${factor.score} | ${factor.weight} | ${factorStatusFromScore(factor.score)} |`)
    }
    lines.push('')
  }

  lines.push('---')
  lines.push(`*Generated by [Canonry](https://github.com/Canonry/canonry)*`)

  return lines.join('\n')
}

export function formatSnapshotText(report: SnapshotReportDto): string {
  const lines: string[] = []
  lines.push(`Snapshot: ${report.companyName} (${report.domain})`)
  lines.push(`AEO audit: ${report.audit.overallScore}/100`)
  lines.push(report.summary.visibilityGap)
  lines.push('')

  if (report.summary.topCompetitors.length > 0) {
    lines.push(
      `Top competitors AI recommended instead: ${report.summary.topCompetitors.map(entry => `${entry.name} (${entry.count})`).join(', ')}`,
    )
    lines.push('')
  }

  if (report.summary.whatThisMeans.length > 0) {
    lines.push('What this means:')
    for (const item of report.summary.whatThisMeans) {
      lines.push(`  - ${item}`)
    }
    lines.push('')
  }

  const providerWidth = Math.max(
    8,
    ...report.queryResults.flatMap(queryResult => queryResult.providerResults.map(result => result.displayName.length)),
  )

  for (const queryResult of report.queryResults) {
    lines.push(`"${queryResult.query}"`)
    for (const result of queryResult.providerResults) {
      lines.push(`  ${result.displayName.padEnd(providerWidth)}  ${formatProviderLine(result)}`)
    }
    lines.push('')
  }

  if (report.summary.recommendedActions.length > 0) {
    lines.push('Recommended actions:')
    for (const action of report.summary.recommendedActions) {
      lines.push(`  - ${action}`)
    }
  }

  return lines.join('\n').trimEnd()
}

function formatProviderLine(result: SnapshotProviderResultDto): string {
  if (result.error) {
    return `ERROR: ${result.error}`
  }

  const bits: string[] = []
  bits.push(result.mentioned ? 'YES mentioned' : 'NO mention')
  if (result.citationMeasured === false) bits.push('citation not measured')
  else if (result.cited) bits.push('cited')
  if (result.describedAccurately !== 'not-mentioned') {
    bits.push(`accuracy=${result.describedAccurately}`)
  }
  if (result.recommendedCompetitors.length > 0) {
    bits.push(`recommended instead: ${result.recommendedCompetitors.join(', ')}`)
  }
  if (result.incorrectClaims.length > 0) {
    bits.push(`incorrect: ${result.incorrectClaims.join('; ')}`)
  }
  return bits.join(' | ')
}
