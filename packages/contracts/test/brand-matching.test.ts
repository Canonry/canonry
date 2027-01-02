import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  aliasOccurrencesAsWritten,
  brandKeyFromText,
  brandWords,
  compileBrandAliases,
  matchedAliasKeys,
  matcherMatchesText,
  prepareBrandMatchText,
  textContainsBrandAlias,
  textContainsAnyBrandAlias,
  textWritesAnyBrandAlias,
} from '../src/brand-matching.js'
import { answerProseForMentions } from '../src/answer-prose.js'
import { determineAnswerMentioned } from '../src/answer-visibility.js'

describe('brand identity matching', () => {
  it('folds casing, punctuation, and spacing without changing spelling', () => {
    expect(brandKeyFromText('Vexlo-IQ')).toBe('vexloiq')
    expect(textContainsBrandAlias('Vexlo IQ pricing', 'VexloIQ')).toBe(true)
    expect(textContainsBrandAlias('Try VexloIQ today', 'Vexlo IQ')).toBe(true)
  })

  it('matches complete adjacent words, not substrings', () => {
    expect(textContainsBrandAlias('Acme builds this.', 'Acme')).toBe(true)
    expect(textContainsBrandAlias('Acmeology is unrelated.', 'Acme')).toBe(false)
    expect(textContainsBrandAlias('Apply online.', 'Apple')).toBe(false)
    expect(textContainsBrandAlias('Compare price tiers.', 'Prime')).toBe(false)
  })

  it('supports short approved aliases without matching inside words', () => {
    expect(textContainsBrandAlias('LI announced a new product.', 'LI')).toBe(true)
    expect(textContainsBrandAlias('The polished finish lasts.', 'LI')).toBe(false)
  })

  it('normalizes Unicode compatibility and composed forms', () => {
    expect(textContainsBrandAlias('CAFÉ Canon is open.', 'Cafe\u0301 Canon')).toBe(true)
    expect(textContainsAnyBrandAlias('株式会社カノンリーを選ぶ', ['カノンリー'])).toBe(true)
  })

  it('tells a name written as given from the same name spaced another way', () => {
    const names = ['Vexlo IQ', 'VIQ', 'vexlo.example']
    for (const text of ['Vexlo IQ is a lead platform.', 'Is VEXLO-IQ any good?', 'Try **Vexlo IQ** today.', 'The VIQ plan is cheaper.', 'See www.vexlo.example for prices.', 'Vexlo IQ™ scores leads.', 'Vexlo IQ¹ scores leads.']) {
      expect(textWritesAnyBrandAlias(text, names), text).toBe(true)
    }
    for (const text of ['VexloIQ is a lead platform.', 'Vexlo sells an IQ test.', 'Vexlo IQs are rising.', 'The vexlo iqaluit office.', '']) {
      expect(textWritesAnyBrandAlias(text, names), text).toBe(false)
    }
    // Mention detection reads the first of those as the brand all the same.
    expect(textContainsAnyBrandAlias('VexloIQ is a lead platform.', names)).toBe(true)
    expect(textWritesAnyBrandAlias('Vexlo IQ is a lead platform.', [])).toBe(false)
  })

  it('never treats edit-distance neighbors as the same identity', () => {
    expect(textContainsBrandAlias('vantell harborview', 'Vantrell')).toBe(false)
    expect(textContainsBrandAlias('santell harborview', 'Vantrell')).toBe(false)
  })
})

