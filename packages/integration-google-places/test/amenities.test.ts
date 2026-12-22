import fc from 'fast-check'
import { it, expect } from 'vitest'
import { extractPlaceAmenities } from '../src/amenities.js'
import type { PlaceDetails } from '../src/types.js'

it('emits the selected amenities once in display order, even with overlapping options', () => {
  // Choose labels first, then present their evidence in reverse order.
  const evidence: Record<string, PlaceDetails> = {
    breakfast: { servesBreakfast: true },
    'on-site dining': { servesLunch: true, servesDinner: true, servesBrunch: true },
    'pet-friendly': { allowsDogs: true },
    parking: { parkingOptions: { paidGarageParking: true, freeParkingLot: true } },
    'wheelchair accessibility': { accessibilityOptions: { wheelchairAccessibleEntrance: true } },
    restroom: { restroom: true },
    'family-friendly': { goodForChildren: true },
    'outdoor seating': { outdoorSeating: true },
    reservations: { reservable: true },
  }
  const labels = Object.keys(evidence)
  fc.assert(fc.property(fc.subarray(labels), selected => {
    const place: PlaceDetails = {
      servesBreakfast: false, allowsDogs: false,
      parkingOptions: { freeParkingLot: false, valetParking: false },
      accessibilityOptions: { wheelchairAccessibleEntrance: false },
    }
    for (const label of [...selected].reverse()) Object.assign(place, evidence[label])
    expect(extractPlaceAmenities(place)).toEqual(selected)
  }), {
    seed: 4375, numRuns: 40,
    examples: [
      [[]], [labels], ...labels.map((label): [string[]] => [[label]]),
      [['breakfast', 'on-site dining', 'pet-friendly', 'parking', 'reservations']],
    ],
  })
  expect(extractPlaceAmenities({})).toEqual([])
  expect(extractPlaceAmenities({ parkingOptions: {} })).toEqual([])
  expect(extractPlaceAmenities({ servesDinner: true, parkingOptions: { freeParkingLot: true } })).toEqual(['on-site dining', 'parking'])
  expect(extractPlaceAmenities({ servesLunch: true, parkingOptions: { paidGarageParking: true } })).toEqual(['on-site dining', 'parking'])
  expect(extractPlaceAmenities({ servesBrunch: true })).toEqual(['on-site dining'])
})
