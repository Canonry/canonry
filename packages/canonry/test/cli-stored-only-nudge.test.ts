import { afterEach, describe, expect, it, vi } from 'vitest'

import * as dispatch from '../src/cli-dispatch.js'
import * as nudge from '../src/setup-nudge.js'
import * as setup from '../src/setup-state.js'
import { runCli } from '../src/cli.js'

describe('stored-only CLI housekeeping', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('does not evaluate the setup nudge for a stored Agent Readiness success', async () => {
    const dispatchSpy = vi.spyOn(dispatch, 'dispatchRegisteredCommand').mockResolvedValue(true)
    const nudgeSpy = vi.spyOn(nudge, 'buildSetupNudgeLine')
    const setupStateSpy = vi.spyOn(setup, 'buildSetupState')
    vi.stubEnv('CANONRY_STORED_ONLY', '1')
    await expect(runCli(['--stored-only', 'agent-readiness', 'overview', 'fixture'])).resolves.toBe(0)
    expect(dispatchSpy).toHaveBeenCalledOnce()
    expect(nudgeSpy).not.toHaveBeenCalled()
    expect(setupStateSpy).not.toHaveBeenCalled()
  })
})