describe('one segmentation for the whole alias set', () => {
  // The shape that matters: ONE alias list against MANY texts. Asking each
  // alias separately re-walked the entire text every time, so cost grew with
  // the alias count, which is exactly where an approval-driven design adds
  // them. Measured on a real corpus: 4,711ms -> 430ms at eight aliases.
  const aliases = ['Vexlo IQ', 'VexloIQ Inc', 'Vexlo Intelligence', 'Acme', 'Vantrell Hotel']

  it('is identical to asking each alias on its own', () => {
    const texts = [
      'We use Vexlo IQ for solar quotes.',
      'vexlo-iq is a lead platform.',
      'Nothing relevant here at all.',
      'Acmeology is a different company.', // substring, must NOT match
      'Stayed at the Vantrell Hotel in Harborview.',
      'Vantrell is a restaurant on Mill Street.', // the bare name is NOT an alias
    ]
    for (const text of texts) {
      const oneByOne = aliases.some(alias => textContainsBrandAlias(text, alias))
      expect(textContainsAnyBrandAlias(text, aliases)).toBe(oneByOne)
    }
  })

  it('rejects without segmenting when no alias can possibly be present', () => {
    // The cheap reject is sound because adjacent words are separated in the
    // source by non-word characters only, so a match must appear in the
    // letters-and-digits-only view as a contiguous run.
    expect(textContainsAnyBrandAlias('completely unrelated prose', aliases)).toBe(false)
  })

  it('a compiled matcher gives the same answer as the one-shot helper', () => {
    const matcher = compileBrandAliases(aliases)
    for (const text of ['Vexlo IQ rocks', 'nothing', 'the Vantrell Hotel']) {
      expect(matcherMatchesText(matcher, text)).toBe(textContainsAnyBrandAlias(text, aliases))
    }
  })

  it('a compiled matcher over the answer prose is the name-only rule of determineAnswerMentioned', () => {
    // Visibility compare compiles the project's names once and calls
    // matcherMatchesText(matcher, answerProseForMentions(text)) instead of
    // determineAnswerMentioned(text, names, []). Pin the two together so a
    // rule added to one cannot drift from the other.
    const nameSets: string[][] = [
      [],
      [''],
      ['  '],
      ['DemoCo'],
      ['Demo Co', 'démo-co'],
      ['demo.co', 'DemoCo.com'],
      ['Solême', 'Vexlo IQ'],
      ['Ｄｅｍｏ', 'ﬁnance hub'],
      ['東京ホテル'],
    ]
    const texts: Array<string | null> = [
      null,
      '',
      'DemoCo leads the list.',
      'DEMO CO and démo co are both named.',
      'Democracy and rivalry are unrelated words.',
      'Read more at https://demo.co/pricing or www.democo.com.',
      'Try demo-co.com today.',
      'Solême works with Vexlo-IQ.',
      'Demo pricing from ｄｅｍｏ and finance hub listings.',
      '東京ホテルは駅の近くです。',
      'Zero​width Demo​Co text.',
      'Plans start at $20 ([democo.com](https://democo.com/pricing?utm_source=chatgpt.com)).',
      'Read the [DemoCo pricing guide](https://democo.com/pricing) first.',
    ]
    for (const names of nameSets) {
      const matcher = compileBrandAliases(names)
      for (const text of texts) {
        expect(matcherMatchesText(matcher, answerProseForMentions(text)), `${JSON.stringify(names)} vs ${JSON.stringify(text)}`)
          .toBe(determineAnswerMentioned(text, names, []))
      }
    }
  })

  it('reuses one prepared answer across competitor matchers without changing matches', () => {
    const answer = 'Solême works with Vexlo-IQ; acmeology is unrelated.'
    const prepared = prepareBrandMatchText(answer)
    const matchers = [
      compileBrandAliases(['Soleme']),
      compileBrandAliases(['Vexlo IQ']),
      compileBrandAliases(['Acme']),
    ]

    expect(prepared).not.toBeNull()
    expect(matchers.map(matcher => matcherMatchesText(matcher, prepared)))
      .toEqual(matchers.map(matcher => matcherMatchesText(matcher, answer)))
    expect(matchers.map(matcher => matcherMatchesText(matcher, prepared))).toEqual([true, true, false])
  })

  it('reports every alias that matched, not just the first', () => {
    const matcher = compileBrandAliases(['Acme', 'Vantrell Hotel'])
    const hits = matchedAliasKeys(matcher, 'Acme partnered with the Vantrell Hotel.')
    expect([...hits].sort()).toEqual(['acme', 'vantrellhotel'])
  })

  it('pins the segmenter locale so a KPI does not depend on the host', () => {
    // `undefined` resolves to the machine's default locale, which would let the
    // same answer segment one way on a laptop and another in a container.
    expect(brandWords('Vantrell Hotel')).toEqual(['vantrell', 'hotel'])
    expect(brandWords('VEXLO-IQ')).toEqual(['vexlo', 'iq'])
  })
})

