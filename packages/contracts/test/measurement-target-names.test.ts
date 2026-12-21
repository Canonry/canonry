import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  MEASUREMENT_TARGET_NAME_MIN_KEY_LENGTH,
  MeasurementTargetNameIssueCodes,
  measurementNameKey,
  measurementNamePattern,
  measurementNameStartKeys,
  measurementNameText,
  measurementNameWordList,
  measurementNameWords,
  measurementTargetNameIssueMessage,
  measurementTargetNameIssues,
  qualifiedNameIncludesName,
  readMeasurementName,
} from '../src/index.js'

describe('measurementNameWords', () => {
  it('splits a name into lowercase runs of letters and digits, folding compatibility forms', () => {
    expect(measurementNameWords('Harbor-House  No.2')).toEqual(['harbor', 'house', 'no', '2'])
    // NFKC folds the fullwidth digit, so a pasted name keys like a typed one.
    expect(measurementNameKey('Harbor House ２')).toBe(measurementNameKey('harbor house 2'))
    expect(measurementNameWords('  ')).toEqual([])
    // A raised mark after a word is a word of its own, as competitor names read it.
    expect(measurementNameWords('Harbor Point™')).toEqual(['harbor', 'point', 'tm'])
    // Names key as NFKC writes them, the mark glued to its word: to publishing, `Studio³` is `Studio3` and not `Studio 3`.
    expect(measurementNameKey('Studio³')).toBe(measurementNameKey('Studio3'))
    expect(measurementNameKey('Studio³')).not.toBe(measurementNameKey('Studio 3'))
  })
})

describe('readMeasurementName', () => {
  it('reads a raised mark glued to its word or apart, never begins on it, ends before the marks after a name, and its pattern agrees', () => {
    const read = (text: string, name: string, start = 0) => readMeasurementName(measurementNameWordList(text), start, measurementNameWordList(name))
    // Glued or apart, on either side. Glued is how NFKC writes a mark against
    // its word, so only a mark read apart, or a break read as one, is a rewrite.
    expect(read('Studio³ has lofts', 'Studio3')).toEqual({ end: 2, rewritten: 0 })
    expect(read('Studio3 has lofts', 'Studio³')).toEqual({ end: 1, rewritten: 0 })
    expect(read('Studio 3 has lofts', 'Studio³')).toEqual({ end: 2, rewritten: 1 })
    expect(read('Studio³ has lofts', 'Studio³')).toEqual({ end: 2, rewritten: 0 })
    expect(read('Harbor PointTM leases', 'Harbor Point™')).toEqual({ end: 2, rewritten: 0 })
    expect(read('ΟΔΟΣTM leases', 'ΟΔΟΣ™')).toEqual({ end: 1, rewritten: 0 })
    expect(read('Loft² leases', 'Loft⁽²⁾')).toEqual({ end: 2, rewritten: 1 })
    // Every other break stays a break, and a bracket keeps a raised word apart.
    // A mark anywhere in the text loosens no letter.
    expect(read('Harbor Paint™ leases', 'Harbor Point')).toBeNull()
    expect(read('Studio3 has lofts', 'Studio 3')).toBeNull()
    expect(read('Harbor Point⁽¹⁾ leases', 'Harbor Point1')).toBeNull()
    expect(read('Harbor Point1 leases', 'Harbor Point⁽¹⁾')).toBeNull()
    expect(read('Harbor Point⁽¹⁾ leases', 'Harbor Point 1')).toEqual({ end: 3, rewritten: 0 })
    // A name ends where a word ends, before the marks after it, and never begins on one.
    expect(read('Harbor Point™ East', 'Harbor Point')).toEqual({ end: 2, rewritten: 0 })
    expect(read('Harbor Pointe East', 'Harbor Point')).toBeNull()
    expect(read('Bayside¹ Harbor', '1 Harbor', 1)).toBeNull()
    expect(read('Bayside 1 Harbor', '1 Harbor', 1)).toEqual({ end: 3, rewritten: 0 })
    // A name can begin under its word or that word glued to the raised words written against it.
    expect(measurementNameStartKeys(measurementNameWordList('Studio³⁽¹⁾ lofts'), 0)).toEqual(['studio', 'studio3'])

    // The identity questions' pattern finds a name exactly where this walk reads it.
    const PIECES = ['studio', 'harbor', 'point', 'stu', 'dio', '3', '³', 'tm', 'TM', '™', '1', '¹', '⁽¹⁾', 'pro', 'ᵖʳᵒ', ' ', ' ', '-']
    const OTHER_FORM: Record<string, string> = { '3': '³', '³': '3', 'TM': '™', '™': 'TM', '1': '¹', '¹': '1', '⁽¹⁾': ' 1', 'pro': 'ᵖʳᵒ', 'ᵖʳᵒ': 'pro', ' ': '' }
    // A name cut from the answer with some pieces written the other way, or any name at all.
    const answerAndName = fc.array(fc.constantFrom(...PIECES), { minLength: 1, maxLength: 10 }).chain(pieces => fc.tuple(
      fc.constant(pieces.join('')),
      fc.oneof(
        fc.tuple(fc.nat(pieces.length - 1), fc.integer({ min: 1, max: 4 }), fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }))
          .map(([from, length, rewrite]) => pieces.slice(from, from + length).map((piece, index) => rewrite[index] ? OTHER_FORM[piece] ?? piece : piece).join('')),
        fc.array(fc.constantFrom(...PIECES), { minLength: 1, maxLength: 4 }).map(name => name.join('')),
      ),
    ))
    fc.assert(fc.property(answerAndName, ([answer, name]) => {
      const pattern = measurementNamePattern(name)
      fc.pre(pattern !== '')
      const text = measurementNameWordList(answer)
      const reads = text.words.some((_, start) => readMeasurementName(text, start, measurementNameWordList(name)) !== null)
      expect(new RegExp(`(?:^| )${pattern}(?= |$)`, 'u').test(measurementNameText(text))).toBe(reads)
    }), {
      seed: 2163, numRuns: 400,
      examples: [[['Which Loft² do you mean', 'Loft 2']], [['Which studio do you mean', 'Studio³']], [['Harbor Point⁽¹⁾ leases', 'Harbor Point1']], [['Bayside¹ Harbor', '1 Harbor']]],
    })
  })
})

