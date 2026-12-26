import { describe, expect, it } from 'vitest'
import {
  MEASUREMENT_TARGET_NAME_MIN_KEY_LENGTH,
  MeasurementTargetNameIssueCodes,
  measurementNameKey,
  measurementNameWords,
  measurementTargetNameIssueMessage,
  measurementTargetNameIssues,
  measurementTargetQueryNames,
  qualifiedNameIncludesName,
  renamedMeasurementTarget,
  unconfirmedTargetNames,
} from '../src/index.js'

describe('measurementNameWords', () => {
  it('splits a name into lowercase runs of letters and digits, folding compatibility forms', () => {
    expect(measurementNameWords('Harbor-House  No.2')).toEqual(['harbor', 'house', 'no', '2'])
    // NFKC folds the fullwidth digit, so a pasted name keys like a typed one.
    expect(measurementNameKey('Harbor House ２')).toBe(measurementNameKey('harbor house 2'))
    expect(measurementNameWords('  ')).toEqual([])
  })
})

describe('qualifiedNameIncludesName', () => {
  it('accepts a stored name as whole words plus at least one more word', () => {
    expect(qualifiedNameIncludesName('Elm Court Larkfield', ['Elm Court'])).toBe(true)
    expect(qualifiedNameIncludesName('The Elm Court on Main', ['Elm Court'])).toBe(true)
  })

  it('refuses the bare name, a partial word, and a phrase with no stored name in it', () => {
    expect(qualifiedNameIncludesName('Elm Court', ['Elm Court'])).toBe(false)
    expect(qualifiedNameIncludesName('Elmcourt Larkfield', ['Elm Court'])).toBe(false)
    expect(qualifiedNameIncludesName('Court Elm Larkfield', ['Elm Court'])).toBe(false)
    expect(qualifiedNameIncludesName('Elm Court Larkfield', [])).toBe(false)
  })
})

describe('measurementTargetNameIssues', () => {
  const brandNames = ['Northstar Living']

  it('flags a name under the floor, counted in letters and digits rather than characters', () => {
    expect(MEASUREMENT_TARGET_NAME_MIN_KEY_LENGTH).toBe(4)
    // "Q-Rt2" is five characters with a hyphen but four letters and digits: at
    // the floor, so fine. "Q-R1" has three and is under it.
    expect(measurementTargetNameIssues({ aliases: ['Q-Rt2', 'Q-R1'], brandNames: [] })).toEqual([
      { code: MeasurementTargetNameIssueCodes.short, field: 'aliases', index: 1, value: 'Q-R1' },
    ])
  })

  it('flags a name without the brand, and only when the project has a brand name', () => {
    const aliases = ['Northstar Living Elm Court', 'Elm Court']
    expect(measurementTargetNameIssues({ aliases, brandNames })).toEqual([
      { code: MeasurementTargetNameIssueCodes.withoutBrand, field: 'aliases', index: 1, value: 'Elm Court' },
    ])
    // With no brand to look for there is nothing to check against, so nothing is flagged.
    expect(measurementTargetNameIssues({ aliases, brandNames: [] })).toEqual([])
    expect(measurementTargetNameIssues({ aliases, brandNames: ['&'] })).toEqual([])
    expect(measurementTargetNameIssues({ aliases, brandNames: ['X'] })).toEqual([])
  })

  // A name read from a page address has no signs left, so "AT&T" arrives as "At T".
  it.each([
    ['HP', 'HP Store Dallas', true], ['HP', 'Dallas HP', true], ['HP', 'Laser Printers', false], ['HP', 'HPE Servers', false],
    ['AT&T', 'AT&T Store', true], ['AT&T', 'At T Store Dallas', true], ['AT&T', 'Hat Trick Store', false],
    ['H&M', 'H&M Soho', true], ['H&M', 'H M Soho', true], ['H&M', 'Home Soho', false],
    ['C&A', 'C A Berlin', true], ['C&A', 'Los Angeles CA', false],
    ['INA', 'INA Larkfield', true], ['INA', 'Crowns In A Day', false], ['ISA', 'What Is A Crown', false],
    ['247', '247 Towing', true], ['247', '24 7 Towing', false],
    // An answer's own rules hold here too.
    ['UPS', 'The Ups Store', true], ['UPS', 'Follow-Ups', false], ['Kia', 'Hyundai-Kia Downtown', false],
  ])('finds the short brand %s only by its own words: %s', (brand, name, included) => {
    const issues = measurementTargetNameIssues({ aliases: [name], brandNames: [brand] })
    expect(issues.map(issue => issue.code)).toEqual(included ? [] : [MeasurementTargetNameIssueCodes.withoutBrand])
  })

  it('reports one issue per name, the short one first', () => {
    expect(measurementTargetNameIssues({ aliases: ['Ec'], brandNames }).map(issue => issue.code))
      .toEqual([MeasurementTargetNameIssueCodes.short])
  })

  it('flags a qualified name that does not contain one of the names plus more words', () => {
    const issues = measurementTargetNameIssues({
      aliases: ['Northstar Elm Court'],
      identityAliases: ['Northstar Elm Court Larkfield', 'Larkfield Commons', 'Northstar Elm Court'],
      brandNames: ['Northstar'],
    })
    expect(issues).toEqual([
      { code: MeasurementTargetNameIssueCodes.qualifiedWithoutName, field: 'identityAliases', index: 1, value: 'Larkfield Commons' },
      { code: MeasurementTargetNameIssueCodes.qualifiedWithoutName, field: 'identityAliases', index: 2, value: 'Northstar Elm Court' },
    ])
  })

  it('skips blank entries instead of reporting them', () => {
    expect(measurementTargetNameIssues({ aliases: ['  '], identityAliases: [''], brandNames })).toEqual([])
  })
})

