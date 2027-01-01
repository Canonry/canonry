import { describe, expect, it, vi } from 'vitest'

import {
  LOCAL_LOOKING,
  PUBLIC_HOST,
  SETUP_URL,
  DEFAULT_KEY_ID,
  ROOT_KEY_REQUIRED,
  buildServer,
  setup,
  expectRefusedWithoutWrites,
  sessionKey,
  useFirstRunInstall,
  type ConfiguredAccessCase,
} from './session-setup-fixture.js'

describe('first-run POST /session/setup authority', () => {
  useFirstRunInstall()

  describe('on a loopback bind with another way in', () => {
    // Host is whatever the client sent, and a proxy or TCP forwarder that adds
    // no forwarding header delivers a remote visitor's `Host: localhost` over
    // loopback. Config that names another way in therefore turns keyless setup
    // off, for requests that look local too.
    it.each<ConfiguredAccessCase>([
      { name: 'publicUrl names an external host', configPatch: { publicUrl: `https://${PUBLIC_HOST}` } },
      { name: 'publicUrl names an external sub-path', configPatch: { publicUrl: `https://${PUBLIC_HOST}/canonry/` } },
      { name: 'apiUrl names an external host', configPatch: { apiUrl: `https://${PUBLIC_HOST}` } },
      { name: 'publicUrl names a LAN address', configPatch: { publicUrl: 'http://192.168.1.10:4100' } },
      { name: 'publicUrl cannot be parsed', configPatch: { publicUrl: 'canonry example' } },
      { name: 'CANONRY_TRUST_PROXY trusts every hop', trustProxy: 'true' },
      { name: 'CANONRY_TRUST_PROXY trusts a CIDR and an address', trustProxy: '127.0.0.0/8,127.0.0.1' },
    ])('requires the root key for a local-looking request when $name', async ({ configPatch, trustProxy }) => {
      if (trustProxy) vi.stubEnv('CANONRY_TRUST_PROXY', trustProxy)
      const { config, rootKey } = await buildServer('127.0.0.1', configPatch)

      expectRefusedWithoutWrites(await setup(LOCAL_LOOKING), config, ROOT_KEY_REQUIRED)

      const accepted = await setup({ ...LOCAL_LOOKING, authorization: `Bearer ${rootKey}` })
      expect(accepted.statusCode).toBe(200)
      expect(await sessionKey(accepted, LOCAL_LOOKING)).toMatchObject({ id: DEFAULT_KEY_ID })
    })

    // A base path serves Canonry under a prefix for a reverse proxy to
    // forward, so it names another way in, like an external publicUrl.
    it.each<ConfiguredAccessCase & { basePathEnv?: string }>([
      { name: 'basePath', configPatch: { basePath: '/canonry/' } },
      { name: 'CANONRY_BASE_PATH', basePathEnv: 'canonry' },
    ])('requires the root key for a local-looking request when $name sets a sub-path', async ({ configPatch, basePathEnv }) => {
      if (basePathEnv) vi.stubEnv('CANONRY_BASE_PATH', basePathEnv)
      const { config, rootKey } = await buildServer('127.0.0.1', configPatch)
      const url = `/canonry${SETUP_URL}`

      for (const headers of [LOCAL_LOOKING, { host: '127.0.0.1:4100' }]) {
        expectRefusedWithoutWrites(await setup(headers, undefined, url), config, ROOT_KEY_REQUIRED)
      }

      const accepted = await setup({ ...LOCAL_LOOKING, authorization: `Bearer ${rootKey}` }, undefined, url)
      expect(accepted.statusCode).toBe(200)
      expect(accepted.json()).toEqual({ authenticated: true })
    })
  })
})
