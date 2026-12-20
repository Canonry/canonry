import * as projectCommands from '../src/commands/project.js'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'

const updateProjectSettings = vi.fn()

beforeEach(() => {
  vi.spyOn(projectCommands, 'updateProjectSettings').mockImplementation(updateProjectSettings)
  return () => { vi.restoreAllMocks() }
})

const { PROJECT_CLI_COMMANDS } = await import('../src/cli-commands/project.js')

function thresholdSent(): unknown {
  expect(updateProjectSettings).toHaveBeenCalledTimes(1)
  return (updateProjectSettings.mock.calls[0]![1] as { negativeReviewMaxStars?: unknown }).negativeReviewMaxStars
}

describe('project update --negative-review-max-stars', () => {
  beforeEach(() => updateProjectSettings.mockReset())

  it('resets to the default with "default"', async () => {
    await dispatchRegisteredCommand(['project', 'update', 'acme', '--negative-review-max-stars', 'default'], 'human', PROJECT_CLI_COMMANDS)
    expect(thresholdSent()).toBeNull()
  })

  it('leaves the threshold alone when the flag is absent', async () => {
    await dispatchRegisteredCommand(['project', 'update', 'acme', '--country', 'US'], 'human', PROJECT_CLI_COMMANDS)
    expect(thresholdSent()).toBeUndefined()
  })

  it('only sends whole star thresholds from 1 to 4', async () => {
    const update = (value: string) => dispatchRegisteredCommand(
      ['project', 'update', 'acme', '--negative-review-max-stars', value], 'human', PROJECT_CLI_COMMANDS,
    )
    for (const value of ['0', '5', '2.5', 'three', '2.0000000000000001']) {
      await expect(update(value)).rejects.toMatchObject({ code: 'CLI_USAGE_ERROR', message: '--negative-review-max-stars must be 1-4 or "default"' })
    }
    expect(updateProjectSettings).not.toHaveBeenCalled()
    await update('2')
    expect(thresholdSent()).toBe(2)
  })
})
