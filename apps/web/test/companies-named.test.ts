import { expect, test } from 'vitest'

import { companiesNamed, competitorNamer } from '../src/lib/companies-named.js'

test('a page shows the name the server gave a competitor, and the full address when it gave none', () => {
  const nameOf = competitorNamer([
    { domain: 'roofcraft.example', label: 'RoofCraft of Ohio' },
    { domain: 'Hotels.com', label: 'Hotels.com' },
    { domain: 'quiet-rival.example', label: 'quiet-rival.example' },
  ])
  expect(['roofcraft.example', 'www.RoofCraft.example', 'hotels.com', 'quiet-rival.example'].map(nameOf))
    .toEqual(['RoofCraft of Ohio', 'RoofCraft of Ohio', 'Hotels.com', 'quiet-rival.example'])
  // Never the address without its ending: it reads as a misspelled name.
  expect(competitorNamer()('www.examplecompany.example')).toBe('examplecompany.example')
  expect(competitorNamer([])('examplecompany.example')).toBe('examplecompany.example')
})

test('the queries list and the answer give a competitor the same name, whatever the answer calls it', () => {
  const nameOf = competitorNamer([{ domain: 'roofcraft.example', label: 'RoofCraft of Ohio' }])
  const answers = [
    { mentionedCompetitorDomains: ['roofcraft.example'], mentionedCompetitorTerms: ['roofcraft'], recommendedCompetitors: ['RoofCraft', 'Peak Roofs'] },
    // This answer names it only in passing, so its own list of companies leaves it out.
    { mentionedCompetitorDomains: ['www.roofcraft.example'], mentionedCompetitorTerms: ['roofcraft'], recommendedCompetitors: ['Peak Roofs'] },
    // This one uses the saved name, and stored no matched words.
    { mentionedCompetitorDomains: ['roofcraft.example'], recommendedCompetitors: ['Roofcraft of Ohio', 'Peak Roofs'] },
  ]
  expect(answers.map(answer => companiesNamed(answer, nameOf))).toEqual(answers.map(() => ['RoofCraft of Ohio', 'Peak Roofs']))
})

test('two spellings of one tracked company are one name', () => {
  const nameOf = competitorNamer([{ domain: 'booking.com', label: 'Booking' }])
  expect(companiesNamed({ mentionedCompetitorDomains: ['booking.com'], recommendedCompetitors: ['Booking', 'Booking.com', 'Kayak'] }, nameOf))
    .toEqual(['Booking', 'Kayak'])
})
