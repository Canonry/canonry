import { expect, test } from 'vitest'

import { companiesNamed, competitorNamer, competitorNamerFrom, competitorNamerOf } from '../src/lib/companies-named.js'

const pinned = (domain: string, label: string) => ({
  domain, label, surfaceClass: 'direct-competitor' as const, pinned: true, mentionCount: 1, shareOfVoice: null, citationCount: 0,
  answeredResults: 1, firstSeenAt: null, lastSeenAt: null, sampleUrls: [],
})

test('a tracked competitor has one name: the one it was given, else the way answers spell it, else its site', () => {
  const nameOf = competitorNamer(['RoofCraft', 'Everlast Roofing'])
  expect(nameOf('roofcraft.example')).toBe('RoofCraft')
  // A hyphen in the address is a space in the name.
  expect(nameOf('www.everlast-roofing.example')).toBe('Everlast Roofing')
  // A name someone typed wins. The server's own label only repeats the site.
  expect(nameOf('roofcraft.example', 'RoofCraft of Ohio')).toBe('RoofCraft of Ohio')
  expect(nameOf('roofcraft.example', 'roofcraft')).toBe('RoofCraft')
  expect(nameOf('roofcraft.example', 'roofcraft.example')).toBe('RoofCraft')
  expect(nameOf('quiet-rival.example')).toBe('quiet-rival')
})

test('the usual spelling wins, but never a lowercase one over a written name', () => {
  const answers = [['ShingleCo'], ['Shingleco'], ['Shingleco']].map(recommendedCompetitors => ({ recommendedCompetitors }))
  expect(competitorNamerFrom(answers)('shingleco.example')).toBe('Shingleco')
  expect(competitorNamer(['shingleco', 'ShingleCo'])('shingleco.example')).toBe('ShingleCo')
})

test('the queries list, the brands and the answer give a competitor the same name', () => {
  const answers = [
    { mentionedCompetitorDomains: ['roofcraft.example'], mentionedCompetitorTerms: ['roofcraft'], recommendedCompetitors: ['RoofCraft', 'Peak Roofs'] },
    // This answer names it only in passing, so its own list of companies leaves it out.
    { mentionedCompetitorDomains: ['www.roofcraft.example'], mentionedCompetitorTerms: ['roofcraft'], recommendedCompetitors: ['Peak Roofs'] },
  ]
  const nameOf = competitorNamerFrom(answers)
  expect(answers.map(answer => companiesNamed(answer, nameOf))).toEqual([['RoofCraft', 'Peak Roofs'], ['RoofCraft', 'Peak Roofs']])

  const report = competitorNamerOf({
    pinned: [pinned('roofcraft.example', 'roofcraft'), pinned('peak.example', 'Peak Roofs Ltd')],
    observedNames: [{ name: 'RoofCraft', answerCount: 68 }],
  })
  expect(['roofcraft.example', 'RoofCraft.example', 'peak.example'].map(domain => report(domain))).toEqual(['RoofCraft', 'RoofCraft', 'Peak Roofs Ltd'])
  expect(competitorNamerOf(undefined)('roofcraft.example')).toBe('roofcraft')
})
