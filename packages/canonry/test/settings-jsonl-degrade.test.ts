import * as config from '../src/config.js'
import { mockApiClient } from './helpers/mock-api-client.js'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { captureLog } from './helpers/command-output.js'

const mockGetSettings = vi.fn()
const mockUpdateProvider = vi.fn()
const mockUpdateGoogleSettings = vi.fn()
const mockReloadProviders = vi.fn()
const mockSaveConfigPatch = vi.fn()

mockApiClient(() => ({
  getSettings: mockGetSettings,
  updateProvider: mockUpdateProvider,
  updateGoogleSettings: mockUpdateGoogleSettings,
  reloadProviders: mockReloadProviders,
}))

beforeEach(() => {
  vi.spyOn(config, 'loadConfig').mockReturnValue({
    apiUrl: 'https://unused.invalid', apiKey: 'fake', database: ':memory:',
    google: { clientId: 'cid', clientSecret: 'secret' },
  })
  vi.spyOn(config, 'saveConfigPatch').mockImplementation(mockSaveConfigPatch)
  vi.spyOn(config, 'getConfigPath').mockReturnValue('/tmp/canonry/config.yaml')
  return () => { vi.restoreAllMocks() }
})

const { showSettings, setGoogleAuth, setProvider, reloadProviders } = await import('../src/commands/settings.js')

const settings = {
  providers: [
    { name: 'openai', model: 'gpt-x', configured: true, quota: { maxConcurrency: 1, maxRequestsPerMinute: 2, maxRequestsPerDay: 3 } },
    { name: 'gemini', configured: false },
  ],
  providerCatalog: [],
  google: { configured: false },
  bing: { configured: true },
}

describe('reloadProviders output', () => {
  it.each(['json', 'jsonl'])('preserves the server receipt in %s output', async (format) => {
    const receipt = { reloaded: true, providers: [{ name: 'gemini', configured: true, vertexConfigured: true }] }
    mockReloadProviders.mockResolvedValue(receipt)
    const out = await captureLog(() => reloadProviders(format))
    expect(JSON.parse(out)).toEqual(receipt)
    expect(mockSaveConfigPatch).not.toHaveBeenCalled()
  })
})

describe('showSettings — jsonl degrades to the json document', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSettings.mockResolvedValue(settings)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => showSettings('json'))
    const jsonlOut = await captureLog(() => showSettings('jsonl'))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual(settings)
    expect(jsonlOut).not.toMatch(/Provider settings:/)
    expect(jsonlOut).not.toMatch(/Google OAuth:/)
  })

  it('no format → human text output is unchanged', async () => {
    const out = await captureLog(() => showSettings(undefined))
    expect(out).toMatch(/Provider settings:/)
    expect(out).toMatch(/Google OAuth:/)
    expect(out).toMatch(/not configured/)
    expect(() => JSON.parse(out)).toThrow()

    // This server is older than the Bing sign-in. The next one has nothing for Bing yet, and says what is missing.
    expect(out).toMatch(/Bing Webmaster Tools:\s+Access: +configured$/)
    mockGetSettings.mockResolvedValue({ ...settings, bing: { configured: false, oauth: { configured: false, redirectUri: null } } })
    expect(await captureLog(() => showSettings(undefined)))
      .toMatch(/Access: +no saved API key and no connected project\s+Sign-in: +not configured\s+Redirect URI: unknown; set publicUrl in config\.yaml/)
  })
})

describe('setGoogleAuth — explicit target', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateGoogleSettings.mockResolvedValue({ configured: true })
  })

  it('updates the server without persisting the local config, including JSON output', async () => {
    const out = await captureLog(() => setGoogleAuth({
      clientId: 'server-client-id',
      clientSecret: 'server-client-secret',
      target: 'server',
      format: 'json',
    }))

    expect(mockUpdateGoogleSettings).toHaveBeenCalledWith({
      clientId: 'server-client-id',
      clientSecret: 'server-client-secret',
    })
    expect(mockSaveConfigPatch).not.toHaveBeenCalled()
    expect(JSON.parse(out)).toEqual({ configured: true })
  })
})

describe('setProvider — jsonl degrades to the json document', () => {
  const result = {
    name: 'openai',
    model: 'gpt-x',
    configured: true,
    quota: { maxConcurrency: 1, maxRequestsPerMinute: 2, maxRequestsPerDay: 3 },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockUpdateProvider.mockResolvedValue(result)
  })

  it('emits the same document for JSON and JSONL', async () => {
    const jsonOut = await captureLog(() => setProvider('openai', { format: 'json' }))
    const jsonlOut = await captureLog(() => setProvider('openai', { format: 'jsonl' }))

    expect(jsonlOut).toBe(jsonOut)
    expect(JSON.parse(jsonlOut)).toEqual(result)
  })

  it('no format → human text output is unchanged', async () => {
    const out = await captureLog(() => setProvider('openai', {}))
    expect(out).toMatch(/Provider openai updated successfully\./)
    expect(() => JSON.parse(out)).toThrow()
  })
})
