import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { buildProviderRunError, PROVIDER_ACCOUNT_FAILURE_STREAK, serializeRunError, type CheckResultDto } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { auditLog, projects, querySnapshots, runs } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

/**
 * A provider that keeps rejecting its key used to fail quietly: run admission
 * left it out of a project's checks after PROVIDER_ACCOUNT_FAILURE_STREAK runs,
 * and only the project page said so. The doctor check, and through it the
 * scheduled health alerts, now reports the hold and the failures before it.
 */

const AUTH = '[provider-openai] 401 Incorrect API key provided'

type Check = { errors: Array<[string, string]>; answered: string[] }
const openaiRejected: Check = { errors: [['openai', AUTH]], answered: ['claude'] }
const bothAnswered: Check = { errors: [], answered: ['claude', 'openai'] }

const closers: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

async function harness(runnable: string[] = ['claude', 'openai'], providers: string[] = ['claude', 'openai']) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-doctor-accounts-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, getRunnableProviderNames: () => runnable })
  await app.ready()
  closers.push(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  const created = await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/acme',
    payload: { displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en', providers },
  })
  expect(created.statusCode).toBe(201)
  const projectId = db.select({ id: projects.id }).from(projects).where(eq(projects.name, 'acme')).get()!.id

  /** Finished checks stored the way the job runner stores them, oldest first, one minute apart. */
  const seed = (checks: readonly Check[], newestAgoMs = 60_000) => {
    const newest = Date.now() - newestAgoMs
    checks.forEach((check, index) => {
      const runId = crypto.randomUUID()
      const createdAt = new Date(newest - (checks.length - 1 - index) * 60_000).toISOString()
      db.insert(runs).values({
        id: runId, projectId, kind: 'answer-visibility', status: check.errors.length > 0 ? 'partial' : 'completed',
        trigger: 'scheduled', createdAt, finishedAt: createdAt,
        error: check.errors.length > 0 ? serializeRunError(buildProviderRunError(check.errors)) : null,
      }).run()
      for (const provider of check.answered) {
        db.insert(querySnapshots).values({ id: crypto.randomUUID(), runId, provider, citationState: 'not-cited', createdAt }).run()
      }
    })
  }
  const doctor = async (): Promise<CheckResultDto> => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/acme/doctor?check=providers.account-failures' })
    expect(response.statusCode, response.body).toBe(200)
    return response.json<{ checks: CheckResultDto[] }>().checks[0]!
  }
  return { app, db, projectId, seed, doctor }
}

const held = () => Array.from({ length: PROVIDER_ACCOUNT_FAILURE_STREAK }, () => openaiRejected)

describe('providers.account-failures', () => {
  it('skips a project before its first finished check', async () => {
    const h = await harness()
    expect(await h.doctor()).toMatchObject({ status: 'skipped', code: 'providers.account.no-runs' })
  })

  it('warns from the first account failure in the newest check', async () => {
    const h = await harness()
    h.seed([bothAnswered, openaiRejected])
    const check = await h.doctor()
    expect(check).toMatchObject({ status: 'warn', code: 'providers.account.failing', details: { providers: { openai: 'PROVIDER_AUTH' } } })
    expect(check.summary).toContain('OpenAI (key rejected or access denied)')
    // The alert's next step names the same command as the remediation.
    expect(check.alert?.next).toBe('Save a working key with `canonry settings provider openai --api-key <key>`.')
    expect(check.remediation).toContain('`canonry settings provider <name> --api-key <key>`')
  })

  it('fails with the hold the project page shows', async () => {
    const h = await harness()
    h.seed(held())
    const admission = (await h.app.inject({ method: 'GET', url: '/api/v1/projects/acme/run-admission' })).json<{ providers: Record<string, unknown> }>()
    expect(Object.keys(admission.providers)).toEqual(['openai'])
    expect(await h.doctor()).toMatchObject({
      status: 'fail', code: 'providers.account.held', details: { refused: false, providers: admission.providers },
    })
  })

  it('names a held OpenRouter connection once, by the name its key is saved under', async () => {
    const routes = ['openrouter:anthropic/claude-sonnet-4.6', 'openrouter:google/gemini-2.5-flash']
    const h = await harness(['claude', 'openrouter'], ['claude', ...routes])
    const rejected: Check = { errors: routes.map(route => [route, '[provider-openrouter] 401 Incorrect API key provided']), answered: ['claude'] }
    h.seed(Array.from({ length: PROVIDER_ACCOUNT_FAILURE_STREAK }, () => rejected))
    const check = await h.doctor()
    // The hold itself stays per route, as the project page reads it.
    expect(check).toMatchObject({ status: 'fail', code: 'providers.account.held', details: { refused: false } })
    expect(Object.keys((check.details as { providers: Record<string, unknown> }).providers).sort()).toEqual(routes)
    expect(check.summary).toMatch(/^1 provider is left out .*: OpenRouter \(key rejected or access denied, left out until [^;]+\)\.$/)
    expect(check.alert).toMatchObject({
      label: 'OpenRouter left out of AI checks',
      next: 'Save a working key with `canonry settings provider openrouter --api-key <key>`.',
    })
  })

  it.each([
    {
      name: 'a newer check reached the provider',
      fix: (h: Awaited<ReturnType<typeof harness>>) => h.seed([bothAnswered]),
    },
    {
      name: 'a new key was saved after the failures',
      fix: (h: Awaited<ReturnType<typeof harness>>) => h.db.insert(auditLog).values({
        id: crypto.randomUUID(), projectId: h.projectId, actor: 'api', action: 'provider.updated', entityType: 'provider',
        entityId: 'openai', diff: JSON.stringify({ apiKeyRotated: true }), createdAt: new Date().toISOString(),
      }).run(),
    },
  ])('clears once $name', async ({ fix }) => {
    const h = await harness()
    // The held streak ends five minutes ago, so a newer check sorts after it.
    h.seed(held(), 5 * 60_000)
    fix(h)
    expect(await h.doctor()).toMatchObject({ status: 'ok', code: 'providers.account.ok' })
  })

  it('ignores a provider this host no longer runs', async () => {
    const h = await harness(['claude'])
    h.seed(held())
    expect(await h.doctor()).toMatchObject({ status: 'ok', code: 'providers.account.ok' })
  })
})
