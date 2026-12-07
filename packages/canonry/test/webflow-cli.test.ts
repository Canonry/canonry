import { afterEach, describe, expect, it, vi } from 'vitest'
import { invokeCli } from './cli-test-utils.js'

const connectWebflow = vi.hoisted(() => vi.fn())
vi.mock('../src/client.js', () => ({
  createApiClient: () => ({ connectWebflow }),
}))

const SITE_ID = '0123456789abcdef01234567'
const TOKEN = 'synthetic-webflow-token-canary'
const CONNECT_ARGS = ['webflow', 'connect', 'shop', '--site-id', SITE_ID, '--format', 'json']

afterEach(() => {
  vi.unstubAllEnvs()
  connectWebflow.mockReset()
})

describe('Webflow CLI credential input', () => {
  it('passes an environment token only to the connection call and prints its public response', async () => {
    vi.stubEnv('WEBFLOW_TEST_TOKEN', TOKEN)
    const status = { status: 'connected', connected: true, siteId: SITE_ID, displayName: 'Shop' }
    connectWebflow.mockResolvedValue(status)

    const result = await invokeCli([...CONNECT_ARGS, '--token-env', 'WEBFLOW_TEST_TOKEN'])

    expect(result.exitCode).toBeUndefined()
    expect(connectWebflow).toHaveBeenCalledExactlyOnceWith('shop', { siteId: SITE_ID, token: TOKEN })
    expect(JSON.parse(result.stdout)).toEqual(status)
    expect(result.stderr).not.toContain(TOKEN)
  })

  it.each([
    { form: 'positional', args: [TOKEN] },
    { form: 'option value', args: ['--token', TOKEN] },
    { form: 'inline option value', args: ['--token=' + TOKEN] },
  ])('refuses a token in the command line without echoing it ($form)', async ({ args }) => {
    const result = await invokeCli([...CONNECT_ARGS, ...args])

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).not.toContain(TOKEN)
    expect(result.stderr).toContain('--token-stdin')
    expect(result.stderr).toContain('--token-env')
    expect(connectWebflow).not.toHaveBeenCalled()
  })
})
