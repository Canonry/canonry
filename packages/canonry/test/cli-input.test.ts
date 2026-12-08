import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CliError, exitCodeFor } from '../src/cli-error.js'
import { parseInputDocument, readInputDocument, readInputText } from '../src/cli-input.js'
import { invokeCli } from './cli-test-utils.js'

let dir: string

beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-cli-input-'))
  fs.writeFileSync(path.join(dir, 'config.yaml'), `apiUrl: http://127.0.0.1:9\ndatabase: ${path.join(dir, 'data.db')}\napiKey: cnry_cli_input\nproviders: {}\n`)
  vi.stubEnv('CANONRY_CONFIG_DIR', dir)
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  vi.stubEnv('CANONRY_NO_AUTO_SKILLS_SYNC', '1')
})

afterAll(() => {
  vi.unstubAllEnvs()
  fs.rmSync(dir, { recursive: true, force: true })
})

function refusal(fn: () => unknown): CliError {
  try {
    fn()
  } catch (error) {
    expect(error).toBeInstanceOf(CliError)
    return error as CliError
  }
  throw new Error('expected a refusal')
}

describe('input the caller names', () => {
  it('reads a file, and parses JSON and YAML documents', () => {
    const json = path.join(dir, 'doc.json')
    const yaml = path.join(dir, 'doc.yaml')
    fs.writeFileSync(json, '{"a":1}')
    fs.writeFileSync(yaml, 'a: 1\nb: [x, y]\n')
    expect(readInputText(json, 'The doc')).toBe('{"a":1}')
    expect(readInputDocument(json, 'The doc', 'json')).toEqual({ a: 1 })
    expect(readInputDocument(yaml, 'The doc', 'yaml')).toEqual({ a: 1, b: ['x', 'y'] })
  })

  it('refuses a path it cannot read with FILE_READ_ERROR and exit 1: missing, or a directory', () => {
    const missing = refusal(() => readInputText(path.join(dir, 'missing.json'), 'The doc'))
    expect(missing).toMatchObject({ code: 'FILE_READ_ERROR', exitCode: 1, details: { source: path.join(dir, 'missing.json') } })
    expect(missing.message).toMatch(/^The doc could not be read: ENOENT/)
    const directory = refusal(() => readInputDocument(dir, 'The doc', 'json'))
    expect(directory).toMatchObject({ code: 'FILE_READ_ERROR', exitCode: 1, details: { source: dir } })
    expect(directory.message).toMatch(/^The doc could not be read: EISDIR/)
    expect(exitCodeFor(directory)).toBe(1)
  })

  it('refuses JSON or YAML that does not parse with VALIDATION_ERROR and exit 1', () => {
    const json = refusal(() => parseInputDocument('{"a":', 'The doc', 'json', { source: 'doc.json' }))
    expect(json).toMatchObject({ code: 'VALIDATION_ERROR', exitCode: 1, details: { source: 'doc.json' } })
    expect(json.message).toMatch(/^The doc is not valid JSON: /)
    const yaml = refusal(() => parseInputDocument('a: [1, 2', 'The doc', 'yaml'))
    expect(yaml).toMatchObject({ code: 'VALIDATION_ERROR', exitCode: 1 })
    expect(yaml.message).toMatch(/^The doc is not valid YAML: /)
  })
})

/** The stderr error envelope of a `--format jsonl` run. */
function errorOf(stderr: string): { code: string; message: string; details?: Record<string, unknown> } {
  const line = stderr.split('\n').find(entry => entry.startsWith('{"error"'))
  expect(line, stderr).toBeDefined()
  return (JSON.parse(line!) as { error: { code: string; message: string } }).error
}

/**
 * Each of these read a file the caller named with a bare `readFileSync` or
 * `JSON.parse`, so a directory, a missing CSV or a malformed baseline reached
 * the reader as CLI_ERROR with exit 2, a failure an agent might retry.
 */
describe('commands that read a file the caller named', () => {
  it.each([
    ['query import', () => ['query', 'import', 'demo', dir]],
    ['keyword import', () => ['keyword', 'import', 'demo', dir]],
    ['competitor import', () => ['competitor', 'import', 'demo', dir]],
    ['measurement-plan groups preview', () => ['measurement-plan', 'groups', 'preview', 'demo', path.join(dir, 'missing.csv')]],
    ['discover eval', () => ['discover', 'eval', '--baseline', dir]],
  ] as const)('%s refuses a path it cannot read with FILE_READ_ERROR and exit 1', async (_name, args) => {
    const result = await invokeCli([...args(), '--format', 'jsonl'])
    expect(result.exitCode, result.stderr).toBe(1)
    expect(errorOf(result.stderr).code).toBe('FILE_READ_ERROR')
  })

  // apply reports each file's failure inside one APPLY_FAILED summary, which
  // already exited 1; the file's own error now says it could not be read.
  it('apply lists a path it cannot read as that file\'s error, under APPLY_FAILED with exit 1', async () => {
    const result = await invokeCli(['apply', dir, '--format', 'jsonl'])
    expect(result.exitCode, result.stderr).toBe(1)
    const error = errorOf(result.stderr)
    expect(error.code).toBe('APPLY_FAILED')
    expect(error.details).toMatchObject({ errorCount: 1, files: [{ filePath: dir, applied: [] }] })
    const [file] = (error.details as { files: Array<{ errors: string[] }> }).files
    expect(file.errors).toHaveLength(1)
    expect(file.errors[0].startsWith(`The config file ${dir} could not be read: EISDIR`), file.errors[0]).toBe(true)
  })

  it('discover eval refuses a baseline that is not JSON, or not a baseline, before the panel spends', async () => {
    const notJson = path.join(dir, 'not-json.json')
    const notBaseline = path.join(dir, 'not-baseline.json')
    fs.writeFileSync(notJson, '{"capturedAt": ')
    fs.writeFileSync(notBaseline, '{"capturedAt": "2026-12-01T00:00:00.000Z"}')

    const malformed = await invokeCli(['discover', 'eval', '--baseline', notJson, '--format', 'jsonl'])
    expect(malformed.exitCode).toBe(1)
    expect(errorOf(malformed.stderr)).toMatchObject({ code: 'VALIDATION_ERROR', details: { source: notJson } })
    expect(errorOf(malformed.stderr).message).toMatch(/^The discovery eval baseline is not valid JSON: /)

    const wrongShape = await invokeCli(['discover', 'eval', '--baseline', notBaseline, '--format', 'jsonl'])
    expect(wrongShape.exitCode).toBe(1)
    expect(errorOf(wrongShape.stderr)).toMatchObject({ code: 'VALIDATION_ERROR', details: { source: notBaseline } })
    expect(errorOf(wrongShape.stderr).message).toContain('scorecards')
  })
})
