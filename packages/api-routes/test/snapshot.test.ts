import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import type { ApiRoutesOptions } from '../src/index.js'
import { validationError } from '@canonry/canonry-contracts'
import { hashApiKey } from '../src/auth.js'

function buildApp(opts: Partial<Omit<ApiRoutesOptions, 'db'>> = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-routes-snapshot-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))

  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, ...opts })
  return { app, tmpDir, db }
}

const SNAPSHOT_FIXTURE = {
  companyName: 'Acme Corp',
  domain: 'acme.example.com',
  homepageUrl: 'https://acme.example.com',
  generatedAt: '2026-03-29T12:00:00.000Z',
  queries: ['best enterprise widget provider'],
  competitors: ['widgetco.com'],
  profile: {
    industry: 'Manufacturing',
    summary: 'Acme Corp sells enterprise widget manufacturing services.',
    services: ['Widget manufacturing'],
    categoryTerms: ['enterprise widgets'],
  },
  audit: {
    url: 'https://acme.example.com',
    finalUrl: 'https://acme.example.com',
    auditedAt: '2026-03-29T12:00:00.000Z',
    overallScore: 58,
    overallGrade: 'D+',
    summary: 'Overall grade D+ with weak schema completeness.',
    factors: [],
  },
  queryResults: [
    {
      query: 'best enterprise widget provider',
      providerResults: [
        {
          provider: 'openai',
          displayName: 'OpenAI',
          model: 'gpt-5.4',
          mentioned: false,
          cited: false,
          describedAccurately: 'not-mentioned',
          accuracyNotes: null,
          incorrectClaims: [],
          recommendedCompetitors: ['widgetco.com'],
          citedDomains: ['widgetco.com'],
          groundingSources: [],
          searchQueries: ['best enterprise widget provider'],
          answerText: 'WidgetCo is a strong option.',
          error: null,
        },
      ],
    },
  ],
  summary: {
    totalQueries: 1,
    totalProviders: 1,
    totalComparisons: 1,
    mentionCount: 0,
    citationCount: 0,
    topCompetitors: [{ name: 'widgetco.com', count: 1 }],
    visibilityGap: 'Acme Corp was not mentioned in any provider responses.',
    whatThisMeans: ['Competitors are winning category queries.'],
    recommendedActions: ['Improve schema completeness.'],
  },
}

