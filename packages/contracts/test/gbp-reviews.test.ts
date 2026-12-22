import { expect, it } from 'vitest'
import { gbpNegativeReviewMaxStarsSchema, isNegativeReviewRating, resolveNegativeReviewMaxStars } from '../src/gbp.js'

// The default argument is resolved by JS before the proven predicate runs.
it('uses the stored threshold and defaults omitted arguments to three stars', () => {
  expect(isNegativeReviewRating(3)).toBe(true)
  expect(isNegativeReviewRating(4)).toBe(false)
  expect(isNegativeReviewRating(4, resolveNegativeReviewMaxStars(4))).toBe(true)
})

it('accepts only whole-star thresholds that leave at least one positive rating', () => {
  const ratings = [null, 0, 1, 2, 2.5, 3, 4, 5]
  expect(ratings.filter(value => gbpNegativeReviewMaxStarsSchema.safeParse(value).success)).toEqual([1, 2, 3, 4])
})
