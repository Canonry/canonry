import fs from 'node:fs'
import { createInterface } from 'node:readline'
import { parse as parseYaml } from 'yaml'
import { describeError } from '@canonry/canonry-contracts'
import { CliError } from './cli-error.js'

/**
 * Files and stdin a command reads because the caller named them.
 *
 * Each way such input can fail is the caller's to fix: a path that cannot be
 * read (missing, a directory, no permission) and JSON or YAML that does not
 * parse. Each refuses with exit 1 and its own code, never as a raw fs or
 * `SyntaxError` that the CLI would report as CLI_ERROR with exit 2, a failure
 * an agent might retry. A document a schema refuses goes through
 * `parseCliInput` (`cli-error.ts`) next.
 */

/** The text of a file the caller named, or of stdin for `-`; FILE_READ_ERROR when it cannot be read. */
export function readInputText(source: string, what: string): string {
  try {
    return fs.readFileSync(source === '-' ? 0 : source, 'utf8')
  } catch (error) {
    throw new CliError({
      code: 'FILE_READ_ERROR',
      message: `${what} could not be read: ${describeError(error)}`,
      details: { source },
    })
  }
}

/** Read one line from piped stdin, without waiting for the writer to close the pipe. */
export async function readStdinLine(what: string): Promise<string | undefined> {
  const input = createInterface({ input: process.stdin, terminal: false, crlfDelay: Infinity })
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      input.once('line', resolve)
      input.once('close', () => resolve(undefined))
      input.once('error', reject)
    })
  } catch {
    throw new CliError({ code: 'FILE_READ_ERROR', message: `${what} could not be read from stdin` })
  } finally {
    input.close()
  }
}

/** JSON or YAML text the caller supplied, parsed; VALIDATION_ERROR when it does not parse. */
export function parseInputDocument(content: string, what: string, syntax: 'json' | 'yaml', details: Record<string, unknown> = {}): unknown {
  try {
    return syntax === 'json' ? JSON.parse(content) as unknown : parseYaml(content) as unknown
  } catch (error) {
    throw new CliError({
      code: 'VALIDATION_ERROR',
      message: `${what} is not valid ${syntax === 'json' ? 'JSON' : 'YAML'}: ${describeError(error)}`,
      details,
    })
  }
}

/** A JSON or YAML document from a file the caller named, or stdin for `-`. */
export function readInputDocument(source: string, what: string, syntax: 'json' | 'yaml'): unknown {
  return parseInputDocument(readInputText(source, what), what, syntax, { source })
}
