import { describe, it, expect } from 'vitest'
import { resolveBuildCommit, resolveInstanceIdentity } from '../src/instance-identity.js'

describe('resolveBuildCommit', () => {
  it('falls back to CANONRY_COMMIT when no build-time commit is stamped', () => {
    expect(resolveBuildCommit({ CANONRY_COMMIT: 'eed745d5c1f0a4b6e2d8c9a7b3f1e0d2c4b6a8f0' })).toBe(
      'eed745d5c1f0a4b6e2d8c9a7b3f1e0d2c4b6a8f0',
    )
  })

  it('trims whitespace and treats blank or unset as undefined', () => {
    expect(resolveBuildCommit({ CANONRY_COMMIT: '  abc1234  ' })).toBe('abc1234')
    expect(resolveBuildCommit({ CANONRY_COMMIT: '   ' })).toBeUndefined()
    expect(resolveBuildCommit({})).toBeUndefined()
  })
})

describe('resolveInstanceIdentity', () => {
  it('returns name and role when both env vars are set', () => {
    expect(
      resolveInstanceIdentity({ CANONRY_INSTANCE: 'acme-demo', CANONRY_INSTANCE_ROLE: 'client-demo' }),
    ).toEqual({ name: 'acme-demo', role: 'client-demo' })
  })

  it('omits role when CANONRY_INSTANCE_ROLE is unset or blank', () => {
    expect(resolveInstanceIdentity({ CANONRY_INSTANCE: 'agent-node' })).toEqual({ name: 'agent-node' })
    expect(resolveInstanceIdentity({ CANONRY_INSTANCE: ' agent-node ', CANONRY_INSTANCE_ROLE: ' ' })).toEqual({
      name: 'agent-node',
    })
  })

  it('is undefined when CANONRY_INSTANCE is unset or blank, even with a role', () => {
    expect(resolveInstanceIdentity({})).toBeUndefined()
    expect(resolveInstanceIdentity({ CANONRY_INSTANCE_ROLE: 'internal' })).toBeUndefined()
    expect(resolveInstanceIdentity({ CANONRY_INSTANCE: '', CANONRY_INSTANCE_ROLE: 'internal' })).toBeUndefined()
  })
})
