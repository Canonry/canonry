import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { internalError, notFound, providerError, validationError } from '@canonry/canonry-contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { CliError, exitCodeFor, printCliError, systemError, usageError } from '../src/cli-error.js'
import { invokeCli } from './cli-test-utils.js'

/**
 * A missing or invalid option is the caller's mistake: exit 1, with a code the
 * caller can branch on. These refusals used to throw a plain `Error` or a
 * contracts `AppError`, which the CLI reported as `CLI_ERROR` with exit 2, the
 * code for a system failure that an agent retries. Each runs before any
 * request, so no server is needed; the config only lets the GBP commands build
 * their client.
 */

let configDir: string
const savedEnv = { ...process.env }

beforeAll(() => {
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-option-refusals-'))
  fs.writeFileSync(path.join(configDir, 'config.yaml'), `apiUrl: http://127.0.0.1:9\ndatabase: ${path.join(configDir, 'data.db')}\napiKey: cnry_option_refusals\nproviders: {}\n`)
  process.env.CANONRY_CONFIG_DIR = configDir
  process.env.CANONRY_TELEMETRY_DISABLED = '1'
  process.env.CANONRY_DISABLE_UPDATE_CHECK = '1'
  process.env.CANONRY_NO_AUTO_SKILLS_SYNC = '1'
})

afterAll(() => {
  process.env = savedEnv
  fs.rmSync(configDir, { recursive: true, force: true })
})

async function refusal(args: string[]): Promise<{ exitCode?: number; stdout: string; code: string; message: string; details: Record<string, unknown> }> {
  const result = await invokeCli([...args, '--format', 'json'])
  const { error } = JSON.parse(result.stderr) as { error: { code: string; message: string; details?: Record<string, unknown> } }
  return { exitCode: result.exitCode, stdout: result.stdout, code: error.code, message: error.message, details: error.details ?? {} }
}

describe('missing options are user errors with their own codes', () => {
  it.each([
    [['traffic', 'connect', 'cloud-run', 'demo'], 'TRAFFIC_GCP_PROJECT_REQUIRED', '--gcp-project is required'],
    [['traffic', 'connect', 'wordpress', 'demo'], 'TRAFFIC_WP_URL_REQUIRED', '--url is required'],
    [['traffic', 'connect', 'wordpress', 'demo', '--url', 'https://example.com'], 'TRAFFIC_WP_USERNAME_REQUIRED', '--username is required'],
    [['traffic', 'connect', 'vercel', 'demo'], 'TRAFFIC_VERCEL_PROJECT_ID_REQUIRED', '--project-id is required'],
    [['traffic', 'connect', 'vercel', 'demo', '--project-id', 'prj_1'], 'TRAFFIC_VERCEL_TEAM_ID_REQUIRED', '--team-id is required'],
    [['traffic', 'activate', 'demo'], 'TRAFFIC_SOURCE_REQUIRED', '--source <id> is required'],
    [['traffic', 'sync', 'demo'], 'TRAFFIC_SOURCE_REQUIRED', '--source <id> is required'],
    [['traffic', 'backfill', 'demo'], 'TRAFFIC_SOURCE_REQUIRED', '--source <id> is required'],
    [['traffic', 'reset', 'demo', '--advance-to-now'], 'TRAFFIC_SOURCE_REQUIRED', '--source <id> is required'],
    [['traffic', 'declare-gap', 'demo'], 'TRAFFIC_SOURCE_REQUIRED', '--source <id> is required'],
    [['ga', 'connect', 'demo'], 'GA_PROPERTY_ID_REQUIRED', 'Property ID is required (pass --property-id)'],
  ])('%j exits 1 with %s', async (args, code, message) => {
    const result = await refusal(args)

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.code).toBe(code)
    expect(result.message).toBe(message)
    expect(result.details).toMatchObject({ project: 'demo' })
  })

  it('names one next step for a missing --source, with the project filled in', async () => {
    for (const command of ['activate', 'sync', 'backfill', 'reset', 'declare-gap']) {
      const result = await invokeCli(['traffic', command, 'my project', '--format', 'text'])

      expect(result.exitCode).toBe(1)
      expect(result.stderr).toContain("Error: --source <id> is required. List this project's sources with `canonry traffic sources 'my project'`.")
    }
  })
})

