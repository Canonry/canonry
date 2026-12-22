import { describe, expect, it } from 'vitest'

import { advancedProjectTagDetail } from '../src/components/project/advanced-measurement/model.js'

describe('advanced project tag', () => {
  it('counts every property and only top-level markets', () => {
    expect(advancedProjectTagDetail({
      targets: [{}, {}, {}, {}],
      groups: [{}, {}, { parentGroupKey: 'east' }],
    })).toBe('4 properties · 2 markets')
  })

  it('uses singular nouns for one property and one market', () => {
    expect(advancedProjectTagDetail({ targets: [{}], groups: [{}] })).toBe('1 property · 1 market')
  })

  it('omits markets when the setup has none', () => {
    expect(advancedProjectTagDetail({ targets: [{}, {}], groups: [] })).toBe('2 properties')
  })
})