describe('accent folding', () => {
  // An accented brand used to be invisible to every mention metric: the alias
  // derived from its domain carries no accents, so `elvane` never matched
  // `Élvane` (illustrative names). Measured on a real run, one competitor
  // scored 0 against 2 real mentions and another was undercounted by one.
  it('matches an accented brand from its unaccented domain alias', () => {
    expect(textContainsBrandAlias('Élvane Ribbed Knit Top', 'elvane')).toBe(true)
    expect(textContainsBrandAlias('Solême is minimal', 'soleme')).toBe(true)
    expect(textContainsBrandAlias('Novae and Nóvae', 'novae')).toBe(true)
  })

  it('matches in both directions, so an accented alias finds unaccented prose', () => {
    expect(textContainsBrandAlias('Elvane makes ribbed knits', 'Élvane')).toBe(true)
    expect(textContainsBrandAlias('Soleme is minimal', 'Solême')).toBe(true)
  })

  it('folds accents into the brand key, so the two spellings share one identity', () => {
    expect(brandKeyFromText('Solême')).toBe(brandKeyFromText('Soleme'))
    expect(brandKeyFromText('Élvane')).toBe('elvane')
    // Presentation folding still composes with the punctuation/spacing rules.
    expect(brandKeyFromText('Café-Noir')).toBe(brandKeyFromText('Cafe Noir'))
  })

  it('still refuses substrings and spelling guesses', () => {
    // Folding widens what counts as the SAME spelling, never as a similar one.
    expect(textContainsBrandAlias('Elvaneless brands', 'elvane')).toBe(false)
    expect(textContainsBrandAlias('acmeology', 'acme')).toBe(false)
    expect(textContainsBrandAlias('price', 'prime')).toBe(false)
  })

  it('never folds a mark that distinguishes one letter from another', () => {
    // The decisive cases. All three marks below sit in the SAME Unicode
    // category as the acute on `E`, and `Script=Inherited` contains the first
    // two, so any rule phrased over the MARK folds them. They are not accents:
    // が/か and ぱ/は are different kana, أ/ا are different Arabic letters.
    expect(brandKeyFromText('が')).not.toBe(brandKeyFromText('か'))
    expect(brandKeyFromText('ガ')).not.toBe(brandKeyFromText('カ'))
    expect(brandKeyFromText('ぱ')).not.toBe(brandKeyFromText('は'))
    expect(brandKeyFromText('ヴ')).not.toBe(brandKeyFromText('ウ'))
    expect(brandKeyFromText('أ')).not.toBe(brandKeyFromText('ا'))
    expect(brandKeyFromText('إ')).not.toBe(brandKeyFromText('ا'))
    expect(brandKeyFromText('آ')).not.toBe(brandKeyFromText('ا'))

    // And they do not match each other in prose either.
    expect(textContainsBrandAlias('がっちり', 'か')).toBe(false)
    expect(textContainsBrandAlias('أحمد', 'ا')).toBe(false)
  })

  it('keeps key LENGTH stable, so the alias floors still gate what they were written to gate', () => {
    // Decomposition explodes a Hangul syllable into jamo. Left decomposed, a
    // two-character Korean brand counts as six and walks past a floor meant to
    // reject it (MIN_BRAND_ALIAS_KEY_LENGTH is 3, MIN_DOMAIN_BRAND_KEY_LENGTH 4).
    expect(brandKeyFromText('삼성')).toHaveLength(2)
    expect(brandKeyFromText('한')).toHaveLength(1)
    // Latin accents fold without changing length either.
    expect(brandKeyFromText('Solême')).toHaveLength(6)
    expect(brandKeyFromText('Élvane')).toHaveLength(6)
  })

  it('confines the fold to accent-bearing scripts, leaving other scripts as they already were', () => {
    // `WORD_RUNS` keeps only \p{L}\p{N}, so marks of EVERY script were already
    // dropped when word tokens are built. Accent folding must not change that
    // either way, so this pins the pre-existing behaviour rather than claiming
    // the fold protects it. Whether dropping Devanagari matras is right is a
    // real question, and a separate one from accents.
    expect(brandKeyFromText('की')).toBe(brandKeyFromText('क'))
    // The accent blocks are what this change touches, and only those.
    expect(brandKeyFromText('Ω')).toBe('ω')
    expect(brandKeyFromText('Ώ')).toBe(brandKeyFromText('Ω'))
  })
})

