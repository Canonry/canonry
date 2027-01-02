import dns from 'node:dns/promises'
import { describe, it, expect } from 'vitest'

/**
 * Verifies the test-environment guards installed by `test-setup/vitest-defaults.ts`.
 *
 * If any of these regress, individual tests can silently fire real telemetry
 * or hit external services — the original install-count inflation came from
 * exactly that kind of accidental side effect.
 */
describe('test setup hardening', () => {
  it('disables telemetry for subprocesses and blocks direct telemetry requests', async () => {
    expect(process.env.CANONRY_TELEMETRY_DISABLED).toBe('1')
    await expect(
      globalThis.fetch('https://canonry.ai/api/telemetry', {
        method: 'POST',
        body: JSON.stringify({ event: 'leak' }),
      }),
    ).rejects.toThrow(/Blocked telemetry request/)
  })

  it('blocks fetch to arbitrary external hostnames', async () => {
    await expect(globalThis.fetch('https://example.com/x')).rejects.toThrow(/Blocked external network request/)
    await expect(globalThis.fetch(new URL('https://api.openai.com/v1/responses'))).rejects.toThrow(
      /Blocked external network request/,
    )
  })

  // The egress-guarded fetch resolves names with these queries and dials the
  // answer through its own undici agent, which the fetch guard above never sees.
  it('blocks DNS queries for external hostnames', async () => {
    await expect(dns.resolve4('example.com')).rejects.toThrow(/Blocked external DNS lookup \(resolve4\) of example\.com/)
    await expect(dns.resolve6('wp.example.test')).rejects.toThrow(/Blocked external DNS lookup \(resolve6\) of wp\.example\.test/)
  })
})
