import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { apiKeys, createClient, migrate, projects, schedules } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { invokeCli } from './cli-test-utils.js'

// The CLI's parser reads an argument that starts with `-` as options, however
// the shell quotes it, and every command the doctor prints puts the project
// name first, before the options. These run the real CLI against a listening
// server: the API refuses such a name, and a project stored with one before is
// named after `--`, the end of the options.

const ENV_KEYS = ['CANONRY_CONFIG_DIR', 'CANONRY_TELEMETRY_DISABLED', 'CI'] as const

describe('a project name that starts with "-"', () => {
  let tmpDir: string
  let db: ReturnType<typeof createClient>
  let close: () => Promise<void>
  let savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>>

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-leading-dash-'))
    savedEnv = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))
    process.env.CANONRY_CONFIG_DIR = tmpDir
    process.env.CANONRY_TELEMETRY_DISABLED = '1'
    process.env.CI = '1'

    const dbPath = path.join(tmpDir, 'data.db')
    db = createClient(dbPath)
    migrate(db)
    const apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name: 'test',
      keyHash: crypto.createHash('sha256').update(apiKey).digest('hex'),
      keyPrefix: apiKey.slice(0, 8),
      createdAt: new Date().toISOString(),
    }).run()

    const config = { apiUrl: 'http://localhost:0', database: dbPath, apiKey, providers: {} }
    const app = await createServer({ config: config as Parameters<typeof createServer>[0]['config'], db, logger: false })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const address = app.server.address()
    config.apiUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
    fs.writeFileSync(path.join(tmpDir, 'config.yaml'), JSON.stringify(config), 'utf-8')
    close = () => app.close()
  })

  afterEach(async () => {
    await close()
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('is refused when the CLI would create a project with it', async () => {
    // `--` ends the options, so the name reaches the API as given.
    const refused = await invokeCli(['project', 'create', '--domain', 'acme.example', '--format', 'json', '--', '-acme'])
    expect(refused.exitCode).toBe(1)
    expect(JSON.parse(refused.stderr)).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'name-leading-dash', name: '-acme' } } })
    expect(db.select().from(projects).all()).toEqual([])

    // Control: the same command creates the project without the dash.
    const created = await invokeCli(['project', 'create', '--domain', 'acme.example', '--format', 'json', '--', 'acme'])
    expect(created.exitCode, created.stderr).toBeUndefined()
    expect(db.select().from(projects).all().map(row => row.name)).toEqual(['acme'])
  })

  it('names a project stored with it before only after `--`, not where the doctor prints it', async () => {
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'legacy', name: '-legacy', displayName: 'Legacy', canonicalDomain: 'legacy.example', country: 'US', language: 'en', providers: [], createdAt: now, updatedAt: now,
    }).run()
    // A cron the scheduler cannot read, so the schedule check prints a pause.
    db.insert(schedules).values({
      id: 'legacy-schedule', projectId: 'legacy', kind: 'answer-visibility', cronExpr: '5/15 * * * *', timezone: 'UTC', recurrence: null,
      enabled: true, enabledAt: now, providers: [], createdAt: now, updatedAt: now,
    }).run()

    const doctor = await invokeCli(['doctor', '--project=-legacy', '--check', 'schedules.cron.runnable', '--format', 'json'])
    expect(doctor.exitCode, doctor.stderr).toBeUndefined()
    const report = JSON.parse(doctor.stdout) as { checks: Array<{ id: string; remediation?: string }> }
    const remediation = report.checks.find(check => check.id === 'schedules.cron.runnable')?.remediation ?? ''
    const pause = /`(canonry schedule disable [^`]+)`/.exec(remediation)?.[1]
    expect(pause).toBe('canonry schedule disable -legacy --kind answer-visibility')

    // As printed, the parser reads the name as options.
    const asPrinted = await invokeCli([...pause!.split(' ').slice(1), '--format', 'json'])
    expect(asPrinted.exitCode).toBe(1)
    expect(JSON.parse(asPrinted.stderr)).toMatchObject({ error: { code: 'CLI_USAGE_ERROR', message: expect.stringContaining("Unknown option '-l'") } })
    expect(db.select().from(schedules).where(eq(schedules.id, 'legacy-schedule')).get()?.enabled).toBe(true)

    // The same command with the options first and the name after `--` runs.
    const reordered = await invokeCli(['schedule', 'disable', '--kind', 'answer-visibility', '--', '-legacy'])
    expect(reordered.exitCode, reordered.stderr).toBeUndefined()
    expect(db.select().from(schedules).where(eq(schedules.id, 'legacy-schedule')).get()?.enabled).toBe(false)
  })
})