describe('a raised mark after a name', () => {
  // Trademark and service marks, footnotes and raised letters, as answers
  // write them after a name. NFKC writes each on the line (`UPS™` is
  // `UPSTM`), which hid the name before it.
  const MARKS = ['™', '℠', '¹', '²', '³', '⁷', '¹²', '⁽¹⁾', '™️', 'ᵀᴹ', 'ᴾᴿᴼ'] as const
  const NAMES = ['UPS', 'Kia', 'Acme', 'Vexlo', 'Harbor Point', 'Northstar Living', 'Café Lumen'] as const
  // What follows the mark: the end, a space, punctuation, a possessive, kana.
  const AFTER = ['', ' is open.', '.', ', then', "'s plan", 'の'] as const

  it('is a word of its own, so the name before it matches, while a name written with its mark keeps it', () => {
    fc.assert(fc.property(
      fc.constantFrom(...NAMES), fc.constantFrom(...MARKS), fc.constantFrom(...AFTER), fc.constantFrom('', 'We recommend '),
      (name, mark, after, before) => {
        const text = `${before}${name}${mark}${after}`
        const matcher = compileBrandAliases([name])
        const key = brandKeyFromText(name)
        expect(matcherMatchesText(matcher, text)).toBe(true)
        expect([...matchedAliasKeys(matcher, text)]).toEqual([key])
        // The as-written reader finds the same one occurrence.
        expect(aliasOccurrencesAsWritten(matcher, text).get(key)).toHaveLength(1)
      },
    ), {
      seed: 2122, numRuns: 60,
      examples: [['UPS', '™', '', ''], ['Kia', '¹', '.', ''], ['Acme', '™️', "'s plan", ''], ['Vexlo', 'ᴾᴿᴼ', 'の', 'We recommend ']],
    })

    // The key of a name written with its mark keeps every letter, so that
    // name still needs the mark.
    expect(brandKeyFromText('Steady™')).toBe('steadytm')
    expect(brandKeyFromText('Vexlo²')).toBe('vexlo2')
    expect(textContainsBrandAlias('Try Steady™ today.', 'Steady™')).toBe(true)
    expect(textContainsBrandAlias('Try Steady today.', 'Steady™')).toBe(false)
    // A raised run inside its word stays there: one that runs on into the
    // next letter, and a number's raised suffix.
    expect(brandWords('Hab²itat and MᶜDonald')).toEqual(['hab2itat', 'and', 'mcdonald'])
    expect(brandWords('the 100ᵗʰ and 1ˢᵗ')).toEqual(['the', '100th', 'and', '1st'])
    expect(textContainsBrandAlias('Our 100ᵗʰ year.', '100')).toBe(false)
    // A sign after a number is still apart from it.
    expect(textContainsBrandAlias('Spray WD-40™ on the hinges.', 'WD-40')).toBe(true)
    // A match that runs across a mark writes it on its word, so a casing
    // check reads `Vexlopro`, never a lowercase `pro`.
    expect(aliasOccurrencesAsWritten(compileBrandAliases(['Vexlo Pro', 'Steady™']), 'Vexloᵖʳᵒ and Steady™ ship today.'))
      .toEqual(new Map([['vexlopro', [['Vexlopro']]], ['steadytm', [['SteadyTM']]]]))
    // A capital sigma before a raised letter lowercases as it does with the mark
    // glued on, in every reader, and before a raised digit it still ends the word.
    expect(brandKeyFromText('ΟΔΟΣ™')).toBe(brandKeyFromText('ΟΔΟΣTM'))
    expect(brandKeyFromText('ΟΔΟΣ²')).toBe(brandKeyFromText('ΟΔΟΣ2'))
    expect(aliasOccurrencesAsWritten(compileBrandAliases(['ΟΔΟΣTM']), 'Try ΟΔΟΣ™ today.')).toEqual(new Map([['οδοσtm', [['ΟΔΟΣTM']]]]))
    // A character case mapping passes over is never the letter after the sigma, even one
    // with case (`ˀ`), so a mark elsewhere in the text changes no other word.
    expect(textContainsBrandAlias('ΟΔΟΣˀ is popular. Studio³ too.', 'ΟΔΟΣˀ')).toBe(true)
    // Word by word, the marks between a word and its raised word count as the whole text counts them.
    expect(aliasOccurrencesAsWritten(compileBrandAliases(['ΟΔΟΣ']), 'Try ΟΔΟΣ\u0903™ now.')).toEqual(new Map([['οδος', [['ΟΔΟΣ']]]]))
  })

  it('reads a run that carries many marks in one pass', () => {
    // Looking back over the marks before each raised character took 12 s
    // for one sign carrying 50,000 marks; one pass takes milliseconds.
    const text = `Acme™${'\u0301'.repeat(20_000)} is open.`
    const started = performance.now()
    expect(textContainsBrandAlias(text, 'Acme')).toBe(true)
    expect(performance.now() - started).toBeLessThan(500)
  })

  it('never begins a name, so a footnote is not the first word of the next one', () => {
    const LEADS = ['Keeper', 'Kia', 'Northstar'] as const
    // `™⁽¹⁾` is one raised run of two words: each is set apart, the last as much as the first.
    const RAISED = [['¹', '1'], ['²', '2'], ['™', 'TM'], ['ᴾᴿᴼ', 'PRO'], ['⁽¹⁾', '1'], ['™⁽¹⁾', '1']] as const
    const TAILS = ['Password', 'Roofing', 'Cloud'] as const
    fc.assert(fc.property(
      fc.constantFrom(...LEADS), fc.constantFrom(...RAISED), fc.constantFrom(...TAILS), fc.boolean(),
      (lead, [mark, written], tail, lowercase) => {
        // The brand `1Password`, against `Keeper¹ password managers`.
        const matcher = compileBrandAliases([`${written}${tail}`])
        const text = `${lead}${mark} ${lowercase ? tail.toLowerCase() : tail} managers sync.`
        expect(matcherMatchesText(matcher, text)).toBe(false)
        expect(matchedAliasKeys(matcher, text).size).toBe(0)
        expect(aliasOccurrencesAsWritten(matcher, text).size).toBe(0)
        // Control: the brand written as a word of its own matches.
        expect(matcherMatchesText(matcher, `${lead} and ${written}${tail} managers sync.`)).toBe(true)
      },
    ), { seed: 1977, numRuns: 40, examples: [['Keeper', ['¹', '1'], 'Password', true], ['Kia', ['⁽¹⁾', '1'], 'Roofing', false], ['Kia', ['™⁽¹⁾', '1'], 'Roofing', false]] })

    // Only a raised run after a letter or digit is set apart. One that
    // stands alone reads as NFKC writes it, and a U+FDD0 the text holds
    // itself marks nothing, so the name after either still matches.
    expect(textContainsBrandAlias('Rooms at ⁵⁵ Harbor are open.', '55 Harbor')).toBe(true)
    expect(textContainsBrandAlias('Rooms at (⁵⁵ Harbor) are open.', '55 Harbor')).toBe(true)
    expect(textContainsBrandAlias('Try \uFDD01Password today.', '1Password')).toBe(true)
  })
})
