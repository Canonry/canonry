import { describe, expect, it } from 'vitest'
import { agentProviderIdSchema } from '../src/agent.js'
import {
  AGENT_PROVIDER_IDS,
  RETIRED_AGENT_PROVIDER_IDS,
  isAgentProviderId,
  isRetiredAgentProviderId,
} from '../src/providers.js'

describe('isRetiredAgentProviderId', () => {
  it('recognizes deepinfra as a removed agent provider', () => {
    expect(isRetiredAgentProviderId('deepinfra')).toBe(true)
  })

  it.each(['constructor', '__proto__', 'toString', '', 'DeepInfra', ' deepinfra'])(
    'does not match %j',
    (value) => {
      expect(isRetiredAgentProviderId(value)).toBe(false)
    },
  )
})

describe('RETIRED_AGENT_PROVIDER_IDS', () => {
  it('never overlaps the supported agent providers', () => {
    expect(AGENT_PROVIDER_IDS.filter(isRetiredAgentProviderId)).toEqual([])
    for (const id of RETIRED_AGENT_PROVIDER_IDS) {
      expect(isAgentProviderId(id)).toBe(false)
      expect(agentProviderIdSchema.safeParse(id).success).toBe(false)
    }
  })
})
