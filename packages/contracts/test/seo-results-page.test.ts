import { expect, test } from 'vitest'
import { countSeoDifficulty, countSeoResultsFeatures, seoRankMove, seoResultsFeaturesOf } from '../src/index.js'

test('results page blocks count each search once for each feature, whatever the source calls it', () => {
  expect(seoResultsFeaturesOf(['organic', 'map', 'local_pack', 'paid', 'people_also_ask'])).toEqual(['questions', 'local'])
  expect(countSeoResultsFeatures([
    { keyword: 'roof repair', serpFeatures: ['local_pack', 'map', 'ai_overview'] },
    { keyword: 'roof repair', serpFeatures: ['map'] },
    { keyword: 'roof cost', serpFeatures: ['ai_overview', 'organic'] },
  ])).toEqual([{ feature: 'ai-overview', searchCount: 2 }, { feature: 'local', searchCount: 1 }])
})

test('a smaller position is a move up, and nothing to compare with is no move', () => {
  expect([seoRankMove(3, 5), seoRankMove(5, 3), seoRankMove(3, 3), seoRankMove(3, null), seoRankMove(null, 3), seoRankMove(3, undefined)]).toEqual(['up', 'down', null, null, null, null])
})

test('difficulty levels meet at 30 and 60 and leave out searches without one', () => {
  expect(countSeoDifficulty([0, 29, 30, 59, 60, 100, null].map(keywordDifficulty => ({ keywordDifficulty })))).toEqual({ easy: 2, medium: 2, hard: 2 })
})
