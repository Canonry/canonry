import fc from 'fast-check'
import { expect, it } from 'vitest'
import { resolveAgentAllowViewers, resolveAgentEnabled, resolveAgentProactiveEnabled } from '../src/agent-config.js'
import type { CanonryConfig } from '../src/config.js'

it('resolves independent Aero, proactive and viewer overrides without changing the other gates', () => {
  const modes = fc.constantFrom(undefined, 'disabled' as const, 'prompt-only' as const)
  const setting = fc.constantFrom(undefined, false, true)
  const flag = fc.constantFrom(undefined, '', '   ', '1', 'TRUE', 'true', '0', 'false', '  TrUe  ', 'typo')
  const truthy = new Set(['1', 'TRUE', 'true', '  TrUe  '])
  const explicit = (value: string | undefined) => value?.trim() ? truthy.has(value) : undefined

  fc.assert(fc.property(modes, setting, flag, flag, flag, (mode, allowViewers, disabled, promptOnly, viewers) => {
    const config: CanonryConfig = {
      apiUrl: 'http://localhost:4100', database: ':memory:', apiKey: 'cnry_test',
      ...(mode || allowViewers !== undefined ? { agent: { mode, allowViewers } } : {}),
    }
    const env = {
      CANONRY_AGENT_DISABLED: disabled,
      CANONRY_AGENT_PROMPT_ONLY: promptOnly,
      CANONRY_AGENT_ALLOW_VIEWERS: viewers,
    }
    expect(resolveAgentEnabled(env, config)).toBe(!(explicit(disabled) ?? (mode === 'disabled')))
    expect(resolveAgentProactiveEnabled(env, config)).toBe(!(explicit(promptOnly) ?? (mode === 'prompt-only')))
    expect(resolveAgentAllowViewers(env, config)).toBe(explicit(viewers) ?? allowViewers ?? false)
  }), {
    seed: 432, numRuns: 48,
    examples: [
      [undefined, undefined, undefined, undefined, undefined],
      ['disabled', true, '   ', undefined, '0'],
      ['prompt-only', false, '', '   ', '1'],
      ['disabled', true, 'false', 'TRUE', undefined],
      ['prompt-only', false, 'TRUE', '0', 'true'],
      [undefined, undefined, '1', 'true', 'typo'],
      ['disabled', undefined, '0', '1', undefined],
      ['prompt-only', false, undefined, 'false', undefined],
    ],
  })
})
