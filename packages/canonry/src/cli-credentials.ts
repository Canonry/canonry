import fs from 'node:fs'
import { CliError } from './cli-error.js'

/** `key=value` pairs from repeated flags. The value may contain `=`; the key may not be empty. */
export function parsePairs(pairs: readonly string[], flag: string, hint: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of pairs) {
    const at = pair.indexOf('=')
    const key = at > 0 ? pair.slice(0, at).trim() : ''
    if (!key) {
      throw new CliError({
        code: 'CLI_USAGE_ERROR',
        message: `${flag} takes key=value`,
        displayMessage: `Error: ${flag} takes key=value (got a value with no key). ${hint}`,
        details: { flag },
      })
    }
    out[key] = pair.slice(at + 1)
  }
  return out
}

/** A JSON object of string values from a file. Never echoes the file's contents. */
export function readCredentialsFile(filePath: string, example: string): Record<string, string> {
  let parsed: unknown
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as unknown
  } catch {
    throw new CliError({
      code: 'CLI_USAGE_ERROR',
      message: 'could not read --credentials-file as JSON',
      displayMessage: `Error: could not read ${filePath} as a JSON object of credential keys.`,
      details: { flag: '--credentials-file' },
    })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.values(parsed).every(value => typeof value === 'string')) {
    throw new CliError({
      code: 'CLI_USAGE_ERROR',
      message: '--credentials-file must hold a JSON object of strings',
      displayMessage: `Error: ${filePath} must hold a JSON object whose values are strings, such as ${example}.`,
      details: { flag: '--credentials-file' },
    })
  }
  return parsed as Record<string, string>
}
