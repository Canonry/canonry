import { describe, expect, it } from 'vitest'
import { mentionShareTone } from '../src/lib/tone-helpers.js'

describe('mentionShareTone', () => {
  it('respects fractional shares on both sides of the server bands', () => {
    expect(mentionShareTone(50.1)).toBe('positive')
    expect(mentionShareTone(49.9)).toBe('caution')
    // ainyc's non-brand 33.3% and 31.7% read amber, as the approved cards draw them.
    expect(mentionShareTone(33.3)).toBe('caution')
    expect(mentionShareTone(25.1)).toBe('caution')
    expect(mentionShareTone(24.9)).toBe('negative')
  })
})