describe('qualifiedNameIncludesName', () => {
  it('accepts a stored name as whole words plus at least one more word', () => {
    expect(qualifiedNameIncludesName('Elm Court Larkfield', ['Elm Court'])).toBe(true)
    expect(qualifiedNameIncludesName('The Elm Court on Main', ['Elm Court'])).toBe(true)
    expect(qualifiedNameIncludesName('Larkfield Elm Court', ['Elm Court'])).toBe(true)
    // The matcher finds `Elm Court` in `Elm Court™ Larkfield`, so publishing accepts it.
    expect(qualifiedNameIncludesName('Elm Court™ Larkfield', ['Elm Court'])).toBe(true)
    expect(qualifiedNameIncludesName('Bayside 1 Harbor Larkfield', ['1 Harbor'])).toBe(true)
    expect(qualifiedNameIncludesName('Studio³ Larkfield', ['Studio3'])).toBe(true)
    // The more word is counted outside the name, however the name writes its mark.
    expect(qualifiedNameIncludesName('Harbor Point² Larkfield', ['Harbor Point 2'])).toBe(true)
    expect(qualifiedNameIncludesName('Harbor Point™ East', ['Harbor Point™'])).toBe(true)
  })

  it('refuses the bare name, a partial word, and a phrase with no stored name in it', () => {
    expect(qualifiedNameIncludesName('Elm Court', ['Elm Court'])).toBe(false)
    expect(qualifiedNameIncludesName('Elmcourt Larkfield', ['Elm Court'])).toBe(false)
    expect(qualifiedNameIncludesName('Court Elm Larkfield', ['Elm Court'])).toBe(false)
    expect(qualifiedNameIncludesName('Elm Court Larkfield', [])).toBe(false)
    // A raised mark is not the more word, and a name never begins on one, as the matcher reads them.
    expect(qualifiedNameIncludesName('Elm Court™', ['Elm Court'])).toBe(false)
    expect(qualifiedNameIncludesName('Harbor Point TM', ['Harbor Point™'])).toBe(false)
    expect(qualifiedNameIncludesName('Bayside¹ Harbor Larkfield', ['1 Harbor'])).toBe(false)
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

  it('flags a name without the brand, and only when the project has a usable brand name', () => {
    const aliases = ['Northstar Living Elm Court', 'Elm Court']
    expect(measurementTargetNameIssues({ aliases, brandNames })).toEqual([
      { code: MeasurementTargetNameIssueCodes.withoutBrand, field: 'aliases', index: 1, value: 'Elm Court' },
    ])
    // With no brand to look for there is nothing to check against, so nothing is flagged.
    expect(measurementTargetNameIssues({ aliases, brandNames: [] })).toEqual([])
    expect(measurementTargetNameIssues({ aliases, brandNames: ['NS'] })).toEqual([])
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

describe('measurementTargetNameIssueMessage', () => {
  it('names the entry and what to do, in one plain sentence per issue', () => {
    expect(measurementTargetNameIssueMessage({ code: MeasurementTargetNameIssueCodes.short, field: 'aliases', index: 0, value: ' Q-R ' }))
      .toBe('"Q-R" is too short to match safely. A name needs at least 4 letters or numbers, or it can match unrelated words in an answer.')
    expect(measurementTargetNameIssueMessage({ code: MeasurementTargetNameIssueCodes.withoutBrand, field: 'aliases', index: 0, value: 'Elm Court' }))
      .toBe('"Elm Court" does not include your brand name, so answers about other places with this name can count for this property.')
    expect(measurementTargetNameIssueMessage({ code: MeasurementTargetNameIssueCodes.qualifiedWithoutName, field: 'identityAliases', index: 0, value: 'Larkfield Commons' }))
      .toBe('"Larkfield Commons" must include one of this property\'s names plus more words, such as a street or city. Publishing is refused until it does.')
  })
})
