import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type {
  CanonryConfig,
  CloudflareDirectPushConnectionConfigEntry,
  CloudflareQueuePullConnectionConfigEntry,
  CloudflareTrafficConnectionConfigEntry,
} from '../src/config.js'
import {
  getCloudflareTrafficConnection,
  getCloudflareTrafficConnectionBySourceId,
  removeCloudflareTrafficConnection,
  removeCloudflareTrafficConnectionBySourceId,
  upsertCloudflareTrafficConnection,
} from '../src/cloudflare-traffic-config.js'

function emptyConfig(): CanonryConfig {
  return {
    apiUrl: 'http://localhost:3001',
    database: ':memory:',
    apiKey: 'cnry_test',
  }
}

function makeEntry(overrides: Partial<CloudflareDirectPushConnectionConfigEntry> = {}): CloudflareDirectPushConnectionConfigEntry {
  return {
    projectName: 'demo',
    sourceId: 'src_abc',
    deliveryMode: 'direct-push',
    bearerToken: 'tok_secret',
    hmacSecret: 'hmac_secret',
    workerVersion: '1.0.0',
    expectedBotListVersion: '2026-05-27',
    zoneId: null,
    accountId: null,
    createdAt: '2026-05-27T00:00:00Z',
    updatedAt: '2026-05-27T00:00:00Z',
    ...overrides,
  }
}

function makeQueueEntry(
  overrides: Partial<CloudflareQueuePullConnectionConfigEntry> = {},
): CloudflareQueuePullConnectionConfigEntry {
  return {
    projectName: 'demo',
    sourceId: 'src_queue',
    deliveryMode: 'queue-pull',
    apiToken: 'queue_secret',
    workerVersion: '1.0.0',
    expectedBotListVersion: '2026-05-27',
    zoneId: 'zone_abc',
    accountId: 'account_abc',
    queueId: 'queue_abc',
    queueName: 'canonry-demo',
    retentionSeconds: 86_400,
    createdAt: '2026-05-27T00:00:00Z',
    updatedAt: '2026-05-27T00:00:00Z',
    ...overrides,
  }
}

describe('cloudflare-traffic-config', () => {
  describe('getCloudflareTrafficConnection', () => {
    it('normalizes a legacy connection with no delivery mode to direct-push', () => {
      const config = emptyConfig()
      const legacy: Omit<CloudflareDirectPushConnectionConfigEntry, 'deliveryMode'> & { deliveryMode?: 'direct-push' } = makeEntry()
      delete legacy.deliveryMode
      config.cloudflareTraffic = { connections: [legacy as CloudflareTrafficConnectionConfigEntry] }

      expect(getCloudflareTrafficConnection(config, 'demo')?.deliveryMode).toBe('direct-push')
    })

    it('accepts whole retention seconds from one minute through fourteen days', () => {
      const seconds = fc.integer({ min: -60, max: 1_300_000 })
      fc.assert(fc.property(seconds, fc.boolean(), (whole, fractional) => {
        const retentionSeconds = fractional ? whole + 0.5 : whole
        const config = emptyConfig()
        const entry = makeQueueEntry({ retentionSeconds })
        config.cloudflareTraffic = { connections: [entry] }
        const read = () => getCloudflareTrafficConnection(config, 'demo')
        if (fractional || retentionSeconds < 60 || retentionSeconds > 14 * 86_400) {
          expect(read).toThrow('Invalid Cloudflare queue-pull credential configuration')
        } else {
          expect(read()).toStrictEqual(entry)
        }
      }), {
        seed: 86_400, numRuns: 32,
        examples: [[59, false], [60, false], [60, true], [1_209_600, false], [1_209_601, false]],
      })
    })

    it('rejects a Queue name that Cloudflare cannot create', () => {
      const config = emptyConfig()
      config.cloudflareTraffic = {
        connections: [makeQueueEntry({ queueName: 'unsafe queue name' })],
      }

      expect(() => getCloudflareTrafficConnection(config, 'demo'))
        .toThrow(/invalid.*queue-pull/i)
    })

    it('rejects an unsupported transport instead of treating it as direct-push', () => {
      const config = emptyConfig()
      const unsupported = {
        ...makeEntry(),
        deliveryMode: 'webhook-push',
      } as unknown as CloudflareTrafficConnectionConfigEntry
      config.cloudflareTraffic = { connections: [unsupported] }

      expect(() => getCloudflareTrafficConnection(config, 'demo')).toThrow(/unsupported.*webhook-push/i)
    })
  })

  it('rotates by source and disconnects by project without exposing sibling credentials', () => {
    const sourceIds = fc.uniqueArray(fc.nat(999), { minLength: 3, maxLength: 8 })
    fc.assert(fc.property(sourceIds, ([pushId, queueId, ...others]) => {
      const config = emptyConfig()
      const push = makeEntry({ sourceId: `src_${pushId}` })
      const staged = makeQueueEntry({ sourceId: `src_${queueId}` })
      const siblings = others.map(id => makeEntry({
        sourceId: `src_${id}`, projectName: `site-${id}`, bearerToken: `sibling-${id}`,
      }))
      expect(getCloudflareTrafficConnection(config, 'demo')).toBeUndefined()
      expect(removeCloudflareTrafficConnection(config, 'demo')).toBe(false)
      for (const entry of [...siblings, push, staged]) {
        expect(upsertCloudflareTrafficConnection(config, { ...entry })).toEqual(entry)
      }
      const rotated = { ...push, bearerToken: 'replacement' }
      upsertCloudflareTrafficConnection(config, { ...rotated })
      expect(config.cloudflareTraffic?.connections).toEqual([...siblings, rotated, staged])
      expect(getCloudflareTrafficConnection(config, 'demo')).toEqual(rotated)
      expect(getCloudflareTrafficConnectionBySourceId(config, rotated.sourceId)).toEqual(rotated)
      expect(getCloudflareTrafficConnectionBySourceId(config, staged.sourceId)).toEqual(staged)
      expect(getCloudflareTrafficConnection(config, 'unknown')).toBeUndefined()
      expect(removeCloudflareTrafficConnectionBySourceId(config, staged.sourceId)).toBe(true)
      expect(getCloudflareTrafficConnectionBySourceId(config, staged.sourceId)).toBeUndefined()
      expect(config.cloudflareTraffic?.connections).toEqual([...siblings, rotated])
      upsertCloudflareTrafficConnection(config, { ...staged })
      expect(removeCloudflareTrafficConnection(config, 'demo')).toBe(true)
      expect(config.cloudflareTraffic?.connections).toEqual(siblings)
      for (const other of siblings) removeCloudflareTrafficConnection(config, other.projectName)
      expect(config.cloudflareTraffic).toBeUndefined()
    }), { seed: 527, numRuns: 12, examples: [[[1, 10, 100]]] })
  })
})
