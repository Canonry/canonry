import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects } from '@canonry/canonry-db'

import { bingRedirectUri } from '../src/bing-config.js'
import { createServer, resolveGooglePublicUrl } from '../src/server.js'

describe('resolveGooglePublicUrl', () => {
  let tmpDir: string | undefined

  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
    tmpDir = undefined
  })

  it('keeps an explicit publicUrl unchanged', () => {
    expect(resolveGooglePublicUrl({
      apiUrl: 'http://localhost:4100',
      publicUrl: 'https://canonry.example.com/app',
    })).toBe('https://canonry.example.com/app')
  })

  it('infers a localhost publicUrl from loopback apiUrl and serve port', () => {
    expect(resolveGooglePublicUrl({
      apiUrl: 'http://127.0.0.1:4100',
      port: 5555,
    })).toBe('http://localhost:5555')
  })

  it('includes a configured basePath when the apiUrl has no path', () => {
    expect(resolveGooglePublicUrl({
      apiUrl: 'http://localhost:4100',
    }, '/canonry/')).toBe('http://localhost:4100/canonry')
  })

  it('includes the apiUrl path when present', () => {
    expect(resolveGooglePublicUrl({
      apiUrl: 'http://localhost:4100/canonry',
    }, '/ignored/')).toBe('http://localhost:4100/canonry')
  })

  it('does not infer a publicUrl for remote or unusable local URLs', () => {
    expect(resolveGooglePublicUrl({ apiUrl: 'https://api.example.com' })).toBeUndefined()
    expect(resolveGooglePublicUrl({ apiUrl: 'http://localhost:0' })).toBeUndefined()
  })

  it('gives Bing a name for this machine that is not a loopback address, and any other address as it is', () => {
    for (const [publicUrl, redirectUri] of [
      ['http://localhost:4100', 'http://canonry.localhost:4100/api/v1/bing/callback'],
      ['http://127.0.0.1:4100/canonry/', 'http://canonry.localhost:4100/canonry/api/v1/bing/callback'],
      ['http://[::1]:4100', 'http://canonry.localhost:4100/api/v1/bing/callback'],
      ['https://canonry.example.com/app', 'https://canonry.example.com/app/api/v1/bing/callback'],
      // Nobody could come back to these.
      [undefined, undefined],
      ['canonry.example.com', undefined],
      ['ftp://canonry.example.com', undefined],
      ['https://user:secret@canonry.example.com', undefined],
      ['https://canonry.example.com/?team=a', undefined],
    ]) {
      expect(bingRedirectUri(publicUrl), publicUrl).toBe(redirectUri)
    }
  })

  it('hands the inferred localhost publicUrl to the Google and Bing connect routes', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-google-public-url-'))
    const dbPath = path.join(tmpDir, 'test.db')
    const db = createTestDatabase(dbPath)

    const apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: 'key_1',
      name: 'test',
      keyHash: crypto.createHash('sha256').update(apiKey).digest('hex'),
      keyPrefix: apiKey.slice(0, 12),
      scopes: ['*'],
      createdAt: new Date().toISOString(),
    }).run()

    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'p1',
      name: 'testproj',
      displayName: 'Test Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    const app = await createServer({
      config: {
        apiUrl: 'http://127.0.0.1:4100',
        port: 5555,
        database: dbPath,
        apiKey,
        providers: {},
        google: {
          clientId: 'test-client-id',
          clientSecret: 'test-client-secret',
          connections: [],
        },
        bing: { clientId: 'bing-client-id', clientSecret: 'bing-client-secret' },
      },
      db,
      logger: false,
    })

    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/projects/testproj/google/connect',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { type: 'gsc' },
      })

      expect(res.statusCode).toBe(200)
      const body = res.json() as { authUrl: string; redirectUri: string }
      expect(body.redirectUri).toBe('http://localhost:5555/api/v1/google/callback')
      expect(body.authUrl).toContain(encodeURIComponent('http://localhost:5555/api/v1/google/callback'))

      const bing = await app.inject({
        method: 'POST',
        url: '/api/v1/projects/testproj/bing/oauth/connect',
        headers: { authorization: `Bearer ${apiKey}` },
      })
      expect(bing.statusCode).toBe(200)
      expect(bing.json<{ redirectUri: string }>().redirectUri).toBe('http://canonry.localhost:5555/api/v1/bing/callback')
    } finally {
      await app.close()
      db.$client.close()
    }
  })
})
