import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { dashboardSessions } from '@canonry/canonry-db'

import {
  LOCAL_LOOKING,
  PUBLIC_HOST,
  SETUP_URL,
  PASSWORD,
  DEFAULT_KEY_ID,
  ROOT_KEY_REQUIRED,
  SERVER_KEY_MISSING,
  app,
  db,
  tmpDir,
  buildServer,
  setup,
  loseRootKey,
  expectRefusedWithoutWrites,
  sessionKey,
  setupAuditEntries,
  useFirstRunInstall,
  type InjectHeaders,
  type SetupRequestCase,
  type ConfiguredAccessCase,
} from './session-setup-fixture.js'

// Setting the first dashboard password is root. On a loopback bind, a request made
// directly on this machine may do it without the root key; anything less direct may not.
describe('first-run POST /session/setup authority', () => {
  useFirstRunInstall()

  describe('on a loopback bind', () => {
    // Each case changes one thing about an otherwise direct local request, on a
    // server whose config names no other way in.
    const indirect: SetupRequestCase[] = [
      { name: 'Host is a LAN address', headers: { host: '192.168.1.10:4100' } },
      { name: 'X-Forwarded-For is present', headers: { host: '127.0.0.1:4100', 'x-forwarded-for': '203.0.113.9' } },
      // A trusted proxy would turn this into a loopback `request.ip`; the header alone refuses it.
      { name: 'X-Forwarded-For names a loopback client', headers: { host: '127.0.0.1:4100', 'x-forwarded-for': '127.0.0.1' } },
      { name: 'Forwarded is present', headers: { host: '127.0.0.1:4100', forwarded: 'for=203.0.113.9;proto=https' } },
      { name: 'X-Forwarded-Host is present', headers: { ...LOCAL_LOOKING, 'x-forwarded-host': PUBLIC_HOST } },
      { name: 'X-Forwarded-Proto is present', headers: { ...LOCAL_LOOKING, 'x-forwarded-proto': 'https' } },
      // Any other X-Forwarded-* header, named in the code or not. A proxy may add only one.
      { name: 'X-Forwarded-Prefix is present', headers: { ...LOCAL_LOOKING, 'x-forwarded-prefix': '/canonry' } },
      { name: 'X-Forwarded-Port is present', headers: { ...LOCAL_LOOKING, 'x-forwarded-port': '443' } },
      { name: 'X-Real-IP is present', headers: { ...LOCAL_LOOKING, 'x-real-ip': '203.0.113.9' } },
      { name: 'Via is present', headers: { ...LOCAL_LOOKING, via: '1.1 edge-proxy' } },
      { name: 'CF-Connecting-IP is present', headers: { ...LOCAL_LOOKING, 'cf-connecting-ip': '203.0.113.9' } },
      { name: 'True-Client-IP is present', headers: { ...LOCAL_LOOKING, 'true-client-ip': '203.0.113.9' } },
      { name: 'the socket peer is not loopback', headers: { host: '127.0.0.1:4100' }, remoteAddress: '203.0.113.9' },
    ]

    it('denies indirect requests without side effects and accepts each with the root key', async () => {
      const { config, rootKey } = await buildServer('127.0.0.1')
      for (const { name, headers, remoteAddress } of indirect) {
        const refused = await setup(headers, remoteAddress)
        expectRefusedWithoutWrites(refused, config, ROOT_KEY_REQUIRED, name)

        // The positive control writes a session, an audit entry and a password.
        // Reset all three before trying the next path against the same listener.
        db!.$client.exec('SAVEPOINT first_run')
        const accepted = await setup({ ...headers, authorization: `Bearer ${rootKey}` }, remoteAddress)
        expect(accepted.statusCode, name).toBe(200)
        expect(await sessionKey(accepted, headers)).toMatchObject({ id: DEFAULT_KEY_ID })
        db!.$client.exec('ROLLBACK TO first_run; RELEASE first_run')
        delete config.dashboardPasswordHash
        fs.unlinkSync(path.join(tmpDir, 'config.yaml'))
      }
    })

    it.each<SetupRequestCase & ConfiguredAccessCase>([
      { name: '127.0.0.1', headers: { host: '127.0.0.1:4100' } },
      { name: 'IPv6 loopback with proxy trust disabled', headers: { host: '[::1]:4100' }, remoteAddress: '::1', trustProxy: 'false' },
      { name: 'an IPv4-mapped loopback peer', headers: LOCAL_LOOKING, remoteAddress: '::ffff:127.0.0.1' },
      // Loopback URLs and a disabled proxy setting name no other way in.
      {
        name: 'localhost with loopback apiUrl and publicUrl',
        headers: LOCAL_LOOKING,
        configPatch: { apiUrl: 'http://127.0.0.1:4100', publicUrl: 'http://localhost:4100/canonry/' },
      },
    ])('lets a direct request to $name set the password without a key', async ({ headers, remoteAddress, configPatch, trustProxy }) => {
      if (trustProxy) vi.stubEnv('CANONRY_TRUST_PROXY', trustProxy)
      const { config, rootKey } = await buildServer('127.0.0.1', configPatch)

      const accepted = await setup(headers, remoteAddress)
      expect(accepted.statusCode).toBe(200)
      expect(accepted.json()).toEqual({ authenticated: true })
      expect(config.dashboardPasswordHash).toMatch(/^scrypt\$1\$/)
      expect(await sessionKey(accepted, headers)).toMatchObject({ id: DEFAULT_KEY_ID, scopes: ['*'], projectId: null })
      expect(await setupAuditEntries(rootKey)).toEqual([expect.objectContaining({
        actor: `api-key:${DEFAULT_KEY_ID}`,
        credentialId: null,
        diff: { authorizedBy: 'local-request' },
      })])
    })

    // `inject` fakes the socket; this proves the gate reads a real one.
    it('applies the same rule over a real loopback socket', async () => {
      const { config } = await buildServer('127.0.0.1')
      const address = await app!.listen({ port: 0, host: '127.0.0.1' })
      const { port } = new URL(address)
      const post = (headers: InjectHeaders) => new Promise<{ status: number; setCookie: string[] }>((resolve, reject) => {
        const body = JSON.stringify({ password: PASSWORD })
        const request = http.request({
          host: '127.0.0.1', port: Number(port), method: 'POST', path: SETUP_URL,
          headers: { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
        }, (response) => {
          response.resume()
          response.on('end', () => resolve({ status: response.statusCode ?? 0, setCookie: response.headers['set-cookie'] ?? [] }))
        })
        request.on('error', reject)
        request.end(body)
      })

      const proxied = await post({ host: `127.0.0.1:${port}`, 'x-forwarded-for': '203.0.113.9' })
      expect(proxied).toEqual({ status: 401, setCookie: [] })
      expect(config.dashboardPasswordHash).toBeUndefined()

      const direct = await post({ host: `127.0.0.1:${port}` })
      expect(direct.status).toBe(200)
      expect(direct.setCookie).toEqual([expect.stringMatching(/^canonry_session=/)])
      expect(config.dashboardPasswordHash).toMatch(/^scrypt\$1\$/)
    })

    // A bare nginx `proxy_pass http://127.0.0.1:<port>;` talks HTTP/1.0 to
    // Canonry, sets Host to that upstream, and adds no forwarding header, so
    // every remote visitor arrives exactly like this. `http.request` always
    // speaks HTTP/1.1, so this writes the request by hand.
    it('requires the root key for an HTTP/1.0 request, as nginx sends upstream by default', async () => {
      const { config, rootKey } = await buildServer('127.0.0.1')
      const address = await app!.listen({ port: 0, host: '127.0.0.1' })
      const { port } = new URL(address)
      const postHttp10 = (authorization?: string) => new Promise<{ status: number; setsCookie: boolean }>((resolve, reject) => {
        const body = JSON.stringify({ password: PASSWORD })
        const socket = net.connect(Number(port), '127.0.0.1')
        let raw = ''
        socket.setEncoding('utf8')
        socket.on('data', (chunk: string) => { raw += chunk })
        // Without keep-alive, the server closes an HTTP/1.0 connection after the response.
        socket.on('end', () => resolve({
          status: Number(raw.split(' ')[1]),
          setsCookie: /^set-cookie:/im.test(raw.split('\r\n\r\n')[0] ?? ''),
        }))
        socket.on('error', reject)
        socket.write([
          `POST ${SETUP_URL} HTTP/1.0`,
          `Host: 127.0.0.1:${port}`,
          'Connection: close',
          'Content-Type: application/json',
          `Content-Length: ${Buffer.byteLength(body)}`,
          ...(authorization ? [`Authorization: ${authorization}`] : []),
          '',
          body,
        ].join('\r\n'))
      })

      expect(await postHttp10()).toEqual({ status: 401, setsCookie: false })
      expect(config.dashboardPasswordHash).toBeUndefined()
      expect(fs.existsSync(path.join(tmpDir, 'config.yaml'))).toBe(false)
      expect(db!.select().from(dashboardSessions).all()).toEqual([])

      expect(await postHttp10(`Bearer ${rootKey}`)).toEqual({ status: 200, setsCookie: true })
      expect(config.dashboardPasswordHash).toMatch(/^scrypt\$1\$/)
    })

    it.each(['revoked', 'deleted'] as const)('refuses a direct request when the root key is %s, writing nothing', async (state) => {
      const { config, rootKey } = await buildServer('127.0.0.1')
      await loseRootKey(state, rootKey)

      const refused = await setup({ host: '127.0.0.1:4100' })
      expectRefusedWithoutWrites(refused, config, SERVER_KEY_MISSING)
    })
  })
})
