import fs from 'node:fs'
import path from 'node:path'
import type { ResultsExportFormat } from '@canonry/canonry-contracts'
import { createApiClient } from '../client.js'
import { isMachineFormat, type CliFormat } from '../cli-error.js'
import { printJson } from '../cli-output.js'

export interface ExportResultsOptions {
  /** The file's format. `--format` names it here, not the receipt's. */
  format: ResultsExportFormat
  /** How the receipt is printed when the export goes to a file: the call's default format, never `--format`. */
  outputFormat?: CliFormat
  since?: string
  until?: string
  includeProbes?: boolean
  /** File path, or `-` for stdout. Defaults to the server-suggested filename in the current directory. */
  output?: string
}

/** Download historical answer-engine observations without conflating them with project config export. */
export async function exportResults(project: string, opts: ExportResultsOptions): Promise<void> {
  const { output, outputFormat, ...request } = opts
  const artifact = await createApiClient().downloadResultsExport(project, request)
  if (output === '-') {
    process.stdout.write(artifact.content)
    return
  }

  const target = output
    ? path.resolve(output)
    : path.resolve(process.cwd(), path.basename(artifact.filename))
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, artifact.content, 'utf8')
  if (isMachineFormat(outputFormat)) {
    printJson({ project, path: target, format: request.format })
    return
  }
  console.log(`Results export written to ${target}`)
}
