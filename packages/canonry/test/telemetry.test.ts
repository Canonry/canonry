import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { parse } from 'yaml'
import { createClient, migrate, projects, runs } from '@canonry/canonry-db'
import { JobRunner } from '../src/job-runner.js'
import { ProviderRegistry } from '../src/provider-registry.js'

const tmpDir = path.join(os.tmpdir(), `canonry-telemetry-test-${crypto.randomUUID()}`)
const packageVersion = (JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version

function restoreEnvVar(name: string, original: string | undefined) {
  if (original === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = original
  }
}

function makeConfig(overrides?: Record<string, unknown>) {
  return {
    apiUrl: 'http://localhost:4100',
    database: 'test.db',
    apiKey: 'cnry_test',
    ...overrides,
  }
}

describe('telemetry', () => {
  let savedEnvVars: Record<string, string | undefined>
  const envVarsToSave = [
    'CANONRY_CONFIG_DIR',
    'CANONRY_TELEMETRY_DISABLED',
    'DO_NOT_TRACK',
    'CI',
    'CANONRY_ANONYMOUS_ID',
    'CANONRY_TELEMETRY_SOURCE',
    'CANONRY_PORT',
    'CANONRY_BASE_PATH',
  ]

  beforeEach(() => {
    savedEnvVars = {}
    for (const name of envVarsToSave) {
      savedEnvVars[name] = process.env[name]
    }
    const testDir = path.join(tmpDir, crypto.randomUUID())
    fs.mkdirSync(testDir, { recursive: true })
    process.env.CANONRY_CONFIG_DIR = testDir
    delete process.env.CANONRY_TELEMETRY_DISABLED
    delete process.env.DO_NOT_TRACK
    delete process.env.CI
    delete process.env.CANONRY_ANONYMOUS_ID
    delete process.env.CANONRY_TELEMETRY_SOURCE
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}')))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    fs.rmSync(tmpDir, { recursive: true, force: true })
    for (const name of envVarsToSave) {
      restoreEnvVar(name, savedEnvVars[name])
    }
  })

  // ── isTelemetryEnabled ──────────────────────────────────────────────

  describe('isTelemetryEnabled', () => {
    it('returns true by default (no config, no env vars)', async () => {
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      expect(isTelemetryEnabled()).toBe(true)
    })

    it('returns false when CANONRY_TELEMETRY_DISABLED=1', async () => {
      process.env.CANONRY_TELEMETRY_DISABLED = '1'
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      expect(isTelemetryEnabled()).toBe(false)
    })

    it('returns false when DO_NOT_TRACK=1', async () => {
      process.env.DO_NOT_TRACK = '1'
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      expect(isTelemetryEnabled()).toBe(false)
    })

    it('returns false when CI=true', async () => {
      process.env.CI = 'true'
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      expect(isTelemetryEnabled()).toBe(false)
    })

    it('returns false when CI=1', async () => {
      process.env.CI = '1'
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      expect(isTelemetryEnabled()).toBe(false)
    })

    it('returns false for any truthy CI value', async () => {
      process.env.CI = 'false'
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      // Any truthy CI value disables telemetry (the string "false" is truthy)
      expect(isTelemetryEnabled()).toBe(false)
    })

    it('returns false when config has telemetry: false', async () => {
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ telemetry: false }))
      expect(isTelemetryEnabled()).toBe(false)
    })

    it('returns true when config has telemetry: true', async () => {
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ telemetry: true }))
      expect(isTelemetryEnabled()).toBe(true)
    })

    it('returns true when config exists but telemetry field is absent', async () => {
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig())
      expect(isTelemetryEnabled()).toBe(true)
    })

    it('env var CANONRY_TELEMETRY_DISABLED takes precedence over config telemetry: true', async () => {
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ telemetry: true }))
      process.env.CANONRY_TELEMETRY_DISABLED = '1'
      expect(isTelemetryEnabled()).toBe(false)
    })

    it('DO_NOT_TRACK takes precedence over config telemetry: true', async () => {
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ telemetry: true }))
      process.env.DO_NOT_TRACK = '1'
      expect(isTelemetryEnabled()).toBe(false)
    })
  })

  describe('effective telemetry status', () => {
    it('uses the documented environment precedence over persisted configuration', async () => {
      const { getTelemetryStatus } = await import('../src/telemetry.js')
      const { saveConfig, getConfigPath } = await import('../src/config.js')
      saveConfig(makeConfig({ telemetry: false }))
      for (const [disabled, doNotTrack, ci, reason] of [
        ['1', '1', '1', 'CANONRY_TELEMETRY_DISABLED'],
        [undefined, '1', '1', 'DO_NOT_TRACK'],
        [undefined, undefined, 'false', 'CI'],
        [undefined, undefined, undefined, 'configured_disabled'],
      ] as const) {
        restoreEnvVar('CANONRY_TELEMETRY_DISABLED', disabled)
        restoreEnvVar('DO_NOT_TRACK', doNotTrack)
        restoreEnvVar('CI', ci)
        expect(getTelemetryStatus(), reason).toEqual({
          enabled: false, configuredEnabled: false, reason, target: 'local',
        })
      }
      fs.unlinkSync(getConfigPath())
      expect(getTelemetryStatus()).toEqual({
        enabled: true, configuredEnabled: true, reason: 'NO_CONFIG', target: 'local',
      })
      expect(fs.existsSync(getConfigPath())).toBe(false)
      fs.writeFileSync(getConfigPath(), 'apiUrl: http://localhost:4100\n')
      const invalidConfig = fs.readFileSync(getConfigPath(), 'utf8')
      expect(getTelemetryStatus()).toEqual({
        enabled: true, configuredEnabled: true, reason: 'CONFIG_UNAVAILABLE', target: 'local',
      })
      expect(fs.readFileSync(getConfigPath(), 'utf8')).toBe(invalidConfig)
    })

    it('inspects status without creating an anonymous identifier', async () => {
      const { getTelemetryStatus } = await import('../src/telemetry.js')
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig())

      expect(getTelemetryStatus()).toMatchObject({ enabled: true, configuredEnabled: true, reason: 'enabled' })
      expect(loadConfig().anonymousId).toBeUndefined()
    })
  })

  // ── getOrCreateAnonymousId ──────────────────────────────────────────

  describe('getOrCreateAnonymousId', () => {
    it('generates a valid UUIDv4 and persists it to config', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig())

      const id = getOrCreateAnonymousId()
      expect(id).toBeTruthy()
      expect(id!).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)

      const config = loadConfig()
      expect(config.anonymousId).toBe(id)
    })

    it('returns the same ID on subsequent calls (idempotent)', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig())

      const id1 = getOrCreateAnonymousId()
      const id2 = getOrCreateAnonymousId()
      expect(id1).toBe(id2)
    })

    it('returns existing anonymousId from config without generating a new one', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      const existingId = crypto.randomUUID()
      saveConfig(makeConfig({ anonymousId: existingId }))

      const id = getOrCreateAnonymousId()
      expect(id).toBe(existingId)
    })

    it('honours CANONRY_ANONYMOUS_ID env var (overrides config and pre-init state)', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')

      const fixedId = '11111111-2222-3333-4444-555555555555'
      process.env.CANONRY_ANONYMOUS_ID = fixedId

      // Even with a different ID stored in config, env var wins.
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))
      expect(getOrCreateAnonymousId()).toBe(fixedId)
    })

    it('CANONRY_ANONYMOUS_ID applies even when no config exists (subprocess case)', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')

      const fixedId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
      process.env.CANONRY_ANONYMOUS_ID = fixedId

      // No config — but the env var still wins, so multiple invocations
      // share the same ID instead of falling back.
      expect(getOrCreateAnonymousId()).toBe(fixedId)
    })

    it('ignores CANONRY_ANONYMOUS_ID with invalid format (not a UUID)', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')

      process.env.CANONRY_ANONYMOUS_ID = 'not-a-uuid'

      // Invalid format → fall through to deterministic fallback (machine-derived).
      const id = getOrCreateAnonymousId()
      expect(id).toBeTruthy()
      expect(id!).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    })

    it('falls back to a deterministic machine-derived ID when no config exists', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const hostname = vi.spyOn(os, 'hostname').mockReturnValue('host-a')
      const external = {
        address: '192.0.2.1', netmask: '255.255.255.0', family: 'IPv4' as const,
        mac: '02:00:00:00:00:01', internal: false, cidr: '192.0.2.1/24',
      }
      const network = vi.spyOn(os, 'networkInterfaces').mockReturnValue({ eth0: [external] })
      const id = getOrCreateAnonymousId()
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(getOrCreateAnonymousId()).toBe(id)
      hostname.mockReturnValue('host-b')
      expect(getOrCreateAnonymousId()).not.toBe(id)
      hostname.mockReturnValue('host-a')
      network.mockReturnValue({ eth0: [{ ...external, mac: '02:00:00:00:00:02' }] })
      expect(getOrCreateAnonymousId()).not.toBe(id)
      network.mockReturnValue({
        lo0: [{ ...external, internal: true, mac: '02:00:00:00:00:03' }],
        empty: [{ ...external, mac: '' }],
        zero: [{ ...external, mac: '00:00:00:00:00:00' }],
        eth0: [external],
      })
      expect(getOrCreateAnonymousId()).toBe(id)
      network.mockReturnValue({})
      const withoutMac = getOrCreateAnonymousId()
      expect(withoutMac).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      expect(withoutMac).not.toBe(id)
      expect(getOrCreateAnonymousId()).toBe(withoutMac)
    })

    it('deterministic fallback differs from a randomly generated config ID', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig, loadConfig } = await import('../src/config.js')

      // First, let getOrCreateAnonymousId generate and persist a random UUID.
      saveConfig(makeConfig())
      const persistedId = getOrCreateAnonymousId()
      expect(loadConfig().anonymousId).toBe(persistedId)

      // Now switch CONFIG_DIR to a brand-new directory with no config; the
      // deterministic fallback should NOT match the previously-persisted UUID.
      const newDir = path.join(tmpDir, crypto.randomUUID())
      fs.mkdirSync(newDir, { recursive: true })
      process.env.CANONRY_CONFIG_DIR = newDir

      const fallbackId = getOrCreateAnonymousId()
      expect(fallbackId).toBeTruthy()
      expect(fallbackId).not.toBe(persistedId)
    })

    it('preserves all existing config fields when saving the new ID', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig({
        port: 5000,
        providers: { gemini: { apiKey: 'test-key', model: 'gemini-2.5-flash' } },
      }))

      getOrCreateAnonymousId()

      const config = loadConfig()
      expect(config.port).toBe(5000)
      expect(config.providers?.gemini?.apiKey).toBe('test-key')
      expect(config.apiKey).toBe('cnry_test')
      expect(config.anonymousId).toBeTruthy()
    })

    it('saves only the new ID, never a runtime port or base path override', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig, getConfigPath } = await import('../src/config.js')
      saveConfig(makeConfig())
      process.env.CANONRY_PORT = '4999'
      process.env.CANONRY_BASE_PATH = '/proxied/'

      const id = getOrCreateAnonymousId()

      expect(parse(fs.readFileSync(getConfigPath(), 'utf8'))).toEqual({ ...makeConfig(), anonymousId: id })
    })

    it('reads but never saves an ID while any server holds writes, and saves once all release', async () => {
      const { getOrCreateAnonymousId, holdAnonymousIdWrites } = await import('../src/telemetry.js')
      const { saveConfig, getConfigPath } = await import('../src/config.js')
      saveConfig(makeConfig())
      const before = fs.readFileSync(getConfigPath(), 'utf8')
      // The machine-derived fallback, as when the file cannot be written.
      const machineDerived = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

      const first = holdAnonymousIdWrites()
      const second = holdAnonymousIdWrites()
      try {
        expect(getOrCreateAnonymousId()).toMatch(machineDerived)
        first()
        // Releasing twice must not end the other server's hold.
        first()
        expect(getOrCreateAnonymousId()).toMatch(machineDerived)
        expect(fs.readFileSync(getConfigPath(), 'utf8')).toBe(before)
      } finally {
        first()
        second()
      }

      const id = getOrCreateAnonymousId()
      expect(parse(fs.readFileSync(getConfigPath(), 'utf8')).anonymousId).toBe(id)
    })

    it('keeps one ID across a command that creates the config, as `canonry bootstrap` does', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig, loadConfig } = await import('../src/config.js')

      // Start event: no config yet, so the machine-derived fallback is used.
      const beforeConfig = getOrCreateAnonymousId()
      expect(beforeConfig).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)

      // The command writes a config without an ID; its finish event and every
      // later process (`canonry serve`) must report as the same install.
      saveConfig(makeConfig())
      expect(getOrCreateAnonymousId()).toBe(beforeConfig)
      expect(loadConfig().anonymousId).toBe(beforeConfig)
    })

    it('never carries a pre-config ID into a different config', async () => {
      const { getOrCreateAnonymousId } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')

      const beforeConfig = getOrCreateAnonymousId()
      const otherDir = path.join(tmpDir, crypto.randomUUID())
      fs.mkdirSync(otherDir, { recursive: true })
      process.env.CANONRY_CONFIG_DIR = otherDir
      saveConfig(makeConfig())

      const id = getOrCreateAnonymousId()
      expect(id).not.toBe(beforeConfig)
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    })
  })

  // ── isFirstRun ──────────────────────────────────────────────────────

  describe('getMachineId', () => {
    const hostDerived = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    const external = {
      address: '192.0.2.1', netmask: '255.255.255.0', family: 'IPv4' as const,
      mac: '02:00:00:00:00:01', internal: false, cidr: '192.0.2.1/24',
    }

    // The ID is memoized per process, so each case loads a fresh module and
    // leaves none behind for later tests to inherit a mocked host from.
    async function freshTelemetry() {
      vi.resetModules()
      return import('../src/telemetry.js')
    }

    let home: string
    let savedInstallMethod: string | undefined

    beforeEach(() => {
      home = path.join(tmpDir, crypto.randomUUID())
      vi.spyOn(os, 'homedir').mockReturnValue(home)
      savedInstallMethod = process.env.CANONRY_INSTALL_METHOD
      process.env.CANONRY_INSTALL_METHOD = 'npm'
    })

    afterEach(() => {
      vi.resetModules()
      restoreEnvVar('CANONRY_INSTALL_METHOD', savedInstallMethod)
    })

    async function captureEnvelope(trackEvent: (event: string) => void): Promise<Record<string, unknown>> {
      const upstream = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'))
      vi.stubGlobal('fetch', upstream)
      trackEvent('test.event')
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(upstream).toHaveBeenCalledTimes(1)
      return JSON.parse(upstream.mock.calls[0]![1]!.body as string) as Record<string, unknown>
    }

    it('is stable for the process and never equals the fallback anonymousId', async () => {
      const hostname = vi.spyOn(os, 'hostname').mockReturnValue('host-a')
      vi.spyOn(os, 'networkInterfaces').mockReturnValue({ eth0: [external] })
      const { getMachineId, getOrCreateAnonymousId } = await freshTelemetry()
      const id = getMachineId()
      expect(id).toMatch(hostDerived)
      // No config exists, so this is the hostname + MAC fallback.
      expect(getOrCreateAnonymousId()).not.toBe(id)
      hostname.mockReturnValue('host-b')
      expect(getMachineId()).toBe(id)
    })

    it('saves the first ID and keeps it in later processes after the hostname or network changes', async () => {
      const hostname = vi.spyOn(os, 'hostname').mockReturnValue('host-a')
      const interfaces = vi.spyOn(os, 'networkInterfaces').mockReturnValue({ eth0: [external] })
      const first = (await freshTelemetry()).getMachineId()
      expect(fs.readFileSync(path.join(home, '.canonry', 'machine-id'), 'utf8')).toBe(`${first}\n`)
      hostname.mockReturnValue('host-b')
      interfaces.mockReturnValue({ en0: [{ ...external, mac: '02:00:00:00:00:02' }] })
      expect((await freshTelemetry()).getMachineId()).toBe(first)
    })

    it('gives another machine its own ID', async () => {
      const hostname = vi.spyOn(os, 'hostname').mockReturnValue('host-a')
      vi.spyOn(os, 'networkInterfaces').mockReturnValue({ eth0: [external] })
      const first = (await freshTelemetry()).getMachineId()
      vi.mocked(os.homedir).mockReturnValue(path.join(tmpDir, crypto.randomUUID()))
      hostname.mockReturnValue('host-b')
      expect((await freshTelemetry()).getMachineId()).not.toBe(first)
    })

    it('sends none from a container, whose hostname and MAC change on every restart', async () => {
      process.env.CANONRY_ANONYMOUS_ID = crypto.randomUUID()
      process.env.CANONRY_INSTALL_METHOD = 'docker'
      const { getMachineId, trackEvent } = await freshTelemetry()
      expect(getMachineId()).toBeUndefined()
      expect(fs.existsSync(path.join(home, '.canonry', 'machine-id'))).toBe(false)
      const payload = await captureEnvelope(trackEvent)
      expect(payload).not.toHaveProperty('machineId')
    })

    it('rides on every event, including when CANONRY_ANONYMOUS_ID pins the install', async () => {
      const pinned = crypto.randomUUID()
      process.env.CANONRY_ANONYMOUS_ID = pinned
      const { getMachineId, trackEvent } = await freshTelemetry()
      const payload = await captureEnvelope(trackEvent)
      expect(payload.anonymousId).toBe(pinned)
      expect(payload.machineId).toBe(getMachineId())
      expect(payload.machineId).toMatch(hostDerived)
    })

    it('omits the field instead of dropping the event when derivation throws', async () => {
      process.env.CANONRY_ANONYMOUS_ID = crypto.randomUUID()
      vi.spyOn(os, 'hostname').mockImplementation(() => {
        throw new Error('hostname unavailable')
      })
      const { getMachineId, trackEvent } = await freshTelemetry()
      expect(getMachineId()).toBeUndefined()
      const payload = await captureEnvelope(trackEvent)
      expect(payload.anonymousId).toBe(process.env.CANONRY_ANONYMOUS_ID)
      expect(payload).not.toHaveProperty('machineId')
    })

    describe('resolveMachineId', () => {
      const filePath = () => path.join(home, '.canonry', 'machine-id')
      const derivedId = '0a1b2c3d-0000-5000-8000-000000000001'

      it('keeps an ID another process saved first', async () => {
        const { resolveMachineId } = await freshTelemetry()
        const saved = crypto.randomUUID()
        fs.mkdirSync(path.dirname(filePath()), { recursive: true })
        fs.writeFileSync(filePath(), `${saved.toUpperCase()}\n`)
        expect(resolveMachineId({ filePath: filePath(), inContainer: false, derive: () => derivedId })).toBe(saved)
      })

      it('ignores a file that does not hold a UUID', async () => {
        const { resolveMachineId } = await freshTelemetry()
        fs.mkdirSync(path.dirname(filePath()), { recursive: true })
        fs.writeFileSync(filePath(), 'not-an-id\n')
        expect(resolveMachineId({ filePath: filePath(), inContainer: false, derive: () => derivedId })).toBe(derivedId)
      })

      it('still answers when the ID cannot be saved', async () => {
        const { resolveMachineId } = await freshTelemetry()
        fs.writeFileSync(path.join(tmpDir, 'blocker'), '')
        const unwritable = path.join(tmpDir, 'blocker', 'machine-id')
        expect(resolveMachineId({ filePath: unwritable, inContainer: false, derive: () => derivedId })).toBe(derivedId)
      })
    })
  })

  describe('isFirstRun', () => {
    it('returns false when no config exists (pre-init)', async () => {
      const { isFirstRun } = await import('../src/telemetry.js')
      expect(isFirstRun()).toBe(false)
    })

    it('returns true when config exists without anonymousId', async () => {
      const { isFirstRun } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig())
      expect(isFirstRun()).toBe(true)
    })

    it('returns false when config exists with anonymousId', async () => {
      const { isFirstRun } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))
      expect(isFirstRun()).toBe(false)
    })
  })

  // ── showFirstRunNotice ──────────────────────────────────────────────

  describe('showFirstRunNotice', () => {
    it('writes notice to stderr (not stdout)', async () => {
      const { showFirstRunNotice } = await import('../src/telemetry.js')
      const chunks: Buffer[] = []
      const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
      const originalWrite = process.stderr.write
      process.stderr.write = (chunk: string | Uint8Array) => {
        chunks.push(Buffer.from(chunk))
        return true
      }

      try {
        showFirstRunNotice('text')
        const output = Buffer.concat(chunks).toString()
        expect(output.includes('anonymous telemetry')).toBeTruthy()
        expect(output.includes('canonry telemetry disable')).toBeTruthy()
        expect(output.includes('canonry.ai/telemetry')).toBeTruthy()
        expect(stdout).not.toHaveBeenCalled()
      } finally {
        process.stderr.write = originalWrite
      }
    })

    it('keeps the human lines in text, and is one JSON line with a stable code in json and jsonl', async () => {
      const { formatFirstRunNotice, TELEMETRY_ENABLED_NOTICE_CODE } = await import('../src/telemetry.js')
      expect(TELEMETRY_ENABLED_NOTICE_CODE).toBe('TELEMETRY_ENABLED')
      expect(formatFirstRunNotice('text')).toBe(
        '\nCanonry collects anonymous telemetry to prioritize features.\n'
        + 'Disable any time: canonry telemetry disable\n'
        + 'Learn more: https://canonry.ai/telemetry\n\n',
      )
      for (const format of ['json', 'jsonl'] as const) {
        const line = formatFirstRunNotice(format)
        // One compact line, so a caller that merges stderr into stdout still reads a stream of JSON documents.
        expect(line, format).toBe(
          '{"notice":{"code":"TELEMETRY_ENABLED","message":"Canonry collects anonymous telemetry to prioritize features.",'
          + '"disableCommand":"canonry telemetry disable","url":"https://canonry.ai/telemetry"}}\n',
        )
        expect(line.trimEnd().split('\n'), format).toHaveLength(1)
      }
    })
  })

  // ── trackEvent ──────────────────────────────────────────────────────

  describe('CLI command telemetry', () => {
    it('uses stable, privacy-preserving duration buckets', async () => {
      const { bucketCliCommandDuration } = await import('../src/telemetry.js')

      expect(bucketCliCommandDuration(-1)).toBe('under_1s')
      expect(bucketCliCommandDuration(999)).toBe('under_1s')
      expect(bucketCliCommandDuration(1_000)).toBe('1s_to_10s')
      expect(bucketCliCommandDuration(10_000)).toBe('10s_to_1m')
      expect(bucketCliCommandDuration(60_000)).toBe('1m_to_5m')
      expect(bucketCliCommandDuration(300_000)).toBe('5m_to_30m')
      expect(bucketCliCommandDuration(1_800_000)).toBe('30m_or_more')
      expect(bucketCliCommandDuration(Number.NaN)).toBe('under_1s')
    })

    it('emits a terminal event with post-command state and stable error code', async () => {
      const { trackCliCommandFinished } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      let capturedBody: string | undefined
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = init?.body as string
        return new Response()
      }

      try {
        trackCliCommandFinished({
          command: 'project.create',
          success: false,
          durationMs: 12_000,
          setupState: {
            provider_count: 1,
            has_keywords: false,
            project_count: 1,
            is_first_run: false,
          },
          errorCode: 'PROJECT_CREATE_FAILED',
        })
        await new Promise(resolve => setTimeout(resolve, 10))

        const payload = JSON.parse(capturedBody!)
        expect(payload.event).toBe('cli.command.finished')
        expect(payload.errorCode).toBe('PROJECT_CREATE_FAILED')
        expect(payload.properties).toEqual({
          command: 'project.create',
          success: false,
          duration_bucket: '10s_to_1m',
          setup_state: {
            provider_count: 1,
            has_keywords: false,
            project_count: 1,
            is_first_run: false,
          },
          agent: expect.any(String),
          interactive: expect.any(Boolean),
        })
      } finally {
        globalThis.fetch = originalFetch
      }
    })
  })

  describe('trackEvent', () => {
    it('drops known no-provider test-location run telemetry before fetch', async () => {
      const { trackEvent } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))
      const upstream = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}'))
      vi.stubGlobal('fetch', upstream)

      trackEvent('run.aborted', { location: 'nyc', providerCount: 0 })
      trackEvent('run.completed', { location: ' LAX ', providerCount: 0 })
      trackEvent('run.aborted', { location: 'chi', providerCount: 0 })
      expect(upstream).not.toHaveBeenCalled()

      trackEvent('run.completed', { location: 'chi', providerCount: 1 })
      trackEvent('cli.init', { location: 'nyc', providerCount: 0 })
      await Promise.resolve()
      expect(upstream).toHaveBeenCalledTimes(2)
      expect(upstream.mock.calls.map(([, init]) => {
        const payload = JSON.parse(String(init?.body))
        return { event: payload.event, properties: payload.properties }
      })).toEqual([
        { event: 'run.completed', properties: { location: 'chi', providerCount: 1 } },
        { event: 'cli.init', properties: { location: 'nyc', providerCount: 0 } },
      ])
    })

    it('is a no-op when telemetry is disabled via env var', async () => {
      process.env.CANONRY_TELEMETRY_DISABLED = '1'
      const { trackEvent } = await import('../src/telemetry.js')

      const originalFetch = globalThis.fetch
      let fetchCalled = false
      globalThis.fetch = async () => {
        fetchCalled = true
        return new Response()
      }

      try {
        trackEvent('test.event', { foo: 'bar' })
        expect(fetchCalled, 'fetch should not be called when telemetry is disabled').toBe(false)
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('does not throw when a custom fetch implementation throws synchronously', async () => {
      const { trackEvent } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      const originalFetch = globalThis.fetch
      globalThis.fetch = (() => {
        throw new Error('synchronous fetch failure')
      }) as typeof globalThis.fetch

      try {
        expect(() => trackEvent('test.event')).not.toThrow()
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('still fires (with deterministic ID) when no config exists, so subprocess invocations are tracked', async () => {
      // This test pins the behavior we want: even without ~/.canonry/config.yaml,
      // a subprocess invocation (e.g. WP plugin running canonry from PHP without
      // a writable HOME) gets a stable, machine-derived anonymousId rather than
      // emitting a fresh UUID per call.
      const { trackEvent } = await import('../src/telemetry.js')

      let capturedBody: string | undefined
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = init?.body as string
        return new Response(JSON.stringify({ ok: true }))
      }

      try {
        trackEvent('test.event', { foo: 'bar' })
        await new Promise(resolve => setTimeout(resolve, 10))

        expect(capturedBody, 'fetch should be called with a deterministic-ID payload').toBeTruthy()
        const payload = JSON.parse(capturedBody!) as { anonymousId: string }
        expect(payload.anonymousId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('sends a POST with correct payload shape when enabled', async () => {
      const { trackEvent } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      const anonId = crypto.randomUUID()
      saveConfig(makeConfig({ anonymousId: anonId }))

      let capturedBody: string | undefined
      let capturedMethod: string | undefined
      let capturedUrl: string | undefined
      let capturedHeaders: Record<string, string> = {}
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
        capturedUrl = String(url)
        capturedMethod = init?.method
        capturedBody = init?.body as string
        capturedHeaders = Object.fromEntries(
          Object.entries(init?.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
        )
        return new Response(JSON.stringify({ ok: true }))
      }

      try {
        trackEvent('cli.command', { command: 'run' })

        // Give the fire-and-forget fetch a tick to execute
        await new Promise(resolve => setTimeout(resolve, 10))

        expect(capturedUrl).toBe('https://canonry.ai/api/telemetry')
        expect(capturedMethod, 'fetch body should be set').toBe('POST')
        expect(capturedHeaders['content-type']).toBe('application/json')

        expect(capturedBody).toBeTruthy()
        const payload = JSON.parse(capturedBody!)
        expect(payload.eventId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        )
        expect(payload.anonymousId, 'version should be set').toBe(anonId)
        expect(payload.machineId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
        expect(payload.machineId).not.toBe(anonId)
        expect(payload.event).toBe('cli.command')
        expect(payload.os).toBe(process.platform)
        expect(payload.arch).toBe(process.arch)
        expect(payload.nodeVersion).toBe(process.versions.node)
        expect(payload.version).toBe(packageVersion)
        expect(payload.timestamp, 'timestamp should be set').toBeTruthy()
        expect(payload.properties).toEqual({ command: 'run' })
        // Source attribution + session id ride on every event so the
        // receiving end can cohort by surface and reconstruct sessions.
        expect(payload.source).toBe('cli')
        expect(typeof payload.sessionId).toBe('string')
        expect(payload.sessionId).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        )
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('assigns a unique eventId to every event for receiver deduplication', async () => {
      const { trackEvent } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      const capturedBodies: string[] = []
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        if (typeof init?.body === 'string') capturedBodies.push(init.body)
        return new Response()
      }

      try {
        trackEvent('test.first')
        trackEvent('test.second')
        await new Promise(resolve => setTimeout(resolve, 10))

        const eventIds = capturedBodies.map(body => {
          const payload = JSON.parse(body) as { eventId: string }
          return payload.eventId
        })
        expect(eventIds).toHaveLength(2)
        expect(eventIds[0]).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        )
        expect(eventIds[1]).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        )
        expect(eventIds[0]).not.toBe(eventIds[1])
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('preserves a forwarded eventId across delivery retries', async () => {
      const { trackEvent } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      const eventId = crypto.randomUUID()
      let capturedBody: string | undefined
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = init?.body as string
        return new Response()
      }

      try {
        trackEvent('onboarding.started', { flowVersion: 1 }, {
          source: 'dashboard',
          eventId,
        })
        await new Promise(resolve => setTimeout(resolve, 10))

        expect(JSON.parse(capturedBody!).eventId).toBe(eventId)
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('does not throw when fetch rejects (network error)', async () => {
      const { trackEvent } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      const originalFetch = globalThis.fetch
      globalThis.fetch = async () => {
        throw new Error('Network error')
      }

      try {
        trackEvent('test.event', { foo: 'bar' })
        // Wait for the promise to settle
        await new Promise(resolve => setTimeout(resolve, 50))
        // If we got here, no exception was thrown — success
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('omits properties key from payload when not provided', async () => {
      const { trackEvent } = await import('../src/telemetry.js')
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      let capturedBody: string | undefined
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = init?.body as string
        return new Response()
      }

      try {
        trackEvent('test.event')
        await new Promise(resolve => setTimeout(resolve, 10))
        const payload = JSON.parse(capturedBody!)
        expect(payload.properties).toBe(undefined)
      } finally {
        globalThis.fetch = originalFetch
      }
    })
  })

  // ── telemetryCommand ────────────────────────────────────────────────

  describe('telemetryCommand', () => {
    it('disable sets telemetry: false in config file', async () => {
      const { saveConfig, loadConfig, getConfigPath } = await import('../src/config.js')
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      saveConfig(makeConfig())

      await telemetryCommand('disable')

      const config = loadConfig()
      expect(config.telemetry).toBe(false)

      // Also verify the YAML on disk
      const raw = fs.readFileSync(getConfigPath(), 'utf-8')
      const parsed = parse(raw)
      expect(parsed.telemetry).toBe(false)
    })

    it('enable sets telemetry: true in config file', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      saveConfig(makeConfig({ telemetry: false }))

      telemetryCommand('enable')

      const config = loadConfig()
      expect(config.telemetry).toBe(true)
    })

    it('disable then enable round-trips correctly', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      saveConfig(makeConfig())

      await telemetryCommand('disable')
      expect(isTelemetryEnabled()).toBe(false)

      telemetryCommand('enable')
      expect(isTelemetryEnabled()).toBe(true)

      const config = loadConfig()
      expect(config.telemetry).toBe(true)
    })

    it('status outputs "enabled" when telemetry is on', async () => {
      const { saveConfig } = await import('../src/config.js')
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      saveConfig(makeConfig())

      const logs: string[] = []
      const originalLog = console.log
      console.log = (msg: string) => logs.push(msg)

      try {
        telemetryCommand('status')
        expect(logs.some(l => l.includes('enabled'))).toBeTruthy()
      } finally {
        console.log = originalLog
      }
    })

    it('status outputs "disabled" when telemetry is off', async () => {
      const { saveConfig } = await import('../src/config.js')
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      saveConfig(makeConfig({ telemetry: false }))

      const logs: string[] = []
      const originalLog = console.log
      console.log = (msg: string) => logs.push(msg)

      try {
        telemetryCommand('status')
        expect(logs.some(l => l.includes('disabled'))).toBeTruthy()
      } finally {
        console.log = originalLog
      }
    })

    it('status shows masked anonymous ID when present', async () => {
      const { saveConfig } = await import('../src/config.js')
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      const anonId = crypto.randomUUID()
      saveConfig(makeConfig({ anonymousId: anonId }))

      const logs: string[] = []
      const originalLog = console.log
      console.log = (msg: string) => logs.push(msg)

      try {
        telemetryCommand('status')
        const idLine = logs.find(l => l.includes('Anonymous ID'))
        expect(idLine).toBeTruthy()
        // Should show first 8 chars + "..."
        expect(idLine!.includes(anonId.slice(0, 8) + '...')).toBeTruthy()
        // Should NOT expose the full ID
        expect(!idLine!.includes(anonId)).toBeTruthy()
      } finally {
        console.log = originalLog
      }
    })

    it('status reports env var override for CANONRY_TELEMETRY_DISABLED', async () => {
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      process.env.CANONRY_TELEMETRY_DISABLED = '1'

      const logs: string[] = []
      const originalLog = console.log
      console.log = (msg: string) => logs.push(msg)

      try {
        telemetryCommand('status')
        expect(logs.some(l => l.includes('CANONRY_TELEMETRY_DISABLED'))).toBeTruthy()
      } finally {
        console.log = originalLog
      }
    })

    it('status reports env var override for DO_NOT_TRACK', async () => {
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      process.env.DO_NOT_TRACK = '1'

      const logs: string[] = []
      const originalLog = console.log
      console.log = (msg: string) => logs.push(msg)

      try {
        telemetryCommand('status')
        expect(logs.some(l => l.includes('DO_NOT_TRACK'))).toBeTruthy()
      } finally {
        console.log = originalLog
      }
    })

    it('status reports CI environment detection', async () => {
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      process.env.CI = 'true'

      const logs: string[] = []
      const originalLog = console.log
      console.log = (msg: string) => logs.push(msg)

      try {
        telemetryCommand('status')
        expect(logs.some(l => l.includes('CI'))).toBeTruthy()
      } finally {
        console.log = originalLog
      }
    })

    it('disable preserves other config fields', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      const { telemetryCommand } = await import('../src/commands/telemetry.js')
      saveConfig(makeConfig({
        port: 5000,
        providers: { openai: { apiKey: 'sk-test', model: 'gpt-4o' } },
        anonymousId: crypto.randomUUID(),
      }))

      await telemetryCommand('disable')

      const config = loadConfig()
      expect(config.telemetry).toBe(false)
      expect(config.port).toBe(5000)
      expect(config.providers?.openai?.apiKey).toBe('sk-test')
      expect(config.anonymousId).toBeTruthy()
    })
  })

  // ── privacy contract ─────────────────────────────────────────────────

  describe('privacy contract', () => {
    it('disabled config has no anonymousId by default', async () => {
      const { isTelemetryEnabled } = await import('../src/telemetry.js')
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ telemetry: false }))

      // Verify telemetry is off
      expect(isTelemetryEnabled()).toBe(false)

      // A disabled config should not have anonymousId unless one was previously created
      const config = loadConfig()
      expect(config.anonymousId, 'anonymousId should not exist in a fresh disabled config').toBe(undefined)
    })
  })

  // ── config round-trip ───────────────────────────────────────────────

  describe('config round-trip', () => {
    it('telemetry: false persists through save/load cycle', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ telemetry: false }))
      const loaded = loadConfig()
      expect(loaded.telemetry).toBe(false)
    })

    it('telemetry: true persists through save/load cycle', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ telemetry: true }))
      const loaded = loadConfig()
      expect(loaded.telemetry).toBe(true)
    })

    it('anonymousId persists through save/load cycle', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      const id = crypto.randomUUID()
      saveConfig(makeConfig({ anonymousId: id }))
      const loaded = loadConfig()
      expect(loaded.anonymousId).toBe(id)
    })

    it('config without telemetry fields loads with undefined', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig())
      const loaded = loadConfig()
      expect(loaded.telemetry).toBe(undefined)
      expect(loaded.anonymousId).toBe(undefined)
    })
  })

  // ── cli.upgraded detection ──────────────────────────────────────────

  describe('detectAndTrackUpgrade', () => {
    async function captureFetch(
      run: () => void | Promise<void>,
    ): Promise<Array<Record<string, unknown>>> {
      const captured: Array<Record<string, unknown>> = []
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.body) captured.push(JSON.parse(init.body as string))
        return new Response(JSON.stringify({ ok: true }))
      }
      try {
        await run()
        await new Promise((resolve) => setTimeout(resolve, 30))
      } finally {
        globalThis.fetch = originalFetch
      }
      return captured
    }

    it('does not emit cli.upgraded on a fresh install (no prior version)', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))
      const { detectAndTrackUpgrade } = await import('../src/telemetry.js')

      const events = await captureFetch(() => detectAndTrackUpgrade())
      expect(events.find((e) => e.event === 'cli.upgraded')).toBe(undefined)

      // The current version is still recorded, so a real upgrade later does fire.
      expect(loadConfig().lastSeenVersion).toBe(packageVersion)
    })

    it('does not emit when the stored version matches current', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID(), lastSeenVersion: packageVersion }))
      const { detectAndTrackUpgrade } = await import('../src/telemetry.js')
      const events = await captureFetch(() => detectAndTrackUpgrade())
      expect(events).toEqual([])
      expect(loadConfig().lastSeenVersion).toBe(packageVersion)
    })

    it('emits cli.upgraded when the stored version differs and updates the config', async () => {
      const { saveConfig, loadConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID(), lastSeenVersion: '0.0.1-test' }))
      const { detectAndTrackUpgrade } = await import('../src/telemetry.js')

      const events = await captureFetch(() => detectAndTrackUpgrade())
      const upgrade = events.find((e) => e.event === 'cli.upgraded')
      expect(upgrade).toBeTruthy()
      expect((upgrade!.properties as Record<string, unknown>).fromVersion).toBe('0.0.1-test')
      expect(upgrade!.properties).toEqual({ fromVersion: '0.0.1-test', toVersion: packageVersion })
      expect(upgrade!.version).toBe(packageVersion)
      expect(events).toHaveLength(1)

      // Subsequent calls must be a no-op — lastSeenVersion is now current.
      const after = loadConfig().lastSeenVersion
      expect(after).toBe(packageVersion)

      const second = await captureFetch(() => detectAndTrackUpgrade())
      expect(second).toEqual([])
    })
  })

  // ── JobRunner outer-catch telemetry ─────────────────────────────────

  describe('JobRunner fatal failure telemetry', () => {
    it('emits run.aborted with reason=no_provider when no providers configured (not run.completed=failed)', async () => {
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      const dbPath = path.join(os.tmpdir(), `canonry-jr-test-${crypto.randomUUID()}`, 'test.db')
      const db = createClient(dbPath)
      migrate(db)

      const projectId = crypto.randomUUID()
      const runId = crypto.randomUUID()
      const now = new Date().toISOString()

      db.insert(projects).values({
        id: projectId,
        name: 'test-project',
        displayName: 'Test Project',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
        providers: '[]',
        createdAt: now,
        updatedAt: now,
      }).run()

      db.insert(runs).values({
        id: runId,
        projectId,
        status: 'queued',
        createdAt: now,
      }).run()

      // Empty registry → the run is refused with NO_PROVIDER
      const registry = new ProviderRegistry()
      const runner = new JobRunner(db, registry)

      const capturedPayloads: Array<Record<string, unknown>> = []
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.body) {
          capturedPayloads.push(JSON.parse(init.body as string))
        }
        return new Response(JSON.stringify({ ok: true }))
      }

      try {
        await runner.executeRun(runId, projectId)
        await new Promise(resolve => setTimeout(resolve, 50))

        // The run never reached any provider work, so we must NOT pollute the
        // run.completed=failed metric with this config bail.
        const completedEvent = capturedPayloads.find(p => p.event === 'run.completed')
        expect(completedEvent, 'no run.completed should be emitted for a config bail').toBeUndefined()

        const abortEvent = capturedPayloads.find(p => p.event === 'run.aborted')
        expect(abortEvent, 'expected a run.aborted telemetry event').toBeTruthy()
        const abortProps = abortEvent!.properties as Record<string, unknown>
        expect(abortProps.reason).toBe('no_provider')
        expect(abortProps.providerCount).toBe(0)
        expect(abortProps.queryCount).toBe(0)
        // runs.trigger defaults to 'manual' on the row inserted above.
        expect(abortProps.trigger).toBe('manual')
        // SHA256 of 'example.com' (canonical domain on the project row).
        expect(abortProps.domainHash).toBe('a379a6f6eeafb9a55e378c118034e2751e682fab9f2d30ab13d2125586ce1947')
        const phases = abortProps.phases as Record<string, unknown>
        expect(phases).toBeTruthy()
        expect(typeof phases.total_ms).toBe('number')
        expect(phases.provider_call_ms).toBe(0) // aborted before provider call
        // Source attribution: tests run synchronously via JobRunner without
        // calling setTelemetrySource — the default is 'cli'.
        expect(abortEvent!.source).toBe('cli')
        expect(typeof abortEvent!.sessionId).toBe('string')

        // The run is still recorded as failed in the DB so the user sees it —
        // the change is purely in the telemetry stream.
        const failedRun = db.select().from(runs).all().find(r => r.id === runId)
        expect(failedRun?.status).toBe('failed')
        // The stored error names the cause and the step that fixes it.
        expect(failedRun?.error).toBe(
          "No runnable answer provider is configured for 'test-project'. "
            + 'Add a provider key in Settings. From the CLI: `canonry settings provider <name> --api-key <key>`.',
        )
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('emits run.aborted with reason=project_not_found when project is missing', async () => {
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      const dbPath = path.join(os.tmpdir(), `canonry-jr-test-${crypto.randomUUID()}`, 'test.db')
      const db = createClient(dbPath)
      migrate(db)

      const realProjectId = crypto.randomUUID()
      const runId = crypto.randomUUID()
      const fakeProjectId = crypto.randomUUID()
      const now = new Date().toISOString()

      db.insert(projects).values({
        id: realProjectId,
        name: 'real-project',
        displayName: 'Real Project',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
        providers: '[]',
        createdAt: now,
        updatedAt: now,
      }).run()

      db.insert(runs).values({
        id: runId,
        projectId: realProjectId,
        status: 'queued',
        createdAt: now,
      }).run()

      const registry = new ProviderRegistry()
      const runner = new JobRunner(db, registry)

      const capturedPayloads: Array<Record<string, unknown>> = []
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.body) {
          capturedPayloads.push(JSON.parse(init.body as string))
        }
        return new Response(JSON.stringify({ ok: true }))
      }

      try {
        // Pass fakeProjectId — project lookup will fail with "Project ... not found"
        await runner.executeRun(runId, fakeProjectId)
        await new Promise(resolve => setTimeout(resolve, 50))

        const completedEvent = capturedPayloads.find(p => p.event === 'run.completed')
        expect(completedEvent, 'no run.completed should be emitted for a project-missing bail').toBeUndefined()

        const abortEvent = capturedPayloads.find(p => p.event === 'run.aborted')
        expect(abortEvent, 'expected a run.aborted telemetry event').toBeTruthy()
        const abortProps = abortEvent!.properties as Record<string, unknown>
        expect(abortProps.reason).toBe('project_not_found')
        // The lookup failed before we read the project row, so the
        // canonical domain isn't known and `domainHash` must be omitted
        // rather than reported as a hash of an empty string.
        expect(abortProps.domainHash).toBe(undefined)
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('emits run.aborted with reason=run_not_found when the run row is missing', async () => {
      const { saveConfig } = await import('../src/config.js')
      saveConfig(makeConfig({ anonymousId: crypto.randomUUID() }))

      const dbPath = path.join(os.tmpdir(), `canonry-jr-test-${crypto.randomUUID()}`, 'test.db')
      const db = createClient(dbPath)
      migrate(db)

      // Run with a non-existent runId — triggers the "Run X not found" path.
      const ghostRunId = crypto.randomUUID()
      const projectId = crypto.randomUUID()

      const registry = new ProviderRegistry()
      const runner = new JobRunner(db, registry)

      const capturedPayloads: Array<Record<string, unknown>> = []
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.body) {
          capturedPayloads.push(JSON.parse(init.body as string))
        }
        return new Response(JSON.stringify({ ok: true }))
      }

      try {
        await runner.executeRun(ghostRunId, projectId)
        await new Promise(resolve => setTimeout(resolve, 50))

        // "Run X not found" is classified as run_not_found → run.aborted (not a real audit failure)
        const abortEvent = capturedPayloads.find(p => p.event === 'run.aborted')
        expect(abortEvent, 'expected a run.aborted for a missing run').toBeTruthy()
        expect((abortEvent!.properties as Record<string, unknown>).reason).toBe('run_not_found')
      } finally {
        globalThis.fetch = originalFetch
      }
    })
  })

  describe('CANONRY_TELEMETRY_SOURCE', () => {
    // The spawn sites that mint ghost installs (a WP host's cron, a CI
    // harness) live outside this repo; self-identification is the only lever
    // we can hand them. These tests pin the contract: validated, wins over
    // the process default, loses to an explicit per-event source.
    async function captureSource(env: Record<string, string | undefined>): Promise<unknown> {
      const { trackEvent } = await import('../src/telemetry.js')
      const saved: Record<string, string | undefined> = {}
      for (const [key, value] of Object.entries(env)) {
        saved[key] = process.env[key]
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      const captured: Array<Record<string, unknown>> = []
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.body) captured.push(JSON.parse(String(init.body)) as Record<string, unknown>)
        return new Response('{}', { status: 200 })
      }
      try {
        trackEvent('cli.command', { command: 'status' })
        await new Promise(resolve => setTimeout(resolve, 20))
      } finally {
        globalThis.fetch = originalFetch
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key]
          else process.env[key] = value
        }
      }
      return captured[0]?.source
    }

    it('tags events with a valid harness-declared source', async () => {
      process.env.CANONRY_ANONYMOUS_ID = crypto.randomUUID()
      expect(await captureSource({ CANONRY_TELEMETRY_SOURCE: 'wp-plugin' })).toBe('wp-plugin')
    })

    it('ignores an unknown source value rather than sending it', async () => {
      process.env.CANONRY_ANONYMOUS_ID = crypto.randomUUID()
      expect(await captureSource({ CANONRY_TELEMETRY_SOURCE: 'my-cool-bot' })).toBe('cli')
    })

    it('ignores whitespace-only values', async () => {
      process.env.CANONRY_ANONYMOUS_ID = crypto.randomUUID()
      expect(await captureSource({ CANONRY_TELEMETRY_SOURCE: '  ' })).toBe('cli')
    })
  })
})
