import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { users, type DatabaseClient } from '@canonry/canonry-db'
import { createUserSession, USER_SESSION_COOKIE_NAME } from '@canonry/canonry-api-routes'
import { googleOAuthNotConfigured, noSnapshotProvider, PROVIDER_SETUP_STEPS } from '@canonry/canonry-contracts'
import type { CanonryConfig } from '../src/config.js'
import { createServer } from '../src/server.js'

// Every env var an agent LLM key is read from, so a key on the machine running
// the suite cannot answer the agent refusal below.
const AGENT_KEY_ENV = [
  'ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'ZAI_API_KEY', 'OPENROUTER_API_KEY',
] as const

/**
 * A request that needs configuration this instance does not have is the
 * caller's to fix. Each of these reached the client as a 500 "An unexpected
 * error occurred" while its cause was a plain Error; now each answers with its
 * own code and status, and its message ends with the step that adds what is
 * missing.
 */
describe('requests that need configuration this instance lacks', () => {
  let tmpDir: string
  let db: DatabaseClient
  let app: Awaited<ReturnType<typeof createServer>>
  let apiKey: string

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-config-refusals-'))
    vi.stubEnv('CANONRY_CONFIG_DIR', tmpDir)
    vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
    for (const name of AGENT_KEY_ENV) vi.stubEnv(name, '')
    const dbPath = path.join(tmpDir, 'test.db')
    db = createTestDatabase(dbPath)
    apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    const config: CanonryConfig = { apiUrl: 'http://localhost:4100', database: dbPath, apiKey, providers: {} }
    app = await createServer({ config, db, logger: false })
    const created = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/acme',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { displayName: 'Acme', canonicalDomain: 'acme.example.com', country: 'US', language: 'en' },
    })
    expect(created.statusCode).toBe(201)
  })

  afterEach(async () => {
    await app.close()
    vi.unstubAllEnvs()
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function post(url: string, payload: unknown, headers: Record<string, string> = { authorization: `Bearer ${apiKey}` }) {
    return app.inject({ method: 'POST', url, headers, payload: payload as Record<string, unknown> })
  }

  it('a snapshot with no answer provider is NO_PROVIDER, naming the command that adds one', async () => {
    const res = await post('/api/v1/snapshot', { companyName: 'Acme', domain: 'acme.example.com', queries: ['best widgets'] })
    expect(res.statusCode).toBe(503)
    expect(res.json()).toEqual(noSnapshotProvider().toJSON())
    expect(res.json().error.message).toContain('`canonry settings provider <name> --api-key <key>`')
  })

  it('a browser screenshot with no Chrome connected names how to connect it', async () => {
    const res = await post('/api/v1/cdp/screenshot', { query: 'best widgets' })
    expect(res.statusCode).toBe(400)
    const { error } = res.json()
    expect(error.code).toBe('INTEGRATION_NOT_CONNECTED')
    expect(error.message).toMatch(/^ChatGPT in Chrome is not connected\. Start Chrome with --remote-debugging-port=9222 /)
    expect(error.message).toMatch(/Connect Chrome in Settings\. From the CLI: `canonry cdp connect`, then restart the server\.$/)
    expect(error.details).toMatchObject({ reason: 'integration-not-connected', integration: 'cdp' })
  })

  it('generating queries with a provider that has no key names the command that adds one', async () => {
    const res = await post('/api/v1/projects/acme/queries/generate', { provider: 'gemini' })
    expect(res.statusCode).toBe(400)
    expect(res.json().error).toEqual({
      code: 'VALIDATION_ERROR',
      message: `Provider "gemini" is not configured. ${PROVIDER_SETUP_STEPS}`,
      details: { reason: 'provider-not-configured', provider: 'gemini', remediation: PROVIDER_SETUP_STEPS },
    })
  })

  it('an agent turn with no agent LLM key is MISSING_DEPENDENCY, naming where to add one', async () => {
    const res = await post('/api/v1/projects/acme/agent/prompt', { prompt: 'How is Acme doing?' })
    expect(res.statusCode).toBe(422)
    const { error } = res.json()
    expect(error.code).toBe('MISSING_DEPENDENCY')
    expect(error.message).toMatch(/^No agent LLM provider configured\. Add an API key for one of: .+ in ~\/\.canonry\/config\.yaml, or export .*ANTHROPIC_API_KEY/)
    expect(error.details).toEqual({ reason: 'agent-provider-not-configured' })
  })

  it('a Tag Manager connection with no Google OAuth client names the settings command', async () => {
    const userId = crypto.randomUUID()
    db.insert(users).values({
      id: userId, name: 'owner', nameKey: 'owner', passwordHash: 'scrypt$1$AAAA$AAAA', role: 'admin',
      createdAt: new Date().toISOString(),
    }).run()
    // Google Marketing OAuth starts only from a signed-in browser.
    const res = await post('/api/v1/projects/acme/gtm/oauth/connect', { provider: 'gtm' }, {
      cookie: `${USER_SESSION_COOKIE_NAME}=${createUserSession(db, userId)}`,
      origin: 'http://localhost:4100',
      host: 'localhost:4100',
    })
    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual(googleOAuthNotConfigured(null).toJSON())
    expect(res.json().error.message).toContain('`canonry settings google --client-id <id> --client-secret <secret>')
  })
})
