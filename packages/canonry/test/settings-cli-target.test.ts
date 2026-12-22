import * as settingsCommands from '../src/commands/settings.js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'

const setGoogleAuth = vi.fn()
const setProvider = vi.fn()
const reloadProviders = vi.fn()

beforeEach(() => {
  vi.spyOn(settingsCommands, 'setGoogleAuth').mockImplementation(setGoogleAuth)
  vi.spyOn(settingsCommands, 'setProvider').mockImplementation(setProvider)
  vi.spyOn(settingsCommands, 'reloadProviders').mockImplementation(reloadProviders)
  return () => { vi.restoreAllMocks() }
})

const { SETTINGS_CLI_COMMANDS } = await import('../src/cli-commands/settings.js')

describe('settings google CLI target', () => {
  it('dispatches provider reload with machine output to the connected server', async () => {
    await dispatchRegisteredCommand(['settings', 'reload-providers', '--format', 'json'], 'human', SETTINGS_CLI_COMMANDS)
    expect(reloadProviders).toHaveBeenCalledWith('json')
  })
  it('forwards an explicit server target and JSON format', async () => {
    await dispatchRegisteredCommand([
      'settings', 'google', '--client-id', 'client-id', '--client-secret', 'client-secret',
      '--target', 'server', '--format', 'json',
    ], 'human', SETTINGS_CLI_COMMANDS)

    expect(setGoogleAuth).toHaveBeenCalledWith({
      clientId: 'client-id',
      clientSecret: 'client-secret',
      target: 'server',
      format: 'json',
    })
  })

  it('rejects an invalid target', async () => {
    await expect(dispatchRegisteredCommand([
      'settings', 'google', '--client-id', 'client-id', '--client-secret', 'client-secret', '--target', 'remote',
    ], 'human', SETTINGS_CLI_COMMANDS)).rejects.toThrow('invalid --target')
  })

  it('forwards model-only provider edits so the server can apply its configured-provider check', async () => {
    await dispatchRegisteredCommand([
      'settings', 'provider', 'openai', '--model', 'gpt-4.1', '--format', 'json',
    ], 'human', SETTINGS_CLI_COMMANDS)

    expect(setProvider).toHaveBeenCalledWith('openai', {
      apiKey: undefined,
      baseUrl: undefined,
      model: 'gpt-4.1',
      quota: undefined,
      format: 'json',
    })
  })

  it('forwards reset flags and rejects simultaneous override values', async () => {
    await dispatchRegisteredCommand(['settings', 'provider', 'local', '--remove-key', '--reset-model', '--reset-quota', 'maxRequestsPerDay', '--if-revision', 'rev-1', '--format', 'json'], 'human', SETTINGS_CLI_COMMANDS)
    expect(setProvider).toHaveBeenLastCalledWith('local', expect.objectContaining({ reset: { apiKey: true, model: true, quota: ['maxRequestsPerDay'] }, expectedRevision: 'rev-1', format: 'json' }))
    await expect(dispatchRegisteredCommand(['settings', 'provider', 'local', '--model', 'custom', '--reset-model'], 'human', SETTINGS_CLI_COMMANDS)).rejects.toThrow('Cannot set and reset model together')
    await expect(dispatchRegisteredCommand(['settings', 'provider', 'openai', '--reset-quota', 'typo'], 'human', SETTINGS_CLI_COMMANDS)).rejects.toThrow()
  })
})