describe('unconfirmedTargetNames', () => {
  const named = (label: string, aliases: string[] = []) => ({ label, aliases })

  it('lists the Properties without mention names whose own name lacks the brand', () => {
    const botox = named('Botox')
    const targets = [botox, named('Northstar Living Elm Court'), named('Fillers', ['Fillers']), named('Q-R')]
    // The brand is in the second, someone confirmed the third, and the last is
    // too short to count at all.
    expect(unconfirmedTargetNames(targets, ['Northstar Living'])).toEqual([botox])
    // Without a usable brand name there is nothing to miss.
    expect(unconfirmedTargetNames(targets, [])).toEqual([])
  })
})

describe('measurementTargetQueryNames', () => {
  it('has the name an import read from a page only when that name counts as a mention', () => {
    const discoveryIdentity = 'https://northstar.example/botox'
    expect(measurementTargetQueryNames({ label: 'Botox', aliases: [], discoveryIdentity })).toEqual([])
    // Another name does not make "botox near me" a query about this clinic.
    expect(measurementTargetQueryNames({ label: 'Botox', aliases: ['Northstar Botox'], discoveryIdentity })).toEqual(['Northstar Botox'])
    expect(measurementTargetQueryNames({ label: 'Botox', aliases: ['Botox'], discoveryIdentity })).toEqual(['Botox'])
    // Someone typed this one in, so its name is about the Property already.
    expect(measurementTargetQueryNames({ label: 'Elm Court', aliases: [] })).toEqual(['Elm Court'])
  })
})

describe('renamedMeasurementTarget', () => {
  const brands = ['Northstar Living']
  const waiting = { label: 'Botox', aliases: [] as string[], stableKey: 'botox' }

  it('counts a new name with the brand for a Property that has no mention name yet', () => {
    expect(renamedMeasurementTarget(waiting, 'Northstar Living Botox', brands))
      .toEqual({ label: 'Northstar Living Botox', aliases: ['Northstar Living Botox'], stableKey: 'botox' })
    // With no brand to look for, only the length decides, as for an imported page.
    expect(renamedMeasurementTarget(waiting, 'Botox Rooms', []).aliases).toEqual(['Botox Rooms'])
  })

  it.each([
    ['a name without the brand', waiting, 'Botox Rooms', []],
    ['a name under the length floor', waiting, 'Spa', []],
    ['the name it has, spelled another way', { ...waiting, label: 'Northstar Living Botox' }, 'NORTHSTAR living botox', []],
    ['a new name for a Property that has names', { ...waiting, aliases: ['Elm Court'] }, 'Northstar Living Botox', ['Elm Court']],
  ])('changes only the display name for %s', (_case, target, label, aliases) => {
    expect(renamedMeasurementTarget(target, label, brands)).toEqual({ ...target, label, aliases })
  })
})

describe('measurementTargetNameIssueMessage', () => {
  it('names the entry and what to do, in one plain sentence per issue', () => {
    expect(measurementTargetNameIssueMessage({ code: MeasurementTargetNameIssueCodes.short, field: 'aliases', index: 0, value: ' Q-R ' }))
      .toBe('"Q-R" is too short to match safely. A name needs at least 4 letters or numbers, or it can match unrelated words in an answer.')
    expect(measurementTargetNameIssueMessage({ code: MeasurementTargetNameIssueCodes.withoutBrand, field: 'aliases', index: 0, value: 'Elm Court' }))
      .toBe('"Elm Court" does not include your brand name, so answers about other places with this name can count for this Property.')
    expect(measurementTargetNameIssueMessage({ code: MeasurementTargetNameIssueCodes.qualifiedWithoutName, field: 'identityAliases', index: 0, value: 'Larkfield Commons' }))
      .toBe('"Larkfield Commons" must include one of this Property\'s names plus more words, such as a street or city. Publishing is refused until it does.')
  })
})