describe('refusals from the command modules are user errors', () => {
  it('refuses visibility-compare without both months', async () => {
    const result = await refusal(['visibility-compare', 'demo', '--from', '2026-10'])

    expect(result.exitCode).toBe(1)
    expect(result.code).toBe('CLI_USAGE_ERROR')
    expect(result.message).toBe('visibility-compare requires --from <YYYY-MM> and --to <YYYY-MM>')
  })

  it.each([
    [['gbp', 'posts', 'list', 'demo'], 'Exact --account and --location are required.'],
    [['gbp', 'posts', 'get', 'demo'], 'An exact --post resource is required.'],
    [['gbp', 'posts', 'attempt', 'demo', '--attempt', 'a1'], 'Exact --attempt and --package identities are required.'],
    [['gbp', 'posts', 'create', 'demo'], 'An exact approved --request JSON file is required.'],
    [['gbp', 'reviews', 'live', 'demo', '--account', 'accounts/1'], 'Exact --account and --location are required.'],
  ])('%j exits 1 with the validation error it threw', async (args, message) => {
    const result = await refusal(args)

    expect(result.exitCode).toBe(1)
    expect(result.code).toBe('VALIDATION_ERROR')
    expect(result.message).toBe(message)
  })
})

describe('exit codes follow whose mistake an error is', () => {
  it('maps every kind of error a command throws', () => {
    expect(exitCodeFor(usageError('Error: bad flag'))).toBe(1)
    expect(exitCodeFor(new CliError({ code: 'X', message: 'x' }))).toBe(1)
    expect(exitCodeFor(systemError('timed out'))).toBe(2)
    expect(exitCodeFor(validationError('bad input'))).toBe(1)
    expect(exitCodeFor(notFound('Project', 'demo'))).toBe(1)
    expect(exitCodeFor(providerError('upstream failed'))).toBe(2)
    expect(exitCodeFor(internalError('broken'))).toBe(2)
    expect(exitCodeFor(new Error('boom'))).toBe(2)
    expect(exitCodeFor('not an error')).toBe(2)
  })

  it('prints an AppError with its own code and details', () => {
    const lines: string[] = []
    const original = console.error
    console.error = (...parts: unknown[]) => { lines.push(parts.join(' ')) }
    try {
      printCliError(notFound('Project', 'demo'), 'json')
    } finally {
      console.error = original
    }
    expect(JSON.parse(lines.join('\n'))).toEqual({ error: { code: 'NOT_FOUND', message: "Project 'demo' not found" } })
  })
})

describe('invalid option values are user errors', () => {
  it('refuses an unknown --delivery-mode', async () => {
    const result = await refusal(['traffic', 'connect', 'cloudflare', 'demo', '--delivery-mode', 'push'])

    expect(result.exitCode).toBe(1)
    expect(result.code).toBe('CLI_USAGE_ERROR')
    expect(result.message).toBe('--delivery-mode must be direct-push or queue-pull')
    expect(result.details).toEqual({ command: 'traffic.connect.cloudflare', option: 'delivery-mode', value: 'push' })
  })

  it('refuses an unknown --query-class', async () => {
    const result = await refusal(['visibility-stats', 'demo', '--query-class', 'brand'])

    expect(result.exitCode).toBe(1)
    expect(result.code).toBe('CLI_USAGE_ERROR')
    expect(result.message).toBe('--query-class must be "branded" or "non-brand" (got "brand")')
    expect(result.details).toEqual({ command: 'visibility-stats', option: 'query-class', value: 'brand' })
  })
})
