import { describe, it, expect } from 'vitest'
import { startServer } from './helpers/cli-server.js'
import type { ApiClient } from '../src/client.js'

describe('project and provider text output', () => {
  let client: ApiClient

  startServer(async context => {
    client = context.client
    await client.putProject('proj-owned', {
      displayName: 'Owned',
      canonicalDomain: 'a.com',
      ownedDomains: ['docs.a.com', 'https://www.docs.a.com/path'],
      country: 'US',
      language: 'en',
    })
  }, { providers: { gemini: { apiKey: 'test-key' } } })

  it('listProjects text output deduplicates owned-domain variants in the count', async () => {
    const { listProjects } = await import('../src/commands/project.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await listProjects()
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/proj-owned/)
    expect(output).toMatch(/a\.com \(\+1\)/)
    expect(output).not.toMatch(/a\.com \(\+2\)/)
  })

  it('showSettings names each search answer service with the key variable its descriptor declares', async () => {
    const { showSettings } = await import('../src/commands/settings.js')
    const settings = await client.getSettings()
    const services = settings.providerCatalog.filter(entry => entry.kind === 'answer-service' && entry.connection === entry.name)
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await showSettings()
    } finally {
      console.log = origLog
    }
    const output = logs.join('\n')
    // The real server registers every vendor; the assertions read each one's catalog entry, never a vendor name.
    expect(services.length).toBeGreaterThan(0)
    for (const service of services) {
      const env = service.settingsFields?.find(field => field.key === 'apiKey')?.env ?? ''
      expect(env).not.toBe('')
      expect(output).toContain(`${service.displayName} (${service.name}): not configured`)
      expect(output).toMatch(new RegExp(`\\(${service.name}\\): .*key from ${env} at bootstrap`))
      for (const profile of service.profiles ?? []) expect(output).toContain(profile.route)
    }
  })
})
