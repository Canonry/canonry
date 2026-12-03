import { describe, expect, it } from 'vitest'
import { normalizeIdentityText, normalizeQueryText, queryTextMatcher, untrackedQueryTexts } from '../src/query-normalize.js'

describe('normalizeQueryText', () => {
  it('lowercases and trims surrounding whitespace', () => {
    expect(normalizeQueryText('  Best Dentist NYC  ')).toBe('best dentist nyc')
  })

  it('is idempotent', () => {
    const once = normalizeQueryText('Emergency Dentist Brooklyn')
    expect(normalizeQueryText(once)).toBe(once)
  })

  it('treats case/whitespace variants as the same identity', () => {
    expect(normalizeQueryText('Invisalign Brooklyn')).toBe(normalizeQueryText('invisalign brooklyn '))
  })

  it('preserves internal whitespace and punctuation (distinct queries stay distinct)', () => {
    expect(normalizeQueryText('dentist  near  me')).toBe('dentist  near  me')
    expect(normalizeQueryText("kids' dentist")).toBe("kids' dentist")
  })

  it('handles the empty string', () => {
    expect(normalizeQueryText('   ')).toBe('')
  })
})

describe('normalizeIdentityText', () => {
  it('trims, collapses internal whitespace and lowercases', () => {
    expect(normalizeIdentityText('  Best   Dentist\tNYC \n')).toBe('best dentist nyc')
  })

  it('lowercases without Unicode case folding', () => {
    // Full case folding would map ß to ss; lowercasing keeps the two apart.
    expect(normalizeIdentityText('Straße')).toBe('straße')
    expect(normalizeIdentityText('STRASSE')).toBe('strasse')
  })

  it('applies NFKC, so compatibility forms share one identity', () => {
    // Full-width letters and a non-breaking space fold to their plain forms.
    expect(normalizeIdentityText('ＧＥＭＩＮＩ Pro')).toBe('gemini pro')
    expect(normalizeIdentityText('ﬁle')).toBe('file')
  })

  it('is idempotent', () => {
    const once = normalizeIdentityText(' New  York, NY ')
    expect(normalizeIdentityText(once)).toBe(once)
  })

  it('handles the empty string', () => {
    expect(normalizeIdentityText('   ')).toBe('')
  })
})

describe('untrackedQueryTexts', () => {
  it('keeps each query the basket does not hold in any spelling, once, trimmed and in order', () => {
    const tracked = ['Root canal', 'implants']
    expect(untrackedQueryTexts(tracked, [' ROOT CANAL ', 'Crowns', 'Implants', '  ', 'crowns', ' Veneers '])).toEqual(['Crowns', 'Veneers'])
  })

  it('counts nothing when every text is tracked, blank or a repeat', () => {
    expect(untrackedQueryTexts(['crowns'], ['Crowns', ' crowns', '', '   '])).toEqual([])
  })

  it('keeps every distinct text against an empty basket', () => {
    expect(untrackedQueryTexts([], ['b', 'a', 'B'])).toEqual(['b', 'a'])
  })

  it('does not fold internal spaces or punctuation, as the catalog does not', () => {
    expect(untrackedQueryTexts(['dentist near me'], ['dentist  near me', "dentist near me's"])).toEqual(['dentist  near me', "dentist near me's"])
  })
})

describe('queryTextMatcher', () => {
  it('names a tracked text in any case or surrounding spaces', () => {
    const named = queryTextMatcher([' root CANAL ', 'Implants'])
    expect(['Root canal', 'implants', 'Crowns', 'root canal clinic'].filter(named)).toEqual(['Root canal', 'implants'])
  })

  it('names nothing when the texts match no tracked spelling', () => {
    const named = queryTextMatcher(['veneers'])
    expect(['Root canal', 'Crowns'].filter(named)).toEqual([])
    expect(['Root canal'].filter(queryTextMatcher([]))).toEqual([])
  })

  it('keeps internal spaces and punctuation, as the catalog does', () => {
    const named = queryTextMatcher(['dentist  near me'])
    expect(named('dentist near me')).toBe(false)
    expect(named('Dentist  Near Me')).toBe(true)
  })
})