describe('snapshot routes', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string

  beforeAll(async () => {
    const ctx = buildApp({
      onSnapshotRequested: async () => SNAPSHOT_FIXTURE,
    })
    app = ctx.app
    tmpDir = ctx.tmpDir
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('POST /api/v1/snapshot returns a structured report', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/snapshot',
      payload: {
        companyName: 'Acme Corp',
        domain: 'acme.example.com',
      },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as typeof SNAPSHOT_FIXTURE
    expect(body.companyName).toBe('Acme Corp')
    expect(body.audit.overallScore).toBe(58)
    expect(body.queryResults[0]?.providerResults[0]?.recommendedCompetitors).toEqual(['widgetco.com'])
  })

  it('POST /api/v1/snapshot validates the payload', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/snapshot',
      payload: {
        companyName: '',
        domain: '',
      },
    })

    expect(res.statusCode).toBe(400)
    const body = res.json() as {
      error: {
        code: string
        details: { issues: Array<{ path: string }> }
      }
    }
    expect(body.error.code).toBe('VALIDATION_ERROR')
    expect(body.error.details.issues.map(issue => issue.path)).toEqual(['companyName', 'domain'])
  })

  it('POST /api/v1/snapshot accepts legacy phrases as queries', async () => {
    const ctx = buildApp({
      onSnapshotRequested: async (input) => {
        expect(input.queries).toEqual(['best enterprise widget provider'])
        return SNAPSHOT_FIXTURE
      },
    })
    await ctx.app.ready()

    try {
      const res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/snapshot',
        payload: {
          companyName: 'Acme Corp',
          domain: 'acme.example.com',
          phrases: ['best enterprise widget provider'],
        },
      })

      expect(res.statusCode).toBe(200)
    } finally {
      await ctx.app.close()
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
    }
  })

  it.each([
    { providerMode: 'invalid' }, { providers: [] }, { providers: [' '] }, { providers: 'openai' },
  ])('rejects malformed provider selection without invoking providers: %j', async selection => {
    const onSnapshotRequested = vi.fn()
    const ctx = buildApp({ onSnapshotRequested })
    try {
      const res = await ctx.app.inject({ method: 'POST', url: '/api/v1/snapshot', payload: {
        companyName: 'Acme', domain: 'acme.example.com', ...selection,
      } })
      expect(res.statusCode).toBe(400)
      expect(onSnapshotRequested).not.toHaveBeenCalled()
    } finally {
      await ctx.app.close()
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
    }
  })

  it('forwards selection and preserves runtime provider validation errors as 400', async () => {
    const onSnapshotRequested = vi.fn().mockRejectedValue(validationError('Snapshot provider "missing" is not configured'))
    const ctx = buildApp({ onSnapshotRequested })
    try {
      const res = await ctx.app.inject({ method: 'POST', url: '/api/v1/snapshot', payload: {
        companyName: 'Acme', domain: 'acme.example.com', providers: ['missing'], providerMode: 'api',
      } })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: 'Snapshot provider "missing" is not configured' } })
      expect(onSnapshotRequested).toHaveBeenCalledWith(expect.objectContaining({ providers: ['missing'], providerMode: 'api' }))
    } finally {
      await ctx.app.close()
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
    }
  })

  it.each([['read'], ['research.run']])('does not let %s credentials spend snapshot quota', async scope => {
    const onSnapshotRequested = vi.fn()
    const ctx = buildApp({ skipAuth: false, onSnapshotRequested })
    const key = 'cnry_snapshot_restricted_test'
    ctx.db.insert(apiKeys).values({
      id: 'restricted', name: 'restricted', keyHash: hashApiKey(key),
      keyPrefix: key.slice(0, 9), scopes: [scope], createdAt: new Date().toISOString(),
    }).run()
    try {
      const res = await ctx.app.inject({ method: 'POST', url: '/api/v1/snapshot',
        headers: { authorization: `Bearer ${key}` },
        payload: { companyName: 'Acme', domain: 'acme.example.com', providerMode: 'api' },
      })
      expect(res.statusCode).toBe(403)
      expect(onSnapshotRequested).not.toHaveBeenCalled()
    } finally {
      await ctx.app.close()
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
    }
  })

  it.each([
    { scopes: ['read', 'write'], status: 403 },
    { scopes: ['read', 'write', 'settings.write'], status: 200 },
    { scopes: ['*'], status: 200 },
  ])('requires model authority for routed snapshot selection with $scopes', async ({ scopes, status }) => {
    const onSnapshotRequested = vi.fn().mockResolvedValue(SNAPSHOT_FIXTURE)
    const ctx = buildApp({ skipAuth: false, onSnapshotRequested })
    const key = 'cnry_snapshot_route_authority'
    ctx.db.insert(apiKeys).values({
      id: 'route-authority', name: 'route-authority', keyHash: hashApiKey(key),
      keyPrefix: key.slice(0, 9), scopes, createdAt: new Date().toISOString(),
    }).run()
    try {
      const result = await ctx.app.inject({ method: 'POST', url: '/api/v1/snapshot',
        headers: { authorization: `Bearer ${key}` },
        payload: { companyName: 'Acme', domain: 'acme.example.com', queries: ['best widgets'], providers: ['openrouter:google/gemini-2.5-flash'] },
      })
      expect(result.statusCode, result.body).toBe(status)
      if (status === 403) {
        expect(result.json().error.message).toContain('settings.write')
        expect(onSnapshotRequested).not.toHaveBeenCalled()
      } else {
        expect(onSnapshotRequested).toHaveBeenCalledWith(expect.objectContaining({ providers: ['openrouter:google/gemini-2.5-flash'] }))
      }
    } finally {
      await ctx.app.close()
      ctx.db.$client.close()
      fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
    }
  })

  it('POST /api/v1/snapshot returns 501 when the server has no snapshot implementation', async () => {
    const ctx = buildApp()
    await ctx.app.ready()

    const res = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/snapshot',
      payload: {
        companyName: 'Acme Corp',
        domain: 'acme.example.com',
      },
    })

    expect(res.statusCode).toBe(501)

    await ctx.app.close()
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
  })
})
